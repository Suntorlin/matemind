/** The user had said it in this item before the question came: the card has their words and the option picked beforehand, and only their press decides. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { deskApp } from './testkit'
import { changesMind, hasWords, sentenceOf, unsure } from './words'

const user = { kind: 'user' } as const
const LIVE = { question: '修好了，现在推送到公开仓库并上线正式站吗？', options: [{ id: 'a', label: '推送并上线（推荐：都测过了）', recommended: true }, { id: 'b', label: '先不上' }] }
async function desk(gate: 'off' | 'shadow' = 'off') {
    const t = await deskApp({ gate }), { mainId } = await t.employee('E'), x = await t.item(mainId, '改首页')
    await t.rt.sessionOnline(x.sessionId); await t.s.drain()
    const say = async (text: string, to = x.lineId) => { t.clock.advance(1000); await t.s.post(user, { requestId: t.rid(), to: [to], kind: 'message', text, workLineId: to }); await t.s.drain() }
    const ask = async (over: object = {}, actor: unknown = x.actor) => { t.clock.advance(1000); const r = await t.app.mcp.call('ask_user', actor as never, { ...LIVE, request_id: t.rid(), ...over }) as { status: number; body: any }; t.clock.advance(1000); return r }
    const code = (r: { body: any }) => /ask=([0-9a-f]{6})/.exec(r.body.next)?.[1] ?? 'x'
    const mark = async (r: { body: any }, quote: string, option = 1, actor: unknown = x.actor) => (await t.app.mcp.call('ask_answered', actor as never, { ask: code(r), option, quote, request_id: t.rid() })) as { status: number; body: any }
    const card = async () => (await t.asks())[0]!
    return { ...t, mainId, x, say, ask, mark, card, code }
}

describe('a question of ask_user after the user had said it', () => {
    test('the card stands, its employee gets the words back, and marking them picks the option on the card', async () => {
        const t = await desk()
        await t.say('都做掉，直接上线就行')
        const r = await t.ask()
        expect([r.status, r.body.code]).toEqual([409, 'conflict']); expect(r.body.message).toContain('「都做掉，直接上线就行」'); expect(r.body.next).toContain('1=推送并上线')
        const before = await t.card()
        expect([before.lock, before.guess, before.replied]).toEqual(['publish', undefined, undefined])
        const n = t.queued(t.x.lineId).length
        expect(await t.mark(r, '直接上线')).toMatchObject({ status: 200, body: { option: '推送并上线' } })
        const a = await t.card()
        // The whole sentence, not the part the employee copied.
        expect(a.guess).toMatchObject({ optionId: 'a', quote: '都做掉，直接上线就行' }); expect(a.guess!.at).toBeLessThan(a.createdAt); expect(a.replied).toBeUndefined()
        // Nothing is decided and nobody is told.
        expect(t.queued(t.x.lineId)).toHaveLength(n)
        expect(t.db.query("SELECT status FROM inbox_items WHERE kind = 'decision'").all()).toEqual([{ status: 'open' }])
        await t.http('POST', `/asks/${encodeURIComponent(a.id)}/answer`, { optionId: 'a', requestId: 'p' })
        expect(await t.asks()).toEqual([])
    })
    test('the word list is as strict as before: with shadow or on, the card comes', async () => {
        const t = await desk('shadow')
        await t.say('直接上线就行'); await t.ask()
        expect(await t.asks()).toHaveLength(1)
        expect(t.db.query('SELECT cause FROM ask_gate_log').all()).toEqual([{ cause: 'lock' }])
    })
    test('asked twice with one request id is one card', async () => {
        const t = await desk()
        await t.say('直接上线就行'); await t.ask({ request_id: 'same' })
        expect(await t.ask({ request_id: 'same' })).toMatchObject({ status: 200, body: { inbox_item_id: expect.any(String) } })
        expect(await t.asks()).toHaveLength(1)
    })
    test('the words the item began with count; the steps Matemind wrote under them do not', async () => {
        const t = await desk(), start = (text: string) => t.db.query("UPDATE line_queue SET text = ? WHERE destination_line_id = ? AND kind = 'trigger'").run(text, t.x.lineId).changes
        expect(start('首页菜单修一下，做好直接上线\n\n要做的：\n1. 修首页菜单\n2. 推送并上线')).toBe(1)
        const r = await t.ask()
        expect(r.body.message).toContain('「首页菜单修一下，做好直接上线」'); expect(r.body.message).not.toContain('推送并上线')
        expect((await t.mark(r, '推送并上线')).status).toBeGreaterThanOrEqual(400)
        expect(await t.mark(r, '做好直接上线')).toMatchObject({ status: 200 })
        expect((await t.card()).guess).toMatchObject({ optionId: 'a', quote: '首页菜单修一下，做好直接上线' })
        // Only the task: nothing comes back with the card.
        const u = await desk()
        u.db.query("UPDATE line_queue SET text = '首页菜单上线后点不开，修一下' WHERE destination_line_id = ? AND kind = 'trigger'").run(u.x.lineId)
        expect((await u.ask()).status).toBe(200)
    })
    test('Matemind split what they wrote: only what stands in their own text counts', async () => {
        for (const [segments, status] of [[['首页菜单修一下，做好直接上线。', '再出一张图'], 409], [['修菜单', '再出一张图'], 200]] as const) {
            const t = await desk()
            t.db.query("UPDATE line_queue SET text = '首页菜单修一下，做好直接上线。' WHERE destination_line_id = ? AND kind = 'trigger'").run(t.x.lineId)
            t.db.exec('PRAGMA foreign_keys = OFF')
            const put = (table: string, row: Record<string, unknown>) => { const cols = t.db.query(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown }[], all = Object.fromEntries(cols.filter((c) => c.name in row || (c.notnull && c.dflt_value === null)).map((c) => [c.name, row[c.name] ?? (c.type === 'INTEGER' ? 1 : c.name === 'kind' ? 'do' : '[]')])); t.db.query(`INSERT INTO ${table} (${Object.keys(all).join(',')}) VALUES (${Object.keys(all).map(() => '?').join(',')})`).run(...(Object.values(all) as never[])) }
            put('compose_plans', { id: 'p1', namespace: 'default', segments: JSON.stringify(segments) }); put('plan_parts', { id: 'pp1', namespace: 'default', plan_id: 'p1', final_line_id: t.x.lineId })
            expect((await t.ask()).status).toBe(status)
        }
    })
    test('a go-ahead in the background is for another thing', async () => {
        const along = `${BACKGROUND_MARK}用户的整段原话，以及哪几句归这件。\n—— 原话开始 ——\n首页菜单修一下。另外海报做好直接上线\n—— 原话结束 ——`
        const t = await desk()
        t.db.query("UPDATE line_queue SET text = ? WHERE destination_line_id = ? AND kind = 'trigger'").run(`首页菜单修一下。${along}`, t.x.lineId)
        await t.say(`菜单再短一点${along}`)
        const r = await t.ask()
        expect(r.body.message).toContain('「菜单再短一点」'); expect(r.body.message).not.toContain('直接上线')
        expect((await t.mark(r, '做好直接上线')).status).toBeGreaterThanOrEqual(400)
        // Its own go-ahead still counts, with background under it.
        const u = await desk()
        await u.say(`直接上线就行${along}`)
        expect(await u.mark(await u.ask(), '直接上线就行')).toMatchObject({ status: 200 })
    })
    test('nothing was said, only a link, or somebody passed it on: the plain answer', async () => {
        for (const text of [null, 'https://example.com/a', '（Matemind 代转）sam 说直接上线就行']) {
            const t = await desk()
            if (text) await t.say(text)
            expect(await t.ask()).toMatchObject({ status: 200, body: { inbox_item_id: expect.any(String) } })
        }
    })
    test('not picked: other words, a cut that turns the meaning, a question, a condition, no such option', async () => {
        for (const [said, quote, option] of [['都做吧', '直接上线', 1], ['测完直接上线吗？', '直接上线', 1], ['如果没问题就直接上线', '直接上线', 1], ['好像可以上线吧', '可以上线', 1], ['直接上线。算了，先放着', '直接上线', 1], ['直接上线就行', '直接上线', 3]] as const) {
            const t = await desk()
            await t.say(said); const r = await t.ask()
            expect([said, (await t.mark(r, quote, option)).status >= 400, (await t.card()).guess]).toEqual([said, true, undefined])
        }
    })
    test('「先不要上线」 is shown whole, so a wrong mark is seen', async () => {
        const t = await desk()
        await t.say('先不要上线'); const r = await t.ask(); await t.mark(r, '上线', 2)
        expect((await t.card()).guess).toMatchObject({ optionId: 'b', quote: '先不要上线' })
    })
    test('the last thing they said counts: a change of mind, a decision or a take-back since', async () => {
        const t = await desk()
        await t.say('直接上线就行'); await t.say('等等，先别上')
        const r = await t.ask()
        expect(await t.mark(r, '直接上线')).toMatchObject({ status: 409 })
        expect(await t.mark(r, '先别上', 2)).toMatchObject({ status: 200 })
        expect((await t.card()).guess).toMatchObject({ optionId: 'b', quote: '等等，先别上' })
        const u = await desk()
        await u.say('直接上线就行'); await u.ask({ question: '标题用哪个？' })
        await u.http('POST', `/asks/${encodeURIComponent((await u.card()).id)}/answer`, { optionId: 'b', requestId: 'p' }); await u.s.drain(); await u.app.tick(u.clock.now()); await u.s.drain()
        expect(u.queued(u.x.lineId).some((q) => q.text.includes('标题用哪个'))).toBe(true)
        expect(await u.mark(await u.ask(), '直接上线')).toMatchObject({ status: 409 })
    })
    test('once they write more, nothing is picked from before; a link changes nothing', async () => {
        const t = await desk()
        await t.say('直接上线就行'); const r = await t.ask(); await t.mark(r, '直接上线')
        await t.say('https://example.com/a')
        expect((await t.card()).guess?.optionId).toBe('a')
        await t.say('先不上，我再看看')
        const a = await t.card()
        expect(a.guess).toBeUndefined(); expect(a.replied).toMatchObject({ words: '先不上，我再看看' })
        expect((await t.mark(r, '直接上线')).status).toBeGreaterThanOrEqual(400)
        expect((await t.card()).guess).toBeUndefined()
    })
    test('only its own employee, only words of this item', async () => {
        const t = await desk(), y = await t.item(t.mainId, '另一件')
        await t.say('直接上线就行', y.lineId); await t.say('标题短一点')
        const r = await t.ask()
        expect(r.body.message).not.toContain('直接上线')
        expect((await t.mark(r, '直接上线')).status).toBeGreaterThanOrEqual(400)
        expect((await t.mark(r, '标题短一点', 1, y.actor)).status).toBeGreaterThanOrEqual(400)
        expect((await t.card()).guess).toBeUndefined()
    })
    test('such a mark never puts the card away, also when the work is handed in as done', async () => {
        const t = await deskApp({ gate: 'off', judge: () => 1 }), { mainId } = await t.employee('E'), x = await t.item(mainId, '改首页')
        await t.rt.sessionOnline(x.sessionId); await t.s.drain(); await t.app.tick(t.clock.now())
        t.clock.advance(1000); await t.s.post(user, { requestId: 's', to: [x.lineId], kind: 'message', text: '直接上线就行', workLineId: x.lineId }); await t.s.drain()
        t.clock.advance(1000)
        const r = await t.app.mcp.call('ask_user', x.actor as never, { ...LIVE, request_id: 'q' }) as { body: any }
        t.clock.advance(1000)
        expect(await t.app.mcp.call('ask_answered', x.actor as never, { ask: /ask=(\w{6})/.exec(r.body.next)![1], option: 1, quote: '直接上线', request_id: 'm' })).toMatchObject({ status: 200 })
        t.clock.advance(1000)
        expect(await t.app.mcp.call('line_deliver', x.actor as never, { text: '已推送并上线，都做完了。', status: 'ok', request_id: 'd' })).toMatchObject({ status: 200 })
        for (let i = 0; i < 3; i++) { t.clock.advance(6000); await t.app.tick(t.clock.now()); await Bun.sleep(5) }
        expect((await t.asks()).map((a) => a.guess?.optionId)).toEqual(['a'])
        expect((await t.http('GET', '/asks/shadow')).body).toMatchObject({ total: 1, wouldClose: 0 })
    })
})

test('a link, a picture or a file alone is no reply', async () => {
    const files = '\n\nAttachments:\n- image.webp (image/webp, 1 bytes): /x/a.webp · /api/v2/attachments/a'
    for (const no of ['https://v.douyin.com/abc/', files, '![图](/a.png)', '8- 长按复制此条消息，打开抖音搜索，', '9.79 复制打开抖音，看看【某人的作品】示例标题 # 示例 ... https://v.douyin.com/EXAMPLE1/ aB1:/ :3pm 01/01', '示例笔记甲... https://xhslink.com/o/EXAMPLE2 复制这段话，然后去【小红书】就能找到笔记。', '示例笔记乙 https://xhslink.com/o/EXAMPLE3 【小红书】笔记已就绪，复制后即可查看~']) expect([no, hasWords(no)]).toEqual([no, false])
    for (const yes of ['用第二个', '1', '👍', '用这个 https://a.com/b', 'https://a.com/b这个可以', '可以' + files, '3.05 示例 https://v.douyin.com/EXAMPLE4/ 复制此链接，打开Dou音搜索，直接观看视频！ 照这张的颜色做', '就用这个\n9.79 复制打开抖音，看看【某人的作品】 https://v.douyin.com/EXAMPLE1/ :3pm']) expect([yes, hasWords(yes)]).toEqual([yes, true])
    const t = await desk()
    await t.ask()
    await t.say('8- 长按复制此条消息，打开抖音搜索，'); await t.say('https://v.douyin.com/abc/')
    expect((await t.card()).replied).toBeUndefined()
    await t.say('为什么要推送？'); await t.say('https://v.douyin.com/abc/')
    expect((await t.card()).replied).toMatchObject({ words: '为什么要推送？' })
})

test('the sentence around a quote; what asks, sets a condition or changes', () => {
    expect(sentenceOf('做完了？那先不要上线，等我看。好', '上线')).toEqual({ sentence: '那先不要上线，等我看。', rest: '好' })
    expect(sentenceOf('上线吧', '上线吧')).toEqual({ sentence: '上线吧', rest: '' })
    for (const t of ['可以上线吗', '等我看过再上', '测完没问题再上线']) expect([t, unsure(t)]).toEqual([t, true])
    for (const t of ['都做掉，直接上线就行', '那你上线吧']) expect([t, unsure(t) || changesMind(t)]).toEqual([t, false])
    for (const t of ['先别上', '还是用第一个吧', '算了']) expect([t, changesMind(t)]).toEqual([t, true])
    expect(changesMind('特别好')).toBe(false)
})
