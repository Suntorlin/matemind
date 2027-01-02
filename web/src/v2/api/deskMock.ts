import { asksBack } from '@matemind/protocol/v2'
import { inTwo } from '@/i18n/runtime'
import { namedOf, refusedOf } from './demoNames'
import { SourceError } from './source'
import type { DeskSource, HeldAsk, ItemGroup, PlanPart } from './desk'
import type { Ask, Handover, MemoryStages, Overview } from './desk'
import type { Report } from './model'

const H = 3_600_000
let made = 0
const T = '```'
const demo = (id: string, employeeId: string, title: string, lines: string[]): Report => ({ id, title, employeeId, date: '09:40', readMinutes: 2, lead: '', stats: [], body: '', markdown: [`# ${title}`, '', ...lines].join('\n'), itemId: null, itemTitle: null, conversationId: null, conversationTitle: null, decision: null })
/** The reports the first two asks point to. They use every block a real report uses. */
export const DESK_REPORTS: Report[] = [
    demo('r-cover', 'cr', '冬季橱窗的 3 张海报，推荐 B', [
        '做了 3 张，推荐 B。B 只画了一个人和 5 个字，站在马路对面也看得清。A 的字太多，C 的四张图远看分不清。', '',
        '![A 大字报](asset://cover-A) ![B 一个人，推荐](asset://cover-B) ![C 四宫格](asset://cover-C)', '',
        '## 为什么推荐画人的', '', '我翻了近 60 天的 48 张橱窗海报，按画没画人分成两组。画了人的停步率高，但进店率差不多，所以它只管让人停下来，进不进店还要看门口的书。', '',
        '| 海报 | 张数 | 停步率 | 进店的 |', '| --- | --- | --- | --- |', '| 画了人 | 21 | 7.9% | 31% |', '| 没画人，字少 | 15 | 5.1% | 33% |', '| 没画人，字多 | 12 | 3.6% | 30% |', '',
        '> [!WARNING]', '> 两组张贴的日子没有对齐，画了人的多在周末贴，所以差距里有一部分是客流带来的。', '',
        '## 三张各自的问题', '', '**A 大字报。**信息最全，但有 10 个字，超过你定的 6 个。远看只看得见前两行。', '', '**B 一个人。**没有写书名，冲着某本书来的人看不出来。书名我放到了下面的小卡片上。', '', '**C 四宫格。**能看出有四本书，但颜色多，跟旁边的招牌放一起会很跳。', '',
        `${T}details 四种字号远看的样子`, '![远看大小](asset://sizes)', T, '',
        '## 发布前还会做什么', '', '选定后我会出门口和窗边两个尺寸，白天和晚上各拍一张。送去印刷前还会再问你一次。', '',
        '## 要你定的', '', `${T}decide`, '冬季橱窗用哪张海报？', '- 用 A', '- 用 B（推荐）', '- 用 C', T,
    ]),
    demo('r-home', 'ds', '云朵首页新版：看懂的人变多，城市列表变难找', [
        '新版第一屏只留「今天带不带伞」一句话。12 个人试用，10 个人在 5 秒内看懂，现在的版本是 4 个。人数少，只能看方向。', '',
        `${T}stats`, '*10 / 12 | 新版 5 秒内看懂', '4 / 12 | 现在的版本', '3 人 | 找不到城市列表 | 新问题', T, '',
        '## 前后对比', '', `${T}split`, '### 现在', '![](asset://home-now)', '---', '### 新版', '![](asset://home-new)', T, '',
        '## 试用结果', '', `${T}bars`, '*新版 | 10 人', '现在 | 4 人', T, '', '找不到城市列表是新问题。我把「看全部城市」放在了第二屏顶部，后来 3 个人都找到了，但比原来多滑一下。', '',
        '## 上线安排', '', `${T}timeline`, '12 月 23 日 | 只给新来的人看 | now', '12 月 25 日 | 看三天的数 | next', T, '',
        '## 没有把握的地方', '', '试用的 12 个人里有 9 个是第一次来。老用户习惯先看城市列表，换了以后他们可能会不高兴。',
    ]),
]
/** Demo desk data for /preview.html and tests. Long, uneven and incomplete on purpose, like the real reports. */
export function createDeskMock(ids: { employees: string[]; reports: string[]; items: string[] }, wait: <T>(v: T) => Promise<T>, groups: ItemGroup[] = [], /** As a hub answers by default: one message is one thing. */ whole = false, /** Who can be named in the words. */ staff: () => { id: string; name: string }[] = () => []): DeskSource {
    const e = (i: number) => ids.employees[i % ids.employees.length] ?? null, now = Date.now()
    const ask = (id: string, i: number, question: string, why: string | null, options: string[], rec: number, title: string, lock: Ask['lock'] = null, hours = 2): Ask => ({
        id, question, why, options: options.map((label, n) => ({ id: `o${n}`, label, recommended: n === rec })), employeeId: DESK_REPORTS[i]?.employeeId ?? e(i), lineId: ids.items[i] ?? null, reportId: id.startsWith('report:') ? ids.reports[i] ?? null : null, title, lock, createdAt: now - hours * H,
    })
    let open: Ask[] = [
        { ...ask('report:cover:0', 0, '冬季橱窗用哪张海报？', '推荐 B。上个月画了人的海报，停下来看的路人是没画人的 1.8 倍。', ['用 A', '用 B', '用 C'], 1, '冬季橱窗的 3 张海报，推荐 B'),
            background: '做了 3 张，推荐 B。B 只画了一个人和 5 个字，站在马路对面也看得清。', pictures: [{ src: 'asset://cover-A', alt: 'A 大字报' }, { src: 'asset://cover-B', alt: 'B 一个人' }, { src: 'asset://cover-C', alt: 'C 四宫格' }],
            options: [{ id: 'o0', label: '用 A', recommended: false, note: '信息最全，但远看只看得见前两行', name: '用 A' }, { id: 'o1', label: '用 B', recommended: true, note: '停下来看的人多；代价：没有写书名', name: '用 B' }, { id: 'o2', label: '用 C', recommended: false, note: '能看出有四本书，但颜色多', name: '用 C' }] },
        ask('report:home:0', 1, '云朵首页换成新版吗？', '推荐换。12 个人试用，新版 10 个人在 5 秒内看懂，现在的版本是 4 个。', ['换成新版', '先不换'], 0, '云朵首页新版：看懂的人变多，城市列表变难找', null, 5),
        ask('report:home:1', 1, '老用户也一起换吗？', '推荐先不换。他们习惯先看城市列表。', ['一起换', '先只给新来的人'], 1, '云朵首页新版：看懂的人变多，城市列表变难找', null, 5),
        ask('report:home:2', 1, '1 月 2 日对所有人上线吗？', '推荐上。到时候有 10 天的数。', [inTwo('上', 'Yes'), '再等等'], 0, '云朵首页新版：看懂的人变多，城市列表变难找', 'publish', 5),
        ask('inbox:perm', 2, '给 Cloudy 上线权限吗？', '推荐只给「云朵桌面版」这一个项目。它碰不到别的网站。', ['只给云朵桌面版', '先不给'], 0, '雷雨提醒页做完了，卡在上线权限', 'access', 8),
        { ...ask('report:plan:0', 3, '客人在下单完成页最后点的不是取货码，下一版先改哪一处？这里会影响后面两周的排期', null, ['先把取货码放大，其余不动，看三天数据', '下单完成页整个重做，一次改完再上', '两件一起做，晚两天', '先不改，再看一周'], 0, '下单完成页点击热图：三成的人点了图，不是按钮', null, 26), maybeOld: { reportId: 'r-plan-2', title: '下单完成页改版：取货码已经放大' } },
        ask('inbox:ads', 4, '给云朵再投 200 美元吗？', '推荐先投 100。投放带来的人，第二天回来的比例还没看到。', ['先投 100', '投 200', '不投了'], 0, '云朵推广第一周：一个人 1.90 美元', 'money', 30),
    ]
    let later: Ask[] = []
    const gone = new Map<string, Ask>(), said = new Map<string, string>()
    const held: HeldAsk[] = [
        ['分享图用竖版还是横版', '能退回，先用竖版', 'undoable'], ['「明天」排在「这周」前面吗', '近 7 天看明天的人更多，放前面了', 'found'],
        ['封面字数能不能到 8 个', '你定过，不超过 6 个', 'ruled'], ['用哪个时区算「昨天」', '你定过，北京时间', 'ruled'],
    ].map(([question, how, reason], i) => ({ id: `h${i}`, question, how, reason: reason as HeldAsk['reason'], employeeId: e(i), at: now - (i + 3) * H }))
    const take = (id: string) => { const a = open.find((x) => x.id === id); if (!a) throw new SourceError('这件事已经定过了', 'not_found'); open = open.filter((x) => x !== a); gone.set(id, a); return a }
    /** By their place in EMPLOYEES of mock.ts; who fits nobody goes to 主管. */
    const names: [RegExp, number, string][] = [[/封面|海报|插画|\b(?:cover|poster|illustration|drawing)s?\b/i, 5, '插画和海报归它'], [/书讯|促销|\b(?:newsletter|promotion|sale)s?\b/i, 3, '书讯和促销归它'], [/页面|排版|按钮|\b(?:page|layout|button)s?\b/i, 1, '页面和视觉归它'], [/上线|网站|分享|\b(?:launch|website|share)\b/i, 2, '云朵桌面版归它']], boss = 7
    return {
        asks: () => wait(open),
        asksOfItem: async (itemId, reports) => wait([...open, ...gone.values()].filter((a) => a.reportId && (reports.includes(a.reportId) || (a.lineId === itemId && itemId !== '-'))).map((a) => ({ ...a, old: false, answer: gone.has(a.id) ? said.get(a.id) ?? '定过了' : null }))),
        markItems: async () => { await wait(null) },
        answerAsk: async (id, answer) => { if (answer.note && !answer.decided && asksBack(answer.note)) return wait({ stillOpen: true, asked: true } as const); const a = take(id); said.set(id, answer.note ?? a.options.find((o) => o.id === answer.optionId)?.label ?? ''); await wait(null); return undefined },
        askStates: (ids) => wait(ids.map((id) => (open.some((a) => a.id === id) ? { id, state: 'open' as const } : later.some((a) => a.id === id) ? { id, state: 'later' as const } : gone.has(id) ? (said.get(id) === '不用定了' ? { id, state: 'closed' as const } : { id, state: 'answered' as const, answer: said.get(id) ?? '' }) : { id, state: 'gone' as const, lost: { why: '报告里没有这道题' } }))),
        asksLater: () => wait(later),
        markAsks: async (l, mark) => {
            const decided: string[] = [], lost: string[] = []
            for (const id of l) {
                if (mark.op === 'open') { const a = later.find((x) => x.id === id) ?? gone.get(id); later = later.filter((x) => x.id !== id); gone.delete(id); if (a) open = [a, ...open]; continue }
                if (!open.some((x) => x.id === id)) { (gone.has(id) ? decided : lost).push(id); continue }
                const a = take(id)
                if (mark.op === 'close') { said.set(id, '不用定了'); continue }
                gone.delete(id); later = [...later, { ...a, snoozedUntil: mark.until }]
            }
            return wait({ gone: lost.map((id) => ({ id, why: '报告里没有这道题' })), decided })
        },
        reopenAsk: async (id) => { const a = gone.get(id); if (a) { gone.delete(id); open = [a, ...open] } await wait(null) },
        muteAsk: async (id) => { const a = open.find((x) => x.id === id); if (a?.lock) throw new SourceError('这类事永远要你点头', 'forbidden'); take(id); return wait({ memoryId: 'm-new', rule: `${a!.question.replace(/[？?]$/, '')}：按推荐的做，做完告诉我` }) },
        plan: async (text, employeeId) => {
            const segments = text.split(/(?<=[。；;！!？?\n])|(?=然后|另外|还有|对了)/).map((x) => x.trim()).filter((x) => x.replace(/[。；;！!，,\s]/g, '').length > 1)
            const parts: PlanPart[] = [], called = whole && !employeeId ? namedOf(text, staff()) : null, no = refusedOf(text, staff())
            segments.forEach((seg, i) => {
                const t = seg.replace(/^(然后|另外|还有|对了)[，,]?/, '').replace(/[。；;！!，,]$/, '')
                const base = { id: `p${i}`, title: t, points: [], employeeId: null, reason: '', lineId: null, segments: [i] }
                if (/^(整体|总体)?.{0,4}(不错|挺好|很好|可以)$|^(?:(?:looks|very) )?(?:good|nice|great)(?: work)?\.?$|^thanks?(?: you)?\.?$/i.test(t)) parts.push({ ...base, kind: 'ack' })
                else if (/[？?吗呢]$/.test(t) && !/^(?:can|could|would|will) you\b/i.test(t)) parts.push({ ...base, kind: 'question' })
                else if (/^(以后|都要|不要再|永远|from now on\b|always\b|never\b)/i.test(t)) parts.push({ ...base, kind: 'rule' })
                else {
                    const hit = names.find(([re, i]) => re.test(t) && !no.has(e(i) ?? '')), named = called ?? namedOf(t, staff()), who = employeeId ?? named ?? e(hit?.[1] ?? boss)
                    const same = parts.find((p) => p.kind === 'do' && p.employeeId === who)
                    if (same) { same.points = [...(same.points.length ? same.points : [same.title]), t]; same.title = `${same.points[0]}，等 ${same.points.length} 处`; same.segments.push(i) }
                    else parts.push({ ...base, kind: 'do', employeeId: who, reason: employeeId ? '你指定的' : named ? '你点了名' : hit?.[2] ?? '没有对上哪位员工，先给主管' })
                }
            })
            if (whole && parts.length) {
                const work = parts.find((p) => p.kind === 'do') ?? parts[parts.length - 1]!
                return wait({ segments: [text], whole: true as const, parts: [{ ...work, title: work.points[0] ?? work.title, points: [], segments: [0] }] })
            }
            // 「官网」: the words name one goal, and an older item may matter for it.
            const site = parts.filter((p) => p.kind === 'do' && p.title.includes('官网'))
            if (site.length) site[0]!.related = [{ lineId: 'i-home', title: 'Matemind 新首页' }, { lineId: 'i-old-3', title: '官网旧首页体检' }]
            return wait({ segments, parts, ...(new Set(site.map((p) => p.employeeId)).size > 1 ? { groups: [{ title: '官网改版', partIds: site.map((p) => p.id) }] } : {}) })
        },
        groups: () => wait(groups),
        createGroup: async (title, lineIds) => {
            if (groups.some((g) => lineIds.some((id) => g.lineIds.includes(id) || g.summaryLineId === id))) throw new SourceError('有一件已经和别的合在一起了', 'conflict')
            const g: ItemGroup = { id: `g-${++made}`, title, lineIds, summaryLineId: null, createdAt: Date.now(), closedAt: null }
            groups.push(g)
            return wait(g)
        },
        updateGroup: async (id, change) => {
            const g = groups.find((x) => x.id === id)
            if (!g) throw new SourceError('没有这件事', 'not_found')
            if (change.op === 'rename') g.title = change.title
            if (change.op === 'add') g.lineIds.push(...change.lineIds.filter((x) => !g.lineIds.includes(x)))
            if (change.op === 'remove') g.lineIds = g.lineIds.filter((x) => !change.lineIds.includes(x))
            if (change.op === 'close') g.closedAt = Date.now()
            const gone = change.op === 'dissolve' || g.lineIds.length < 2
            if (gone) groups.splice(groups.indexOf(g), 1)
            return wait(gone ? null : g)
        },
        runPlan: (parts) => wait({ failed: [], started: parts.map((p, i) => ({ partId: p.id, lineId: p.kind === 'do' ? p.lineId ?? ids.items[i] ?? null : null, memoryId: p.kind === 'rule' ? 'm-new' : null })) }),
        overview: () => {
            const today = new Date(); today.setHours(0, 0, 0, 0)
            const counts = [[1, 2, 1, 0, 12, 20, 0.1], [1, 1, 0, 0, 9, 18, 0.4], [0, 1, 0, 1, 7, 9, 2], [1, 3, 0, 0, 21, 14, 0.2], [0, 0, 2, 0, 3, 6, 26], [0, 1, 0, 0, 4, 11, 5]]
            const first = [...open].sort((a, b) => a.createdAt - b.createdAt)[0]
            return wait<Overview>({
                at: now, movedAt: null, oldest: first ? { id: first.id, question: first.question, employeeId: first.employeeId, createdAt: first.createdAt } : null,
                days: [[6, 5], [2, 3], [5, 4], [9, 7], [12, 10], [15, 13], [9, 14]].map(([added, delivered], i) => ({ start: today.getTime() - (6 - i) * 24 * H, added, delivered })),
                employees: ids.employees.slice(0, counts.length).map((employeeId, i) => { const [asks, running, held, stuck, delivered, memories, ago] = counts[i]; return { employeeId, asks, running, held, noted: 0, stuck, delivered, memories, lastAt: now - ago * H } }),
            })
        },
        handover: () => wait<Handover | null>({
            id: '2026-12-22', at: Math.max(now - 3 * H, new Date(now).setHours(0, 0, 0, 0)), // today, also just after midnight
            done: 12, unfinished: 1, costUsd: 12.4,
            lead: '雷雨提醒页做好了，卡在上线权限。分享卡片上线满 3 天，分享的人多了，新人还不多。其余都是照旧规矩做的小事。',
            items: [['雷雨提醒页', '等你给上线权限', 'stuck'], ['能分享的天气卡片', '上线第 3 天：分享的人多了，新人还不多', 'wait'], ['价格页', '减掉一半的字，已经在预览', 'done']].map(([title, note, state], i) => ({ lineId: ids.items[i] ?? null, reportId: null, title, note, employeeId: e(i + 2), state: state as 'done' | 'stuck' | 'wait' })),
            held, redone: [{ employeeId: e(0), text: '2 张封面字超过 6 个' }, { employeeId: e(1), text: '1 个页面第一屏有 3 个按钮' }],
        }),
        memoryStages: () => wait<MemoryStages>({ candidate: 2, active: 10, stopped: 2, nightly: [
            { id: 'n1', memoryId: null, kind: 'new', text: '删掉内容后，空出来的地方要重新排，不留白', note: '', at: now - 9 * H, undoable: true },
            { id: 'n2', memoryId: null, kind: 'merged', text: '页面字要少，能用图就不用字', note: '和「报告别写太长」合成一条', at: now - 9 * H, undoable: true },
            { id: 'n3', memoryId: null, kind: 'promoted', text: '网页第一屏只留一个主按钮', note: '第 3 次提到，从候选变成生效', at: now - 9 * H, undoable: true },
            { id: 'n4', memoryId: null, kind: 'expired', text: '晚上不上线', note: '30 天没人再提', at: now - 9 * H, undoable: true },
        ] }),
    }
}
