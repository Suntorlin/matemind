/** Which words of the user a round goes back to. */
import { describe, expect, test } from 'bun:test'
import { Abouts } from './about'
import { MAIN, app } from './talks.testkit'

type App = Awaited<ReturnType<typeof app>>
const as = (t: App, id = MAIN) => t.s.actorForSession(t.s.line(id)!.current_session_id!)!
const send = async (t: App, title: string, from = MAIN) => { t.clock.advance(1000); const r = await t.s.open(as(t, from), { kind: 'clone', requestId: t.rid(), title, message: { text: title } } as never); await t.s.drain(); return r.lineId as string }
const deliver = async (t: App, from: string, text: string) => { t.clock.advance(1000); await t.s.deliver(as(t, from), { requestId: t.rid(), text }); await t.settle() }
/** The round that runs in the dialogue now. */
const now = (t: App, line = MAIN) => (t.db.query('SELECT id FROM line_rounds WHERE destination_line_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(line) as { id: string }).id
const of = (t: App, round: string, line = MAIN) => new Abouts(t.db, line).of(round)
const colleague = async (t: App, text: string) => { await t.say('在吗', 'W'); await t.s.post(as(t, 'line-main-W'), { requestId: t.rid(), to: [MAIN], kind: 'message', text, workLineId: 'line-main-W' }); await t.settle() }

describe('what a round is about', () => {
    test('the result of a helper goes back to the words it was sent out for, also over a second helper; not to newer words', async () => {
        const t = await app()
        await t.say('报表要不要按月分'); const first = now(t), a = await send(t, '去查'); await t.answer()
        await t.say('另一件：封面换掉'); const second = now(t); await t.answer()
        await t.answer(a); await deliver(t, a, '查完了'); const result = now(t)
        expect(of(t, first)).toEqual({ rounds: [first], toUser: false })
        expect(of(t, result)!.rounds).toEqual([first])
        const b = await send(t, '接着改'); await t.answer(); await t.answer(b); await deliver(t, b, '改好了')
        expect(of(t, now(t))!.rounds).toEqual([first]); expect(second).not.toBe(first)
    })
    test('written to again for newer words: it goes back to both', async () => {
        const t = await app()
        await t.say('做一版'); const first = now(t), a = await send(t, '去做'); await t.answer()
        await t.say('颜色换成蓝的'); const second = now(t); t.clock.advance(1000)
        await t.s.post(as(t), { requestId: t.rid(), to: [a], kind: 'message', text: '换成蓝的', workLineId: a } as never); await t.s.drain(); await t.answer()
        await t.answer(a); await t.settle(); await t.answer(a).catch(() => undefined); await deliver(t, a, '蓝的做好了')
        expect(of(t, now(t))!.rounds.sort()).toEqual([first, second].sort())
    })
    test('what a colleague wanted, and the helper sent out for that, are about no words of the user', async () => {
        const t = await app()
        await t.say('报表要不要按月分'); await t.answer()
        await colleague(t, '有张图要换'); expect(of(t, now(t))).toEqual({ rounds: [], toUser: false })
        const a = await send(t, '换图'); await t.answer(); await t.answer(a); await deliver(t, a, '图已换')
        expect(of(t, now(t))!.rounds).toEqual([])
    })
    test('a colleague writes by itself: it goes on with what this line last wrote to them, else it is about nothing here', async () => {
        const t = await app()
        await t.say('报表要不要按月分'); const first = now(t); t.clock.advance(1000)
        await t.s.post(as(t), { requestId: t.rid(), to: ['line-main-W'], kind: 'message', text: '你那边的数据给我', workLineId: MAIN } as never); await t.s.drain(); await t.answer(); await t.settle(); await t.answer('line-main-W')
        await colleague(t, '数据在这'); expect(of(t, now(t))!.rounds).toEqual([first])
    })
    test('a run of a schedule goes back to nothing, whatever ran here when it began; nor does a result to what was written to the helper later', async () => {
        const t = await app()
        await t.say('报表要不要按月分'); const a = await send(t, '每小时检查'); await t.answer()
        t.db.query("UPDATE work_lines SET upstream = 'schedule' WHERE id = ?").run(a)
        await t.answer(a); await deliver(t, a, '检查正常'); expect(of(t, now(t))!.rounds).toEqual([])
        await t.answer(); await colleague(t, '有张图要换'); const b = await send(t, '换图'); await t.answer(); await t.answer(b); await deliver(t, b, '图已换'); const early = now(t); await t.answer()
        await t.say('和统计那件合成一个'); t.clock.advance(1000); await t.s.post(as(t), { requestId: t.rid(), to: [b], kind: 'message', text: '合进来', workLineId: b } as never)
        expect(of(t, early)!.rounds).toEqual([])
    })
    test('it asks the user something in that round: that is for them; a round of another line is not known', async () => {
        const t = await app()
        await t.say('在吗'); await t.answer(); await colleague(t, '有张图要换')
        const round = now(t)
        t.db.query("INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES ('i', 'default', 'decision', '换哪张？', ?, 'open', '{}', ?, ?)").run(MAIN, t.clock.now(), t.clock.now())
        expect(of(t, round)).toEqual({ rounds: [], toUser: true }); expect(of(t, 'nope')).toBeUndefined(); expect(of(t, round, 'line-main-W')).toBeUndefined()
    })
    test('Matemind gave a question of a report back: what comes of it goes on with the words it was asked for, and the dialogue stands for it', async () => {
        const t = await app()
        const back = async () => { t.clock.advance(1000); await t.s.post({ kind: 'system', component: 'desk' }, { requestId: t.rid(), to: [MAIN], kind: 'notice', text: '没有给用户，一次做完', workLineId: MAIN, senderLabel: 'Matemind' } as never) }
        await t.say('首页改一版'); const first = now(t); await back(); await t.answer(); await t.settle()
        const again = now(t); expect(again).not.toBe(first)
        expect(of(t, again)).toEqual({ rounds: [first], toUser: false })
        expect(await t.row()).toMatchObject({ standing: { place: 'doing' } })
        await t.http('POST', '/item-marks', { lineIds: [MAIN], seen: t.clock.now() }); await t.answer()
        expect(await t.row()).toMatchObject({ standing: { place: 'given', resultAt: t.clock.now() } })
        // The same for a question that came up in a round for a colleague: that is about nothing here.
        await colleague(t, '有张图要换'); await back(); await t.answer(); await t.settle()
        expect(of(t, now(t))).toEqual({ rounds: [], toUser: false })
        // Any other notice of the system is about nothing, as before.
        await t.answer(); await t.say('还有呢'); t.clock.advance(1000); await t.s.post({ kind: 'system', component: 'lines' }, { requestId: t.rid(), to: [MAIN], kind: 'notice', text: '提醒', workLineId: MAIN, senderLabel: 'Matemind' } as never); await t.answer(); await t.settle()
        expect(of(t, now(t))!.rounds).toEqual([])
    })
})
