/** What the user decided before is found again: on a card, in a report, in the dialogue. A lead with its date, never a go-ahead. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { DECIDE, deskApp } from '../desk/testkit'
import { tellingWords } from '../desk/words'
import { decidedInItem } from './decided'

const user = { kind: 'user' } as const
type Hit = { id: string; text: string; status: string; maturity: string; coordinates: string }

async function world() {
    const t = await deskApp({ gate: 'off' })
    const a = await t.employee('A'), b = await t.employee('B')
    const item = async (mainId: string, title: string) => { const x = await t.item(mainId, title); await t.rt.sessionOnline(x.sessionId); await t.s.drain(); return x }
    const say = async (text: string, to: string) => { t.clock.advance(60_000); await t.s.post(user, { requestId: t.rid(), to: [to], kind: 'message', text, workLineId: to }); await t.s.drain() }
    const settle = async () => { await t.s.drain(); await t.app.tick(t.clock.now()); await t.s.drain() }
    /** A card of ask_user, answered on the page. */
    const card = async (x: { actor: unknown }, question: string, options: string[], pick: number, note?: string) => {
        t.clock.advance(60_000)
        await t.app.mcp.call('ask_user', x.actor as never, { question, options: options.map((label, i) => ({ id: 'ab'[i]!, label })), request_id: t.rid() })
        const ask = (await t.asks()).find((k) => question.startsWith(k.question))!
        t.clock.advance(60_000)
        await t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[pick]!.id, ...(note ? { note } : {}), requestId: t.rid() })
        await settle()
        return ask
    }
    /** A question in a report, answered on the page. */
    const inReport = async (x: { sessionId: string }, id: string, title: string, question: string, options: string[], pick: number, note?: string) => {
        t.clock.advance(60_000)
        t.report(id, title, DECIDE(question, ...options), { sessionId: x.sessionId })
        const ask = (await t.asks()).find((k) => k.reportId === id)!
        t.clock.advance(60_000)
        await t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[pick]!.id, ...(note ? { note } : {}), requestId: t.rid() })
        await settle()
        return ask
    }
    const search = async (x: { actor: unknown }, query: string, more: object = {}) => ((await t.app.mcp.call('memory_search', x.actor as never, { query, ...more })) as { body: { hits: Hit[]; more: number } }).body.hits
    return { ...t, a: a.mainId, b: b.mainId, item, say, card, inReport, search, inItem: (id: string) => decidedInItem(t.db, 'default', id) }
}

describe('memory_search finds what the user decided', () => {
    test('all three ways, from another thing of the same employee, with date, report, question and choice', async () => {
        const t = await world(), x = await t.item(t.a, '做海报'), y = await t.item(t.a, '做封面')
        await t.card(x, '海报标题用哪种字体？选好我再排版', ['衬线体（推荐：耐看；代价：偏细）', '黑体'], 0, '字号大一点')
        await t.inReport(x, 'r1', '圣诞海报三个配色', '走哪个配色？', ['暖红', '深绿'], 1)
        await t.say('海报右下角不放二维码', x.lineId)
        const [font] = await t.search(y, '标题字体'), color = (await t.search(y, '海报配色')).find((h) => h.maturity === '用户定过'), said = (await t.search(y, '二维码'))[0]!
        expect(font).toMatchObject({ maturity: '用户定过', status: '线索，不算同意', coordinates: '@user:default,@employee:A' })
        expect(font!.text).toMatch(/^2026-12-22 \d\d:\d\d 用户在提问卡上定过：问「海报标题用哪种字体？」，选了「衬线体。字号大一点」/)
        // 「走哪个配色？」 alone does not say of what: its report does.
        expect(color!.text).toContain('用户在报告《圣诞海报三个配色》的选择题里定过：问「走哪个配色？」，选了「深绿」')
        expect(said).toMatchObject({ maturity: '用户说过', status: '线索，不算同意' })
        expect(said.text).toContain('用户在对话里说过：「海报右下角不放二维码」'); expect(said.text).toContain(`line/${x.lineId}`)
        expect(await t.search(y, '草莓蛋糕')).toEqual([])
    })
    test('the words a thing began with count when they set something; a bare task does not', async () => {
        const t = await world(), y = await t.item(t.a, '别的')
        await t.item(t.a, '做海报'); await t.item(t.a, '做横幅，横幅不要二维码')
        expect(await t.search(y, '海报')).toEqual([])
        expect((await t.search(y, '横幅'))[0]!.text).toContain('用户在对话里说过：「做横幅，横幅不要二维码」')
    })
    test('decided twice in one thing: the later one stands first, the older one says that it was changed and to what', async () => {
        const t = await world(), x = await t.item(t.a, '做封面')
        await t.inReport(x, 'r1', '封面四选一', '封面图用几号方案？', ['二号', '四号'], 0)
        await t.inReport(x, 'r2', '封面四选一（第二版）', '封面图用几号方案？', ['二号', '四号'], 1)
        const hits = await t.search(x, '封面图方案')
        expect(hits.map((h) => h.status)).toEqual(['线索，不算同意', '后来改了'])
        expect(hits[0]!.text).toContain('选了「四号」'); expect(hits[1]!.text).toContain('选了「二号」（后来改了：「四号」）')
        // The same in the timeline of the thing.
        expect(t.inItem(x.lineId).filter((d) => 'question' in d)).toMatchObject([{ choice: '四号', report: '封面四选一（第二版）' }, { choice: '二号', changed: '后来改了：四号' }])
    })
    test('taken back and answered again is changed too; only taken back is gone; the same answer again stands once', async () => {
        const t = await world(), x = await t.item(t.a, '做封面')
        const ask = await t.inReport(x, 'r1', '封面', '封面底色用哪个？', ['米白', '墨绿'], 0), back = () => t.http('POST', `/asks/${encodeURIComponent(ask.id)}/reopen`, { requestId: t.rid() })
        await back()
        expect(await t.search(x, '封面底色')).toEqual([])
        t.clock.advance(60_000); await t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[1]!.id, requestId: t.rid() })
        expect((await t.search(x, '封面底色')).map((h) => [h.status, /选了「(.+?)」/.exec(h.text)![1]])).toEqual([['线索，不算同意', '墨绿'], ['后来改了', '米白']])
        await back(); t.clock.advance(60_000); await t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[1]!.id, requestId: t.rid() })
        expect((await t.search(x, '封面底色')).map((h) => /选了「(.+?)」/.exec(h.text)![1])).toEqual(['墨绿', '米白'])
    })
    test('the same question in another thing is not 「changed」: there it may have another answer', async () => {
        const t = await world(), x = await t.item(t.a, '春季海报'), y = await t.item(t.a, '冬季海报')
        await t.inReport(x, 'r1', '春季海报', '海报底色用哪种？', ['浅色', '深色'], 0); await t.inReport(y, 'r2', '冬季海报', '海报底色用哪种？', ['浅色', '深色'], 1)
        expect((await t.search(x, '海报底色')).map((h) => h.status)).toEqual(['线索，不算同意', '线索，不算同意'])
    })
    test('a main dialogue is about many things: the same words there for another batch change nothing', async () => {
        const t = await world(), main = { sessionId: t.s.line(t.a)!.current_session_id! }, x = await t.item(t.a, '别的')
        await t.inReport(main, 'r1', '导航修好了', '这次的改动部署吗？', ['部署', '先不部署'], 1); await t.inReport(main, 'r2', '搜索修好了', '这次的改动部署吗？', ['部署', '先不部署'], 0)
        expect((await t.search(x, '改动部署')).map((h) => h.status)).toEqual(['线索，不算同意', '线索，不算同意'])
    })
    test('they said something else right after the decision: it stands beside it', async () => {
        const t = await world(), x = await t.item(t.a, '做封面'), y = await t.item(t.a, '别的')
        await t.inReport(x, 'r1', '封面', '封面底色用哪个？', ['米白', '墨绿'], 0)
        await t.say('还是换成绿的吧', x.lineId)
        expect((await t.search(y, '封面底色'))[0]!.text).toContain('（之后他在同一件事里又说：「还是换成绿的吧」，先看是不是改了主意）')
    })
    test('a colleague finds neither the decisions nor the words of another employee', async () => {
        const t = await world(), x = await t.item(t.a, '做海报'), z = await t.item(t.b, '记账')
        await t.inReport(x, 'r1', '圣诞海报', '海报走哪个配色？', ['暖红', '深绿'], 1); await t.say('海报右下角不放二维码', x.lineId)
        expect(await t.search(z, '海报配色 二维码')).toEqual([])
        expect(await t.search(z, '海报配色 二维码', { scope: '@user:default,@employee:A' })).toEqual([])
    })
    test('a key in it is blacked out', async () => {
        const t = await world(), x = await t.item(t.a, '接口'), key = `sk-${'a1b2c3d4'.repeat(4)}`
        await t.say(`接口网关用这个 ${key} 就行`, x.lineId)
        const text = (await t.search(x, '接口网关'))[0]!.text + JSON.stringify(t.inItem(x.lineId))
        expect(text).toContain('〔密钥，略〕'); expect(text).not.toContain('a1b2c3d4')
    })
    test('no lead: a question of theirs, words passed on, the background Matemind put under them, words taken back, the desk telling an answer', async () => {
        const t = await world(), x = await t.item(t.a, '首页')
        await t.say('首页横幅是不是太长了？', x.lineId); await t.say('（Matemind 代转）用户说首页横幅删掉', x.lineId)
        await t.say(`标题短一点${BACKGROUND_MARK}用户的整段原话。首页横幅删掉`, x.lineId)
        t.clock.advance(1000); await t.s.post(user, { requestId: 'gone', to: [x.lineId], kind: 'message', text: '首页横幅换蓝色', workLineId: x.lineId })
        t.db.query("UPDATE line_queue SET status = 'canceled' WHERE text = '首页横幅换蓝色'").run()
        expect(await t.search(x, '首页横幅')).toEqual([])
    })
    test('they are no memories: not booked, not in `more`, none with a topic', async () => {
        const t = await world(), x = await t.item(t.a, '做海报')
        await t.inReport(x, 'r1', '圣诞海报', '海报走哪个配色？', ['暖红', '深绿'], 1)
        const { body } = await t.app.mcp.call('memory_search', x.actor, { query: '海报配色' }) as { body: { hits: Hit[]; more: number } }
        expect([body.hits.length, body.more]).toEqual([1, 0])
        expect(t.db.query('SELECT COUNT(*) AS n FROM memory_recalls').get()).toEqual({ n: 0 })
        expect(await t.search(x, '海报配色', { facet: 'topic:审美' })).toEqual([])
    })
})

describe('the timeline of one thing', () => {
    test('a helper sees what was decided and said above it and beside it, newest first; the words it began with stand last', async () => {
        const t = await world(), x = await t.item(t.a, '做海报，直接出图')
        const { lineId: helper } = await t.s.open(x.actor, { kind: 'clone', requestId: 'h', parentId: x.lineId, title: '出图', brief: '出图', message: { text: '出图' } } as never); await t.s.drain()
        await t.card(x, '海报标题用哪种字体？', ['衬线体', '黑体'], 0)
        await t.say('颜色再暖一点', x.lineId)
        const all = t.inItem(helper)
        expect(all.map((d) => ('said' in d ? d.said : `${d.question}${d.choice}`))).toEqual(['颜色再暖一点', '海报标题用哪种字体？衬线体', '做海报，直接出图'])
        expect(all[0]).toMatchObject({ from: '对话', line: `line/${x.lineId}` }); expect(all[1]).toMatchObject({ from: '提问卡' })
        expect(all[1]!.when).toMatch(/^2026-12-22 \d\d:\d\d$/)
    })
    test('another thing of the same employee stays out, and so do the lines of a colleague who helps', async () => {
        const t = await world(), x = await t.item(t.a, '做海报'), y = await t.item(t.a, '记账')
        await t.say('账记到分', y.lineId); await t.say('颜色再暖一点', x.lineId)
        const { lineId: helper } = await t.s.open(x.actor, { kind: 'clone', requestId: 'h', parentId: x.lineId, title: '校对', brief: '校对', message: { text: '校对' } } as never)
        t.db.query("UPDATE line_specs SET employee_id = 'B' WHERE line_id = ?").run(helper)
        expect(JSON.stringify(t.inItem(x.lineId))).not.toContain('账记到分')
        expect(JSON.stringify(t.inItem(helper))).not.toContain('颜色再暖一点')
    })
})

test('the words of a query, and pairs where the cutter knows no word', () => {
    expect(tellingWords('首页卡片样式，deploy 吗')).toEqual({ sure: ['首页', '卡片', '样式', 'deploy'], guessed: [] })
    const odd = tellingWords('重启后台'); expect([...odd.sure, ...odd.guessed]).toEqual(expect.arrayContaining(['重启', '后台']))
})
