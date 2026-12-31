/** What the card of a question says beside it. The reports are made up. */
import { describe, expect, test } from 'bun:test'
import { asksLook, pictureCode } from '@matemind/protocol/v2'
import { remarkOf, sentences } from './card'
import { parseDecisions } from './decide'
import { DECIDE, deskApp } from './testkit'

const card = (md: string, n = 0) => parseDecisions(md)[n]!.card
const LEAD = '# 报名页\n\n报名页做好了，手机和电脑都走通。还差首图没定。\n\n'

describe('what it is about', () => {
    test('the start of the report, then the paragraph the question stands under; tables, lists and logs are no sentence', () => {
        expect(card(`${LEAD}## 提醒\n\n短信每条 5 分钱。上次有 3 个人忘了来。第三句不要。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${DECIDE('几点提醒？', '9 点', '开场前')}`))
            .toMatchObject({ background: '报名页做好了，手机和电脑都走通。短信每条 5 分钱。', detail: '报名页做好了，手机和电脑都走通。还差首图没定。短信每条 5 分钱。上次有 3 个人忘了来。' })
    })
    test('of several paragraphs the one that is about the question; what stands under another question is not its own', () => {
        const md = `${LEAD}## 要你定\n\n海报先不印。\n\n提醒短信要花钱，每条 5 分。\n\n${DECIDE('提醒短信发不发？', '发', '不发')}\n\n${DECIDE('茶歇备几种？', '两种', '四种')}`
        expect(card(md).background).toEndWith('提醒短信要花钱，每条 5 分。'); expect(card(md, 1).background).toBe('报名页做好了，手机和电脑都走通。还差首图没定。')
    })
    test('alone under 「要你定」: the sentence that says what it is for comes first; a paragraph about another thing never', () => {
        const ask = `## 要你定\n\n${DECIDE('这个画面可以吗？', '可以（推荐）', '不对')}`
        expect(card(`样图做完了。\n\n## 样图\n\n这张样图是给报名页定样子用的。\n\n${ask}`).background).toBe('这张样图是给报名页定样子用的。样图做完了。')
        expect(card(`样图做完了。\n\n## 茶歇\n\n点心还没订，等人数。\n\n${ask}`).background).toBe('样图做完了。')
    })
    test('nothing is made up: a report of the question alone has none; a line for another question is not taken', () => {
        expect(card(DECIDE('要不要？', '要', '不要'))).toEqual({ background: '', pictures: [], notes: [null, null] })
        expect(card(`做完了。\n\n不用答了：「旧的那题要不要改？」，原因：改好了\n\n${DECIDE('新的这题要不要改？', '要', '不要')}`).background).toBe('做完了。')
    })
    test('whole sentences: one that is too long gives way to one that fits, and is cut only when it stands alone', () => {
        const long = `很${'长'.repeat(60)}。`
        expect(sentences(`${long}短的一句。`, 30)).toEqual(['短的一句。']); expect(sentences(long, 30)[0]).toHaveLength(30); expect(sentences('办法如下：', 30)).toEqual([])
    })
})

describe('what an option costs', () => {
    test('the remark in brackets, not a short one that belongs to the name', () => {
        expect(remarkOf('等下一批（只发一次；代价：晚一天（最多两天））')).toEqual({ name: '等下一批', note: '只发一次；代价：晚一天（最多两天）' })
        expect(remarkOf('B（粉）')).toEqual({ name: 'B（粉）', note: null }); expect(remarkOf('（没有名字的一句话）').note).toBeNull()
    })
    test('the line of the report that begins with its name, or its row under 代价', () => {
        const of = (body: string, ...options: string[]) => card(`${LEAD}## 首图\n\n${body}\n\n${DECIDE('首图用哪张？', ...options)}`).notes
        expect(of('- **1 书架**：字在左边。缺点是暗。\n- **2 窗边**：手机上压字。', '2：窗边（推荐）', '1：书架', '都不对')).toEqual(['手机上压字。', '字在左边。缺点是暗。', null])
        expect(of('| 图 | 张数 | 优点 | 缺点 |\n|---|---|---|---|\n| S1 书架 | 3 | 清楚 | 偏暗 |', 'S1 书架', 'S2 窗边')).toEqual(['优点：清楚；缺点：偏暗', null])
    })
    test('two lines of that name, or a name that is only near: none', () => {
        const md = `## 甲\n\n- **A 书架**：暗。\n\n## 乙\n\n- **A 海报**：亮。\n- **样式乙**：换颜色。\n\n## 要你定\n\n`
        expect(card(`${md}${DECIDE('用哪个？', 'A', '换掉样式乙，再选一个')}`).notes).toEqual([null, null])
    })
})

describe('pictures', () => {
    const P = (...n: string[]) => n.map((x) => `![${x}](asset://${x.replace(/\s/g, '')})`).join('\n')
    const alts = (md: string) => card(md).pictures.map((p) => p.alt)
    test('those of its own section, at most four; the ones the options are named after go first', () => {
        expect(alts(`${P('别的')}\n\n## 首图\n\n${P('A 书架', 'B 窗边')}\n\n${DECIDE('首图用哪张？', 'A 书架', 'B 窗边')}`)).toEqual(['A 书架', 'B 窗边'])
        expect(alts(`## 首图\n\n${P('总览', '甲', '乙', '丙', 'A 书架', 'B 窗边')}\n\n${DECIDE('用哪个？', 'A 书架', 'B 窗边')}`)).toEqual(['A 书架', 'B 窗边'])
        expect(alts(`## 首图\n\n${P('甲', '乙', '丙', '丁', '戊')}\n\n${DECIDE('改哪处？', '一', '二')}`)).toHaveLength(4)
    })
    test('alone under 「要你定」: of the section that is about it, and only when it asks for a look', () => {
        const md = (q: string) => `## 茶歇\n\n${P('点心')}\n\n## 首图\n\n首图两张都能用。\n\n${P('书架')}\n\n## 要你定\n\n${DECIDE(q, '可以', '不行')}`
        expect(alts(md('首图这样可以吗？'))).toEqual(['书架']); expect(alts(md('首图什么时候上线？'))).toEqual([])
    })
    test('what asks for a look, and what a picture is called', () => {
        expect(['这个画面可以吗？', '第三稿行不行？', '首图用哪张？', '报名表要收手机号吗？', '海报多少钱？', '官网怎么上线？'].map(asksLook)).toEqual([true, true, true, false, false, false])
        expect(['用 B 窗边', 'S2 窗边', '1：书架', '2 窗边', '3 个方向', '12 张都用', 'API 先做'].map(pictureCode)).toEqual(['B', 'S2', '1', '2', undefined, undefined, undefined])
    })
})

describe('on the list', () => {
    test('a question of a report, and one of ask_user with its context; the words that count as the same question do not change', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId, session } = await t.employee('E'), x = await t.item(mainId, '报名页')
        t.report('R1', '报名页', `${LEAD}## 首图\n\n![A 书架](asset://1)\n![B 窗边](asset://2)\n\n${DECIDE('首图用哪张？', 'A 书架（推荐，字清楚）', 'B 窗边（亮；代价：压字）')}`, { sessionId: x.sessionId })
        await t.app.mcp.call('ask_user', x.actor, { question: '现在上线吗？\n改了一处，检查全过。', options: [{ id: 'a', label: '上线（推荐：马上能用；代价：没试过真手机）', recommended: true }, { id: 'b', label: '等下一批（只发一次；代价：晚一天）', recommended: false }], request_id: t.rid() })
        const asks = await t.asks(), pic = asks.find((a) => a.question === '首图用哪张？')!, up = asks.find((a) => a.question === '现在上线吗？')!
        expect(session).toBeTruthy()
        expect(pic).toMatchObject({ background: '报名页做好了，手机和电脑都走通。还差首图没定。', pictures: [{ src: 'asset://1', alt: 'A 书架' }, { src: 'asset://2', alt: 'B 窗边' }] })
        expect(pic.options).toMatchObject([{ label: 'A 书架', name: 'A 书架', note: '字清楚' }, { label: 'B 窗边（亮；代价：压字）', name: 'B 窗边', note: '亮；代价：压字' }])
        expect(up).toMatchObject({ background: '改了一处，检查全过。', options: [{ label: '上线', name: '上线', note: '马上能用；代价：没试过真手机' }, { label: '等下一批（只发一次；代价：晚一天）', name: '等下一批', note: '只发一次；代价：晚一天' }] })
        // The remark is no other question: the answer goes in under the whole label, as before.
        expect((await t.http('POST', `/asks/${encodeURIComponent(pic.id)}/answer`, { optionId: pic.options[1]!.id, requestId: t.rid() })).status).toBe(200)
        expect((t.db.query('SELECT choice FROM report_ask_answers').get() as { choice: string }).choice).toBe('B 窗边（亮；代价：压字）')
    })
})
