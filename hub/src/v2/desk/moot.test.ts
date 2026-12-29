/** One answer may leave the other questions of the same employee without a point. The cards are made up. */
import { describe, expect, test } from 'bun:test'
import { listHeld } from './gate'
import { askCode } from './guesses'
import { lockOf } from './locks'
import { AGAIN, NEEDLESS, sameThing, voids } from './moot'
import { DECIDE, deskApp } from './testkit'

const card = (question: string, ...labels: string[]) => ({ question, why: null, options: labels.map((label, i) => ({ id: `o${i}`, label, recommended: i === 0 })), lock: lockOf(question, labels) })
const by = (question: string | null, label: string | null, words = label ?? '') => ({ question, label, words })

describe('the rules alone', () => {
    const LOGIN = card('短视频平台怎么登录？', '扫码', '导出 cookie 给你')
    test('a question that costs nothing goes on the word of its employee; words that ask or set a condition settle nothing', () => {
        const back = card('封底用哪张？', '雪夜', '海边')
        expect(voids(back, by('要不要封底？', '不要封底'))).toEqual({ ok: true })
        expect(voids(back, by('要不要封底？', null, '封底是不是可以不要'))).toEqual({ ok: false, why: 'unsure' })
        expect(voids(back, by(null, null, '颜色再深一点'))).toEqual({ ok: false, why: 'other' })
        expect(voids(back, by(null, null, '封底不做了'))).toEqual({ ok: true })
    })
    test('sending, money, deleting, access: only a plain no to that step, or 「我自己来」', () => {
        expect(voids(LOGIN, by('短视频平台谁来发？', '我自己发，你只出文案（账号不经手）'))).toEqual({ ok: true })
        expect(voids(LOGIN, by('短视频平台谁来发？', '给登录态，你全自动发')).ok).toBe(false)
        const pay = card('投放预算定多少？', '投 100 美元', '投 200 美元')
        expect(voids(pay, by('这批短片要不要投放？', '先不投放')).ok).toBe(false) // nothing but the step in common: in doubt it stays
        expect(voids(card('这批短片投放多少？', '投 100 美元', '投 200 美元'), by('这批短片要不要投放？', '先不投放'))).toEqual({ ok: true })
        expect(voids(pay, by('标题改哪一版？', '不改标题')).ok).toBe(false)
        const open = card('示例代码什么时候公开到公开仓库？', '补图后公开', '现在公开')
        expect(voids(open, by('示例代码的图用谁的脸？', '先不放图')).ok).toBe(false)
        expect(voids(open, by('示例代码要不要公开？', '先不公开'))).toEqual({ ok: true })
        // A yes to the same step elsewhere is no reason: what it covers is for the user to say.
        expect(voids(card('先做第 1、2 项并上线吗？', '做完就上线', '先不上'), by('先修第 1、2 项并上线吗？', '修好就上线')).ok).toBe(false)
    })
    test('the same question once more: the same step, thing and amount', () => {
        expect(sameThing(card('结账页的修改今天上线吗？', '上线', '先不上'), card('结账页的修复测过了，上线吗？', '上线', '再等等'))).toBe(true)
        expect(sameThing(card('结账页给 3 个人试用吗？', '给', '不给'), card('结账页给 12 个人试用吗？', '给', '不给'))).toBe(false)
        expect(sameThing(card('结账页的修改今天上线吗？', '上线', '先不上'), card('首页的动画现在上线吗？', '上线', '先不上'))).toBe(false)
        // The words differ, the thing does not. Neither names a step, and a remark of an option (「不公开推广」) is none.
        expect(sameThing(card('二楼座位怎么处理？', '首版不放', '只放「提前预订」', '放进套餐'), card('二楼座位要不要放进首版菜单？', '首版不放，以后再看', '不写进页面（只口头说）', '照放'))).toBe(true)
        // One reaches further than the other: two things and one of them, or 「另外几份」 beside it.
        expect(sameThing(card('做同款的直达链接和示例照，什么时候上线？', '现在', '再等'), card('做同款的直达链接什么时候上线？', '现在', '再等'))).toBe(false)
        expect(sameThing(card('菜单和另外几份海报要不要同步改成新店名？', '先改官网', '一次全改'), card('菜单和英文版菜单要一起改成新店名吗？', '一起改', '先不改'))).toBe(false)
        // Another amount in the options, or other steps in them.
        expect(sameThing(card('下一版按哪个场景重做？', '甲，3 万积分', '乙，3 万积分'), card('下一版按哪个场景重做好？', '甲', '乙'))).toBe(false)
        expect(sameThing(card('去年活动海报怎么处理？', '删掉', '留着'), card('去年活动海报怎么处理好？', '挂首页', '留着'))).toBe(false)
        expect(sameThing(card('旧封面图要删掉吗？', '删', '留着'), card('旧封面图要公开吗？', '公开', '先不'))).toBe(false)
    })
})

async function desk() {
    const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('E'), x = await t.item(mainId, '读书会报名页')
    const online = async (sid: string) => { await t.rt.sessionOnline(sid); await t.s.drain() }
    const end = async (sid = x.sessionId) => { const r = t.runner.lastRound(sid); await t.rt.roundReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: r.roundId }); await t.s.drain() }
    await online(x.sessionId); await end()
    const report = (id: string, question: string, ...options: string[]) => { t.report(id, `报告 ${id}`, DECIDE(question, ...options), { sessionId: x.sessionId }); t.clock.advance(1000) }
    const of = async (question: string) => (await t.asks()).find((a) => a.question === question)
    const pick = async (question: string, n: number, more: object = {}) => { const a = (await of(question))!; t.clock.advance(1000); const r = await t.http('POST', `/asks/${encodeURIComponent(a.id)}/answer`, { optionId: a.options[n - 1]!.id, requestId: t.rid(), ...more }); await t.s.drain(); await t.app.tick(); await t.s.drain(); return { id: a.id, status: r.status } }
    const got = (sid = x.sessionId) => t.runner.lastRound(sid).items.at(-1)!.text
    const mark = async (id: string, quote: string, option = NEEDLESS, actor: unknown = x.actor) => (await t.app.mcp.call('ask_answered', actor as never, { ask: askCode(id), option, quote, request_id: t.rid() })).body as { code?: string; message?: string; next?: string }
    const open = async () => (await t.asks()).map((a) => a.question)
    const state = async (id: string) => (await t.http('GET', `/asks/state?ids=${encodeURIComponent(id)}`)).body.items[0]
    return { ...t, reportOf: t.report, mainId, x, online, end, report, of, pick, got, mark, open, state }
}
const PHONE = ['报名表要收手机号吗？', '收', '不收'] as const, SMS = ['几点提醒？', '上午 9 点', '开场前 1 小时'] as const

describe('the turn that brings an answer', () => {
    test('has the other open questions of its employee under it; none open, no note', async () => {
        const t = await desk()
        t.report('R1', ...PHONE); t.report('R2', ...SMS)
        const sms = (await t.of(SMS[0]))!.id
        await t.pick(PHONE[0], 2)
        expect(t.got()).toContain('用户刚定了：「报名表要收手机号吗？」→「不收」'); expect(t.got()).toContain(`- ${askCode(sms)} 几点提醒？`)
        await t.end(); await t.pick(SMS[0], 1)
        expect(t.got()).not.toContain('用户刚定了')
    })
    test('a marked one goes, with the reason for the user; nothing is approved, and 找回 opens it for good', async () => {
        const t = await desk()
        t.report('R1', ...PHONE); t.report('R2', ...SMS)
        const sms = (await t.of(SMS[0]))!.id
        await t.pick(PHONE[0], 2)
        const r = await t.mark(sms, '不收')
        expect(r.message).toContain('已经从用户的卡上拿掉'); expect(r.next).toContain('没有得到批准')
        expect(await t.open()).toEqual([])
        expect(await t.state(sms)).toMatchObject({ state: 'closed', why: '因为你选了「不收」，这题不用答了' })
        expect((await t.http('GET', '/items/-/asks?reports=R2')).body.items[0]).toMatchObject({ id: sms, answer: '不用定了' })
        expect(listHeld(t.kernel)).toMatchObject([{ question: SMS[0], how: '因为你选了「不收」，这题不用答了' }])
        const held = async () => (await t.http('GET', '/asks/held')).body.items
        expect(await held()).toMatchObject([{ itemId: t.x.lineId, askId: sms, how: '因为你选了「不收」，这题不用答了' }])
        // Not an answer of the user anywhere.
        expect(t.db.query("SELECT COUNT(*) AS n FROM report_ask_answers WHERE report_id = 'R2'").get()).toEqual({ n: 0 })
        await t.http('POST', '/ask-marks', { op: 'open', ids: [sms], requestId: t.rid() })
        expect(await t.open()).toEqual([SMS[0]]); expect((await held())[0].askId).toBeUndefined()
        expect((await t.mark(sms, '不收')).message).not.toContain('已经从用户的卡上拿掉'); expect(await t.open()).toEqual([SMS[0]])
    })
    test('the user takes the answer back: what it made needless is asked again', async () => {
        const t = await desk()
        t.report('R1', ...PHONE); t.report('R2', ...SMS)
        const sms = (await t.of(SMS[0]))!.id, { id } = await t.pick(PHONE[0], 2)
        await t.mark(sms, '不收')
        await t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId: t.rid() })
        expect((await t.open()).sort()).toEqual([PHONE[0], SMS[0]].sort())
    })
    test('asked on the ground of the answer before: it goes too, though it came later', async () => {
        const t = await desk()
        const ask = async (question: string, ...labels: string[]) => { await t.app.mcp.call('ask_user', t.x.actor, { question, options: labels.map((label, i) => ({ id: 'abc'[i]!, label })), request_id: t.rid(), force: true, force_reason: 'x' }); t.clock.advance(1000) }
        await ask('活动作品在短视频平台谁来发？', '给登录态，你全自动发', '我自己发，你只出文案')
        const { id } = await t.pick('活动作品在短视频平台谁来发？', 1)
        await t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId: t.rid() }); await t.pick('活动作品在短视频平台谁来发？', 2)
        // Still in the turn of the first answer.
        await ask('短视频平台怎么登录？', '扫码', '导出 cookie 给你')
        const login = (await t.of('短视频平台怎么登录？'))!.id
        await t.end()
        expect(t.got()).toContain(askCode(login))
        expect((await t.mark(login, '我自己发')).message).toContain('已经从用户的卡上拿掉')
        expect(await t.open()).toEqual([])
        expect(t.db.query("SELECT status FROM inbox_items WHERE id = ?").get(login.slice(6))).toEqual({ status: 'dismissed' })
    })
    test('refused: words that are not in the answer, a step that needs the user, another turn, a code that is not open', async () => {
        const t = await desk()
        t.report('R1', ...PHONE); t.report('R2', '活动页现在上线吗？', '上线', '先不上'); t.report('R3', ...SMS)
        const live = (await t.of('活动页现在上线吗？'))!.id, sms = (await t.of(SMS[0]))!.id
        await t.pick(PHONE[0], 2)
        expect((await t.mark(sms, '都不要了')).code).toBe('invalid_input')
        expect((await t.mark(live, '不收')).message).toContain("needs the user's own word")
        expect((await t.mark('report:x:0', '不收')).code).toBe('not_found')
        await t.end()
        expect((await t.mark(sms, '不收')).code).toBe('invalid_input')
        expect((await t.open()).sort()).toEqual([SMS[0], '活动页现在上线吗？'].sort())
    })
    test('a question of another helper of the item is not read again: only who asked knows what it is for', async () => {
        const t = await desk()
        const { lineId } = await t.s.open(t.x.actor as never, { kind: 'clone', requestId: 'sub', title: '子项', brief: '子项', message: { text: '子项' } } as never); await t.s.drain()
        t.report('R1', ...PHONE); t.report('R2', ...SMS)
        t.report('R9', '海报用哪张？', '甲', '乙')
        t.db.query("UPDATE reports SET session_id = ? WHERE id = 'R9'").run(t.s.line(lineId)!.current_session_id)
        const before = (await t.of('海报用哪张？'))!
        await t.pick(PHONE[0], 2)
        expect(t.got()).not.toContain('海报用哪张'); expect((await t.mark(before.id, '不收')).code).toBe('invalid_input')
        expect(before.lineId).toBe(lineId as string)
        expect((before as { itemId?: string }).itemId).toBe(t.x.lineId)
    })
    test('words in the dialogue: a plain no settles the others, a remark does not', async () => {
        const t = await desk()
        t.report('R2', ...SMS)
        const sms = (await t.of(SMS[0]))!.id, say = async (text: string) => { t.clock.advance(1000); await t.s.post({ kind: 'user' }, { requestId: t.rid(), to: [t.x.lineId], kind: 'message', text, workLineId: t.x.lineId }); await t.s.drain() }
        await say('字再大一点'); expect(t.got()).toContain('option 填 99')
        expect((await t.mark(sms, '字再大一点')).code).toBe('conflict'); await t.end()
        await say('提醒不做了')
        await t.mark(sms, '提醒不做了')
        expect(await t.state(sms)).toMatchObject({ state: 'closed', why: '因为你说了「提醒不做了」，这题不用答了' })
    })
})

test('asked once more in other words: the older one goes into the newer, and only the same step on the same thing', async () => {
    const t = await desk()
    t.report('R1', '结账页的修改今天上线吗？', '上线', '先不上'); t.report('R2', '首页的动画现在上线吗？', '上线', '先不上')
    const old = (await t.of('结账页的修改今天上线吗？'))!.id, other = (await t.of('首页的动画现在上线吗？'))!.id
    const r = (await t.app.mcp.call('ask_user', t.x.actor, { question: '结账页的修复测过了，上线吗？', options: [{ id: 'a', label: '上线' }, { id: 'b', label: '再等等' }], request_id: t.rid(), force: true, force_reason: 'x' })).body as { next?: string }
    expect(r.next).toContain(`- ${askCode(old)} `); expect(r.next).not.toContain(askCode(other))
    expect((await t.mark(other, '结账页的修复测过了', AGAIN)).code).toBe('conflict')
    expect((await t.mark(old, '结账页的修复测过了', AGAIN)).message).toContain('已经从用户的卡上拿掉')
    expect((await t.open()).sort()).toEqual(['首页的动画现在上线吗？', '结账页的修复测过了，上线吗？'].sort())
    expect(await t.state(old)).toMatchObject({ state: 'closed', why: expect.stringContaining('后来又问了一次') })
})

describe('the same question of a helper', () => {
    async function two(done: boolean) {
        const t = await desk(), { lineId } = await t.s.open(t.x.actor as never, { kind: 'clone', requestId: 'sub', title: '查修复', brief: '查修复', message: { text: '查修复' } } as never); await t.s.drain()
        const helper = t.s.line(lineId)!.current_session_id!, actor = t.s.actorForSession(helper)
        await t.online(helper)
        t.reportOf('H1', '修好了', DECIDE('结账页的修改哪天上线？', '现在上线', '先不上'), { sessionId: helper }); t.reportOf('H2', '另一处', DECIDE('首页的动画哪天上线？', '现在上线', '先不上'), { sessionId: helper }); t.clock.advance(1000)
        const old = (await t.of('结账页的修改哪天上线？'))!, other = (await t.of('首页的动画哪天上线？'))!
        if (done) { await t.s.deliver(actor as never, { requestId: 'd', text: '修好了' } as never); await t.s.drain(); t.db.query("UPDATE work_lines SET status = 'closed' WHERE id = ?").run(lineId as string) }
        const ask = async (question: string, actor: unknown = t.x.actor) => (await t.app.mcp.call('ask_user', actor as never, { question, options: [{ id: 'a', label: '现在上线' }, { id: 'b', label: '先不上' }], request_id: t.rid(), force: true, force_reason: 'x' })).body as { next?: string; inbox_item_id?: string }
        return { ...t, helper, helperLine: lineId as string, old, other, ask }
    }
    test('stands before the one who asks it again, with whose it was; confirmed, the older one goes into the newer and nothing is approved', async () => {
        const t = await two(true), r = await t.ask('结账页的修复测过了，现在上线吗？')
        expect(r.next).toContain(`- ${askCode(t.old.id)} 结账页的修改哪天上线？（分身问的）`); expect(r.next).not.toContain(askCode(t.other.id))
        const went = await t.mark(t.old.id, '结账页的修复测过了', AGAIN)
        expect(went.message).toContain('已经从用户的卡上拿掉'); expect(went.next).toContain('没有得到批准')
        expect((await t.open()).sort()).toEqual(['结账页的修复测过了，现在上线吗？', '首页的动画哪天上线？'].sort())
        expect(t.db.query('SELECT COUNT(*) AS n FROM report_ask_answers').get()).toEqual({ n: 0 })
        await t.http('POST', '/ask-marks', { op: 'open', ids: [t.old.id], requestId: t.rid() })
        expect(await t.open()).toHaveLength(3)
    })
    test('not confirmed, both stay; another thing is refused also when it is marked', async () => {
        const t = await two(true); await t.ask('结账页的修复测过了，现在上线吗？')
        expect((await t.mark(t.other.id, '结账页的修复测过了', AGAIN)).message).toContain('do not ask for the same step'); expect(await t.open()).toHaveLength(3)
    })
    test('a helper that still works hears that its question was not approved, with its next turn; nobody is woken', async () => {
        const t = await two(false); await t.ask('结账页的修复测过了，现在上线吗？'); await t.mark(t.old.id, '结账页的修复测过了', AGAIN)
        await t.s.drain(); await t.app.tick(); await t.s.drain()
        expect(t.queued(t.helperLine).filter((q) => /结账页的修复/.test(q.text) && q.status === 'pending')).toEqual([])
        expect(t.app.kernel.roundNotes!.note(t.helperLine, 'r-next')).toContain('它们没有得到批准')
        expect(t.app.kernel.roundNotes!.note(t.x.lineId, 'r-other')).not.toContain('它们没有得到批准')
    })
    test('a helper is not shown what the one above it asked', async () => {
        const t = await two(false); await t.ask('结账页的样式测过了，现在上线吗？')
        const r = await t.ask('结账页的样式改好了，现在上线吗？', t.s.actorForSession(t.helper))
        expect(r.next ?? '').not.toContain('样式测过了')
    })
})
