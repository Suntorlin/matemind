/** v1 → v2 migration tests on a synthetic v1 database. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fingerprint } from './cli'
import type { MigrateOptions } from './context'
import { runMigration, STEPS } from './fromV1'
import { createSnapshot, openSnapshot, openTarget } from './io'
import { buildV1Fixture, FIXTURE_NOW } from './fixtures'
import { grepRemovedNames, renderReport } from './report'
import { canonicalDomain } from './steps/memory'
import { laterRevokedAt } from './steps/reports'
import { specToCron } from './steps/work'
import { findOldToolNames, rewriteToolNames } from './toolNames'

const DAY = 86_400_000
const NOW = FIXTURE_NOW
let dir: string
let livePath: string
let opts: MigrateOptions

beforeAll(() => {
    const fx = buildV1Fixture({ now: NOW })
    dir = fx.dir
    livePath = fx.livePath
    opts = fx.opts
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('v1 → v2 migration', () => {
    test('runs with zero diffs, is idempotent, and never writes the live database', () => {
        const before = statSync(livePath).mtimeMs
        const liveBytes = readFileSync(livePath)
        const snap = createSnapshot(livePath, join(dir, 'snap.db'))
        expect(snap.tables).toBe(24)
        const src = openSnapshot(snap.path)
        const dst = openTarget(join(dir, 'v2.db'), src)
        expect((dst.query('PRAGMA user_version').get() as { user_version: number }).user_version).toBeGreaterThan(0)
        const r1 = runMigration(src, dst, opts)
        for (const r of r1) expect({ step: r.step, diffs: r.diffs }).toEqual({ step: r.step, diffs: [] })
        const f1 = fingerprint(dst)
        const r2 = runMigration(src, dst, opts)
        expect(fingerprint(dst)).toBe(f1)
        expect(r2.every((r) => r.ok)).toBe(true)
        expect(statSync(livePath).mtimeMs).toBe(before)
        expect(readFileSync(livePath).equals(liveBytes)).toBe(true)

        // memory: converted by the memory context (migrateLegacyMemory); entries are found by legacy_ref
        const m = (id: string) => dst.query('SELECT * FROM memory_entries WHERE legacy_ref = ?').get(`v1:${id}`) as Record<string, unknown> | null
        expect(m('m-dec')).toBeNull()
        expect(dst.query("SELECT question, options, choice, decided_by FROM decision_records WHERE legacy_ref = 'v1:m-dec'").get())
            .toEqual({ question: '要不要提交', options: '["本地提交一次","只改文件"]', choice: '本地提交一次', decided_by: 'user' })
        expect(m('m-emp')).toMatchObject({ origin: 'agent', pinned: 1, tier: 'resident' })
        expect(JSON.parse(String(m('m-emp')!.coordinates))).toEqual({ user: 'default', employee: 'e1' })
        expect(m('m-emp')!.embedding).toBeInstanceOf(Uint8Array)
        expect(m('m-said')).toMatchObject({ origin: 'user_said', status: 'active', maturity: 'principle' })
        expect(m('m-cand-old')).toMatchObject({ status: 'candidate' })
        expect(JSON.parse(String(m('m-cand-old')!.coordinates))).toEqual({ user: 'default', domain: 'web-app' })
        expect(m('m-old')).toBeNull() // archived: not migrated
        const ids = [String(m('m-emp')!.id), String(m('m-new')!.id)].sort()
        expect(dst.query("SELECT from_id, to_ref FROM memory_edges WHERE kind = 'related'").all()).toEqual([{ from_id: ids[0], to_ref: ids[1] }])
        expect(dst.query("SELECT status FROM memory_entries WHERE legacy_ref = 'v1:employee_inbox:ib1'").get()).toEqual({ status: 'candidate' })

        // domains: scope, group tag, memory tag, clone key; mechanics excluded; worktree folded
        const doms = (dst.query('SELECT name FROM domains ORDER BY name').all() as { name: string }[]).map((r) => r.name)
        expect(doms).toEqual(['acme', 'market-room', 'matemind', 'sandbox', 'shop-ops', 'web-app'])

        // schedules paused, named target → key line, tool names rewritten
        const s = dst.query("SELECT * FROM schedules WHERE id = 's1'").get() as Record<string, unknown>
        expect(s).toMatchObject({ enabled: 0, mode: 'main', cron: '30 6 * * *', target_line_id: 'line-key-e1-shop-ops' })
        expect(s.prompt).toBe('做完调 mcp__matemind__line_deliver，学到的用 log 的 memory_write')
        expect(dst.query("SELECT slot_key FROM line_slots WHERE line_id = 'line-key-e1-shop-ops'").get()).toEqual({ slot_key: 'key:shop-ops' })

        // open work → paused task lines; done work not migrated
        expect(dst.query("SELECT w.kind, w.status, w.parent_id, s.title, s.brief FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.id = 'line-item-it1'").get())
            .toEqual({ kind: 'task', status: 'opening', parent_id: 'line-main-e1', title: '修投递', brief: '进行到一半' })
        expect(dst.query("SELECT count(*) AS n FROM line_pause_holds WHERE released_at IS NULL AND reason = 'migrated'").get()).toEqual({ n: 3 })

        // AD-35: 小哈 = overseer, a new 主管 = supervisor with identity files, main line and a trial hold; every line has an owner
        const { supervisorId } = require('../identity/roles') as typeof import('../identity/roles')
        const sup = supervisorId('default')
        expect(dst.query('SELECT employee_id, position FROM employee_roles ORDER BY position').all()).toEqual([{ employee_id: 'xh', position: 'overseer' }, { employee_id: sup, position: 'supervisor' }])
        expect(dst.query('SELECT name, status, machine_id, directory FROM employees WHERE id = ?').get(sup)).toEqual({ name: '主管', status: 'active', machine_id: 'm1', directory: '/work/主管' })
        expect(readFileSync(join(dir, 'vault-dst/Matemind/员工/主管/SOUL.md'), 'utf8')).toContain('没有指定员工的杂活都由我做')
        // Same shape as every other main line: no hold from the migration (the deploy seeds add trial holds to all alike).
        expect(dst.query("SELECT count(*) AS n FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL").get(`line-main-${sup}`)).toEqual({ n: 0 })
        expect(dst.query("SELECT legacy_ref FROM line_specs WHERE line_id = ?").get(`line-main-${sup}`)).toEqual({ legacy_ref: null })
        expect(dst.query("SELECT employee_id FROM line_specs WHERE line_id = 'line-task-g3'").get()).toEqual({ employee_id: sup })
        expect(dst.query("SELECT employee_id FROM line_specs WHERE line_id = 'line-task-g1'").get()).toEqual({ employee_id: 'e1' })
        expect(dst.query('SELECT count(*) AS n FROM line_specs WHERE employee_id IS NULL').get()).toEqual({ n: 0 })
        expect(dst.query("SELECT count(*) AS n FROM work_lines WHERE id IN ('line-item-it2', 'line-task-g2')").get()).toEqual({ n: 0 })
        expect(dst.query("SELECT goal, acceptance FROM line_specs WHERE line_id = 'line-task-g1'").get()).toEqual({ goal: '做完', acceptance: '测试通过' })
        expect(dst.query("SELECT status FROM issues WHERE id = 'inbox-ib2'").get()).toEqual({ status: 'open' })

        // employees: main line, old main session link, reset fields
        expect(dst.query("SELECT main_session_id FROM employees WHERE id = 'e1'").get()).toEqual({ main_session_id: null })
        expect((dst.query("SELECT brief FROM line_specs WHERE line_id = 'line-main-e1'").get() as { brief: string }).brief).toContain('https://old.example/sessions/s-main')

        // identity files rewritten; MEMORY.md not copied; source untouched
        const agents = readFileSync(join(dir, 'vault-dst/Matemind/员工/Matemind/AGENTS.md'), 'utf8')
        expect(findOldToolNames(agents)).toEqual([])
        expect(agents).toContain('line_open')
        expect(agents).toContain('spawn 一个分身')
        expect(() => statSync(join(dir, 'vault-dst/Matemind/员工/Matemind/MEMORY.md'))).toThrow()
        expect(readFileSync(join(dir, 'vault-src/Matemind/员工/Matemind/AGENTS.md'), 'utf8')).toContain('task_escalate')

        // reports keep ids and share tokens; assets cloned
        expect(dst.query("SELECT token FROM report_shares WHERE id = 'sh1'").get()).toEqual({ token: 'tok1' })
        expect(JSON.parse((dst.query("SELECT metadata FROM reports WHERE id = 'r2'").get() as { metadata: string }).metadata)).toEqual({ kind: 'dashboard', reportKind: 'delivery' })
        expect(JSON.parse((dst.query("SELECT metadata FROM reports WHERE id = 'r3'").get() as { metadata: string }).metadata)).toEqual({ legacyMetadata: '{"type":"x"}', reportKind: 'delivery' })
        const rep = dst.query("SELECT session_id, metadata FROM reports WHERE id = 'r1'").get() as { session_id: string | null; metadata: string }
        expect(rep.session_id).toBeNull()
        expect(JSON.parse(rep.metadata)).toEqual({ reportKind: 'delivery', v1: { sessionId: 's-main', employeeId: 'e1' } })
        expect(readFileSync(join(dir, 'data-dst/reports/r1/k-a.png'), 'utf8')).toBe('png')
        const links = JSON.parse(readFileSync(join(dir, 'data-dst/legacy-sessions.json'), 'utf8')) as { sessions: { id: string; url: string; employeeId: string }[] }
        expect(links.sessions.find((x) => x.id === 's-main')).toMatchObject({ id: 's-main', url: 'https://old.example/sessions/s-main', employeeId: 'e1' })

        const md = renderReport({ results: r2, snapshot: { path: snap.path, takenAt: NOW, source: livePath }, target: 'v2.db', grep: [], runs: { first: f1, second: f1 } })
        expect(md).toContain('零差异')
        expect(md).toContain('幂等：连跑两次，目标库内容指纹 一致')
        src.close()
        dst.close()
    })

    test('verify catches a tampered row', () => {
        const src = openSnapshot(join(dir, 'snap.db'))
        const dst = new Database(join(dir, 'v2.db'))
        dst.exec("UPDATE memory_entries SET text = 'x' WHERE legacy_ref = 'v1:m-said'")
        dst.exec("UPDATE schedules SET enabled = 1")
        const target = openTarget(join(dir, 'v2.db'), src)
        const { memoryDelegateStep } = require('./steps/memoryDelegate') as typeof import('./steps/memoryDelegate')
        const { schedulesStep } = require('./steps/work') as typeof import('./steps/work')
        expect(memoryDelegateStep.verify(src, target, opts).diffs.some((d: string) => d.includes('m-said'))).toBe(true)
        expect(schedulesStep.verify(src, target, opts).diffs).toContain('1 个定时没有暂停')
        dst.close()
        target.close()
        src.close()
    })
})

describe('injection with the real memory module', () => {
    test('migrated memories reach the state pack of a line (root coordinate @user:default)', async () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            const { memoryService } = require('./steps/memoryDelegate') as typeof import('./steps/memoryDelegate')
            const svc = memoryService(dst, fx.opts.now)
            // A line of employee e1 working in domain acme. Lines carry the root coordinate (memory module adds it when missing).
            const pack = await svc.statePack({ lineId: null, coordinates: { user: 'default', employee: 'e1', domain: 'acme' }, query: '部署' })
            expect(pack.injected).toBeGreaterThan(0)
            expect(pack.markdown).toContain('部署用 anchor 重启') // employee memory, pinned, resident
            expect(pack.markdown).toContain('标题不用感叹号') // user's words, domain acme
            expect(pack.markdown).not.toContain('旧说法') // archived: not migrated
            // Another employee does not see e1's memories.
            const other = await svc.statePack({ lineId: null, coordinates: { user: 'default', employee: 'e2' }, query: '部署' })
            expect(other.markdown).not.toContain('部署用 anchor 重启')
            dst.close(); src.close()
        } finally { fx.cleanup() }
    })
})

describe('crash and re-run', () => {
    test('a step that dies mid-run rolls back its own transaction; a re-run gives the same database as a clean run', () => {
        const fx = buildV1Fixture()
        try {
            const snap = createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path
            const src = openSnapshot(snap)
            const clean = openTarget(join(fx.dir, 'clean.db'), src)
            runMigration(src, clean, fx.opts)
            // Memory ids derive from the v1 ids (memory/legacy.ts), so two fresh databases are identical.
            const want = fingerprint(clean)
            clean.close()
            const dst = openTarget(join(fx.dir, 'crash.db'), src)
            const boom = STEPS.map((s) => s.name === 'schedules' ? { ...s, run: (a: Database, b: Database, o: MigrateOptions) => { s.run(a, b, o); throw new Error('killed') } } : s)
            expect(() => runMigration(src, dst, fx.opts, boom)).toThrow('killed')
            expect(dst.query('SELECT count(*) AS n FROM schedules').get()).toEqual({ n: 0 })
            expect(runMigration(src, dst, fx.opts).every((r) => r.ok)).toBe(true)
            expect(fingerprint(dst)).toBe(want)
            dst.close()
            src.close()
        } finally {
            fx.cleanup()
        }
    })
})

describe('attachments', () => {
    test('a new attachment in a report dir that already exists in the target is copied on re-run', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            // r1 gains a second attachment after the first run
            const live = new Database(fx.livePath)
            live.query("INSERT INTO report_assets (id, report_id, file_name, storage_key, mime_type, size, created_at) VALUES ('a2', 'r1', 'b.png', 'k-b.png', 'image/png', 3, 1)").run()
            live.close()
            writeFileSync(join(fx.opts.dataSrc!, 'reports/r1/k-b.png'), 'png2')
            const src2 = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap2.db')).path)
            const r = runMigration(src2, dst, fx.opts)
            expect(r.every((x) => x.ok)).toBe(true)
            expect(readFileSync(join(fx.opts.dataDst!, 'reports/r1/k-b.png'), 'utf8')).toBe('png2')
            dst.close(); src.close(); src2.close()
        } finally { fx.cleanup() }
    })
})

describe('revoked shares', () => {
    test('a re-run never brings back a link revoked on either side; both revoked keeps the later time', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            const revokedAt = () => (dst.query("SELECT revoked_at FROM report_shares WHERE id = 'sh1'").get() as { revoked_at: number | null }).revoked_at
            expect(revokedAt()).toBeNull()

            // revoked on v2 only: a re-run from the same v1 snapshot keeps it revoked, with zero diffs
            dst.query("UPDATE report_shares SET revoked_at = 2000 WHERE id = 'sh1'").run()
            const r1 = runMigration(src, dst, fx.opts)
            expect(r1.every((x) => x.ok)).toBe(true)
            expect(revokedAt()).toBe(2000)

            // later revoked on v1 too: the later time wins
            const live = new Database(fx.livePath)
            live.query("UPDATE report_shares SET revoked_at = 3000 WHERE id = 'sh1'").run()
            live.close()
            const src2 = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap2.db')).path)
            expect(runMigration(src2, dst, fx.opts).every((x) => x.ok)).toBe(true)
            expect(revokedAt()).toBe(3000)

            // v1 revoked earlier than v2: v2's later time stays
            dst.query("UPDATE report_shares SET revoked_at = 5000 WHERE id = 'sh1'").run()
            expect(runMigration(src2, dst, fx.opts).every((x) => x.ok)).toBe(true)
            expect(revokedAt()).toBe(5000)
            dst.close(); src.close(); src2.close()
        } finally { fx.cleanup() }
    })

    test('laterRevokedAt', () => {
        expect(laterRevokedAt(null, null)).toBeNull()
        expect(laterRevokedAt(1, null)).toBe(1)
        expect(laterRevokedAt(null, 2)).toBe(2)
        expect(laterRevokedAt(3, 2)).toBe(3)
    })
})

describe('deleted assets', () => {
    const files = (fx: ReturnType<typeof buildV1Fixture>, key: string) => join(fx.opts.dataDst!, 'reports/r1', key)
    const has = (dst: Database, id: string) => !!dst.query('SELECT 1 FROM report_assets WHERE id = ?').get(id)

    test('an asset deleted on v2 is not written back on a re-run, row or file', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            expect(has(dst, 'a1')).toBe(true)
            expect(existsSync(files(fx, 'k-a.png'))).toBe(true)
            // v2 takes the asset down (row + file + audit row); v1 still has it
            dst.query('DELETE FROM report_assets WHERE id = ?').run('a1')
            rmSync(files(fx, 'k-a.png'))
            dst.query("INSERT INTO report_asset_deletions (id, namespace, report_id, asset_id, file_name, mime_type, size, reason, actor, unreferenced_since, deleted_at) VALUES ('del-v2', 'default', 'r1', 'a1', 'a.png', 'image/png', 3, 'asset_delete', 'test', NULL, 5000)").run()
            const r = runMigration(src, dst, fx.opts)
            expect(r.every((x) => x.ok)).toBe(true)
            expect(has(dst, 'a1')).toBe(false)
            expect(existsSync(files(fx, 'k-a.png'))).toBe(false)
            dst.close(); src.close()
        } finally { fx.cleanup() }
    })

    test('an asset deleted on v1 after the first run is deleted on v2 too, with its audit row', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            expect(has(dst, 'a1')).toBe(true)
            // v1 deletes it (the v1 Store's asset_delete: row gone, file gone, audit row written)
            const live = new Database(fx.livePath)
            live.query('DELETE FROM report_assets WHERE id = ?').run('a1')
            live.query("INSERT INTO report_asset_deletions (id, namespace, report_id, asset_id, file_name, mime_type, size, reason, actor, unreferenced_since, deleted_at) VALUES ('del-v1', 'default', 'r1', 'a1', 'a.png', 'image/png', 3, 'asset_delete', 'test', NULL, 6000)").run()
            live.close()
            rmSync(join(fx.opts.dataSrc!, 'reports/r1/k-a.png'))
            const src2 = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap2.db')).path)
            const r = runMigration(src2, dst, fx.opts)
            expect(r.every((x) => x.ok)).toBe(true)
            expect(has(dst, 'a1')).toBe(false)
            expect(existsSync(files(fx, 'k-a.png'))).toBe(false)
            expect(dst.query("SELECT asset_id FROM report_asset_deletions WHERE id = 'del-v1'").get()).toEqual({ asset_id: 'a1' })
            // and a second re-run stays the same
            const f = fingerprint(dst)
            expect(runMigration(src2, dst, fx.opts).every((x) => x.ok)).toBe(true)
            expect(fingerprint(dst)).toBe(f)
            dst.close(); src.close(); src2.close()
        } finally { fx.cleanup() }
    })
})

describe('owners', () => {
    test('a child line without an owner inherits the owner of its root line; re-runs keep one supervisor', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            runMigration(src, dst, fx.opts)
            dst.query(`INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at)
                VALUES ('kid', 'default', 'clone', 'line-task-g3', 'line-task-g3', 1, 'line', 'opening', 1, 1)`).run()
            dst.query(`INSERT INTO line_specs (line_id, namespace, employee_id, lifetime) VALUES ('kid', 'default', NULL, 'once')`).run()
            const { ownersStep } = require('./steps/roles') as typeof import('./steps/roles')
            const { supervisorId } = require('../identity/roles') as typeof import('../identity/roles')
            ownersStep.run(src, dst, fx.opts)
            expect(dst.query("SELECT employee_id FROM line_specs WHERE line_id = 'kid'").get()).toEqual({ employee_id: supervisorId('default') })
            expect(ownersStep.verify(src, dst, fx.opts).diffs).toEqual([])
            runMigration(src, dst, fx.opts)
            expect(dst.query("SELECT count(*) AS n FROM employee_roles WHERE position = 'supervisor'").get()).toEqual({ n: 1 })
            expect(dst.query("SELECT count(*) AS n FROM employees WHERE name = '主管'").get()).toEqual({ n: 1 })
            dst.close(); src.close()
        } finally { fx.cleanup() }
    })
})

describe('history', () => {
    test('reports become deliveries on their line; items get only their own turns as a read-only history session', () => {
        const fx = buildV1Fixture()
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            const r = runMigration(src, dst, fx.opts).find((x) => x.step === 'history')!
            expect(r.diffs).toEqual([])
            const dl = (rid: string) => dst.query("SELECT line_id, kind, acceptance, to_line_id FROM deliveries WHERE source_ref = ?").get(`v1:reports:${rid}`)
            expect(dl('r1')).toEqual({ line_id: 'line-item-it1', kind: 'report', acceptance: 'n/a', to_line_id: 'line-main-e1' })
            expect(dl('r4')).toMatchObject({ line_id: 'line-task-g1' })
            expect(dl('r2')).toBeNull()
            // item: turns 1 and 3 only, text messages only (turn 2 and the tool call are left out)
            const conv = (line: string) => (dst.query(`SELECT m.content FROM line_bindings b JOIN messages m ON m.session_id = b.session_id WHERE b.line_id = ? ORDER BY m.seq`).all(line) as { content: string }[])
                .map((m) => JSON.stringify(JSON.parse(m.content)).match(/"text":"([^"]+)"/)?.[1])
            expect(conv('line-item-it1')).toEqual(['修一下投递', '好，开始修', '投递修好了吗', '修好了，见报告'])
            // task: its worker session, not the employee main session
            expect(conv('line-task-g1')).toEqual(['重构做到第二步'])
            // read-only: no live binding, inactive session, the scheduler's next binding version is 1
            expect(dst.query("SELECT count(*) AS n FROM line_bindings WHERE session_id LIKE 'v1-history-%' AND unbound_at IS NULL").get()).toEqual({ n: 0 })
            expect(dst.query("SELECT version FROM line_bindings WHERE line_id = 'line-item-it1'").all()).toEqual([{ version: 0 }])
            expect(dst.query("SELECT active FROM sessions WHERE id = 'v1-history-line-item-it1'").get()).toEqual({ active: 0 })
            expect(r.explained.join('\n')).toContain('事项轮次缺 1 轮')
            // the report list shows the line of a migrated report
            const { IdentityQueries } = require('../identity/queries') as typeof import('../identity/queries')
            const q = new IdentityQueries(dst, 'default', { read: () => null }, () => 0)
            const items = q.reportList({ limit: 50 }).items
            expect(items.find((x) => x.id === 'r1')).toMatchObject({ lineId: 'line-item-it1', employeeId: 'e1' })
            expect(items.find((x) => x.id === 'r2')!.lineId).toBeNull()
            // ?lineId= covers the line and its subtree
            expect(q.reportList({ limit: 50, lineId: 'line-item-it1' }).items.map((x) => x.id)).toEqual(['r1'])
            expect(q.reportList({ limit: 50, lineId: 'line-main-e1' }).items.map((x) => x.id).sort()).toEqual(['r1', 'r4'])
            expect(q.reportList({ limit: 50, lineId: 'line-task-g3' }).items).toEqual([])
            // idempotent
            const f = fingerprint(dst)
            runMigration(src, dst, fx.opts)
            expect(fingerprint(dst)).toBe(f)
            dst.close(); src.close()
        } finally { fx.cleanup() }
    })
})

describe('keep-accounts', () => {
    test('an existing account pool in the target is left alone', () => {
        const fx = buildV1Fixture()
        try {
            mkdirSync(fx.opts.dataDst!, { recursive: true })
            writeFileSync(join(fx.opts.dataDst!, 'claude-accounts.json'), '{"mine":true}')
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            const dst = openTarget(join(fx.dir, 'v2.db'), src)
            const r = runMigration(src, dst, { ...fx.opts, keepAccounts: true })
            expect(r.every((x) => x.ok)).toBe(true)
            expect(readFileSync(join(fx.opts.dataDst!, 'claude-accounts.json'), 'utf8')).toBe('{"mine":true}')
            dst.close(); src.close()
        } finally { fx.cleanup() }
    })
})

describe('mapping helpers', () => {
    test('tool name rewrite keeps the bare word spawn and identifier tails', () => {
        const r = rewriteToolNames('用 mcp__matemind__spawn 或 spawn；memory_added 不动；log 的 issue_close；inbox_done；change_title')
        expect(r.text).toBe('用 mcp__matemind__line_open 或 spawn；memory_added 不动；log 的 issue_close；（员工收件箱已退役）；（标题来自线的 title）')
        expect(findOldToolNames(r.text)).toEqual([])
    })
    test('spec to cron', () => {
        expect(specToCron('{"kind":"cron","expr":"5 9 * * *"}')).toBe('5 9 * * *')
        expect(specToCron('{"kind":"daily","time":"06:00"}')).toBe('0 6 * * *')
        expect(specToCron('{"kind":"once","at":0}')).toBe('@once 1970-01-01T00:00:00.000Z')
        expect(specToCron('{"kind":"manual"}')).toBe('@manual')
    })
    test('domain canonical form', () => {
        expect(canonicalDomain('Web-App-wt-x')).toBe('web-app')
    })
    test('grep finds removed names in v2 code but not in migrate/', () => {
        const root = join(import.meta.dir, '../../../..')
        const hits = grepRemovedNames(root)
        expect(hits.every((h) => !h.file.startsWith('hub/src/v2/migrate/'))).toBe(true)
    })
})
