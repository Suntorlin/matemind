import { describe, expect, test } from 'bun:test'
import { ApiErrorSchema, DESK_ROUTES } from '@matemind/protocol/v2'
import { askedAgain, sameAsked } from './older'
import { DECIDE, deskApp } from './testkit'

const DIRECTION = ['固定规则：《纸船醒了》3 部（羊 / 鱼 / 喜鹊）', '固定人物：同一对母女的三个夏天', '固定主题：“今年去不去海边”，三家人三种结局']
const AGAIN = ['固定规则：《纸船醒了》3 部，羊 / 鱼 / 喜鹊', '固定人物：同一对母女的三个夏天，脚本重写', '固定主题：“今年去不去海边”，三家人三种结局，脚本重写']

async function desk() {
    const t = await deskApp({ gate: 'off' })
    const { mainId } = await t.employee('emp1')
    const item = await t.item(mainId, '改首页')
    const mark = (op: string, ids: string[], more: object = {}, requestId = t.rid()) => t.http('POST', '/ask-marks', { op, ids, requestId, ...more })
    const list = async () => (await t.http('GET', '/asks')).body as { items: any[]; later: any[] }
    const askUser = async (question = '先看哪块？') => `inbox:${((await t.app.mcp.call('ask_user', item.actor, { question, options: [{ id: 'a', label: '甲（推荐：少一步）' }, { id: 'b', label: '乙' }], request_id: t.rid() })).body as any).inbox_item_id}`
    /** Everything that could wake the employee or count as the user's choice. */
    const traces = () => ({
        queue: (t.db.query('SELECT count(*) AS n FROM line_queue').get() as any).n, outbox: (t.db.query("SELECT count(*) AS n FROM outbox WHERE topic IN ('desk.say','inbox.answered')").get() as any).n,
        answers: (t.db.query('SELECT count(*) AS n FROM report_ask_answers').get() as any).n, decisions: (t.db.query('SELECT count(*) AS n FROM decision_records').get() as any).n, rounds: (t.db.query('SELECT count(*) AS n FROM line_rounds').get() as any).n,
    })
    return { ...t, mainId, item, mark, list, askUser, traces }
}

describe('不用定了', () => {
    test('a whole report at once: off the list, no answer, nobody is woken; 撤回 brings all of it back', async () => {
        const t = await desk()
        t.report('R1', '方案', [DECIDE('用哪个？', '甲（推荐）', '乙'), DECIDE('先后？', '先甲', '先乙')].join('\n'), { sessionId: t.item.sessionId })
        const ids = (await t.list()).items.map((a) => a.id), before = t.traces()
        const res = await t.mark('close', ids)
        expect(DESK_ROUTES.askMark.response.safeParse(res.body).success).toBe(true)
        expect(res.body.changed).toEqual(ids)
        await t.s.tick(); await t.s.drain()
        expect((await t.list()).items).toEqual([])
        expect(t.traces()).toEqual(before)
        expect((await t.http('GET', `/items/${t.item.lineId}/asks?reports=R1`)).body.items.map((a: any) => a.answer)).toEqual(['不用定了', '不用定了'])
        // An old page that still shows it cannot answer it by accident.
        expect((await t.http('POST', `/asks/${encodeURIComponent(ids[0])}/answer`, { note: '好', requestId: t.rid() })).status).toBe(409)
        await t.mark('open', ids)
        expect((await t.list()).items.map((a) => a.id)).toEqual(ids)
        expect(t.traces()).toEqual(before)
    })
    test('a question of ask_user too, also back through the 撤回 of an answer', async () => {
        const t = await desk(), id = await t.askUser(), before = t.traces()
        expect((await t.mark('close', [id])).status).toBe(200)
        expect((await t.list()).items).toEqual([])
        expect(t.db.query('SELECT status FROM inbox_items WHERE id = ?').get(id.slice(6))).toEqual({ status: 'dismissed' })
        expect(t.traces()).toEqual(before)
        await t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId: t.rid() })
        expect((await t.list()).items.map((a) => a.id)).toEqual([id])
    })
    test('answered meanwhile: left out; nothing left is refused; the same request twice is one', async () => {
        const t = await desk(), a = await t.askUser('一？'), b = await t.askUser('二？')
        await t.http('POST', `/asks/${encodeURIComponent(a)}/answer`, { optionId: 'a', requestId: t.rid() })
        expect((await t.mark('close', [a, b], {}, 'same')).body).toEqual({ ok: true, changed: [b], decided: [a] })
        expect((await t.mark('close', [a, b], {}, 'same')).body.changed).toEqual([b])
        // Nothing left to put away is no failure: the answer stands, and nothing is written.
        const before = t.traces()
        expect((await t.mark('close', [a])).body).toEqual({ ok: true, changed: [], decided: [a] })
        expect((await t.mark('later', [a], { until: t.clock.now() + 1000 })).body).toEqual({ ok: true, changed: [], decided: [a] })
        expect(t.traces()).toEqual(before)
        // Closed in another tab: it is as the user wants it, and 撤回 still works.
        expect((await t.mark('close', [b])).body.changed).toEqual([b])
        expect((await t.mark('open', [b])).body.changed).toEqual([b])
    })
    test('the employee reads it with the next thing it gets, once, and hears it when it is open again', async () => {
        const t = await desk()
        t.report('R1', '方案', DECIDE('用哪个？', '甲（推荐）', '乙'), { sessionId: t.item.sessionId })
        const id = (await t.list()).items[0].id
        const asks = t.app.kernel.roundNotes!
        await t.mark('close', [id])
        expect(asks.note(t.mainId, 'x')).toBe('') // not its question
        const said = asks.note(t.item.lineId, 'round-1')
        expect(said).toContain('《方案》：用哪个？')
        expect(said).toContain('不是同意任何选项')
        expect(asks.note(t.item.lineId, 'round-1')).toBe(said) // sent again: the same words
        expect(asks.note(t.item.lineId, 'round-2')).toBe('')
        await t.mark('open', [id])
        expect(asks.note(t.item.lineId, 'round-3')).toContain('又打开了')
        expect(asks.note(t.item.lineId, 'round-4')).toBe('')
    })
    test('it goes under the words of a real round', async () => {
        const t = await desk(), emp = await t.employee('emp2')
        t.report('R2', '另一份', DECIDE('发不发？', '发', '不发'), { sessionId: emp.session.id })
        await t.mark('close', [(await t.list()).items[0].id])
        await t.s.post({ kind: 'user' }, { requestId: 'p1', to: [emp.mainId], kind: 'message', text: '进度如何', workLineId: emp.mainId } as never)
        await t.s.tick(); await t.s.drain()
        expect(t.runner.lastRound(emp.session.id).items[0]!.text).toMatch(/^进度如何\n\n【背景】\n用户关掉了下面的问题[\s\S]*《另一份》：发不发？$/)
    })
})

describe('a question its employee took out of the report', () => {
    const edit = (t: Awaited<ReturnType<typeof desk>>, markdown: string) => { t.clock.advance(6000); t.db.query("UPDATE reports SET markdown = ?, updated_at = ? WHERE id = 'R1'").run(markdown, t.clock.now()) }
    async function two() {
        const t = await desk()
        t.report('R1', '麻薯', [DECIDE('质感可以吗？', '可以', '再改'), DECIDE('用哪个颜色？', '奶油', '薄荷')].join('\n'), { sessionId: t.item.sessionId })
        const [first, second] = (await t.list()).items.map((a) => a.id) as [string, string]
        return { ...t, first, second, fact: { reportId: 'R1', title: '麻薯', employeeId: 'emp1' } }
    }
    test('不用定了 and 先放着 succeed, alone and among others; what is said of it is on record', async () => {
        const t = await two()
        edit(t, DECIDE('质感可以吗？', '可以', '再改'))
        const gone = { id: t.second, ...t.fact, updatedAt: t.clock.now() }, until = t.clock.now() + 3_600_000
        const one = await t.mark('close', [t.second])
        expect([one.status, one.body]).toEqual([200, { ok: true, changed: [], gone: [gone] }])
        expect(DESK_ROUTES.askMark.response.safeParse(one.body).success).toBe(true)
        expect((await t.mark('later', [t.second], { until })).body).toEqual({ ok: true, changed: [], gone: [gone] })
        expect((await t.mark('open', [t.second])).body).toEqual({ ok: true, changed: [], gone: [gone] })
        expect((await t.mark('close', [t.second, t.first])).body).toEqual({ ok: true, changed: [t.first], gone: [gone] })
        expect((await t.list()).items).toEqual([])
        // Nothing was written for it: when the employee asks it again, it is asked.
        edit(t, DECIDE('用哪个颜色？', '奶油', '薄荷'))
        expect((await t.list()).items.map((a) => a.id)).toEqual([t.second])
    })
    test('a report without any question left still says whose it is; a deleted one and a number nobody knows say less', async () => {
        const t = await two()
        edit(t, '# 都定了')
        expect((await t.mark('close', [t.first])).body.gone).toEqual([{ id: t.first, ...t.fact, updatedAt: t.clock.now() }])
        t.db.query("DELETE FROM reports WHERE id = 'R1'").run()
        expect((await t.mark('close', [t.first, 'inbox:none'])).body.gone).toEqual([{ id: t.first, reportId: 'R1', title: null, employeeId: null, updatedAt: null }, { id: 'inbox:none', reportId: null, title: null, employeeId: null, updatedAt: null }])
    })
    test('an answer is refused with the same facts, and in words that name the thing', async () => {
        const t = await two()
        edit(t, DECIDE('质感可以吗？', '可以', '再改'))
        const res = await t.http('POST', `/asks/${encodeURIComponent(t.second)}/answer`, { note: '奶油', requestId: t.rid() })
        expect([res.status, res.body]).toEqual([404, { ok: false, code: 'not_found', message: '报告更新过，里面没有这道题了，你的选择没记下。', gone: { id: t.second, ...t.fact, updatedAt: t.clock.now() } }])
        expect(ApiErrorSchema.safeParse(res.body).success).toBe(true)
        for (const path of ['reopen', 'mute']) expect((await t.http('POST', `/asks/${encodeURIComponent(t.second)}/${path}`, { requestId: t.rid() })).body.message).toStartWith('报告更新过，里面没有这道题了，')
    })
})

describe('the same question in two reports of one item', () => {
    const COLOR = '麻薯用哪个颜色？'
    async function pair() {
        const t = await desk()
        t.report('A', '毛绒风格', DECIDE(COLOR, '奶油米：最像麻薯', '薄荷绿', '雾蓝'), { sessionId: t.item.sessionId })
        t.clock.advance(1000)
        t.report('B', '重做一版', [DECIDE('这个质感可以吗？', '可以', '再改'), DECIDE(COLOR, '奶油：背景要调深', '保持灰白')].join('\n'), { sessionId: t.item.sessionId })
        const all = (await t.list()).items, a = all.find((x) => x.reportId === 'A'), b = all.find((x) => x.reportId === 'B' && x.question === COLOR)
        const answer = (id: string, body: object) => t.http('POST', `/asks/${encodeURIComponent(id)}/answer`, { ...body, requestId: t.rid() })
        t.clock.advance(1000)
        return { ...t, a, b, answer, state: async (...ids: string[]) => (await t.http('GET', `/asks/state?ids=${encodeURIComponent(ids.join())}`)).body.items }
    }
    test('answered in one: the other stays open and says what was picked, or said; 撤回 takes the hint away', async () => {
        const t = await pair(), of = async () => (await t.list()).items.find((x) => x.id === t.b.id)
        expect((await of()).said).toBeUndefined()
        await t.answer(t.a.id, { optionId: t.a.options[0].id })
        expect(await of()).toMatchObject({ id: t.b.id, said: { reportId: 'A', title: '毛绒风格', answer: '奶油米：最像麻薯', picked: true, at: t.clock.now() } })
        expect(DESK_ROUTES.askList.response.safeParse(await t.list()).success).toBe(true)
        expect((await t.answer(t.b.id, { optionId: t.b.options[1].id })).status).toBe(200) // another choice is free
        await t.http('POST', `/asks/${encodeURIComponent(t.b.id)}/reopen`, { requestId: t.rid() })
        await t.http('POST', `/asks/${encodeURIComponent(t.a.id)}/reopen`, { requestId: t.rid() })
        expect((await of()).said).toBeUndefined()
        await t.answer(t.a.id, { note: '都行' })
        expect((await of()).said).toMatchObject({ answer: '都行', picked: false })
    })
    test('taken out of the report: the hub still knows what the user said to it elsewhere, and what became of every question', async () => {
        const t = await pair(), first = (await t.list()).items.find((x) => x.reportId === 'B' && x.id !== t.b.id).id
        await t.answer(t.a.id, { optionId: t.a.options[0].id })
        await t.mark('later', [first], { until: t.clock.now() + 60_000 })
        expect(await t.state(t.a.id, t.b.id, first)).toEqual([{ id: t.a.id, state: 'answered', answer: '奶油米：最像麻薯' }, { id: t.b.id, state: 'open' }, { id: first, state: 'later' }])
        await t.mark('close', [first])
        t.clock.advance(5000)
        t.db.query("UPDATE reports SET markdown = ?, updated_at = ? WHERE id = 'B'").run(DECIDE('这个质感可以吗？', '可以', '再改'), t.clock.now())
        const [gone, closed] = await t.state(t.b.id, first)
        expect(gone).toMatchObject({ state: 'gone', gone: { reportId: 'B', employeeId: 'emp1', updatedAt: t.clock.now(), said: { title: '毛绒风格', answer: '奶油米：最像麻薯' } } })
        expect(closed).toEqual({ id: first, state: 'closed' })
        expect(DESK_ROUTES.askStates.response.safeParse({ items: [gone, closed] }).success).toBe(true)
        expect((await t.answer(t.b.id, { note: '灰白' })).body.gone.said.answer).toBe('奶油米：最像麻薯')
    })
    test('another item, another number and a short question about something else do not count', async () => {
        const t = await pair(), two = await t.employee('emp2')
        t.report('C', '别人的', DECIDE(COLOR, '奶油米：最像麻薯', '雾蓝'), { sessionId: two.session.id })
        await t.answer(t.a.id, { optionId: t.a.options[0].id })
        expect((await t.list()).items.find((x) => x.reportId === 'C').said).toBeUndefined()
        const same = (a: string, b: string, x = ['甲'], y = ['乙']) => sameAsked({ question: a, options: x }, { question: b, options: () => y })
        expect([same('广告先投 100 美元吗？', '广告先投 200 美元吗？'), same('怎么定？', '怎么定？'), same('首页标题用哪句？', '首页按钮放哪里？')]).toEqual([false, false, false])
        expect([same('怎么定？', '怎么定？', ['用第一句', '用第二句'], ['用第一句', '都不用']), same('首页标题用哪句？', '首页标题用哪句')]).toEqual([true, true])
    })
})

describe('先放着', () => {
    test('kept on the hub: off the list until its time, then back by itself', async () => {
        const t = await desk(), id = await t.askUser(), until = t.clock.now() + 3_600_000
        expect((await t.mark('later', [id], { until: t.clock.now() })).status).toBe(400)
        await t.mark('later', [id], { until })
        let l = await t.list()
        expect(l.items).toEqual([]); expect(l.later).toMatchObject([{ id, snoozedUntil: until }])
        t.clock.advance(3_600_001)
        l = await t.list()
        expect(l.items.map((a) => a.id)).toEqual([id]); expect(l.later).toEqual([])
        await t.mark('later', [id], { until: t.clock.now() + 1000 }); await t.mark('open', [id])
        expect((await t.list()).items).toHaveLength(1)
    })
    test('nor is it asked anywhere else until then: 收件箱, its item, and its report', async () => {
        const t = await desk(), id = await t.askUser(), until = t.clock.now() + 3_600_000
        t.report('R1', '方案', DECIDE('先后？', '先甲', '先乙'), { sessionId: t.item.sessionId })
        const report = (await t.list()).items.find((a) => a.reportId === 'R1').id
        const inbox = async () => ['?status=open', '?status=open&per=kind', '?status=open&kind=decision'].map(async (q) => (await t.http('GET', `/inbox${q}`)).body.items.filter((i: any) => i.kind === 'decision').length)
        const place = () => t.rt.standings().of(t.s.line(t.item.lineId)!).place
        const ofItem = async () => (await t.http('GET', `/items/${t.item.lineId}/asks?reports=R1`)).body.items.map((a: any) => [a.answer, a.snoozedUntil])
        expect(await Promise.all(await inbox())).toEqual([1, 1, 1]); expect(place()).toBe('ask'); expect(await ofItem()).toEqual([[null, undefined]])
        await t.mark('later', [id, report], { until })
        expect(await Promise.all(await inbox())).toEqual([0, 0, 0]); expect(place()).not.toBe('ask'); expect(await ofItem()).toEqual([[null, until]])
        // Its time comes, and no table changes with that: also an answer that was kept is made anew.
        t.clock.advance(3_600_001)
        expect(await Promise.all(await inbox())).toEqual([1, 1, 1]); expect(place()).toBe('ask'); expect(await ofItem()).toEqual([[null, undefined]])
    })
})

describe('a newer report asks it again', () => {
    test('the same question goes into the newer one, also after that is decided; 撤回 takes it out', async () => {
        const t = await desk()
        t.report('OLD', '三部片子', DECIDE('系列方向怎么定？', ...DIRECTION), { sessionId: t.item.sessionId })
        const old = (await t.list()).items[0].id
        t.clock.advance(1000)
        t.report('NEW', '汇总', DECIDE('系列方向定哪个？', ...AGAIN), { sessionId: t.item.sessionId })
        const [now, ...rest] = (await t.list()).items
        expect(rest).toEqual([])
        expect(now).toMatchObject({ reportId: 'NEW', older: [{ id: old, reportId: 'OLD', title: '三部片子' }] })
        await t.http('POST', `/asks/${encodeURIComponent(now.id)}/answer`, { optionId: now.options[0].id, requestId: t.rid() })
        expect((await t.list()).items).toEqual([])
        expect((await t.http('GET', '/items/-/asks?reports=OLD')).body.items[0].answer).toContain('新报告')
        await t.http('POST', `/asks/${encodeURIComponent(old)}/reopen`, { requestId: t.rid() })
        expect((await t.list()).items.map((a) => a.id)).toEqual([old])
    })
    test('only alike: both stay, and the older one says that it may be old; another employee never counts', async () => {
        const t = await desk(), two = await t.employee('emp2')
        t.report('A', '概念海报', DECIDE('下一步做哪个？', '纸船里的羊：出分镜', '夜班零号车厢：重出海报', '月兔打工记：先定角色'), { sessionId: t.item.sessionId })
        t.clock.advance(1000)
        t.report('B', '题材', DECIDE('往下选哪个题材？', '纸船里的羊', '夜班零号车厢', '月兔打工记'), { sessionId: t.item.sessionId })
        t.report('C', '别人的', DECIDE('下一步做哪个？', '纸船里的羊：出分镜', '夜班零号车厢：重出海报', '月兔打工记：先定角色'), { sessionId: two.session.id })
        const l = (await t.list()).items
        expect(l).toHaveLength(3)
        expect(l.map((a) => a.maybeOld?.reportId)).toEqual(['B', undefined, undefined])
    })
    test('short options prove nothing; another number is another question', () => {
        const q = (question: string, options: string[], lineId = 'l') => ({ question, lineId, q: { options: options.map((label) => ({ label })) } as never })
        const YES = ['上线', '先不上']
        expect(askedAgain(q('登录页要不要上线？', YES), q('定价页要不要上线？', YES))).not.toBe('same')
        expect(askedAgain(q('登录页要不要上线？', YES), q('登录页要不要上线？', YES))).toBe('same')
        expect(askedAgain(q('登录页要不要上线？', YES), q('登录页要不要上线？', YES, 'other'))).not.toBe('same')
        const pay = (n: number) => [`先投 ${n} 美元看看效果`, '这个月先不投任何广告']
        expect(askedAgain(q('广告要投多少？', pay(100)), q('广告要投多少？', pay(200)))).not.toBe('same')
    })
})

describe('the same report asks again in other words', () => {
    const write = (t: Awaited<ReturnType<typeof desk>>, markdown: string) => { t.clock.advance(6000); t.db.query("UPDATE reports SET markdown = ?, updated_at = ? WHERE id = 'R1'").run(markdown, t.clock.now()) }
    const start = async (question: string, ...options: string[]) => {
        const t = await desk()
        t.report('R1', '方案', DECIDE(question, ...options), { sessionId: t.item.sessionId })
        return { t, id: (await t.list()).items[0].id as string }
    }
    test('closed, then a remark in brackets and another option text: it stays away, and 撤回 brings it back', async () => {
        const { t, id } = await start('橱窗的旧灯，要不要也修？', '修：换新灯泡（推荐）', '先不修')
        await t.mark('close', [id])
        write(t, DECIDE('橱窗的旧灯，要不要也修？（上次说过一半）', '修：换新灯（推荐）', '先不修'))
        expect((await t.list()).items).toEqual([])
        const shown = (await t.http('GET', `/items/${t.item.lineId}/asks?reports=R1`)).body.items
        expect(shown.map((a: any) => a.answer)).toEqual(['不用定了'])
        expect(shown[0].id).not.toBe(id)
        expect((await t.http('POST', `/asks/${encodeURIComponent(shown[0].id)}/answer`, { note: '好', requestId: t.rid() })).status).toBe(409)
        await t.mark('open', [shown[0].id])
        expect((await t.list()).items.map((a) => a.id)).toEqual([shown[0].id])
    })
    test('answered, then a remark: the answer holds and shows; taken back, it is open', async () => {
        const { t, id } = await start('颜色用哪个？', '绿（推荐）', '蓝')
        const green = (await t.list()).items[0].options[0].id
        expect((await t.http('POST', `/asks/${encodeURIComponent(id)}/answer`, { optionId: green, requestId: t.rid() })).status).toBe(200)
        write(t, DECIDE('颜色用哪个？（样图已补）', '绿（推荐）', '蓝'))
        expect((await t.list()).items).toEqual([])
        const shown = (await t.http('GET', `/items/${t.item.lineId}/asks?reports=R1`)).body.items[0]
        expect(shown.answer).toBe('绿')
        expect((await t.http('POST', `/asks/${encodeURIComponent(shown.id)}/reopen`, { requestId: t.rid() })).status).toBe(200)
        expect((await t.list()).items.map((a) => a.id)).toEqual([shown.id])
    })
    test('a new round is asked: other options, other numbers, another question, or the user had answered in own words', async () => {
        const covers = await start('封面用几号？', '2 号，浅底', '3 号，深底')
        await covers.t.http('POST', `/asks/${encodeURIComponent(covers.id)}/answer`, { optionId: (await covers.t.list()).items[0].options[0].id, requestId: covers.t.rid() })
        write(covers.t, DECIDE('封面用几号？（新出的 4 张）', '4 号，木纹底', '5 号，纸纹底'))
        expect((await covers.t.list()).items).toHaveLength(1)
        const own = await start('颜色用哪个？', '绿', '蓝')
        await own.t.http('POST', `/asks/${encodeURIComponent(own.id)}/answer`, { note: '都不行，再出几个', requestId: own.t.rid() })
        write(own.t, DECIDE('颜色用哪个？（重出了）', '绿', '蓝'))
        expect((await own.t.list()).items).toHaveLength(1)
        const money = await start('先投 100 可以吗？', '可以', '不投')
        await money.t.mark('close', [money.id])
        write(money.t, DECIDE('先投 200 可以吗？', '可以', '不投'))
        expect((await money.t.list()).items).toHaveLength(1)
        write(money.t, DECIDE('先投 100 可以吗，并删掉旧的？', '可以', '不投'))
        expect((await money.t.list()).items).toHaveLength(1)
    })
    test('the old question is still in the report: the one with a remark stands for itself', async () => {
        const { t, id } = await start('要不要上线？', '上线', '先不上')
        await t.mark('close', [id])
        write(t, [DECIDE('要不要上线？', '上线', '先不上'), DECIDE('要不要上线？（手机版）', '上线', '先不上')].join('\n'))
        expect((await t.list()).items.map((a) => a.question)).toEqual(['要不要上线？（手机版）'])
    })
})
