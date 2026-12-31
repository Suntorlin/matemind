/** The user answers in the dialogue while the card is open: clear words are the answer, as if they had pressed it; else the card stays, says so, and has the option picked beforehand. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { listHeld } from './gate'
import { askCode } from './guesses'
import { DECIDE, deskApp } from './testkit'

const user = { kind: 'user' } as const
async function desk() {
    const t = await deskApp({ gate: 'off' }), { mainId, session } = await t.employee('E')
    const x = await t.item(mainId, '改首页')
    await t.rt.sessionOnline(x.sessionId); await t.s.drain()
    const end = async (sid = x.sessionId) => { const r = t.runner.lastRound(sid); await t.rt.roundReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: r.roundId }); await t.s.drain() }
    await end()
    /** One open question of the item, asked in its report. */
    const report = (id: string, question: string, ...options: string[]) => { t.report(id, `报告 ${id}`, DECIDE(question, ...options), { sessionId: x.sessionId }); t.clock.advance(1000) }
    const say = async (text: string, to = x.lineId) => { t.clock.advance(1000); await t.s.post(user, { requestId: t.rid(), to: [to], kind: 'message', text, workLineId: to }); await t.s.drain() }
    const got = (sid = x.sessionId) => t.runner.lastRound(sid).items.at(-1)!.text
    const mark = async (question: string, option: number, quote: string, actor: unknown = x.actor) => (await t.app.mcp.call('ask_answered', actor as never, { ask: askCode((await t.asks()).find((a) => a.question === question)?.id ?? 'x'), option, quote, request_id: t.rid() })) as { status: number; body: any }
    const of = async (question: string) => (await t.asks()).find((a) => a.question === question)
    const shadow = async () => (await t.http('GET', '/asks/shadow')).body as { total: number; wouldClose: number; right: number; wrong: number; items: { chose: string | null; right: boolean | null; would: string; why: string | null }[] }
    return { ...t, reportOf: t.report, mainId, main: session.id, x, end, report, say, got, mark, of, shadow }
}

describe('the note that goes with the words', () => {
    test('the open questions with their numbers, short, only while one is open and only with words of the user', async () => {
        const t = await desk()
        await t.say('你好'); expect(t.got()).toBe('你好'); await t.end()
        t.report('R1', '要不要上线？', '上线（推荐：都测过了）', '先不上')
        await t.say('上线吧')
        const id = (await t.of('要不要上线？'))!.id
        expect(t.got()).toContain(`- ${askCode(id)} 要不要上线？ 1=上线；2=先不上`)
        expect(t.got().split('\n').slice(-2).join('').length).toBeLessThan(200)
        await t.end()
        await t.http('POST', `/asks/${encodeURIComponent(id)}/answer`, { optionId: (await t.of('要不要上线？'))!.options[1]!.id, requestId: 'a' }); await t.s.drain()
        // The answer the desk sends is no message of the user, and nothing is open any more.
        expect(t.got()).toContain('我定了'); expect(t.got()).not.toContain('ask_answered')
    })
    test('words from a session that was let go were said before: they answer no card, however clear', async () => {
        const t = await desk()
        t.report('R1', '封面用哪张？', '雪夜', '海边')
        t.clock.advance(1000); await t.s.post(user, { requestId: 'released:m1', to: [t.x.lineId], kind: 'message', text: '用海边', workLineId: t.x.lineId }); await t.s.drain()
        expect(t.got()).toBe('用海边')
        expect((await t.mark('封面用哪张？', 2, '用海边')).status).not.toBe(200)
        expect(await t.of('封面用哪张？')).toBeDefined()
        await t.end(); await t.say('用海边'); await t.mark('封面用哪张？', 2, '用海边')
        expect(await t.of('封面用哪张？')).toBeUndefined()
    })
    test('at most four, each cut; not in the own dialogue of an employee', async () => {
        const t = await desk()
        for (let i = 1; i <= 6; i++) t.report(`R${i}`, `第 ${i} 题${'很长'.repeat(60)}？`, '甲'.repeat(80), '乙')
        await t.say('看看')
        const lines = t.got().split('\n').filter((l) => /^- [0-9a-f]{6} /.test(l))
        expect(lines).toHaveLength(4); expect(Math.max(...lines.map((l) => l.length))).toBeLessThan(110)
        await t.rt.sessionOnline(t.main); await t.say('上线吧', t.mainId)
        expect(t.got(t.main)).toBe('上线吧')
    })
})

describe('what their words did not settle is asked while they are there', () => {
    test('the note tells the employee to end its reply with one of the open questions, and which of them only a press can settle', async () => {
        const t = await desk()
        t.report('R1', '封面用哪张？', '雪夜', '海边'); t.report('R2', '合同怎么签？', '按原样', '改一条')
        await t.say('先整理下')
        const note = t.got()
        expect(note).toContain('在这次回复的最后单独写一行：「还等你定：题目。回「选项」就行」。只带一道')
        expect(note).toMatch(/封面用哪张？ 1=雪夜；2=海边$/m); expect(note).toMatch(/合同怎么签？ .*（在卡上点）$/m)
        await t.end(); await t.say('用海边'); await t.mark('封面用哪张？', 2, '用海边')
        expect((await t.asks()).map((a) => a.question)).toEqual(['合同怎么签？'])
    })
    test('saying the words of that line back settles it', async () => {
        const t = await desk()
        t.report('R1', '要不要上线？', '上线，整站一起上', '先不上线，还要改')
        await t.say('可以的')
        const r = await t.mark('要不要上线？', 1, '可以的'), back = /回「(.+?)」就行/.exec(r.body.next)![1]!
        expect([r.body.message.includes('要他点名做什么'), back]).toEqual([true, '上线，整站一起上'])
        await t.end(); await t.say(back)
        expect((await t.mark('要不要上线？', 1, back)).body.message).toStartWith('已经定了')
    })
    test('more open than fit: the ones their words are about go along', async () => {
        const t = await desk()
        t.report('R0', '首屏配乐用哪首？', '钢琴', '吉他')
        for (let i = 1; i <= 6; i++) t.report(`R${i}`, `第 ${i} 章放哪里？`, '前面', '后面')
        await t.say('首屏配乐用钢琴')
        expect(t.got()).toContain('首屏配乐用哪首？'); expect(t.got().split('\n').filter((l) => /^- [0-9a-f]{6} /.test(l))).toHaveLength(4)
        expect((await t.mark('首屏配乐用哪首？', 1, '首屏配乐用钢琴')).body.message).toStartWith('已经定了')
    })
    test('「按推荐做」 for several at once: the ones without a step go, one that costs or goes out stays with the user', async () => {
        const t = await desk()
        t.report('R1', '封面用哪张？', '雪夜（推荐）', '海边'); t.report('R2', '订单 7：退 50 元并回复客人？', '退，并发回复（推荐）', '不退'); t.report('R3', '标题要不要短一点？', '短一点（推荐）', '不改')
        await t.say('都按你的推荐做')
        for (const q of ['封面用哪张？', '订单 7：退 50 元并回复客人？', '标题要不要短一点？']) await t.mark(q, 1, '都按你的推荐做')
        expect((await t.asks()).map((a) => a.question)).toEqual(['订单 7：退 50 元并回复客人？'])
    })
})

describe('the card', () => {
    test('the user spoke in the item: it says so and stays open; a word from before the question does not count', async () => {
        const t = await desk()
        await t.say('先看看'); await t.end()
        t.report('R1', '用哪个？', '甲', '乙')
        expect((await t.of('用哪个？'))!.replied).toBeUndefined()
        await t.say('另外标题短一点')
        expect(await t.of('用哪个？')).toMatchObject({ replied: { at: t.clock.now() } })
        expect((await t.of('用哪个？'))!.guess).toBeUndefined()
    })
    test('marked, and the words do not say it for certain: the option is picked beforehand, the question is open, nobody is woken and no answer is written', async () => {
        const t = await desk()
        t.report('R1', '用哪个？', '甲', '乙')
        await t.say('乙好像好一点')
        const n = t.queued(t.x.lineId).length
        // Its employee hears that it is not settled, why, and the line to end its reply with.
        const r = await t.mark('用哪个？', 2, '乙好像好一点')
        expect([r.status, r.body.message]).toEqual([409, '记下了，不用再标。「用哪个？」还没定，卡上替他预选了「乙」：他在问、带了条件，或者说得不肯定。'])
        expect(r.body.next).toBe('不要当成他同意了。在这次回复的最后单独写一行：「还等你定：用哪个？ 回「乙」就行，或者在卡上点」。')
        // The page that is open picks it too.
        expect(t.db.query("SELECT data FROM line_events WHERE type = 'ask_marked'").all()).toEqual([{ data: JSON.stringify({ askId: (await t.of('用哪个？'))!.id }) }])
        const a = (await t.of('用哪个？'))!
        expect(a.guess).toEqual({ optionId: a.options[1]!.id, quote: '乙好像好一点', at: t.clock.now() })
        expect(t.queued(t.x.lineId)).toHaveLength(n)
        expect(t.db.query('SELECT count(*) AS n FROM report_ask_answers').get()).toEqual({ n: 0 })
        // Twice is one; a second look can change it.
        await t.mark('用哪个？', 1, '乙好像好一点')
        expect((await t.shadow()).total).toBe(1)
        expect((await t.of('用哪个？'))!.guess!.optionId).toBe(a.options[0]!.id)
    })
    test('clear words are the answer: kept with the words, on record, no second message to the one who has them; 撤回 tells them and opens it for good', async () => {
        for (const from of ['report', 'inbox'] as const) {
            const t = await desk()
            if (from === 'report') t.report('R1', '封面用哪张？', '雪夜', '海边')
            else { await t.app.mcp.call('ask_user', t.x.actor as never, { question: '封面用哪张？', options: [{ id: 'a', label: '雪夜' }, { id: 'b', label: '海边' }], request_id: 'q' }); t.clock.advance(1000) }
            const id = (await t.of('封面用哪张？'))!.id
            await t.say('就用海边那张吧，标题也短一点')
            const n = t.queued(t.x.lineId).length, r = await t.mark('封面用哪张？', 2, '海边那张')
            // Not the plain answer: the CLI would say that the question stays open. The user reads in the reply what was settled.
            expect(r.body.next).toStartWith('在这次回复里写一句：「按你这句定了：海边，可撤回」。')
            expect([r.status, r.body.message]).toEqual([409, '已经定了，不用再标：「封面用哪张？」按用户的话「就用海边那张吧，标题也短一点」选了「海边」，和他点了卡一样。'])
            expect(await t.asks()).toEqual([])
            await t.s.drain(); await t.app.tick(t.clock.now()); await t.s.drain()
            expect(t.queued(t.x.lineId)).toHaveLength(n)
            expect(t.db.query('SELECT how, ref FROM held_asks').all()).toMatchObject([{ how: '你在对话里说了「就用海边那张吧，标题也短一点」，按「海边」定了', ref: expect.stringContaining('message:') }])
            expect((await t.http('GET', `/asks/state?ids=${encodeURIComponent(id)}`)).body.items).toMatchObject([{ state: 'answered', answer: expect.stringMatching(/^海边.*在对话里说的：「就用海边那张吧，标题也短一点」$/) }])
            expect((await t.shadow())).toMatchObject({ total: 1, wouldClose: 1, right: 1, wrong: 0 })
            // On the page of the item, and not in the count of what employees settled without asking.
            expect([(await t.http('GET', '/asks/held')).body.items.length, listHeld(t.app.kernel).length]).toEqual([1, 0])
            // Again: it is decided.
            expect((await t.app.mcp.call('ask_answered', t.x.actor as never, { ask: askCode(id), option: 1, quote: '海边那张', request_id: 'again' })).status).toBe(404)
            expect((await t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId: 'b' })).status).toBe(200)
            await t.s.drain()
            expect(t.queued(t.x.lineId).at(-1)!.text).toContain('我刚才的决定先不算')
            // The user's own words were not taken back with it.
            expect(t.queued(t.x.lineId).find((q) => q.text.startsWith('就用海边'))!.status).not.toBe('canceled')
            await t.end(); await t.end()
            await t.say('还是海边那张'); await t.mark('封面用哪张？', 2, '海边那张')
            expect(await t.of('封面用哪张？')).toMatchObject({ guess: { quote: '还是海边那张' } })
        }
    })
    test('spoken in one breath, and picked on the page of a report: answered, with all of the words; not a card about a step', async () => {
        const t = await desk()
        t.report('R1', '招牌用哪款？', 'A1 白底', 'A4 蓝底')
        const text = 'A4吧，但是边框太粗，角上的图标去掉'
        await t.say(text)
        expect((await t.mark('招牌用哪款？', 2, 'A4吧')).body.message).toContain(`按用户的话「${text}」选了「A4 蓝底」`)
        await t.end()
        t.report('R2', '菜单也一起换吗？', '一起改', '先只改首页'); t.report('R3', '旧图一起删掉吗？', '一起删掉', '先留着')
        await t.say('《报告》批注\n\n一、批注（1 条）\n1. 【首页】这个图要换！\n\n二、待决问题\n1. 菜单也一起换吗？：一起改\n2. 旧图一起删掉吗？：一起删掉')
        // The employee may copy the option only, or name another one than the user picked.
        expect((await t.mark('菜单也一起换吗？', 2, '一起改')).body.message).toStartWith('记下了')
        expect(await t.of('菜单也一起换吗？')).toBeDefined()
        expect((await t.mark('菜单也一起换吗？', 1, '一起改')).body.message).toStartWith('已经定了')
        expect((await t.mark('旧图一起删掉吗？', 1, '旧图一起删掉吗？：一起删掉')).body.message).toStartWith('记下了')
        expect((await t.asks()).map((a) => a.question)).toEqual(['旧图一起删掉吗？'])
    })
    test('asked by a helper of the item: it gets the answer like any other', async () => {
        const t = await desk()
        const { lineId } = await t.s.open(t.x.actor as never, { kind: 'clone', requestId: 'h', parentId: t.x.lineId, title: '帮手', brief: '画封面', message: { text: '画封面' } } as never)
        await t.s.drain()
        const helper = t.s.line(lineId)!.current_session_id!
        t.reportOf('R9', '封面', DECIDE('封面用哪张？', '雪夜', '海边'), { sessionId: helper }); t.clock.advance(1000)
        await t.say('用海边')
        expect((await t.mark('封面用哪张？', 2, '用海边')).body.next).toContain('提问的那边')
        await t.s.drain(); await Bun.sleep(5)
        expect(t.queued(lineId).at(-1)!.text).toContain('我定了：封面用哪张？ → 海边。补充：在对话里说的：「用海边」')
    })
    test('words for another thing, which only go along as background, settle nothing here', async () => {
        const t = await desk()
        t.report('R1', '封面用哪张？', '雪夜', '海边')
        await t.say(`标题短一点${BACKGROUND_MARK}用户的整段原话：标题短一点。另外那件用海边`)
        expect((await t.mark('封面用哪张？', 2, '用海边')).status).toBe(400)
        expect(await t.of('封面用哪张？')).toMatchObject({ replied: { words: '标题短一点' } })
    })
    test('the last thing they said counts, also when it still waits; two questions that both fit stay', async () => {
        const t = await desk()
        t.report('R1', '封面用哪张？', '雪夜', '海边')
        await t.say('用海边'); await t.say('等等，先别用')
        await t.mark('封面用哪张？', 2, '用海边')
        expect(await t.of('封面用哪张？')).toMatchObject({ replied: { words: '等等，先别用' } })
        for (const text of ['1 条批注。1. 引用「用海边」：这句删掉', '> 用海边', '（Matemind 代转）用海边']) {
            const v = await desk()
            v.report('R1', '封面用哪张？', '雪夜', '海边')
            await v.say(text); await v.mark('封面用哪张？', 2, '用海边')
            expect([text, (await v.asks()).length]).toEqual([text, 1])
        }
        const u = await desk()
        u.report('R1', '封面用哪张？', '雪夜', '海边'); u.report('R2', '封底用哪张？', '雪夜', '海边')
        await u.say('用海边'); await u.mark('封面用哪张？', 2, '用海边')
        expect(await u.asks()).toHaveLength(2)
    })
    test('refused: words the user did not write, no such option, a question that is decided, a turn without words of the user', async () => {
        const t = await desk()
        t.report('R1', '用哪个？', '甲', '乙')
        await t.say('就用乙吧')
        expect(await t.mark('用哪个？', 2, '我选乙')).toMatchObject({ status: 400, body: { code: 'invalid_input' } })
        expect(await t.mark('用哪个？', 2, '乙')).toMatchObject({ status: 400 }) // one character stands in many words by chance
        expect(await t.mark('用哪个？', 3, '就用乙吧')).toMatchObject({ status: 400, body: { message: expect.stringContaining('2 options') } })
        // The question is a part of the note, not of what the user wrote.
        expect(await t.mark('用哪个？', 2, '用户还有题没定')).toMatchObject({ status: 400 })
        expect(await t.mark('没有这题', 1, '就用乙吧')).toMatchObject({ status: 404 })
        await t.end()
        expect(await t.mark('用哪个？', 2, '就用乙吧')).toMatchObject({ status: 409, body: { code: 'invalid_transition' } })
        expect((await t.shadow()).total).toBe(0)
    })
    test('a question asked after the words is not answered by them', async () => {
        const t = await desk()
        await t.say('就用乙吧')
        t.clock.advance(1000); t.report('R1', '用哪个？', '甲', '乙')
        expect(await t.mark('用哪个？', 2, '就用乙吧')).toMatchObject({ status: 404 })
    })
    test('its employee changed the options: nothing is picked beforehand any more', async () => {
        const t = await desk()
        await t.app.mcp.call('ask_user', t.x.actor as never, { question: '先看哪块？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: 'q' })
        t.clock.advance(1000)
        await t.say('先看乙好像行'); await t.mark('先看哪块？', 2, '先看乙')
        expect((await t.of('先看哪块？'))!.guess!.optionId).toBe('b')
        t.db.query("UPDATE inbox_items SET payload = json_set(payload, '$.options', json('[{\"id\":\"a\",\"label\":\"甲\"},{\"id\":\"c\",\"label\":\"丙\"}]')) WHERE kind = 'decision'").run()
        expect(await t.of('先看哪块？')).toMatchObject({ replied: {} }); expect((await t.of('先看哪块？'))!.guess).toBeUndefined()
    })
})

describe('the shadow record: what closing it alone would have done', () => {
    test('right, wrong, closed without an answer, still open, and open again after 撤回', async () => {
        const t = await desk()
        for (const [id, q] of [['R1', '一？'], ['R2', '二？'], ['R3', '三？'], ['R4', '四？']] as const) t.report(id, q, '甲', '乙')
        await t.say('好像都用甲就行')
        for (const q of ['一？', '二？', '三？', '四？']) await t.mark(q, 1, '都用甲')
        const ask = async (q: string) => (await t.of(q))!, one = await ask('一？'), two = await ask('二？'), three = await ask('三？')
        await t.http('POST', `/asks/${encodeURIComponent(one.id)}/answer`, { optionId: one.options[0]!.id, requestId: 'a1' })
        await t.http('POST', `/asks/${encodeURIComponent(two.id)}/answer`, { optionId: two.options[1]!.id, requestId: 'a2' })
        await t.http('POST', '/ask-marks', { op: 'close', ids: [three.id], requestId: 'a3' })
        const s = await t.shadow(), by = Object.fromEntries(s.items.map((i: any) => [i.question, [i.chose, i.right]]))
        expect(s).toMatchObject({ total: 4, wouldClose: 0, right: 0, wrong: 0 })
        expect(by).toEqual({ '一？': ['甲', true], '二？': ['乙', false], '三？': ['不用定了', null], '四？': [null, null] })
        await t.http('POST', `/asks/${encodeURIComponent(one.id)}/reopen`, { requestId: 'b1' })
        expect((await t.shadow()).items.find((i: any) => i.question === '一？')).toMatchObject({ chose: null, right: null })
    })
    test('an answer given on the inbox item counts too', async () => {
        const t = await desk()
        const { inbox_item_id } = (await t.app.mcp.call('ask_user', t.x.actor as never, { question: '先看哪块？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: 'q' })).body as { inbox_item_id: string }
        t.clock.advance(1000)
        await t.say('先看乙好像行'); await t.mark('先看哪块？', 2, '先看乙')
        await t.http('POST', `/inbox/${inbox_item_id}/act`, { action: 'answer', choice: 'b' })
        expect((await t.shadow()).items).toMatchObject([{ chose: 'b', right: true }])
    })
    test('publishing closes alone only when the words name it', async () => {
        const t = await desk()
        t.report('R1', '要不要上线？', '上线', '先不上')
        expect((await t.of('要不要上线？'))!.lock).toBe('publish')
        await t.say('可以的'); await t.mark('要不要上线？', 1, '可以的')
        expect((await t.shadow()).items[0]).toMatchObject({ would: 'keep', why: 'lock:publish' })
        await t.end()
        await t.say('上线吧'); await t.mark('要不要上线？', 1, '上线吧')
        expect((await t.shadow()).items[0]).toMatchObject({ would: 'close', why: null })
        expect(await t.of('要不要上线？')).toBeUndefined()
    })
})

describe('the report only words the question differently (older.ts rewordedOnly)', () => {
    const reword = (t: Awaited<ReturnType<typeof desk>>, id: string, question: string, ...options: string[]) => { t.clock.advance(1000); t.db.query('UPDATE reports SET markdown = ?, updated_at = ? WHERE id = ?').run(DECIDE(question, ...options), t.clock.now(), id) }

    test('settled before: it is not open, so nothing says 「你回复过，这题还没定」 and it does not go with the words', async () => {
        for (const how of ['answer', 'close'] as const) {
            const t = await desk()
            t.report('R1', '要不要也修？', '修', '不修')
            const a = (await t.of('要不要也修？'))!
            if (how === 'answer') await t.http('POST', `/asks/${encodeURIComponent(a.id)}/answer`, { optionId: a.options[0]!.id, requestId: 'a' })
            else await t.http('POST', '/ask-marks', { op: 'close', ids: [a.id], requestId: 'a' })
            await t.s.drain()
            reword(t, 'R1', '要不要也修？（你上次说过）', '修', '不修')
            await t.say('修吧')
            expect(await t.asks()).toEqual([])
            expect(t.runner.sessions.get(t.x.sessionId)!.rounds.map((r) => r.items.at(-1)!.text).join()).not.toContain('你上次说过')
            expect(t.rt.standings().of(t.s.line(t.x.lineId)!).place).not.toBe('ask')
        }
    })
    test('open, and the user had replied: the option stays picked beforehand under the new words; the shadow finds the answer', async () => {
        const t = await desk()
        t.report('R1', '要不要也修？', '修', '不修')
        await t.say('修吧？'); await t.mark('要不要也修？', 1, '修吧')
        reword(t, 'R1', '要不要也修？（两处）', '不修', '修')
        const a = (await t.of('要不要也修？（两处）'))!
        expect(a.guess).toMatchObject({ quote: '修吧', optionId: a.options[1]!.id })
        expect((await t.shadow()).items[0]).toMatchObject({ chose: null, right: null })
        await t.http('POST', `/asks/${encodeURIComponent(a.id)}/answer`, { optionId: a.options[1]!.id, requestId: 'a' })
        expect((await t.shadow()).items).toMatchObject([{ right: true }])
    })
    test('closed under the new words: the shadow says so', async () => {
        const t = await desk()
        t.report('R1', '要不要也修？', '修', '不修')
        await t.say('修吧？'); await t.mark('要不要也修？', 1, '修吧')
        reword(t, 'R1', '要不要也修？（两处）', '修', '不修')
        await t.http('POST', '/ask-marks', { op: 'close', ids: [(await t.asks())[0]!.id], requestId: 'c' })
        expect((await t.shadow()).items[0]).toMatchObject({ chose: '不用定了', right: null })
    })
    test('other options are a new round: nothing is picked beforehand', async () => {
        const t = await desk()
        t.report('R1', '封面用几号？', '1 号', '2 号')
        await t.say('用 2 号'); await t.mark('封面用几号？', 2, '2 号')
        reword(t, 'R1', '封面用几号？', '5 号', '6 号')
        expect(await t.of('封面用几号？')).toMatchObject({ replied: {} })
        expect((await t.of('封面用几号？'))!.guess).toBeUndefined()
    })
})

test('closed by itself as the same question of another report (repeats.ts): no 「你回复过，这题还没定」, no note; one the user only answered elsewhere keeps 「你在…选了」 beside it', async () => {
    for (const how of ['close', 'answer'] as const) {
        const t = await desk()
        t.app.kernel.judge = { ask: async (qs) => qs.map((q) => { const hit = q.type === 'choice' ? Object.entries(q.options).find(([k, o]) => k !== 'none' && o.covers.includes('#12'))?.[0] : undefined; return { id: q.id, probabilities: (hit ? { [hit]: 0.98 } : { none: 1 }) as Record<string, number> } }) }
        t.report('R1', '首页 PR #12 什么时候上线？', '和新菜单一起上', '先上')
        const first = (await t.asks())[0]!
        if (how === 'close') await t.http('POST', '/ask-marks', { op: 'close', ids: [first.id], requestId: 'c' })
        else await t.http('POST', `/asks/${encodeURIComponent(first.id)}/answer`, { optionId: first.options[0]!.id, requestId: 'c' })
        t.report('R2', '首页 PR #12 什么时候合进 main？', 'QA 过了就合', '和新菜单一起上线')
        await t.say('先看看')
        t.clock.advance(6000); await t.app.tick(t.clock.now())
        const open = await t.asks()
        if (how === 'close') expect([open, t.rt.standings().of(t.s.line(t.x.lineId)!).place === 'ask']).toEqual([[], false])
        else expect(open).toMatchObject([{ reportId: 'R2', replied: {}, said: { reportId: 'R1', answer: '和新菜单一起上' } }])
    }
})
