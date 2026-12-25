import { Database } from 'bun:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Scenario } from '../lib/scenario'
import { buildV1Fixture } from '../../../migrate/fixtures'
import { createSnapshot, openSnapshot, openTarget } from '../../../migrate/io'
import { runMigration } from '../../../migrate/fromV1'
import { MIN, HOUR } from './_helpers'

/** Memory ids written by the migration, captured in seedDb before the hub ever opens the file. */
let seededMemoryIds: string[] = []

/** Puts every main and key line on a trial hold before the new hub starts, so no employee session starts by itself. */
const TRIAL_HOLDS = `INSERT INTO line_pause_holds (id, line_id, reason, by_actor, force, started_at)
SELECT 'hold-trial-' || l.id, l.id, 'trial', 'system:deploy', 0, CAST(strftime('%s','now') AS INTEGER) * 1000
FROM work_lines l WHERE l.kind IN ('main', 'key')`

/**
 * 20. Cutover drill: old instance frozen → migrate → deploy seed puts main and key lines on a
 * trial hold (hub stopped) → new hub starts → thaw releases the holds → main lines take work →
 * schedules are enabled. No memory is lost; held lines stay idle until the thaw; schedules fire
 * neither twice nor never.
 */
export const scenario: Scenario = {
    id: 20,
    title: '切换演练',
    verifies: '旧实例冻结后迁移，新实例接管主线、定时、记忆：记忆不丢，定时打开前不跑、打开后每个时间点恰好跑一次，主线能接活',
    status: 'core',
    owner: 'migrate',
    targets: ['v2'],
    async seedDb() {
        const fx = buildV1Fixture()
        const work = mkdtempSync(join(tmpdir(), 'drill-s20-'))
        const src = openSnapshot(createSnapshot(fx.livePath, join(work, 'snapshot.db')).path)
        const dst = openTarget(join(work, 'v2.db'), src)
        const results = runMigration(src, dst, fx.opts)
        const red = results.filter((r) => r.diffs.length > 0)
        if (red.length) throw new Error(`migration not green: ${red.map((r) => r.step).join(', ')}`)
        seededMemoryIds = dst.query<{ id: string }, []>(`SELECT id FROM memory_entries WHERE status = 'active' ORDER BY id`).all().map((r) => r.id)
        // Deploy step, run with the hub stopped exactly like the real cutover: the seed SQL itself.
        dst.exec(TRIAL_HOLDS)
        // Hand the harness one self-contained file: VACUUM INTO folds in the WAL and needs no
        // journal-mode switch (which fails while the migration's connections hold the file).
        const seed = join(work, 'seed.db')
        dst.exec(`VACUUM INTO '${seed.replaceAll("'", "''")}'`)
        dst.close()
        src.close()
        fx.cleanup()
        return seed
    },
    async run(d, ctx) {
        // Memory: everything active before the hub booted is still active after boot.
        ctx.expect('fixture has memories', seededMemoryIds.length > 0)
        const active = new Set(query<{ id: string }>(d.dir, `SELECT id FROM memory_entries WHERE status = 'active'`).map((r) => r.id))
        const lost = seededMemoryIds.filter((id) => !active.has(id))
        ctx.expect('no memory lost on takeover', lost.length === 0, lost.join(','))

        // Schedules: migrated disabled, nothing fires while frozen.
        const schedules = query<{ id: string; enabled: number; next_run_at: number | null; placement: string; mode: string; target_line_id: string | null }>(
            d.dir,
            'SELECT id, enabled, next_run_at, placement, mode, target_line_id FROM schedules',
        )
        ctx.expect('fixture has schedules', schedules.length > 0)
        ctx.expect('all schedules migrated disabled', schedules.every((s) => s.enabled === 0 && s.next_run_at === null))
        await d.passTime(26 * HOUR, 10 * MIN)
        ctx.expect('nothing fired while disabled', runCount(d.dir) === 0, `runs=${runCount(d.dir)}`)

        // Thaw: main lines on a trial hold take no work until the holds are released.
        const mains = query<{ id: string }>(d.dir, `SELECT id FROM work_lines WHERE kind = 'main' AND status NOT IN ('closed','failed') ORDER BY id`)
        ctx.expect('migrated main lines exist', mains.length > 0)
        const trial = query<{ id: string; line_id: string }>(d.dir, `SELECT id, line_id FROM line_pause_holds WHERE reason = 'trial' AND released_at IS NULL ORDER BY id`)
        const held = new Set(trial.map((h) => h.line_id))
        const heldMains = mains.filter((m) => held.has(m.id))
        ctx.expect('deploy seed put main lines on trial hold', heldMains.length > 0, `held=${heldMains.length}/${mains.length}`)
        const msgOf = (lineId: string) => `s20-main-${lineId}`
        const starts = (msg: string) => d.ledgers.readExec().filter((e) => e.msg === msg && e.ev === 'start').length
        for (const m of mains) await d.post('user', m.id, 'message', msgOf(m.id))
        await d.settle({ advanceMs: MIN })
        const ranEarly = heldMains.filter((m) => starts(msgOf(m.id)) > 0).map((m) => m.id)
        ctx.expect('held main lines idle before thaw', ranEarly.length === 0, ranEarly.join(','))
        for (const h of trial) await d.resume(h.id)
        await d.settle({ advanceMs: MIN })
        const notOnce = mains.filter((m) => starts(msgOf(m.id)) !== 1).map((m) => `${m.id}:${starts(msgOf(m.id))}`)
        ctx.expect('every main line ran once after thaw', notOnce.length === 0, notOnce.join(','))

        // Cutover: turn on only what was on in v1. Tag the prompt so the runner ledger can see it.
        const toEnable = schedules.filter((s) => (JSON.parse(s.placement) as { legacy?: { wasEnabled?: boolean } }).legacy?.wasEnabled)
        ctx.expect('some schedules were enabled in v1', toEnable.length > 0)
        for (const s of toEnable) {
            const prompt = query<{ prompt: string }>(d.dir, 'SELECT prompt FROM schedules WHERE id = ?', s.id)[0]?.prompt ?? ''
            const res = await d.api('PATCH', `/api/v2/schedules/${s.id}`, { enabled: true, prompt: `[m:s20-${s.id}] ${prompt}` })
            ctx.expect(`enable ${s.id}`, res.status === 200, JSON.stringify(res.body))
        }
        await d.passTime(26 * HOUR, 10 * MIN)
        await d.settle({ advanceMs: MIN })
        for (const s of toEnable) {
            const runs = query<{ slot_at: number; status: string; line_id: string | null }>(
                d.dir,
                'SELECT slot_at, status, line_id FROM schedule_runs WHERE schedule_id = ? ORDER BY slot_at',
                s.id,
            )
            const msg = `s20-${s.id}`
            const recipient = s.mode === 'main' ? s.target_line_id : runs[0]?.line_id
            if (recipient) await d.ledgers.send({ t: await d.now(), msg, recipient, sender: 'schedule', kind: 'message', expect: 'exec' })
            ctx.expect(`${s.id}: fired after cutover`, runs.length >= 1, JSON.stringify(runs))
            ctx.expect(`${s.id}: one execution per slot`, starts(msg) === runs.length, `starts=${starts(msg)} slots=${runs.length}`)
        }
        for (const s of toEnable) await d.api('PATCH', `/api/v2/schedules/${s.id}`, { enabled: false })
    },
}

function query<T>(dir: string, sql: string, ...args: string[]): T[] {
    const db = new Database(`${dir}/v2-drill.db`, { readonly: true })
    try {
        return db.query<T, string[]>(sql).all(...args)
    } finally {
        db.close()
    }
}

function runCount(dir: string): number {
    return query<{ n: number }>(dir, 'SELECT count(*) AS n FROM schedule_runs')[0]?.n ?? 0
}
