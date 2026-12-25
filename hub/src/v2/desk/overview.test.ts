import { describe, expect, test } from 'bun:test'
import { OverviewSchema, type Overview } from '@matemind/protocol/v2'
import { DECIDE, deskApp } from './testkit'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

async function team() {
    const t = await deskApp({ at: at(16, 9), gate: 'off' })
    const a = await t.employee('A'), b = await t.employee('B')
    const get = async () => { const r = await t.http('GET', '/overview'); expect(OverviewSchema.safeParse(r.body).success).toBe(true); return r.body as Overview }
    const deliver = (actor: unknown, extra: object = {}) => t.app.mcp.call('line_deliver', actor as never, { text: '好了。', request_id: t.rid(), ...extra })
    const ask = (actor: unknown, question: string) => t.app.mcp.call('ask_user', actor as never, { question, options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: t.rid() })
    const of = (o: Overview, id: string | null) => o.employees.find((e) => e.employeeId === id)
    return { ...t, a, b, get, deliver, ask, of, goto: (day: number, hour: number) => t.clock.set(at(day, hour)) }
}

describe('overview', () => {
    test('nobody did anything yet: 7 empty days, today last; a main line is no item', async () => {
        const t = await team()
        const o = await t.get()
        expect(o.days.map((d) => d.start)).toEqual([10, 11, 12, 13, 14, 15, 16].map((d) => at(d, 0)))
        expect(o).toMatchObject({ movedAt: null, oldest: null, employees: [] })
    })

    test('items by day and by state; a hold on the main line holds what is under it', async () => {
        const t = await team()
        await t.item(t.a.mainId, '一')
        t.goto(18, 10)
        const two = await t.item(t.a.mainId, '二')
        await t.item(t.b.mainId, '三')
        await t.deliver(two.actor)
        let o = await t.get()
        expect(o.days.map((d) => [d.added, d.delivered])).toEqual([[0, 0], [0, 0], [0, 0], [0, 0], [1, 0], [0, 0], [2, 1]])
        expect(t.of(o, 'A')).toMatchObject({ running: 1, held: 0, delivered: 1, lastAt: at(18, 10) })
        expect(t.of(o, 'B')).toMatchObject({ running: 1, delivered: 0 })
        t.freeze()
        o = await t.get()
        expect(t.of(o, 'A')).toMatchObject({ running: 0, held: 1 })
        expect(t.of(o, 'B')).toMatchObject({ running: 0, held: 1 })
        t.goto(25, 10) // everything is out of the 7 days, and still not finished
        o = await t.get()
        expect(o.days.every((d) => d.added === 0 && d.delivered === 0)).toBe(true)
        expect(t.of(o, 'A')).toMatchObject({ held: 1, delivered: 0, lastAt: at(18, 10) })
    })

    test('先记下 is not 暂停: written down only, or moved here; handed over it is', async () => {
        const t = await team()
        const mine = await t.item(t.a.mainId, '记一件'), given = await t.item(t.a.mainId, '交给 B 的'), stopped = await t.item(t.a.mainId, '停下的')
        const hold = (lineId: string, reason: string) => t.db.query("INSERT INTO line_pause_holds (id, line_id, reason, by_actor, force, started_at) VALUES (?, ?, ?, 'user', 0, 0)").run(`h-${lineId}`, lineId, reason)
        hold(mine.lineId, 'draft'); hold(given.lineId, 'draft'); hold(stopped.lineId, 'user')
        // Handing over changes the owner and leaves the line above it.
        t.db.query("UPDATE line_specs SET employee_id = 'B' WHERE line_id = ?").run(given.lineId)
        const o = await t.get()
        expect(t.of(o, 'A')).toMatchObject({ running: 0, held: 1, noted: 1 })
        expect(t.of(o, 'B')).toMatchObject({ running: 0, held: 1, noted: 0 })
    })

    test('things to decide: a report with two questions is one; the oldest one is named; a blocked item is not running', async () => {
        const t = await team()
        const x = await t.item(t.a.mainId, '一'), y = await t.item(t.b.mainId, '二')
        await t.ask(y.actor, '先做哪个？')
        t.goto(17, 9)
        t.report('R', '方案', `${DECIDE('选哪版？', 'A', 'B')}\n\n${DECIDE('发不发？', '发', '不发')}`)
        await t.deliver(x.actor, { report_id: 'R' })
        const o = await t.get()
        expect((await t.asks()).length).toBe(3)
        expect(t.of(o, 'A')!.asks).toBe(1)
        expect(t.of(o, 'B')).toMatchObject({ asks: 1, running: 1 })
        expect(o.oldest).toMatchObject({ question: '先做哪个？', employeeId: 'B', createdAt: at(16, 9) })
        t.db.query("UPDATE work_lines SET status = 'blocked' WHERE id = ?").run(y.lineId)
        expect(t.of(await t.get(), 'B')).toMatchObject({ asks: 1, running: 0, held: 0 })
    })

    test('stuck: open faults about work, one a line, not the leftover issues', async () => {
        const t = await team()
        const x = await t.item(t.a.mainId, '一')
        const fault = (key: string, lineId: string | null, target: string) => t.kernel.inbox.put({ kind: 'fault', title: key, lineId, employeeId: 'A', dedupeKey: key, payload: { ruleKey: 'r', target, detail: '' } } as never)
        fault('f1', x.lineId, `line:${x.lineId}`); fault('f2', x.lineId, `line:${x.lineId}`); fault('f3', null, 'issue:1')
        expect(t.of(await t.get(), 'A')!.stuck).toBe(1)
    })

    test('rows of the old system count by their own time, and movedAt says up to when', async () => {
        const t = await team()
        t.goto(18, 12)
        t.db.query("INSERT INTO deliveries (id, namespace, command_id, line_id, kind, status, text, source_ref, created_at) VALUES ('d1','default',NULL,?,'report','ok','x','v1:1',?), ('d2','default',NULL,?,'report','ok','x','v1:2',?)").run(t.a.mainId, at(17, 23), t.a.mainId, at(3, 8))
        const o = await t.get()
        expect(o.movedAt).toBe(at(17, 23))
        expect(o.days.map((d) => d.delivered)).toEqual([0, 0, 0, 0, 0, 1, 0])
        expect(t.of(o, 'A')).toMatchObject({ delivered: 1, lastAt: at(17, 23) })
    })

    test('active memories of an employee', async () => {
        const t = await team()
        const put = (text: string, status: string) => t.memory.store.insert({ text, coordinates: { user: 'default', employee: 'B' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status, tier: 'on_demand' } as never, 'line:L')
        put('一', 'active'); put('二', 'active'); put('三', 'candidate')
        expect(t.of(await t.get(), 'B')!.memories).toBe(2)
    })
})
