import { describe, expect, test } from 'bun:test'
import { TALK_NOTES, TALK_PER_HOUR, TALK_PER_HOUR_XIAOHA, TALK_ROUNDS } from './talk'
import { linesHarness } from './testkit'

async function two() {
    const h = await linesHarness()
    await h.s.ensureEmployeeMainLines(['A', 'B', 'C', 'D', 'O'].map((id, i) => ({ id, createdAt: i + 1 })))
    h.db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'O', 'overseer', 1)`).run()
    const main = (id: string) => h.s.store.slotLine('default', id, 'main')!
    let n = 0
    const say = async (id: string) => { await h.s.post({ kind: 'user' }, { requestId: `u${n++}`, to: [main(id)], kind: 'message', text: 'hi', workLineId: main(id) }); await h.s.tick(); await h.s.drain() }
    for (const id of ['A', 'B', 'O']) await say(id)
    h.clock.advance(1000)
    const as = (id: string) => h.s.actorForSession(h.s.line(main(id))!.current_session_id!)!
    const ask = (from: string, to: string, requestId = `m${n++}`) => h.u.ask(as(from), { requestId, to: `employee/${to}`, text: '按钮留一个还是两个？' })
    const tell = (from: string, to: string, requestId = `m${n++}`) => h.u.tell(as(from), { requestId, to: `employee/${to}`, text: '4 处已改完' })
    const questions = () => h.db.query(`SELECT line_id, employee_id, title, payload FROM inbox_items WHERE kind = 'decision'`).all() as { line_id: string; employee_id: string; title: string; payload: string }[]
    return { h, main, say, ask, tell, as, questions }
}

describe('how much employees talk among themselves', () => {
    test('back and forth 6 times, then the one who asks decides it; the user gets no card; what the user says starts it again', async () => {
        const t = await two()
        for (let i = 0; i < TALK_ROUNDS; i++) await t.ask(i % 2 ? 'B' : 'A', i % 2 ? 'A' : 'B', `r${i}`)
        await expect(t.ask('A', 'B')).rejects.toMatchObject({ code: 'rate_limited', next: expect.stringContaining('Decide it yourself') })
        await expect(t.ask('B', 'A')).rejects.toMatchObject({ code: 'rate_limited' })
        expect(t.questions()).toEqual([])
        // What they tell each other still arrives.
        await t.tell('A', 'B'); await t.tell('B', 'A')
        expect(t.questions()).toEqual([])
        // A retry of one that went through is no new message; somebody else can still be asked.
        expect(await t.ask('A', 'B', 'r0')).toMatchObject({ replayed: true })
        await t.ask('A', 'C')
        t.h.clock.advance(1000)
        await t.say('A')
        await t.ask('A', 'B')
    })
    test('20 in an hour to all the others together', async () => {
        const t = await two()
        for (let i = 0; i < TALK_PER_HOUR; i++) { if (i % 5 === 0) { t.h.clock.advance(1000); await t.h.s.userAnswered(t.main('A'), 'x', `k${i}`) } await t.ask('A', ['B', 'C', 'D'][i % 3]!) }
        await expect(t.ask('A', 'D')).rejects.toMatchObject({ code: 'rate_limited' })
        expect(t.questions()).toEqual([])
        t.h.clock.advance(3_600_000)
        await t.ask('A', 'D')
    })
    test('what they tell each other is no question: the 7th arrives and nobody is asked', async () => {
        const t = await two()
        for (let i = 0; i <= TALK_ROUNDS; i++) await t.tell(i % 2 ? 'B' : 'A', i % 2 ? 'A' : 'B')
        for (let i = 0; i < TALK_ROUNDS; i++) await t.ask('A', 'B')
        expect(t.questions()).toEqual([])
        await expect(t.ask('B', 'A')).rejects.toMatchObject({ code: 'rate_limited' })
        expect(t.questions()).toEqual([])
    })
    test('tells and @ in a group together: refused at the limit without a card; asks go on; the user starts it again; a retry counts once', async () => {
        const t = await two(), chat = await t.h.u.ensureChat('g')
        for (const id of ['A', 'B', 'C']) t.h.u.joinChat(chat, t.main(id))
        const at = (from: string, to: string, requestId: string) => t.h.u.chatSay(t.as(from), { requestId, groupId: 'g', text: `@employee/${to} 你看呢` })
        for (let i = 0; i < TALK_NOTES; i++) {
            const [from, to] = i % 2 ? ['B', 'A'] : ['A', 'B']
            await (i % 3 ? t.tell(from!, to!, `n${i}`) : at(from!, to!, `n${i}`))
            if (i === 1) await t.tell(from!, to!, `n${i}`)
        }
        await expect(t.tell('A', 'B')).rejects.toMatchObject({ code: 'rate_limited', next: expect.stringContaining('Go on with your own work') })
        await expect(at('B', 'A', 'more')).rejects.toMatchObject({ code: 'rate_limited' })
        expect(t.questions()).toEqual([])
        // One that went through gets its first answer again; asks, and somebody else, still work.
        expect(await t.tell('B', 'A', 'n1')).toMatchObject({ replayed: true })
        await t.ask('A', 'B')
        await at('A', 'C', 'c')
        await t.h.u.chatSay(t.as('A'), { requestId: 'plain', groupId: 'g', text: '这句没有叫谁' })
        t.h.clock.advance(1000)
        await t.say('B')
        await t.tell('A', 'B')
        expect(t.questions()).toEqual([])
    })
    test('@ in a group is no question: many of them, and the user is not asked', async () => {
        const t = await two(), chat = await t.h.u.ensureChat('g')
        for (const id of ['A', 'B']) t.h.u.joinChat(chat, t.main(id))
        for (let i = 0; i <= TALK_ROUNDS; i++) await t.h.u.chatSay(t.as(i % 2 ? 'B' : 'A'), { requestId: `g${i}`, groupId: 'g', text: `@employee/${i % 2 ? 'A' : 'B'} 你看呢` })
        await t.ask('A', 'B')
        expect(t.questions()).toEqual([])
    })
    test('小哈 asks more than the others, also one of them again and again, but not without end', async () => {
        const t = await two()
        for (let i = 0; i < TALK_PER_HOUR_XIAOHA; i++) await t.ask('O', i % 2 ? 'B' : 'C')
        await expect(t.ask('O', 'B')).rejects.toMatchObject({ code: 'rate_limited' })
        t.h.clock.advance(3_600_000)
        await t.ask('O', 'B')
    })
})

describe('@ in a group ', () => {
    test('one message to several counts each of them: 19 sent, @ two more is refused, @ one is not', async () => {
        const t = await two(), chat = await t.h.u.ensureChat('g')
        for (const id of ['A', 'B', 'C', 'D', 'O']) t.h.u.joinChat(chat, t.main(id))
        // 19 asks in the hour, spread so that no pair goes back and forth 6 times.
        for (let i = 0; i < TALK_PER_HOUR - 1; i++) {
            if (i % 5 === 0) { t.h.clock.advance(1000); await t.h.s.userAnswered(t.main('A'), 'x', `k${i}`) }
            await t.ask('A', ['B', 'C', 'D'][i % 3]!)
        }
        t.h.clock.advance(1000)
        await t.h.s.userAnswered(t.main('A'), 'x', 'k-last')
        await expect(t.h.u.chatSay(t.as('A'), { requestId: 'two', groupId: 'g', text: '@employee/C @employee/D 你们看呢' })).rejects.toMatchObject({ code: 'rate_limited' })
        await t.h.u.chatSay(t.as('A'), { requestId: 'one', groupId: 'g', text: '@employee/C 你看呢' })
        // 小哈 is no employee to count: to it, or from it, a group message passes.
        await t.h.u.chatSay(t.as('A'), { requestId: 'to-o', groupId: 'g', text: '@employee/O 帮我看看' })
        for (let i = 0; i < TALK_PER_HOUR + 2; i++) await t.h.u.chatSay(t.as('O'), { requestId: `o${i}`, groupId: 'g', text: '@employee/A 进度？' })
    })
})

describe('chatSay: code and quotations address nobody', () => {
    const TODAY = [
        '1. **@ 多人怎么算**：@ 几个人就算几条。@all 按群里的人数算，发消息的人自己不算。群里不 @ 人的普通消息不计数，也不会被拦。',
        '- 每 @ 一个人算一条，和 ask、tell 合在一起数。@all 按群里人数算，不算发消息的人自己。',
    ]
    test("today's sentences reach nobody; the group only when the message starts with it; named ones outside quotes", async () => {
        const t = await two(), chat = await t.h.u.ensureChat('g')
        for (const id of ['A', 'B', 'C']) t.h.u.joinChat(chat, t.main(id))
        const say = (text: string, requestId: string) => t.h.u.chatSay(t.as('A'), { requestId, groupId: 'g', text })
        for (const [i, text] of TODAY.entries()) expect((await say(text, `today${i}`)).queueIds).toEqual([])
        expect((await say('@all 开工', 'all'))!.queueIds).toHaveLength(2)
        expect((await say('他说「@employee/B 来」', 'q1')).queueIds).toEqual([])
        expect((await say('> @employee/B 你看\n这是原话', 'q2')).queueIds).toEqual([])
        expect((await say('例如 `@employee/B` 这样写', 'q3')).queueIds).toEqual([])
        expect((await say('@employee/C 你看一下', 'named')).queueIds).toHaveLength(1)
    })
})
