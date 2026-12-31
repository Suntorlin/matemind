/** What goes by itself when it is out of date for certain: questions, and cards of what was handed in. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK, type JudgeQuestion } from '@matemind/protocol/v2'
import { askCode } from './guesses'
import { tookStep } from './stale'
import { deskApp } from './testkit'

const OPTIONS = [{ id: 'a', label: '直接上线，再把链接给我（推荐：最快）' }, { id: 'b', label: '先看截图' }]
async function setup(judge: (q: JudgeQuestion) => number = () => 0.95) {
    const t = await deskApp({ judge }), { mainId } = await t.employee('emp1'), item = await t.item(mainId, '做结账页')
    const tick = async (n = 1) => { for (let i = 0; i < n; i++) { t.clock.advance(4_000); await t.app.tick(); await Bun.sleep(5) } }
    await tick() // the cursor starts here
    const say = async (text: string, to = item.lineId) => { t.clock.advance(1_000); await t.s.post({ kind: 'user' }, { requestId: t.rid(), to: [to], kind: 'message', text, workLineId: to, scope: `private:${to}` }) }
    const handIn = async (text: string, x: object = {}) => { t.clock.advance(1_000); await t.s.deliver(item.actor, { requestId: t.rid(), text, ...x } as never) }
    const cards = (kind = 'delivery') => t.db.query("SELECT id, status FROM inbox_items WHERE kind = ? ORDER BY rowid").all(kind) as { id: string; status: string }[]
    return { ...t, newItem: (title: string) => t.item(mainId, title), item, tick, say, handIn, cards }
}

describe('words too thin for a question that needs their own word', () => {
    test('put no question away: the question comes with their words and the answer picked beforehand, also when it has a lock', async () => {
        const t = await setup()
        await t.handIn('三屏做好了')
        await t.app.mcp.call('ask_user', t.item.actor, { question: '结账页做好后直接上线并付款吗？', options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        const id = t.cards('decision')[0]!.id
        await t.say('那你上线吧')
        t.db.query("INSERT INTO ask_guesses (namespace, ask_id, queue_id, line_id, question, option_id, option_label, quote, said_at, made_at, would, why) SELECT 'default', ?, id, destination_line_id, 'x', 'a', ?, text, created_at, created_at, 'keep', 'lock:money' FROM line_queue WHERE text = '那你上线吧'").run(`inbox:${id}`, OPTIONS[0]!.label)
        await t.tick(3)
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
        expect((await t.asks())[0]).toMatchObject({ lock: 'money', replied: { words: '那你上线吧' }, guess: { optionId: 'a', quote: '那你上线吧' } })
    })
})

describe('its employee takes a question back', () => {
    async function two() {
        const t = await setup(() => 0)
        for (const question of ['封面用哪一张？\n三张都在报告里。', '封面标题用哪一句？', '要删掉旧图吗？']) await t.app.mcp.call('ask_user', t.item.actor, { question, options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        return { ...t, open: () => t.cards('decision').filter((c) => c.status === 'open').length }
    }
    test('one line in the hand-in with the question and the reason; 撤回 opens it for good', async () => {
        const t = await two()
        await t.handIn('做好了。\n\n- 不用答了：「封面用哪一张？」，规矩里写着用第二张\n')
        await t.tick()
        expect(t.cards('decision').map((c) => c.status)).toEqual(['dismissed', 'open', 'open'])
        expect(t.db.query('SELECT how, ref FROM held_asks').get()).toMatchObject({ how: '他说这题不用答了：规矩里写着用第二张', ref: expect.stringContaining('delivery:') })
        expect((await t.http('POST', '/ask-marks', { op: 'open', ids: [`inbox:${t.cards('decision')[0]!.id}`], requestId: t.rid() })).status).toBe(200)
        await t.handIn('不用答了：「封面用哪一张？」，还是第二张'); await t.tick()
        expect(t.open()).toBe(3)
    })
    test('a question that quotes words itself is taken whole, and the reason holds nothing of it', async () => {
        const t = await setup(() => 0), question = '条款页写着「付费时会说明」，和首页的「免运费」对不上。要不要改条款页？'
        await t.app.mcp.call('ask_user', t.item.actor, { question, options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        await t.handIn(`不用答了：「${question}」，原因：你在另一张卡选了「一起改」，按那个做。`); await t.tick()
        expect(t.cards('decision')).toMatchObject([{ status: 'dismissed' }])
        expect(t.db.query('SELECT how FROM held_asks').get()).toEqual({ how: '他说这题不用答了：你在另一张卡选了「一起改」，按那个做。' })
    })
    test('not without a reason, not when it could be two of them, not one of another item', async () => {
        const t = await two()
        await t.handIn('不用答了：「封面用哪一张？」\n不用答了：「封面」，都行\n不用答了：「没有这一题的」，因为没有'); await t.tick()
        const other = await t.newItem('另一件')
        t.clock.advance(1_000)
        await t.s.deliver(other.actor, { requestId: t.rid(), text: '不用答了：「要删掉旧图吗？」，我自己定了' } as never); await t.tick()
        expect(t.open()).toBe(3)
    })
})

describe('a question that is done as the user said', () => {
    async function asked(judge?: (q: JudgeQuestion) => number) {
        const t = await setup(judge)
        await t.app.mcp.call('ask_user', t.item.actor, { question: '结账页做好、检查通过后，直接上线吗？', options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        const id = t.cards('decision')[0]!.id
        /** The employee marks what the user said, as the note of the round asks for. */
        const mark = async (quote: string) => {
            const q = t.db.query("SELECT id FROM line_queue WHERE text = ? ORDER BY rowid DESC").get(quote) as { id: string }
            t.db.query("INSERT INTO ask_guesses (namespace, ask_id, queue_id, line_id, question, option_id, option_label, quote, said_at, made_at, would, why) SELECT 'default', ?, id, destination_line_id, '结账页做好、检查通过后，直接上线吗？', 'a', ?, text, created_at, created_at, 'keep', 'lock:money' FROM line_queue WHERE id = ?").run(`inbox:${id}`, OPTIONS[0]!.label, q.id)
        }
        return { ...t, id, mark }
    }

    test('put away with the words and the hand-in on record; the employee is told nothing; 撤回 opens it for good', async () => {
        const t = await asked()
        expect(askCode(`inbox:${t.id}`)).toHaveLength(6)
        await t.say('那你上线吧'); await t.mark('那你上线吧')
        await t.handIn('结账页已上线，链接在报告里'); await t.tick()
        expect(t.cards('decision')).toMatchObject([{ status: 'dismissed' }])
        expect(t.db.query("SELECT how, ref FROM held_asks WHERE dedupe_key LIKE 'done:%'").get()).toMatchObject({ how: '你在对话里说过「那你上线吧」，他交付说已经做完：结账页已上线，链接在报告里', ref: expect.stringContaining('message:') })
        expect(t.db.query('SELECT told FROM ask_marks').get()).toEqual({ told: 'closed' })
        expect((await t.http('POST', '/ask-marks', { op: 'open', ids: [`inbox:${t.id}`], requestId: t.rid() })).status).toBe(200)
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
        await t.handIn('结账页已上线'); await t.tick()
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
    })

    test('stays: done without the words of the user, words after that, not done yet, failed, a doubt', async () => {
        const silent = await asked()
        await silent.handIn('结账页已上线'); await silent.tick()
        expect(silent.cards('decision')).toMatchObject([{ status: 'open' }])
        const changed = await asked()
        await changed.say('那你上线吧'); await changed.mark('那你上线吧'); await changed.say('等等，先别上')
        await changed.handIn('结账页已上线'); await changed.tick(2)
        expect(changed.cards('decision')).toMatchObject([{ status: 'open' }])
        for (const [judge, x] of [[() => 0.89, {}], [() => 0.99, { status: 'partial' }], [() => 0.99, { status: 'failed' }]] as const) {
            const t = await asked(judge)
            await t.say('那你上线吧'); await t.mark('那你上线吧')
            await t.handIn('结账页在做', x); await t.tick()
            expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
        }
    })
})

describe('a question that needs the user\'s own word (money, deleting, sending, pushing, data)', () => {
    test('is not taken back by 「已经删了」: they should see what was done without them. Not needed any more: it goes', async () => {
        for (const [why, status] of [['已经删掉了', 'open'], ['图还在用，不用删了', 'dismissed']] as const) {
            const t = await setup(() => 0)
            await t.app.mcp.call('ask_user', t.item.actor, { question: '要删掉旧图吗？', options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
            await t.handIn(`做好了。\n不用答了：「要删掉旧图吗？」，${why}`); await t.tick()
            expect([why, t.cards('decision')[0]!.status]).toEqual([why, status])
        }
    })
})

describe('a question of an item that was closed', () => {
    const HOUR = 3_600_000
    async function closed(by: 'user' | 'employee') {
        const t = await setup(() => 0)
        await t.app.mcp.call('ask_user', t.item.actor, { question: '封面用哪一张？', options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        t.clock.advance(1_000)
        await t.s.update((by === 'user' ? { kind: 'user' } : t.item.actor) as never, { requestId: t.rid(), lineId: t.item.lineId, action: 'close' } as never)
        const wait = async (ms: number) => { t.clock.advance(ms); await t.app.tick(); await Bun.sleep(5) }
        return { ...t, wait }
    }
    test('closed by the user and left alone for three hours: it goes, with the reason; 撤回 opens it for good', async () => {
        const t = await closed('user')
        await t.wait(HOUR * 2)
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
        await t.wait(HOUR + 60_000)
        expect(t.cards('decision')).toMatchObject([{ status: 'dismissed' }])
        expect(t.db.query("SELECT how FROM held_asks WHERE dedupe_key LIKE 'closed:%'").get()).toEqual({ how: '你关掉了这件事，之后没有再答这题' })
        await t.http('POST', '/ask-marks', { op: 'open', ids: [`inbox:${t.cards('decision')[0]!.id}`], requestId: t.rid() })
        await t.wait(HOUR * 5)
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
    })
    test('closed by its employee, or before this was there: it stays', async () => {
        const t = await closed('employee')
        await t.wait(HOUR * 20)
        expect(t.cards('decision')).toMatchObject([{ status: 'open' }])
        const old = await closed('user')
        old.db.query("UPDATE event_cursors SET cursor = ? WHERE consumer = 'desk.closed'").run(old.clock.now())
        await old.wait(HOUR * 20)
        expect(old.cards('decision')).toMatchObject([{ status: 'open' }])
    })
})

describe('cards of what was handed in', () => {
    const states = (t: Awaited<ReturnType<typeof setup>>) => t.cards().map((c) => c.status)
    test('go when the user writes in the item after it, or it hands in again', async () => {
        const t = await setup(() => 0)
        await t.handIn('三屏做好了'); await t.tick()
        expect(states(t)).toEqual(['open'])
        await t.say('第二屏再亮一点'); await t.tick()
        expect(states(t)).toEqual(['done'])
        await t.handIn('第二屏改亮了'); await t.tick(2)
        expect(states(t)).toEqual(['done', 'open'])
        await t.handIn('又改了一版'); await t.tick()
        expect(states(t)).toEqual(['done', 'done', 'open'])
    })
    test('stay: they ask how far it is, send a link, write in another item, or have something to do themselves', async () => {
        const t = await setup(() => 0), other = await t.newItem('另一件')
        await t.handIn('三屏做好了')
        for (const text of ['如何了', 'https://example.com/a', '（Matemind 代转）可以', `如何了${BACKGROUND_MARK}用户的整段原话：如何了。另外海报再亮一点`]) await t.say(text)
        await t.say('颜色换一下', other.lineId); await t.tick(2)
        expect(states(t)).toEqual(['open'])
        const u = await setup(() => 0)
        await u.handIn('要用户处理：重新登录统计账号'); await u.say('报告里的图换一张'); await u.tick()
        expect(states(u)).toEqual(['open'])
    })
    test('what was there before stays as it is', async () => {
        const t = await setup(() => 0)
        await t.handIn('三屏做好了'); await t.say('第二屏再亮一点')
        t.db.query("UPDATE event_cursors SET cursor = (SELECT MAX(id) FROM line_events) WHERE consumer = 'desk.stale'").run()
        await t.tick(3)
        expect(states(t)).toEqual(['open'])
    })
})

describe('who sent the work out takes a question of it back', () => {
    const Q = { money: '出图需要 6,000 积分，余额只有 1,200。要不要先充值再出图？', deploy: '官网页脚年份已改好。要不要现在部署到官网？' }
    /** An employee, a clone it sent out, and what the clone asked. */
    async function world() {
        const t = await setup(() => 0), { mainId, session } = await t.employee('emp2'), main = () => t.s.actorForSession(session.id)!
        const { lineId } = await t.s.open(main(), { kind: 'clone', requestId: t.rid(), title: '实跑', brief: '实跑', message: { text: '实跑' } } as never)
        await t.s.drain()
        const clone = t.s.actorForSession(t.s.line(lineId)!.current_session_id!)!
        const ask = async (question: string, who = clone) => void await t.app.mcp.call('ask_user', who, { question, options: OPTIONS, request_id: t.rid(), force: true, force_reason: 'x' })
        const deliver = async (who: typeof clone, text: string) => { t.clock.advance(1_000); await t.s.deliver(who, { requestId: t.rid(), text } as never); await t.tick() }
        const status = () => t.cards('decision').map((c) => c.status)
        return { ...t, mainId, main, lineId: lineId as string, clone, ask, deliver, status }
    }
    test('the clone itself, though it hands in to its sender and not to the user', async () => {
        const t = await world()
        await t.ask(Q.money)
        await t.deliver(t.clone, `测完了。\n不用答了：「${Q.money}」，测试时误发了，内容是编的`)
        expect(t.status()).toEqual(['dismissed'])
    })
    test('its sender, also after the clone is closed; the reason is on record, 撤回 opens it, and nothing says that the user answered or closed it', async () => {
        const t = await world()
        await t.ask(Q.money); await t.ask(Q.deploy)
        await t.s.update(t.main(), { requestId: t.rid(), lineId: t.lineId, action: 'close', force: true })
        await t.deliver(t.main(), `收回两张。\n不用答了：「出图需要 6,000 积分」，分身测试时误发，内容是编的\n- 不用答了：「${Q.deploy}」，测试时误发了部署的题，没有要部署`)
        expect(t.status()).toEqual(['dismissed', 'dismissed'])
        expect(t.db.query('SELECT how, ref, dedupe_key FROM held_asks ORDER BY rowid').all()).toMatchObject([{ how: '他说这题不用答了：分身测试时误发，内容是编的', ref: expect.stringContaining('delivery:'), dedupe_key: expect.stringMatching(/^dropped:/) }, { dedupe_key: expect.stringMatching(/^dropped:/) }])
        expect(t.db.query("SELECT count(*) AS n FROM line_events WHERE type = 'user_decision'").get()).toEqual({ n: 0 })
        const marked = () => (t.db.query("SELECT actor FROM line_events WHERE type = 'ask_marked' AND dedupe_key IS NULL ORDER BY id").all() as { actor: string }[]).map((e) => e.actor)
        expect(marked()).toEqual(['system:desk', 'system:desk'])
        expect(t.db.query("SELECT count(*) AS n FROM outbox WHERE topic = 'inbox.answered'").get()).toEqual({ n: 0 })
        expect(t.db.query("SELECT count(*) AS n FROM inbox_items WHERE json_extract(payload, '$.answer') IS NOT NULL").get()).toEqual({ n: 0 })
        expect((await t.http('POST', '/ask-marks', { op: 'open', ids: [`inbox:${t.cards('decision')[0]!.id}`], requestId: t.rid() })).status).toBe(200)
        expect(t.status()).toEqual(['open', 'dismissed'])
        expect(marked().at(-1)).toBe('user')
    })
    test('the same question asked for real afterwards reaches the user; the clone hears that it was taken back, not that the user closed it', async () => {
        const t = await world()
        await t.ask(Q.deploy)
        await t.deliver(t.main(), `不用答了：「${Q.deploy}」，问早了，还没测完`)
        const notes = () => t.kernel.roundNotes!.note(t.lineId, 'round-x')
        const note = notes()
        expect(note).toContain('派活的人替你收回了下面的问题')
        expect(note).toContain('问早了，还没测完')
        expect(note).not.toContain('用户关掉了')
        await t.ask(Q.deploy)
        expect(t.status()).toEqual(['dismissed', 'open'])
    })
    test('not a question of another employee, nor of what the user opened under this one; and not when the step was taken without them', async () => {
        const t = await world()
        await t.ask('封面标题用哪一句？', t.item.actor)
        const own = await t.s.open({ kind: 'user' }, { kind: 'clone', requestId: t.rid(), parentId: t.mainId, upstream: 'user', title: '用户的事', brief: 'x', message: { text: 'x' } } as never)
        await t.s.drain()
        await t.ask('首页放哪一张图？', t.s.actorForSession(t.s.line(own.lineId)!.current_session_id!)!)
        await t.ask(Q.money)
        await t.deliver(t.main(), `不用答了：「封面标题用哪一句？」，用第一句\n不用答了：「首页放哪一张图？」，用第一张\n不用答了：「${Q.money}」，测试时误发，已经充值好了`)
        expect(t.status()).toEqual(['open', 'open', 'open'])
    })
    test('what only says that the card was a mistake is no step taken', () => {
        for (const why of ['测试时误发了部署卡', '误发的充值题，不用管', '内容是编的，没有充值']) expect([why, tookStep(why)]).toEqual([why, false])
        for (const why of ['已经部署了', '误发，已经充值好了']) expect([why, tookStep(why)]).toEqual([why, true])
    })
})
