import { describe, expect, test } from 'bun:test'
import { Asks } from './asks'
import { askWaitMs, FRESH } from './fresh'
import { DECIDE, deskApp } from './testkit'
import { deskPorts } from './wiring'

const MIN = 60_000
async function app(waitMs: number = FRESH.waitMs) {
    const t = await deskApp({ gate: 'off', waitMs }), tick = () => t.app.tick(t.clock.now())
    const main = (await t.employee('emp1')).mainId, a = await t.item(main, '封面')
    const pass = async (minutes: number) => { t.clock.advance(minutes * MIN); await tick() }
    const ids = async () => (await t.asks()).map((x) => x.question)
    const edit = async (id: string, markdown: string) => { t.clock.advance(1); t.db.query('UPDATE reports SET markdown = ?, updated_at = ? WHERE id = ?').run(markdown, t.clock.now(), id); await tick() }
    const report = async (id: string, markdown: string, sessionId = a.sessionId) => { t.report(id, `报告 ${id}`, markdown, { sessionId }); await tick() }
    const says = (text: string, to = a.lineId) => t.s.post({ kind: 'user' }, { requestId: t.rid(), to: [to], kind: 'message', text, workLineId: to } as never)
    const told = () => (t.db.query("SELECT count(*) AS n FROM line_events WHERE type = 'ask_marked' AND dedupe_key IS NULL").get() as { n: number }).n
    await tick()
    // The words the item began with are long ago.
    await pass(60)
    return { ...t, a, main, tick, pass, ids, edit, report, says, told }
}
const Q = DECIDE('封面用哪一张？', '红色那张', '蓝色那张')

describe('a new question of a report comes to the user a little later', () => {
    test('after 15 minutes, and the pages are told; it is in no number before', async () => {
        const t = await app()
        await t.report('R1', Q)
        expect(await t.ids()).toEqual([])
        expect(t.kernel.openAsks!.lines()).toEqual([])
        // Who closes what is left over must still see it (monitor).
        expect(t.kernel.openAsks!.lines('soon')).toEqual([t.a.lineId])
        expect((await t.http('GET', '/overview')).body.employees.every((e: any) => e.asks === 0)).toBe(true)
        await t.pass(14)
        expect(await t.ids()).toEqual([])
        const told = t.told()
        await t.pass(1)
        expect(await t.ids()).toEqual(['封面用哪一张？'])
        expect(t.told()).toBe(told + 1)
        expect(t.kernel.openAsks!.lines()).toEqual([t.a.lineId])
        await t.pass(1)
        expect(t.told()).toBe(told + 1)
    })
    test('taken out or answered in the report before that: the user never has it on the list', async () => {
        const t = await app()
        await t.report('R1', Q)
        await t.pass(5)
        await t.edit('R1', '定好了，不用问。')
        await t.pass(60)
        expect(await t.ids()).toEqual([])
        await t.report('R2', Q)
        const [there] = (await t.http('GET', `/items/-/asks?reports=R2`)).body.items
        expect(there).toMatchObject({ question: '封面用哪一张？', answer: null })
        expect((await t.http('POST', `/asks/${encodeURIComponent(there.id)}/answer`, { optionId: there.options[0].id, requestId: t.rid() })).body.ok).toBe(true)
        expect((await t.http('GET', `/items/-/asks?reports=R2`)).body.items[0].answer).toBe('红色那张')
        await t.pass(60)
        expect(await t.ids()).toEqual([])
    })
    test('other words wait anew, but 45 minutes after it was first asked it comes', async () => {
        const t = await app()
        await t.report('R1', Q)
        for (const n of [1, 2, 3]) { await t.pass(12); await t.edit('R1', DECIDE(`封面用哪一张？第 ${n} 次改`, '红色那张', '蓝色那张')); expect(await t.ids()).toEqual([]) }
        await t.pass(8)
        expect(await t.ids()).toEqual([])
        await t.pass(1)
        expect(await t.ids()).toEqual(['封面用哪一张？第 3 次改'])
        // From now on it is with the user, whatever is changed in it.
        await t.edit('R1', DECIDE('封面用哪一张？', '红色那张', '绿色那张'))
        expect(await t.ids()).toEqual(['封面用哪一张？'])
    })
    test('taken out and put back in two steps is no new start; the next question after an answer is one', async () => {
        const t = await app()
        await t.report('R1', Q)
        await t.pass(10)
        await t.edit('R1', '在改')
        await t.edit('R1', DECIDE('封面用哪一张好？', '红色那张', '蓝色那张'))
        await t.pass(14)
        expect(await t.ids()).toEqual([])
        await t.pass(1)
        const [ask] = await t.asks()
        await t.http('POST', `/asks/${encodeURIComponent(ask!.id)}/answer`, { optionId: ask!.options[0]!.id, requestId: t.rid() })
        await t.edit('R1', DECIDE('红色那张配什么标题？', '长的', '短的'))
        await t.pass(14)
        expect(await t.ids()).toEqual([])
        await t.pass(1)
        expect(await t.ids()).toEqual(['红色那张配什么标题？'])
    })
    test('a change of something else in the report starts nothing', async () => {
        const t = await app()
        await t.report('R1', Q)
        await t.pass(10)
        await t.edit('R1', `补了一段。\n\n${Q}`)
        await t.pass(5)
        expect(await t.ids()).toHaveLength(1)
        await t.edit('R1', `又补了一段。\n\n${Q}`)
        expect(await t.ids()).toHaveLength(1)
    })
    test('the user wrote in that item a short while ago, or writes now: no wait', async () => {
        const t = await app()
        await t.says('封面做得怎么样了')
        await t.pass(14)
        await t.report('R1', Q)
        expect(await t.ids()).toHaveLength(1)
        await t.pass(5)
        expect(await t.ids()).toHaveLength(1)
        const other = await t.item(t.main, '另一件')
        await t.pass(20)
        await t.report('R2', DECIDE('先做哪个？', '甲', '乙'), other.sessionId)
        await t.says('这件继续')
        expect(await t.ids()).toHaveLength(1)
        await t.says('先做哪个都行', other.lineId)
        expect(await t.ids()).toHaveLength(2)
    })
    test('ask_user comes at once', async () => {
        const t = await app()
        t.app.kernel.inbox.put({ kind: 'decision', title: '题', lineId: t.a.lineId, employeeId: 'emp1', dedupeKey: 'one', payload: { question: '现在开始吗？', options: [{ id: 'a', label: '开始' }], source: 'ask_user' } } as never)
        expect(await t.ids()).toEqual(['现在开始吗？'])
    })
    test('one that takes the place of a question on the list stands there at once', async () => {
        const t = await app()
        const long = DECIDE('封面用哪一张？', '红色背景的那一张', '蓝色背景的那一张')
        await t.report('R1', long)
        await t.pass(20)
        await t.report('R2', long)
        expect((await t.asks()).map((a) => a.reportId)).toEqual(['R2'])
    })
    test('what was there before this began stays on the list, also when its report changes; a restart forgets nothing', async () => {
        const t = await deskApp({ gate: 'off', waitMs: FRESH.waitMs }), a = await t.item((await t.employee('emp1')).mainId, '封面')
        t.clock.advance(60 * MIN)
        t.report('R1', '旧', Q, { sessionId: a.sessionId })
        expect(await t.asks()).toHaveLength(1)
        await t.app.tick(t.clock.now())
        expect(await t.asks()).toHaveLength(1)
        t.clock.advance(MIN)
        const both = `${Q}\n\n${DECIDE('标题用哪一个？', '长的', '短的')}`
        t.db.query('UPDATE reports SET markdown = ?, updated_at = ? WHERE id = ?').run(both, t.clock.now(), 'R1')
        expect((await t.asks()).map((x) => x.question)).toEqual(['封面用哪一张？'])
        await t.app.tick(t.clock.now())
        const again = () => { const asks = new Asks(t.kernel, deskPorts(() => t.memory)(t.kernel), FRESH.waitMs); return { asks, shown: () => asks.shown().map((x) => x.question) } }
        const b = again()
        expect(b.shown()).toEqual(['封面用哪一张？'])
        b.asks.fresh.tick(t.clock.now())
        expect(b.shown()).toEqual(['封面用哪一张？'])
        t.clock.advance(15 * MIN)
        expect(again().shown()).toEqual(['封面用哪一张？', '标题用哪一个？'])
    })
    test('off: as it was, and what is there stays when it is on again', async () => {
        const t = await app(0)
        await t.report('R1', Q)
        expect(await t.ids()).toHaveLength(1)
        const on = new Asks(t.kernel, deskPorts(() => t.memory)(t.kernel), FRESH.waitMs)
        expect(on.shown()).toHaveLength(1)
        expect([askWaitMs({}), askWaitMs({ MATEMIND_ASK_WAIT_MIN: '0' }), askWaitMs({ MATEMIND_ASK_WAIT_MIN: '5' }), askWaitMs({ MATEMIND_ASK_WAIT_MIN: 'x' })]).toEqual([15 * MIN, 0, 5 * MIN, 15 * MIN])
    })
})
