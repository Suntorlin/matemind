import { describe, expect, test } from 'bun:test'
import { HandoverSchema, type Handover } from '@matemind/protocol/v2'
import { firstSentence, handoverWindow, lead } from './handover'
import { deskApp } from './testkit'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

async function night() {
    const t = await deskApp({ at: at(21, 19), gate: 'on', judge: (q) => (q.id === 'gate:found' && q.candidate.includes('哪个文件') ? 0.95 : 0.02) })
    const { mainId, session } = await t.employee('emp1')
    const get = async () => (await t.http('GET', '/handover')).body.handover as Handover | null
    const deliver = (actor: unknown, text: string, extra: object = {}) => t.app.mcp.call('line_deliver', actor as never, { text, request_id: t.rid(), ...extra })
    return { ...t, mainId, main: session, get, deliver, goto: (day: number, hour: number, minute = 0) => t.clock.set(at(day, hour, minute)) }
}

describe('handover', () => {
    test('the window: 20:00 yesterday until now, and not past 10:00', () => {
        expect(handoverWindow(at(22, 8))).toEqual({ day: '2026-12-22', since: at(21, 20), until: at(22, 8) })
        expect(handoverWindow(at(22, 18)).until).toBe(at(22, 10))
    })

    test('nothing happened: null', async () => {
        const t = await night()
        t.goto(22, 8)
        expect(await t.get()).toBeNull()
    })

    test('done, stuck, waiting for the user and still running', async () => {
        const t = await night()
        const [a, b, c, d] = [await t.item(t.mainId, '改首页'), await t.item(t.mainId, '查慢查询'), await t.item(t.mainId, '写周报'), await t.item(t.mainId, '跑回归')]
        t.goto(21, 23)
        t.report('R1', '首页改版', '正文')
        await t.deliver(a.actor, '**改好了**。截图在报告里。', { report_id: 'R1' })
        await t.deliver(b.actor, '日志不全，查不下去。', { status: 'failed' })
        await t.app.mcp.call('ask_user', c.actor, { question: '周报写给谁看？', options: [{ id: 'a', label: '团队' }, { id: 'b', label: '自己' }], request_id: t.rid() })
        t.db.query('UPDATE work_lines SET updated_at = ? WHERE id IN (?, ?)').run(t.clock.now(), c.lineId, d.lineId)
        t.goto(22, 8)
        const h = (await t.get())!
        expect(HandoverSchema.safeParse(h).success).toBe(true)
        expect(h).toMatchObject({ id: '2026-12-22', at: at(22, 8), done: 1, unfinished: 3, costUsd: null })
        expect(h.lead).toBe('做完的有《改首页》。没做完的，1 件卡住，1 件等你定，1 件还在做。')
        expect(h.items.map((i) => [i.title, i.state, i.note, i.reportId])).toEqual([
            ['改首页', 'done', '改好了。', 'R1'],
            ['查慢查询', 'stuck', '日志不全，查不下去。', null],
            ['写周报', 'wait', '等你定：周报写给谁看？', null],
            ['跑回归', 'wait', '还在做。', null],
        ])
    })

    test('work that went on and was then put down is not counted: no negative numbers', async () => {
        const t = await night()
        const a = await t.item(t.mainId, '改首页')
        t.goto(21, 22)
        await t.deliver(a.actor, '好了。')
        await t.s.update({ kind: 'user' }, { requestId: 'rw', lineId: a.lineId, action: 'rework', text: '标题太长。' })
        await t.s.update({ kind: 'user' }, { requestId: 'p', lineId: a.lineId, action: 'pause', reason: 'user' })
        t.goto(22, 7)
        const h = (await t.get())!
        expect(h).toMatchObject({ done: 0, unfinished: 0, items: [] })
        expect(h.lead).toBe('退回重做 1 次。')
    })

    test('held questions and reworks', async () => {
        const t = await night()
        const a = await t.item(t.mainId, '改首页')
        t.goto(21, 22)
        await t.app.mcp.call('ask_user', a.actor, { question: '首页是哪个文件？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: t.rid() })
        await t.deliver(a.actor, '好了。')
        await t.s.update({ kind: 'user' }, { requestId: 'rw', lineId: a.lineId, action: 'rework', text: '标题太长，改短。' })
        t.goto(22, 7)
        const h = (await t.get())!
        expect(h.held.map((x) => x.question)).toEqual(['首页是哪个文件？'])
        expect(h.redone).toEqual([{ employeeId: 'emp1', text: '《改首页》退回重做：标题太长，改短。' }])
        expect(h.done).toBe(0)
        expect(h.lead).toBe('没做完的，1 件还在做。1 个问题没来问你，员工自己处理了，退回重做 1 次。')
    })

    test('a report of a main line counts; a plain message of it does not', async () => {
        const t = await night()
        const main = t.s.actorForSession(t.main.id)
        t.goto(21, 21)
        await t.deliver(main, '收到，我去看看。')
        t.report('R2', '巡检结果', '正文', { sessionId: t.main.id })
        t.goto(22, 8)
        expect((await t.get())!.items).toEqual([{ lineId: t.mainId, reportId: 'R2', title: '巡检结果', note: '写了报告。', employeeId: 'emp1', state: 'done' }])
    })

    test('left out: before 20:00, after 10:00, migrated rows, items put down on purpose', async () => {
        const t = await night()
        const early = await t.item(t.mainId, '傍晚的')
        await t.deliver(early.actor, '好了。')
        t.goto(21, 23)
        const parked = await t.item(t.mainId, '先放着')
        await t.s.update({ kind: 'user' }, { requestId: 'p', lineId: parked.lineId, action: 'pause', reason: 'draft' })
        t.db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, source_ref, acceptance, created_at) VALUES ('m1', 'default', ?, 'report', '旧的', 'v1:reports:x', 'n/a', ?)").run(t.mainId, t.clock.now())
        t.goto(22, 11)
        const late = await t.item(t.mainId, '上午的')
        await t.deliver(late.actor, '好了。')
        expect(await t.get()).toBeNull()
    })

    test('lead and first sentence', () => {
        expect(lead({ done: ['a', 'b', 'c'], stuck: 0, asking: 0, running: 0, held: 0, redone: 0 })).toBe('做完的有《a》、《b》等。')
        expect(lead({ done: ['a'], stuck: 1, asking: 0, running: 2, held: 0, redone: 0 })).toBe('做完的有《a》。没做完的，1 件卡住，2 件还在做。')
        expect(lead({ done: [], stuck: 0, asking: 1, running: 0, held: 0, redone: 0 })).toBe('没做完的，1 件等你定。')
        expect(lead({ done: [], stuck: 0, asking: 0, running: 0, held: 2, redone: 0 })).toBe('2 个问题没来问你，员工自己处理了。')
        expect(firstSentence('## 结论\n- 后面')).toBe('结论')
        expect(firstSentence('')).toBe('')
        expect(firstSentence('长'.repeat(200))).toHaveLength(80)
    })
})
