import { describe, expect, test } from 'bun:test'
import { bootMonitor, count, line, MIN, T0 } from './fixtures.test-util'

const HOUR = 60 * MIN, DAY = 24 * HOUR
type App = Awaited<ReturnType<typeof bootMonitor>>
const fault = (t: App, ruleKey: string, target: string, lineId: string | null = null, key = `${ruleKey}:${target}`) =>
    t.app.kernel.inbox.put({ kind: 'fault', title: key, lineId: lineId as never, employeeId: null, dedupeKey: key, payload: { ruleKey, target, detail: 'd' } })
const status = (t: App, id: string) => (t.db.query('SELECT status FROM inbox_items WHERE id = ?').get(id) as { status: string }).status
const refused = (t: App, accountId: string, resetsAt: number | null, state = 'quota') => t.app.kernel.events.append({ type: 'account_state', lineId: null, data: { accountId, state, resetsAt } as never, actor: 'system:v1' })
const quotaCard = (t: App) => t.db.query("SELECT status FROM inbox_items WHERE json_extract(payload, '$.ruleKey') = 'guard.quota_refused' ORDER BY rowid").all() as { status: string }[]

describe('nothing in the inbox that nobody uses', () => {
    test('no daily check card in the morning; the numbers are still there when asked', async () => {
        const t = await bootMonitor()
        for (let h = 0; h < 48; h++) await t.app.tick(t.clock.advance(HOUR))
        expect(count(t.db, "SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'digest'")).toBe(0)
        const api = (await t.app.router['handlers'].get('healthDaily')!({ query: { days: 2 } } as never)) as { items: unknown[] }
        expect(api.items).toHaveLength(2)
    })

    test('an issue of 3 days has no card, stays open for its employee, and expires after 7 days; also where the old rule row is still there', async () => {
        const t = await bootMonitor()
        t.db.query(`INSERT OR IGNORE INTO monitor_rules (key, kind, trigger, on_events, every_ms, predicate, params, action, heal, outlet, cooldown_ms, enabled, description, created_at, updated_at)
            VALUES ('patrol.issue_escalate', 'patrol', 'clock', NULL, 300000, 'issue_age', '{"ageMs":259200000}', 'alert', NULL, 'inbox', 604800000, 1, '', 0, 0)`).run()
        t.db.query("INSERT INTO issues (id, namespace, employee_id, text, status, created_at, updated_at) VALUES ('is1', 'default', 'e1', '打印机缺纸', 'open', ?, ?)").run(T0, T0)
        const issue = () => (t.db.query("SELECT status FROM issues WHERE id = 'is1'").get() as { status: string }).status
        await t.app.tick(t.clock.advance(3 * DAY + MIN))
        expect(count(t.db, 'SELECT COUNT(*) AS n FROM inbox_items')).toBe(0)
        expect(issue()).toBe('open')
        await t.app.tick(t.clock.advance(4 * DAY))
        expect(issue()).toBe('expired')
        expect(count(t.db, 'SELECT COUNT(*) AS n FROM inbox_items')).toBe(0)
        expect(count(t.db, "SELECT COUNT(*) AS n FROM monitor_rules WHERE key = 'patrol.issue_escalate'")).toBe(1) // for a hub from before
    })

    test('the cards from before close at the first tick, are marked, and can all be opened again', async () => {
        const t = await bootMonitor(), { inbox } = t.app.kernel
        const morning = inbox.put({ kind: 'digest', title: 'm', lineId: null, employeeId: null, dedupeKey: 'memory:morning:2026-12-21', payload: { digest: 'morning', reportId: null, stats: {} } })
        const health = inbox.put({ kind: 'digest', title: 'h', lineId: null, employeeId: null, dedupeKey: 'health:2026-12-21', payload: { digest: 'health', reportId: null, stats: {} } })
        const issue = fault(t, 'patrol.issue_escalate', 'issue:is1')
        await t.app.tick(t.clock.advance(MIN))
        expect([morning, health, issue].map((id) => status(t, id))).toEqual(['done', 'done', 'done'])
        expect(count(t.db, "SELECT COUNT(*) AS n FROM inbox_items WHERE json_extract(payload, '$.clearedBy') = 'passed'")).toBe(3)
        expect(count(t.db, "SELECT COUNT(*) AS n FROM line_events WHERE type = 'inbox_changed'")).toBe(3)
    })

    test('what waits for the user stays: a question, a hand-in, a dangerous command, a sign-in, a backup, a machine', async () => {
        const t = await bootMonitor(), { inbox } = t.app.kernel
        line(t.db, 'L')
        const ids = [
            inbox.put({ kind: 'decision', title: 'q', lineId: null, employeeId: null, dedupeKey: 'q', payload: { question: 'q', options: [], source: 'line:L' } }),
            inbox.put({ kind: 'delivery', title: 'd', lineId: 'L' as never, employeeId: null, dedupeKey: 'd', payload: { deliveryId: 'd1', reportId: null, excerpt: 'x' } }),
            fault(t, 'guard.danger_command', 'event:1', 'L'), fault(t, 'guard.auth_failed', 'account:a'), fault(t, 'backup', 'backup'), fault(t, 'cleanup', 'cleanup'),
        ]
        for (let i = 0; i < 3; i++) await t.app.tick(t.clock.advance(DAY))
        expect(ids.map((id) => status(t, id))).toEqual(ids.map(() => 'open'))
    })
})

describe('a used up account', () => {
    test('its card closes at the time the account named, not before', async () => {
        const t = await bootMonitor()
        refused(t, 'a1', T0 + 10 * HOUR)
        await t.app.tick(t.clock.advance(MIN))
        await t.app.tick(t.clock.advance(9 * HOUR))
        expect(quotaCard(t)).toEqual([{ status: 'open' }])
        await t.app.tick(t.clock.advance(HOUR))
        expect(quotaCard(t)).toEqual([{ status: 'done' }])
    })

    test('no time named: 6 quiet hours after the newest refusal; used up once more, it has a card once more', async () => {
        const t = await bootMonitor()
        refused(t, 'a1', null)
        await t.app.tick(t.clock.advance(MIN))
        t.clock.advance(4 * HOUR); refused(t, 'a1', null)
        await t.app.tick(t.clock.advance(MIN))
        await t.app.tick(t.clock.advance(4 * HOUR))
        expect(quotaCard(t)).toEqual([{ status: 'open' }])
        refused(t, 'other', null) // another account says nothing about this one
        await t.app.tick(t.clock.advance(2 * HOUR))
        expect(quotaCard(t)).toEqual([{ status: 'done' }, { status: 'open' }])
        refused(t, 'a1', null)
        await t.app.tick(t.clock.advance(MIN))
        expect(quotaCard(t).filter((c) => c.status === 'open')).toHaveLength(2)
    })
})

describe('a thing that could not start', () => {
    const setup = async (own: Parameters<typeof line>[2], parent: Parameters<typeof line>[2]) => {
        const t = await bootMonitor()
        line(t.db, 'P', parent); line(t.db, 'C', { parent: 'P', ...own })
        const id = fault(t, 'spawn_failed', 'C', 'C')
        return { t, id }
    }
    test('over, and the line that opened it too: closes', async () => {
        const { t, id } = await setup({ status: 'failed' }, { status: 'closed' })
        await t.app.tick(t.clock.advance(MIN))
        expect(status(t, id)).toBe('done')
    })
    test('the line that opened it is still at work, or the user opened it: stays', async () => {
        const a = await setup({ status: 'failed' }, { kind: 'main', status: 'running' })
        await a.t.app.tick(a.t.clock.advance(DAY))
        expect(status(a.t, a.id)).toBe('open')
        const b = await setup({ status: 'failed' }, { status: 'closed' })
        b.t.db.query("UPDATE work_lines SET upstream = 'user' WHERE id = 'C'").run()
        await b.t.app.tick(b.t.clock.advance(DAY))
        expect(status(b.t, b.id)).toBe('open')
    })
    test('held after failed starts: stays until it has a session', async () => {
        const { t, id } = await setup({ status: 'blocked' }, { kind: 'main', status: 'running' })
        await t.app.tick(t.clock.advance(DAY))
        expect(status(t, id)).toBe('open')
        t.db.query("UPDATE work_lines SET current_session_id = 's9' WHERE id = 'C'").run()
        await t.app.tick(t.clock.advance(5 * MIN))
        expect(status(t, id)).toBe('done')
    })
})
