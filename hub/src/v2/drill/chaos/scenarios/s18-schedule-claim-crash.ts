import { Database } from 'bun:sqlite'
import type { Scenario } from '../lib/scenario'
import type { Drill } from '../lib/harness'
import { MIN } from './_helpers'

/**
 * 18. A schedule claimed its slot, then the hub crashed at once.
 * The run recovers, and the execution ledger really shows one execution per slot.
 */
export const scenario: Scenario = {
    id: 18,
    title: '定时占位后 hub 崩溃',
    verifies: '定时占位后 hub 立刻崩溃，重启后这次运行能恢复，执行账本里每个时间点恰好执行一次',
    status: 'core',
    owner: 'lines',
    targets: ['v2'],
    async run(d, ctx) {
        const B = await d.bootstrapMain('B18', 'm1')
        const employeeId = employeeOf(d.dir, B)

        // 18a isolated run: hub dies right after the run line is opened for the slot.
        const iso = await createSchedule(d, employeeId, 'isolated', 's18-iso')
        await d.advance(5 * MIN)
        await d.killpoint('line.open', 'after_commit')
        await d.expectDeath('slot claimed and run line opened, hub died', () => d.tick())
        // Only this slot matters: stop later slots. A claimed run is re-fired even when disabled.
        await d.api('PATCH', `/api/v2/schedules/${iso}`, { enabled: false })
        // The run stays 'claimed'; after RECLAIM (60 s) the tick fires it again with the same request id.
        await d.settle({ advanceMs: MIN })
        const isoLine = await expectRunLine(d, iso)
        ctx.expect('18a run line opened', !!isoLine)

        // 18b main mode (run_light into B): hub dies right after the trigger is queued.
        const main = await createSchedule(d, employeeId, 'main', 's18-main')
        await d.ledgers.send({ t: await d.now(), msg: 's18-main', recipient: B, sender: 'schedule', kind: 'message', expect: 'exec' })
        await d.advance(5 * MIN)
        await d.killpoint('line_queue.enqueue', 'after_commit')
        await d.expectDeath('slot claimed and trigger queued, hub died', () => d.tick())
        await d.api('PATCH', `/api/v2/schedules/${main}`, { enabled: false })
        await d.settle({ advanceMs: MIN })

        for (const [id, msg] of [[iso, 's18-iso'], [main, 's18-main']] as const) {
            const runs = runsOf(d.dir, id)
            const slots = new Set(runs.map((r) => r.slot_at))
            ctx.expect(`${msg}: one run row per slot`, slots.size === runs.length, JSON.stringify(runs))
            // Fired = it left 'claimed'. A run whose line closed is written down as over: the fake agent hands
            // nothing in for a main-mode run, so that one ends 'failed' (note 'closed'). Whether it ran once is the check below.
            ctx.expect(`${msg}: first slot fired`, ['started', 'done', 'failed'].includes(runs[0]?.status ?? '') && !!runs[0]?.line_id, JSON.stringify(runs[0]))
            ctx.expect(`${msg}: executed once per slot`, (await d.ledgers.readExec()).filter((e) => e.msg === msg && e.ev === 'start').length === slots.size)
        }
    },
}

async function createSchedule(d: Drill, employeeId: string, mode: 'isolated' | 'main', msg: string): Promise<string> {
    const res = await d.api('POST', '/api/v2/schedules', {
        employeeId,
        name: msg,
        cron: '*/5 * * * *',
        prompt: `[m:${msg}] 演练定时`,
        mode,
        enabled: true,
        requestId: `rq-${msg}`,
    })
    const id = (res.body as { item?: { id: string } }).item?.id
    if (!id) throw new Error(`schedule create failed: ${res.status} ${JSON.stringify(res.body)}`)
    return id
}

/** Isolated runs get a fresh run line: register the expectation once its id is known. */
async function expectRunLine(d: Drill, scheduleId: string): Promise<string | undefined> {
    const lineId = runsOf(d.dir, scheduleId)[0]?.line_id ?? undefined
    if (lineId) await d.ledgers.send({ t: await d.now(), msg: 's18-iso', recipient: lineId, sender: 'schedule', kind: 'message', expect: 'exec' })
    return lineId
}

function query<T>(dir: string, sql: string, ...args: string[]): T[] {
    const db = new Database(`${dir}/v2-drill.db`, { readonly: true })
    try {
        return db.query<T, string[]>(sql).all(...args)
    } finally {
        db.close()
    }
}

function employeeOf(dir: string, lineId: string): string {
    const row = query<{ employee_id: string }>(dir, 'SELECT employee_id FROM line_specs WHERE line_id = ?', lineId)[0]
    if (!row?.employee_id) throw new Error(`no employee for line ${lineId}`)
    return row.employee_id
}

function runsOf(dir: string, scheduleId: string) {
    return query<{ slot_at: number; status: string; line_id: string | null }>(
        dir,
        'SELECT slot_at, status, line_id FROM schedule_runs WHERE schedule_id = ? ORDER BY slot_at',
        scheduleId,
    )
}
