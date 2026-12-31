/** What employees send out by themselves has no row on the list: it counts in the item it was sent out for. */
import { describe, expect, test } from 'bun:test'
import type { Overview } from '@matemind/protocol/v2'
import { HOUR, MAIN, app } from './talks.testkit'

type App = Awaited<ReturnType<typeof app>>
const as = (t: App, id = MAIN) => t.s.actorForSession(t.s.line(id)!.current_session_id!)!
/** The employee of this line sends out a clone in the round that runs there. */
const send = async (t: App, title: string, from = MAIN) => { t.clock.advance(1000); const r = await t.s.open(as(t, from), { kind: 'clone', requestId: t.rid(), title, message: { text: title } } as never); await t.s.drain(); return r.lineId as string }
const deliver = async (t: App, from: string, text: string) => { t.clock.advance(1000); await t.s.deliver(as(t, from), { requestId: t.rid(), text }); await t.settle() }
/** A colleague writes to V, and V works on that. */
const colleague = async (t: App) => { await t.say('在吗', 'W'); await t.s.post(as(t, 'line-main-W'), { requestId: t.rid(), to: [MAIN], kind: 'message', text: '帮我看一下', workLineId: 'line-main-W' }); await t.settle() }
const team = async (t: App) => { const o = await t.http('GET', '/overview') as Overview, sum = (k: 'running' | 'stuck' | 'given' | 'held') => o.employees.reduce((n, e) => n + (e[k] ?? 0), 0); return { running: sum('running'), stuck: sum('stuck'), given: sum('given'), held: sum('held') } }

describe('what an employee sends out', () => {
    test('for words in its dialogue: the dialogue is 在做 until the employee said what came of it', async () => {
        const t = await app()
        await t.say('这个修一下')
        const helper = await send(t, '去修')
        await t.answer() // 「派了一个去修」
        expect(await t.row(helper)).toMatchObject({ helper: { of: MAIN }, standing: { place: 'doing' } })
        expect(await t.row()).toMatchObject({ standing: { place: 'doing' }, childCount: 1 })
        expect((await t.row())!.helper).toBeUndefined()
        expect(await team(t)).toMatchObject({ running: 1, given: 0 })
        // The user looked at 「派了一个去修」; the result is news all the same.
        await t.http('POST', '/item-marks', { lineIds: [MAIN], seen: t.clock.now() })
        await t.answer(helper)
        await deliver(t, helper, '修好了')
        expect(await t.row()).toMatchObject({ standing: { place: 'doing' } }) // the employee reads the result
        await t.answer()
        expect(await t.row(helper)).toMatchObject({ helper: { of: MAIN }, standing: { place: 'none', out: 'passed' } })
        expect(await t.row()).toMatchObject({ title: '这个修一下（和橱窗编辑的对话）', standing: { place: 'given', resultAt: t.clock.now() }, lastActivityAt: t.clock.now() })
        expect(await team(t)).toMatchObject({ running: 0, given: 1 })
    })

    test('for a question of an item of somebody else: that item is 在做, also after it handed in', async () => {
        const t = await app()
        const { lineId: item } = await t.http('POST', '/compose', { text: '做一张海报', attachmentIds: [], to: { kind: 'new_item', employeeId: 'W' }, requestId: 'n' }); await t.settle()
        await t.s.open(as(t, item), { kind: 'ask', requestId: t.rid(), assigneeLineId: MAIN, title: '做模板', message: { kind: 'ask', text: '做模板' } } as never); await t.settle()
        const helper = await send(t, '模板')
        await t.answer(); await deliver(t, item, '先交第一版'); await t.answer(item)
        expect(await t.row(item)).toMatchObject({ line: { status: 'delivered' }, standing: { place: 'doing' }, activeChildCount: 2 })
        expect(await t.row(helper)).toMatchObject({ helper: { of: item } })
        // Of a helper of the helper's result too: what V sends out next is still for that item.
        await t.answer(helper); await deliver(t, helper, '模板好了')
        const next = await send(t, '再改一处')
        expect(await t.row(next)).toMatchObject({ helper: { of: item } })
        expect((await t.items()).filter((i) => !i.helper).map((i) => i.line.id)).toEqual([item])
        expect(await team(t)).toMatchObject({ running: 1, given: 0 })
        // Once the item is closed nothing speaks for them.
        await t.update({ op: 'close', cascade: true }, item)
        expect(await t.row(next)).toMatchObject({ helper: { of: null } })
    })

    test('for a colleague or by itself: on no list and in no number, but it is there when it is stuck', async () => {
        const t = await app()
        await colleague(t)
        const helper = await send(t, '顺手查一下')
        await t.answer(); await t.answer('line-main-W')
        await t.http('POST', '/item-marks', { lineIds: ['line-main-W'], archived: true })
        expect((await t.items()).filter((i) => !i.helper && i.standing!.place !== 'none')).toEqual([])
        expect(await t.row(helper)).toMatchObject({ helper: { of: null }, standing: { place: 'doing' } })
        expect(await team(t)).toEqual({ running: 0, stuck: 0, given: 0, held: 0 })
        expect(((await t.http('GET', '/overview')) as Overview).days.every((d) => d.added === 0)).toBe(true)
        t.clock.advance(HOUR)
        expect(await t.row(helper)).toMatchObject({ standing: { place: 'stuck' } })
        expect(await team(t)).toEqual({ running: 0, stuck: 1, given: 0, held: 0 })
        // A colleague finds it as before.
        const found = await t.v2.mcp.call('find', as(t, 'line-main-W'), { kind: 'item', employee: 'V', limit: 30 }) 
        expect(JSON.stringify(found)).toContain(`line/${helper}`)
        expect((await t.http('GET', '/employees/V')).items.map((i: { line: { id: string } }) => i.line.id)).toContain(helper)
    })

    test('it asks or hangs: the row it counts in says so, once', async () => {
        const t = await app()
        await t.say('这个修一下')
        const helper = await send(t, '去修')
        await t.answer()
        t.clock.advance(HOUR)
        expect(await t.row()).toMatchObject({ standing: { place: 'stuck', stuck: { why: 'quiet', lineId: helper } } })
        expect(await team(t)).toMatchObject({ stuck: 1, running: 0 })
        await t.v2.mcp.call('ask_user', as(t, helper), { question: '用哪张图？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: 'q' })
        expect(await t.row()).toMatchObject({ standing: { place: 'ask' } })
        // Off the list with 关闭: then nothing speaks for it, and 收件箱 has it by itself.
        await t.update({ op: 'close' })
        expect(await t.row(helper)).toMatchObject({ helper: { of: null } })
    })

    test('the user answered a question there and it only answered in words: that stands by itself, for no row knows of it', async () => {
        const t = await app()
        await t.say('这个修一下')
        const helper = await send(t, '去修')
        await t.answer(); await t.answer(helper); await deliver(t, helper, '修好了'); await t.answer()
        t.clock.advance(1000)
        await t.s.userAnswered(helper, '[decision] 甲', 'k'); await t.settle(); await t.answer(helper)
        expect(await t.row(helper)).toMatchObject({ helper: { of: null }, standing: { place: 'given' } })
        await deliver(t, helper, '按甲改好了')
        expect(await t.row(helper)).toMatchObject({ helper: { of: MAIN } })
    })

    test('a row of its own: the user wrote in it, pinned it or put it with others; what came from the old system; what the user began', async () => {
        const t = await app()
        await t.say('这个修一下')
        const [said, pinned, grouped, old] = [await send(t, '一'), await send(t, '二'), await send(t, '三'), await send(t, '四')]
        for (const id of [said, pinned, grouped, old]) expect((await t.row(id))!.helper).toBeDefined()
        await t.http('POST', '/compose', { text: '做得怎么样了', attachmentIds: [], to: { kind: 'line', lineId: said }, requestId: 'c' })
        await t.http('POST', '/item-marks', { lineIds: [pinned], pinned: true })
        t.db.query("INSERT INTO item_groups (id, namespace, title, created_at) VALUES ('g', 'default', '一起', 0)").run()
        t.db.query("INSERT INTO item_group_members (group_id, line_id) VALUES ('g', ?)").run(grouped)
        t.db.query("UPDATE line_specs SET legacy_ref = 'v1:x' WHERE line_id = ?").run(old)
        for (const id of [said, pinned, grouped, old]) expect((await t.row(id))!.helper).toBeUndefined()
        // They stand for themselves now, and count no more in the dialogue.
        expect(await t.row()).toMatchObject({ childCount: 0 })
    })

    test('a scheduled run keeps its row, and what a colleague sends out for it does not change where it stands', async () => {
        const t = await app()
        const { item } = await t.http('POST', '/schedules', { employeeId: 'W', name: '每天', cron: '0 9 * * *', prompt: '看一眼', mode: 'isolated', enabled: true, requestId: 's' })
        const { lineId: run } = await t.http('POST', `/schedules/${item.id}/run`, { requestId: 's1' }); await t.settle()
        await t.s.open(as(t, run), { kind: 'ask', requestId: t.rid(), assigneeLineId: MAIN, title: '查', message: { kind: 'ask', text: '查' } } as never); await t.settle()
        const helper = await send(t, '去查')
        expect((await t.row(run))!.helper).toBeUndefined()
        expect(await t.row(helper)).toMatchObject({ helper: { of: null } })
    })
})
