import type { EmployeePlugin } from '@matemind/protocol/v2'
import { AGENTS, DEFAULT_MODEL, MODELS_OF } from '@matemind/protocol/v2'
import type {
    Attachment,
    Conversation,
    Decision,
    DispatchInput,
    EmployeeConfig, EmployeeSetup,
    EmployeeDetail,
    GalleryCell,
    InboxEntry,
    Item,
    ItemDetail,
    MemoryAsk,
    MemoryChapter,
    MemoryEntry,
    Report,
    RunTreeItem,
    Schedule,
    SettingsData,
} from './model'
import { SourceError, noSuch, type DataSource } from './source'
import { draftFromSentence } from './draft'
import { localZone, nextWords, scheduleWhen, ONCE } from './scheduleTime'
import { nextTiming } from '@matemind/protocol/schedules'
import { arrangeStaff, counted, isYours } from './model'
import { createDeskMock, DESK_REPORTS } from './deskMock'
import { demoPicture } from './picturesMock'
import { formatSize } from './size'
import { BACKGROUND_MARK, type ItemGroup } from '@matemind/protocol/v2'
import { cutBackground, withGroups } from './together'
import { inEnglish } from '@/i18n/runtime'

/*
 * Demo data. Employee names are real Matemind employees; items and numbers are examples.
 * The text follows the design draft.
 */

const HOUR = 3_600_000
const STATE_RANK = { stuck: 0, wait: 1, busy: 2, done: 3, off: 3 } as const
const t0 = Date.now()

type Seed = Omit<EmployeeDetail, 'waiting' | 'domainList' | 'deliveries' | 'recentMemories' | 'residentLine' | 'residentSub' | 'mainConversationId'> &
    Partial<EmployeeDetail>

const EMPLOYEES: Seed[] = [
    { id: 'qh', name: '橱窗编辑', role: null, domains: '读书会 · 橱窗 · 通知', texture: 'lagoon', state: 'wait', now: '在等你选 第一期在哪里办', lastDelivery: '二楼和院子对比', often: false },
    { id: 'ds', name: '店面设计师', role: '管三家店的招牌、包装和网页样子。', domains: '设计系统 · Matemind · 招牌', texture: 'rose', state: 'wait', now: '在等你看 Matemind 新首页', lastDelivery: '旧首页体检、价签验收', often: true },
    { id: 'ch', name: 'Cloudy', role: '管云朵天气的手机版和桌面版。', domains: '云朵桌面版 · 云朵手机版', texture: 'citrus', state: 'stuck', now: '卡住了：等你给 Vercel 权限，已经 2 小时', lastDelivery: '云朵桌面版预览版', often: true },
    { id: 'mk', name: '推广策划', role: '管每周书讯和促销。', domains: '书讯 · 促销', texture: 'ocean', state: 'busy', now: '在写第 3 篇书讯，18:00 交', lastDelivery: '第 51 期书讯 2 篇', often: true },
    { id: 'hq', name: 'Matemind', role: '管 Matemind 本身：hub、网页和记忆。', domains: 'Matemind · 记忆', texture: 'orchid', state: 'busy', now: '在做记忆的领域建模审计', lastDelivery: 'V 字模型报告', often: true },
    { id: 'cr', name: '插画师', role: '管插画和海报。', domains: '插画 · 海报', texture: 'ember', state: 'done', now: '空闲 · 12 张插画刚交', lastDelivery: '面包插画 12 张' },
    { id: 'sa', name: 'Loafy', role: '管麦香面包房的订购网页。', domains: '麦香', texture: 'fern', state: 'done', now: '空闲 · 价格页改版做完了', lastDelivery: '麦香价格页' },
    // AD-35: items nobody was picked for go to 主管; 小哈 only talks with you and the staff.
    { id: 'zg', name: '主管', role: '没选员工的事都归它：先接下，再分给合适的员工。', domains: '杂事 · 分派', texture: 'lilac', state: 'done', now: '空闲', lastDelivery: null, position: 'supervisor' },
    { id: 'xh', name: '小哈', role: '替你盯着所有员工，汇总给你。', domains: '总管', texture: 'iris', state: 'done', now: '在看今天的进展', lastDelivery: null, position: 'overseer' },
]

let seq = 100
/** Resident memory per employee, shown on its chapter of the memory manual (design memory.html). */
const RESIDENT: Record<string, string> = { qh: '常驻 18/20 · 30 天用上 96 次', ds: '常驻 17/20 · 30 天用上 131 次', mk: '常驻 14/20 · 30 天用上 58 次', ch: '常驻 11/20 · 30 天用上 40 次' }
const nextId = (p: string) => `${p}-${++seq}`

interface State {
    employees: Seed[]
    items: ItemDetail[]
    groups: ItemGroup[]
    inbox: InboxEntry[]
    conversations: Conversation[]
    reports: Report[]
    decisions: Map<string, Decision>
    memories: MemoryEntry[]
    asks: MemoryAsk[]
    schedules: Schedule[]
    deleted: Schedule[]
    gallery: GalleryCell[]
    tree: RunTreeItem[]
    settings: SettingsData
    /** decisionId → previous state of the owner, for undo. */
    undo: Map<string, () => void>
}

function decision(id: string, question: string, options: [string, string][], after?: string): Decision {
    return { id, question, options: options.map(([oid, label], i) => ({ id: oid, label, primary: i === 0 })), after }
}

function seed(): State {
    const dAccount = decision('d-account', '第一期在哪里办？', [['main', '用二楼'], ['new', '用院子']], '橱窗编辑周一晚上 7 点开门。')
    const dHome = decision('d-home', '新首页可以定稿吗？', [['ok', '可以'], ['redo', '再改']], '店面设计师按这一版做其余页面。')
    const dPlan = decision('d-plan', '确认上线计划？', [['go', '可以，开始'], ['edit', '改一下']], 'Cloudy 等你在 Vercel 给权限后接着部署。')
    const dVercel = decision('d-vercel', 'Cloudy 要你给 Vercel 部署权限', [['done', '已经给了'], ['later', '晚点再说']], 'Cloudy 接着部署，做完把上线截图发你。')
    const decisions = new Map([dAccount, dHome, dPlan, dVercel].map((d) => [d.id, d]))

    const reports: Report[] = [
        ...DESK_REPORTS,
        {
            id: 'r-x-account',
            title: '读书会第一期：二楼更稳',
            employeeId: 'qh',
            date: '12-21',
            readMinutes: 2,
            lead: '下周一可能下雨。二楼有 24 个座，院子还没有棚，第一期放二楼。',
            stats: [
                { value: '24', label: '二楼座位' },
                { value: '81%', label: '二楼近 30 天上座率' },
                { value: '0', label: '院子办过几场' },
            ],
            chart: true,
            body: [
                '## 两个地方对比',
                '',
                '| 项目 | 二楼 | 院子 |',
                '| --- | --- | --- |',
                '| 座位 | 24 | 30 |',
                '| 近 30 天上座率 | 81% | — |',
                '| 天气 | 不怕下雨 | 怕下雨 |',
                '',
                '## 建议',
                '',
                '第一期用二楼，椅子提前摆好。院子先搭棚，第二期再用。',
            ].join('\n'),
            itemId: 'i-x',
            itemTitle: '读书会第一期',
            conversationId: 'c-qh',
            conversationTitle: '读书会准备',
            decision: dAccount,
        },
        {
            id: 'r-walk',
            title: '看天气流程走查：全部走通',
            employeeId: 'ch',
            date: '12-19',
            readMinutes: 3,
            lead: '预览版的看天气流程 12 步全部走通。上线只差 Vercel 部署权限。',
            stats: [
                { value: '12/12', label: '步骤通过' },
                { value: '40', label: '首批城市' },
            ],
            body: '## 走查结果\n\n- 选城市、看预报、下雨提醒都能用。\n- 先查下雨提醒，晚到最容易被发现。\n\n## 上线前\n\n要你在 Vercel 给 cloudy-bot 加部署权限。',
            itemId: 'i-chip',
            itemTitle: '云朵桌面版上线',
            conversationId: 'c-ch',
            conversationTitle: '云朵桌面版上线',
            decision: null,
        },
        {
            id: 'r-brief',
            title: '晨报：昨晚交了 6 件，记住了 4 条新规则',
            employeeId: 'hq',
            date: '12-22',
            readMinutes: 2,
            lead: '昨晚 6 件交付，2 件等你看。记忆新加 4 条，换掉 2 条。',
            stats: [
                { value: '6', label: '昨晚交付' },
                { value: '4', label: '新记住' },
                { value: '0', label: '出错' },
            ],
            body: '## 昨晚交付\n\n1. 插画师：面包插画 12 张\n2. Loafy：麦香价格页\n3. 店面设计师：Matemind 第一批高保真\n\n## 新记住\n\n- 不用进度条，事项只写现在的状态（你的批注）\n- 截图前 375 和 1440 两个宽度各看一遍',
            itemId: null,
            itemTitle: null,
            conversationId: null,
            conversationTitle: null,
            decision: null,
        },
    ]

    const items: ItemDetail[] = [
        {
            id: 'i-x', title: '读书会第一期', status: '等你选地方', employeeId: 'qh', state: 'wait', side: 'ask', updatedAt: t0 - 24 * HOUR,
            summary: '下周一晚上办第一期。两个地方已经对比完，等你选用哪个。',
            now: { id: 'n-x', employeeId: 'qh', state: 'wait', title: '橱窗编辑问你：第一期在哪里办？', when: '等了 1 天', context: '二楼 24 个座、近 30 天上座率 81%；院子宽敞，但下周可能下雨。它建议用二楼，周一晚上 7 点开始。', decision: dAccount, link: { label: '看对比报告', to: { kind: 'report', id: 'r-x-account' } } },
            conversations: [{ id: 'c-qh', employeeId: 'qh', state: 'wait', say: '读书会准备：两个地方对比完了', ctx: '最后一句：第一期用二楼，下雨也不怕', when: '1 天前' }],
            deliveries: [{ id: 'dl-1', title: '读书会第一期：二楼更稳', kind: 'report', when: '12-21', reportId: 'r-x-account' }],
            memories: [{ id: 'm-x1', text: '第一次办活动，先选下雨也能用的地方', src: '经验' }, { id: 'm-x2', text: '读书会时间：晚上 7 点来的人最多', src: '经验' }],
        },
        {
            id: 'i-chip', title: '云朵桌面版上线', status: '卡在 Vercel 权限', employeeId: 'ch', state: 'stuck', side: 'stuck', hangs: { line: 'i-chip', why: 'quiet', since: t0 - 2 * HOUR }, updatedAt: t0 - 2 * HOUR,
            summary: '目标是这周上线。预览版已经做好，现在卡在 Vercel 权限，已经等了 2 小时。',
            now: {
                id: 'n-chip', employeeId: 'ch', state: 'stuck', title: 'Cloudy 等你确认计划，第 1 步要你动手', when: '2 小时前', context: '',
                steps: [
                    { text: '在 Vercel 给 cloudy-bot 加部署权限', sub: 'Vercel › Settings › Members，大约 1 分钟', you: true },
                    { text: '部署到预览环境，走一遍看天气流程', sub: 'Cloudy 做，约 30 分钟' },
                    { text: '切到正式域名，把上线截图发你', sub: 'Cloudy 做，做完进收件箱' },
                ],
                decision: dPlan,
                link: { label: '打开 Vercel', to: { kind: 'url', url: 'https://vercel.com' } },
            },
            conversations: [
                { id: 'c-ch', employeeId: 'ch', state: 'stuck', say: '上线计划：Cloudy 拆成 3 步，等你确认', ctx: '最后一句：第 1 步要你给权限，其他我自己来', when: '2 小时前' },
                { id: 'c-ch-walk', employeeId: 'ch', state: 'done', say: '预览版走查：看天气流程全部走通', ctx: '带上了 3 条记忆 · 交付了走查报告', when: '周五', quiet: true },
            ],
            deliveries: [
                { id: 'dl-2', title: '云朵桌面版预览版', kind: 'link', when: '周五', url: 'https://example.com/preview' },
                { id: 'dl-3', title: '看天气流程走查', kind: 'report', when: '周五', reportId: 'r-walk' },
            ],
            memories: [{ id: 'm-c1', text: '云朵桌面版用现有的 Vercel 项目', src: '你说的' }, { id: 'm-c2', text: '上线前要发上线截图', src: '原则' }],
        },
        {
            id: 'i-week', title: '每周书讯 · 第 51 期', status: '还差 1 篇，今天 18:00 交', employeeId: 'mk', state: 'busy', side: 'team', updatedAt: t0 - 0.2 * HOUR,
            summary: '每期 3 篇书讯。前 2 篇写完了，第 3 篇今天 18:00 交。', now: null,
            conversations: [{ id: 'c-mk', employeeId: 'mk', state: 'busy', say: '第 51 期书讯：写完第 2 篇', ctx: '正在写第 3 篇「下雨天适合读的三本书」', when: '5 分钟前' }],
            deliveries: [{ id: 'dl-4', title: '第 51 期书讯 2 篇', kind: 'report', when: '今天', reportId: null }],
            memories: [{ id: 'm-w1', text: '书讯周四 18:00 前交', src: '习惯' }],
        },
        {
            id: 'i-home', title: 'Matemind 新首页', status: '等你看这一版', employeeId: 'ds', state: 'wait', side: 'ask', updatedAt: t0 - 1.5 * HOUR,
            summary: '首页按你的意见改完了，其余页面一页一页在交。',
            now: { id: 'n-home', employeeId: 'ds', state: 'wait', title: '店面设计师请你看 Matemind 新首页', when: '09:10', context: '7 个页面，375 和 1440 各一张。首页按你的意见改完了。', decision: dHome },
            conversations: [{ id: 'c-ds', employeeId: 'ds', state: 'wait', say: 'Matemind 新首页：按首页风格做其余页面', ctx: '新首页可以定稿吗？', when: '09:10' }],
            deliveries: [], memories: [{ id: 'm-d1', text: '不用进度条，事项只写现在的状态', src: '你说的' }],
        },
        {
            id: 'i-mem', title: '记忆按地址重做', status: '在做领域建模审计', employeeId: 'hq', state: 'busy', side: 'team', updatedAt: t0 - 0.5 * HOUR,
            summary: '让每条记忆都按「谁的、哪件事」来存。', now: null,
            conversations: [{ id: 'c-hq', employeeId: 'hq', state: 'busy', say: '记忆按地址重做：写完存放规则', ctx: '审计帮手在归类旧记忆', when: '8 分钟前' }],
            deliveries: [], memories: [],
        },
        { id: 'i-cover', title: '面包插画第二批', status: '在做后 6 条，明天中午交', employeeId: 'cr', state: 'busy', side: 'team', updatedAt: t0 - 3 * HOUR, summary: '', now: null, conversations: [], deliveries: [], memories: [] },
        { id: 'i-price', title: '麦香价格页', status: '在加礼盒价格，周四上预览站', employeeId: 'sa', state: 'busy', side: 'team', updatedAt: t0 - 5 * HOUR, summary: '', now: null, conversations: [], deliveries: [], memories: [] },
        { id: 'i-lawyer', title: '问房东租约的事', status: '你周五记的', employeeId: 'zg', state: 'done', side: 'note', notedAt: '周五', updatedAt: t0 - 72 * HOUR, summary: '先记下，归主管，还没开工。', now: null, conversations: [], deliveries: [], memories: [] },
    ]
    for (let i = 0; i < 12; i++) {
        items.push({ id: `i-old-${i}`, title: ['面包插画 12 张', '麦香价格页改版', '二楼和院子对比', '官网旧首页体检'][i % 4] + (i > 3 ? ` · ${i}` : ''), status: '做完了', reopens: true, employeeId: ['cr', 'sa', 'qh', 'ds'][i % 4], state: 'done', side: 'done', updatedAt: t0 - (30 + i * 10) * HOUR, summary: '', now: null, conversations: [], deliveries: [], memories: [] })
    }

    // One thing in the hands of two: one half is with the user, the other is still at work.
    items.push(
        { id: 'i-site', title: '官网首页改版', status: '交了第一版，等你看', employeeId: 'ds', state: 'wait', side: 'given', handedIn: true, updatedAt: t0 - 0.6 * HOUR, last: '第一屏只留一个按钮，其余往下排', when: '36 分钟前', summary: '', now: null, conversations: [], deliveries: [], memories: [] },
        { id: 'i-site-words', title: '官网文案重写', status: '在写第二屏', employeeId: 'mk', state: 'busy', side: 'team', updatedAt: t0 - 0.3 * HOUR, last: '第一屏的标题定成 9 个字', when: '18 分钟前', summary: '', now: null, conversations: [], deliveries: [], memories: [] },
    )
    const groups: ItemGroup[] = [{ id: 'g-site', title: '官网改版', lineIds: ['i-site', 'i-site-words'], summaryLineId: null, createdAt: t0 - 5 * HOUR, closedAt: null }]

    const inbox: InboxEntry[] = [
        { id: 'in-x', group: 'reply', employeeId: 'qh', state: 'wait', say: '橱窗编辑问你：第一期读书会在哪里办？', ctx: '二楼 24 个座，院子宽敞但没有棚；它倾向二楼', when: '1 天前', decision: dAccount, to: { kind: 'conversation', id: 'c-qh' }, createdAt: t0 - 24 * HOUR },
        { id: 'in-home', group: 'reply', employeeId: 'ds', state: 'wait', say: '店面设计师请你看 Matemind 新首页', ctx: '就是这一页，375 和 1440 各一张', when: '09:10', decision: dHome, to: { kind: 'conversation', id: 'c-ds' }, createdAt: t0 - 1.5 * HOUR },
        { id: 'in-chip', group: 'stuck', employeeId: 'ch', state: 'stuck', say: 'Cloudy 卡住了：云朵桌面版上线要你给 Vercel 权限', ctx: '只差这一步，其他都准备好了', when: '2 小时', decision: dVercel, to: { kind: 'item', id: 'i-chip' }, createdAt: t0 - 2 * HOUR },
        { id: 'in-week', group: 'today', employeeId: 'mk', state: 'busy', say: '推广策划今天 18:00 交第 3 篇书讯', ctx: '3 篇写完 2 篇', when: '今天', to: { kind: 'item', id: 'i-week' }, createdAt: t0 - 0.2 * HOUR },
        { id: 'in-brief', group: 'done', employeeId: 'hq', state: 'done', say: '晨报：昨晚交了 6 件，记住了 4 条新规则', ctx: '定时 · 每天 08:00 · 点开看 6 件是什么', when: '08:00', brief: true, to: { kind: 'report', id: 'r-brief' }, createdAt: t0 - 3 * HOUR },
        { id: 'in-cover', group: 'done', employeeId: 'cr', state: 'done', say: '插画师交了 12 张面包插画', ctx: '挑出你喜欢的，它照着做下一批', when: '昨天', to: { kind: 'item', id: 'i-cover' }, createdAt: t0 - 14 * HOUR },
        { id: 'in-price', group: 'done', employeeId: 'sa', state: 'done', say: 'Loafy 改完了 麦香价格页', ctx: '新价格表已经上线预览站', when: '周一', to: { kind: 'item', id: 'i-price' }, createdAt: t0 - 40 * HOUR },
    ]

    const conversations: Conversation[] = [
        {
            id: 'c-qh', employeeId: 'qh', itemId: 'i-x', title: '读书会第一期', status: '等你选地方', state: 'wait', sessionId: null,
            turns: [
                { id: 't1', role: 'me', text: '帮我准备读书会第一期，下周一办。' },
                { id: 't2', role: 'agent', employeeId: 'qh', when: '周五', state: 'done', text: '好。我先对比两个地方，明天给你结论；通知和海报等地方定了再写。', blocks: [], memories: 4 },
                { id: 't3', role: 'me', text: '好，开始吧。' },
                {
                    id: 't4', role: 'agent', employeeId: 'qh', when: '1 天前', state: 'wait', text: '两个地方我都对比完了。结论：第一期用二楼，下雨也不怕，院子还没有棚。', memories: 4, work: { since: 0, until: 74_000, steps: [{ at: 1, tool: 'think', about: null, done: true }, { at: 2, tool: 'WebSearch', about: '下周一 晚上 天气', done: true }, { at: 3, tool: 'WebSearch', about: '小店 读书会 多少人合适', done: true }, { at: 4, tool: 'WebFetch', about: 'weather.example.com', done: true }, { at: 5, tool: 'Read', about: '场地记录.csv', done: true }, { at: 6, tool: 'mcp__matemind__report_create', about: '读书会第一期：二楼更稳', done: true }] },
                    blocks: [
                        { kind: 'report', title: '读书会第一期：二楼更稳', reportId: 'r-x-account', kpis: [{ value: '24', label: '二楼座位' }, { value: '81%', label: '近 30 天上座率' }, { value: '0', label: '院子办过几场' }], chart: true },
                        { kind: 'ask', decision: dAccount },
                    ],
                },
            ],
        },
        // Two states of the same talk, for the 「出错」 and 「加载中」 designs.
        {
            id: 'c-qh-error', employeeId: 'qh', itemId: 'i-x', title: '读书会第一期', status: '这一轮没答完', state: 'wait', sessionId: null,
            turns: [
                { id: 'e1', role: 'me', text: '帮我准备读书会第一期，下周一办。' },
                { id: 'e2', role: 'agent', employeeId: 'qh', when: '周五', state: 'done', text: '好。我先对比两个地方，明天给你结论；通知和海报等地方定了再写。', blocks: [], memories: 4 },
                { id: 'e3', role: 'me', text: '好，开始吧。' },
                { id: 'e4', role: 'agent', employeeId: 'qh', when: '刚刚', state: 'wait', text: '', blocks: [], memories: 0, error: '连不上天气网站，拿不到下周的预报。' },
            ],
        },
        {
            id: 'c-qh-busy', employeeId: 'qh', itemId: 'i-x', title: '读书会第一期', status: '在看数据', state: 'busy', sessionId: null,
            turns: [
                { id: 'b1', role: 'me', text: '帮我准备读书会第一期，下周一办。' },
                { id: 'b2', role: 'agent', employeeId: 'qh', when: '周五', state: 'done', text: '好。我先对比两个地方，明天给你结论；通知和海报等地方定了再写。', blocks: [], memories: 4 },
                { id: 'b3', role: 'me', text: '好，开始吧。' },
                { id: 'b4', role: 'agent', employeeId: 'qh', when: '', state: 'busy', text: '', blocks: [], memories: 0, thinking: true, work: { since: Date.now() - 23_000, until: null, steps: [{ at: 1, tool: 'think', about: null, done: true }, { at: 2, tool: 'WebSearch', about: '下周一 晚上 天气 风力', done: true }, { at: 3, tool: 'WebFetch', about: 'weather.example.com', done: true }, { at: 4, tool: 'Read', about: '场地记录.csv', done: true }, { at: 5, tool: 'think', about: null, done: true }, { at: 6, tool: 'Bash', about: '算两个地方的上座率', done: false }] } },
            ],
        },
        {
            id: 'c-ds', employeeId: 'ds', itemId: 'i-home', title: 'Matemind 新首页', status: '等你看', state: 'wait', sessionId: null,
            turns: [
                { id: 't1', role: 'me', text: '首页还可以，其他的继续做下试试看。' },
                { id: 't2', role: 'agent', employeeId: 'ds', when: '09:10', state: 'wait', text: '好。我按首页的风格一页一页做，做好一页先给你看一页。新首页在这里，你看下要不要再调。', blocks: [{ kind: 'ask', decision: dHome }], memories: 3 },
            ],
        },
        {
            id: 'c-ch', employeeId: 'ch', itemId: 'i-chip', title: '云朵桌面版上线', status: '卡在 Vercel 权限', state: 'stuck', sessionId: null,
            turns: [
                { id: 't1', role: 'me', text: '云朵桌面版这周上线吧。' },
                { id: 't2', role: 'agent', employeeId: 'ch', when: '2 小时前', state: 'stuck', text: '我把上线拆成 3 步。第 1 步要你在 Vercel 给 cloudy-bot 加部署权限，其他我自己来。', blocks: [{ kind: 'ask', decision: dPlan }], memories: 2 },
            ],
        },
        {
            id: 'c-mk', employeeId: 'mk', itemId: 'i-week', title: '每周书讯 · 第 51 期', status: '还差 1 篇', state: 'busy', sessionId: null,
            turns: [
                { id: 't1', role: 'me', text: '第 51 期书讯照常 3 篇。' },
                { id: 't2', role: 'agent', employeeId: 'mk', when: '5 分钟前', state: 'busy', text: '前 2 篇写完了。第 3 篇写「下雨天适合读的三本书」，18:00 前交。', blocks: [], memories: 2 },
            ],
        },
        {
            id: 'c-hq', employeeId: 'hq', itemId: 'i-mem', title: '记忆按地址重做', status: '在做领域建模审计', state: 'busy', sessionId: null,
            turns: [{ id: 't1', role: 'me', text: '把记忆按「谁的、哪件事」重做。' }, { id: 't2', role: 'agent', employeeId: 'hq', when: '8 分钟前', state: 'busy', text: '存放规则写完了。审计帮手在把旧记忆归到地址，已经归完 620 条。', blocks: [], memories: 5 }],
        },
    ]

    conversations.push({
        id: 'c-site-words', employeeId: 'mk', itemId: 'i-site-words', title: '官网文案重写', status: '在写第二屏', state: 'busy', sessionId: null,
        turns: [
            { id: 't1', role: 'me', text: `官网的文案重写一遍，短一点。${BACKGROUND_MARK}这是「官网改版」的一部分，另一半是店面设计师在做「官网首页改版」。\n要对接就直接问他。\n之前那件「官网旧首页体检」的结论：第一屏字太多，手机上要滑三次才看到按钮。` },
            { id: 't2', role: 'agent', employeeId: 'mk', when: '18 分钟前', state: 'busy', text: '第一屏写完了，标题 9 个字。我问过店面设计师，按钮只留一个，所以文案也只说一件事。', blocks: [], memories: 2 },
        ],
    })

    const mem = (id: string, facet: MemoryEntry['facet'], text: string, address: MemoryEntry['address'], addressLabel: string, src: string, uses: string, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({
        id, facet, text, address, addressLabel, src, uses, srcRefs: [{ label: src.split(' · ')[0], to: null }],
        coordinates: address.kind === 'employee' ? { user: 'default', employee: address.id } : address.kind === 'domain' ? { user: 'default', domain: address.name } : { user: 'default' },
        facetTags: { maturity: [({ 原则: 'principle', 事实: 'fact' } as Record<string, string>)[facet] ?? 'experience'], ...(extra.topic ? { topic: [extra.topic] } : {}) },
        versions: [{ version: 1, note: `v1 · ${src}`, text, current: true }],
        ...extra,
    })
    const you = { kind: 'you' } as const
    const emp = (id: string) => ({ kind: 'employee', id }) as const
    const dom = (name: string) => ({ kind: 'domain', name }) as const
    const memories: MemoryEntry[] = [
        mem('m-red', '原则', '红色只表示出错', you, '你', '你在对话「Matemind 首页」里说的 · 12-16', '用上 41 次'),
        mem('m-light', '审美', '浅色底，留白多，一屏只放一件事', you, '你', '你 · 12-20', '用上 23 次'),
        mem('m-9am', '习惯', '早上 9 点前不找你，事情攒进晨报', you, '你', '你 · 12-03', '用上 17 次'),
        mem('m-ste', '原则', '给出版社的邮件先写要几本', you, '你', '你 · 11-28', '用上 6 次'),
        mem('m-x21', '经验', '读书会时间：晚上 7 点来的人最多', emp('qh'), '橱窗编辑 › 领域 读书会', '报告「读书会到场分析」· 12-18', '近 30 天带进工作 12 次，橱窗编辑真用上 7 次', {
            topic: '活动时间', conflict: true,
            srcRefs: [{ label: '报告「读书会到场分析」', to: { kind: 'report', id: 'r-x-account' } }, { label: '对话「读书会怎么开始」', to: { kind: 'conversation', id: 'c-qh' } }],
            versions: [
                { version: 3, note: 'v3 · 现在用的 · 12-18 夜间整理合并了 2 条', text: '读书会时间：晚上 7 点来的人最多', diff: [{ keep: '读书会时间：晚上 ' }, { del: '6–8 点' }, { ins: '7 点' }, { keep: '来的人最多' }], current: true },
                { version: 2, note: 'v2 · 12-09 橱窗编辑按报告改的', text: '读书会时间：晚上 6–8 点来的人最多', diff: [{ keep: '读书会时间：' }, { del: '晚上' }, { ins: '晚上 6–8 点' }, { keep: '来的人最多' }] },
                { version: 1, note: 'v1 · 12-02 橱窗编辑在对话「读书会怎么开始」里记下', text: '读书会放晚上人多' },
            ],
        }),
        mem('m-x9', '经验', '读书会时间：早上 9 点', emp('qh'), '橱窗编辑 › 领域 读书会', '对话「读书会怎么开始」· 11-30', '用上 1 次', { conflict: true }),
        mem('m-thread', '习惯', '通知第一行写时间，地址放第二行', emp('qh'), '橱窗编辑', '对话「通知格式」· 12-02', '用上 4 次'),
        mem('m-xhs', '事实', '海报标题 20 字内看的人最多', emp('qh'), '橱窗编辑', '报告「海报标题测试」· 12-11', '用上 3 次'),
        mem('m-375', '经验', '截图前 375 和 1440 两个宽度各看一遍', emp('ds'), '店面设计师', '事项「Matemind 新首页」· 12-22', '用上 9 次'),
        mem('m-42', '审美', '报告正文一行不超过 42 个字', emp('ds'), '店面设计师', '对话「报告排版」· 12-08', '用上 14 次'),
        mem('m-noprog', '原则', '不用进度条，事项只写现在的状态', emp('ds'), '店面设计师', '你的批注 · 12-22', '用上 2 次', { isNew: true }),
        mem('m-weekly', '习惯', '书讯周四 18:00 前交', emp('mk'), '推广策划', '对话「书讯节奏」· 11-20', '用上 8 次'),
        mem('m-budget', '经验', '促销预算先给回头客最多的 2 个时段', emp('mk'), '推广策划', '报告「11 月促销复盘」· 12-01', '用上 5 次'),
        mem('m-vercel', '事实', '云朵桌面版用 Vercel 部署，权限在你手上', emp('ch'), 'Cloudy', '事项「云朵桌面版上线」· 12-22', '用上 3 次'),
        mem('m-lyric', '经验', '先查下雨提醒，晚到最容易被发现', emp('ch'), 'Cloudy', '对话「天气走查」· 12-19', '用上 2 次'),
        mem('m-48h', '经验', '第一次办活动，先选下雨也能用的地方', dom('读书会'), '领域 读书会', '事项「读书会第一期」· 12-21', '用上 2 次'),
        mem('m-mon', '经验', '第一期放周一晚上，避开周末客流', dom('读书会'), '领域 读书会', '事项「读书会第一期」· 12-21', '新', { isNew: true }),
        mem('m-17k', '事实', '二楼 24 个座，近 30 天上座率 81%', dom('读书会'), '领域 读书会', '报告「二楼和院子对比」· 12-21', '用上 1 次'),
        mem('m-credit', '事实', '积分按实付金额算，退货要扣回', dom('会员积分'), '领域 会员积分', '对话「积分核对」· 12-11', '用上 11 次'),
        mem('m-test', '经验', '改价前先在测试环境核一遍总价', dom('会员积分'), '领域 会员积分', '事项「积分改版」· 12-14', '用上 4 次'),
        mem('m-night', '原则', '打烊以后不给客人打电话', you, '你', '收件箱里的回复 · 12-10', '用上 9 次'),
        mem('m-voice', '经验', '菜单照片先拍切面', emp('cr'), '插画师 › 领域 插画', '插画师自己总结的', '', { stage: 'candidate' }),
        mem('m-week', '经验', '促销先小范围试一周再加', emp('mk'), '推广策划', '推广策划自己总结的', '', { stage: 'candidate' }),
        mem('m-late', '习惯', '晚上不上线', you, '你', '你说的', '', { stage: 'stopped' }),
        mem('m-long', '习惯', '报告别写太长', emp('ds'), '店面设计师', '店面设计师自己总结的', '', { stage: 'stopped' }),
    ]
    // Numbers for the page: [mentioned, used, blocked, days since the last use].
    const N: Record<string, [number, number, number, number]> = {
        'm-red': [4, 41, 6, 0], 'm-light': [5, 23, 9, 0], 'm-9am': [2, 17, 0, 1], 'm-ste': [1, 6, 1, 4], 'm-x21': [3, 7, 2, 0], 'm-x9': [1, 1, 0, 22], 'm-thread': [2, 4, 1, 1], 'm-xhs': [1, 3, 0, 6],
        'm-375': [3, 9, 4, 0], 'm-42': [2, 14, 3, 1], 'm-weekly': [1, 8, 0, 5], 'm-budget': [2, 5, 1, 3], 'm-vercel': [1, 3, 0, 0], 'm-lyric': [1, 2, 0, 3], 'm-48h': [1, 2, 0, 1], 'm-17k': [1, 1, 0, 1], 'm-credit': [3, 11, 2, 2], 'm-test': [2, 4, 1, 8], 'm-night': [3, 9, 2, 1],
        'm-voice': [2, 0, 0, -1], 'm-week': [1, 0, 0, -1], 'm-late': [1, 2, 0, 41], 'm-long': [2, 5, 0, 12],
    }
    memories.forEach((m, i) => {
        const [mentioned, used, blocked, days] = N[m.id] ?? [1, 0, 0, -1]
        m.stage ??= 'active'
        m.src = m.src.replace(/\s*· /g, '，')
        m.uses = m.stage === 'stopped' ? (m.id === 'm-long' ? '被新的一条取代了' : '停用了，后台没记下原因') : used > 6 ? '每次开工都带上' : '做到相关的事才去查'
        m.counts = { mentioned, carried: used * 2, used, blocked }
        m.updatedAt = Date.now() - (i + 1) * HOUR
        const domain = m.addressLabel.split('领域 ')[1]
        if (domain) m.coordinates = { ...m.coordinates, domain }
        Object.assign(m, days < 0 ? {} : { lastUsedAt: Date.now() - days * 24 * HOUR }, m.id === 'm-long' ? { replaced: true } : {})
    })

    const asks: MemoryAsk[] = [
        { id: 'a-conflict', kind: 'conflict', employeeId: 'qh', tag: '冲突 · 橱窗编辑 · 领域 读书会', title: '两条说法相反，留哪条？', pair: { left: { text: '读书会时间：晚上 7 点来的人最多', src: '报告「读书会到场分析」· 12-18 · 用上 7 次' }, right: { text: '读书会时间：早上 9 点', src: '对话「读书会怎么开始」· 11-30 · 用上 1 次' } }, options: [{ id: 'left', label: '留左边', primary: true }, { id: 'right', label: '留右边' }, { id: 'both', label: '都留，分场合' }] },
        { id: 'a-promote', kind: 'promote', employeeId: null, tag: '升原则 · 你', title: '这条经验你说过 3 次，升成原则吗？', context: '「电脑上用两栏，单栏太浪费空间」', options: [{ id: 'yes', label: '升成原则', primary: true }, { id: 'no', label: '还是经验' }] },
        { id: 'a-facet', kind: 'facet', employeeId: 'ds', tag: '新分面值 · 审美', title: '「审美 › 排版」试了 2 周，转正吗？', context: '命中 14 次。例：报告正文一行不超过 42 个字', options: [{ id: 'yes', label: '转正', primary: true }, { id: 'no', label: '不要了' }] },
        { id: 'a-layer', kind: 'layer', employeeId: 'hq', tag: '新地址层 · Matemind 提的', title: '在领域下面加一层「项目」吗？', context: '试了 2 周：「会员」下 177 条拆成 3 个项目，员工找对记忆的次数多了 12%', options: [{ id: 'yes', label: '加这一层', primary: true }, { id: 'no', label: '不加' }] },
        { id: 'a-domain', kind: 'domain', employeeId: 'hq', tag: '领域变动 · 会员', title: '把「会员」拆成积分和订单两个领域？', context: '「会员」太粗。拆开会动到 177 条记忆，橱窗编辑和店面设计师会跟着换', options: [{ id: 'yes', label: '同意拆', primary: true }, { id: 'look', label: '先看怎么分' }, { id: 'no', label: '不拆' }] },
    ]

    const schedules: Schedule[] = [
        { id: 's1', employeeId: 'mk', state: 'busy', when: '每周二 10:00', what: '推广策划汇总上周的促销数据', last: '上周发了：花了 800 元，带来 64 位新客', next: '在做', nextSub: '11 点前发你', paused: false, section: 'today' },
        { id: 's2', employeeId: 'qh', state: 'done', when: '每天 14:00', what: '橱窗编辑看 读者的来信和留言', last: '昨天回了 18 条，2 条等你定', next: '今天 14:00', nextSub: '3 小时后', paused: false, section: 'today' },
        { id: 's3', employeeId: 'ch', state: 'done', when: '工作日 18:00', what: 'Cloudy 报云朵桌面版的新用户', last: '昨天新增 214 人，比前天多 12%', next: '今天 18:00', nextSub: '7 小时后', paused: false, section: 'today' },
        { id: 's4', employeeId: 'mk', state: 'stuck', when: '每晚 23:00', what: '推广策划做同行菜单对比', last: '昨晚没做成：额度用完了', next: '今晚 23:00', nextSub: '12 小时后', paused: false, section: 'today' },
        { id: 's5', employeeId: 'ds', state: 'done', when: '每天 08:00', what: '店面设计师给你发晨报', last: '今早发了，3 件要你看', next: '明早 08:00', nextSub: '周三', paused: false, section: 'later' },
        { id: 's6', employeeId: 'sa', state: 'done', when: '每周四 09:00', what: 'Loafy 查 麦香 对手的价格', last: '上周四发了，2 家对手降了价', next: '周四 09:00', nextSub: '12 月 24 日', paused: false, section: 'later' },
        { id: 's7', employeeId: 'cr', state: 'done', when: '每周五 20:00', what: '插画师出下周的黑板画选题', last: '上周交了 12 个，你挑了 5 个', next: '周五 20:00', nextSub: '12 月 25 日', paused: false, section: 'later' },
        { id: 's8', employeeId: 'hq', state: 'done', when: '每周日 22:00', what: 'Matemind 整理这一周的记忆', last: '你 12 月 8 日暂停了', next: '恢复后', nextSub: '周日 22:00', paused: true, section: 'off' },
    ]
    // What the one-line demo rows leave out: the time as the hub keeps it, and what to do in full.
    const CRONS = ['0 10 * * 2', '0 14 * * *', '0 18 * * 1-5', '0 23 * * *', '0 8 * * *', '0 9 * * 4', '0 20 * * 5', '0 22 * * 0']
    schedules.forEach((x, i) => Object.assign(x, { cron: CRONS[i], timezone: localZone(), kind: 'repeat', name: x.what, prompt: `${x.what}。\n\n1. 先看上次留下的问题。\n2. 数字写清来源。\n3. 拿不准的列出来问我。` }))

    const g = (id: string, title: string, employeeId: string | null, date: string, cover: GalleryCell['cover'], extra: Partial<GalleryCell> = {}): GalleryCell => ({ id, title, employeeId, date, cover, to: null, ...extra })
    const gallery: GalleryCell[] = [
        g('g1', 'Matemind 第二批高保真', 'ds', '12-22', 'web', { waiting: true, to: { kind: 'item', id: 'i-home' } }),
        g('g2', '第 51 期书讯', 'mk', '12-22', 'report', { waiting: true, to: { kind: 'item', id: 'i-week' } }),
        g('g3', '云朵桌面版首页', 'ch', '12-22', 'web', { waiting: true }),
        g('g4', '12 张面包插画', 'cr', '12-21', 'tiles', { waiting: true }),
        g('g5', '二楼和院子对比', 'qh', '12-21', 'chart', { remembered: true, to: { kind: 'report', id: 'r-x-account' } }),
        g('g6', '麦香价格页改版', 'sa', '12-21', 'web', { remembered: true }),
        g('g7', '揉面短片 · 30 秒', 'cr', '12-20', 'video', { coverArg: '0:30', remembered: true }),
        g('g8', '品牌色和字体规范', null, '12-20', 'file', { coverArg: 'PDF', remembered: true }),
        g('g9', '竞品截图 8 张', null, '12-19', 'tiles'),
        g('g10', '书签草图 3 张', 'qh', '12-19', 'image'),
        g('g11', '看天气流程走查', 'ch', '12-19', 'report', { remembered: true, to: { kind: 'report', id: 'r-walk' } }),
        g('g12', '城市名单原表', null, '12-18', 'sheet', { remembered: true }),
        g('g13', '第 50 周促销复盘', 'mk', '12-18', 'chart', { remembered: true }),
        g('g14', '产品介绍录音 · 6 分钟', null, '12-17', 'audio'),
        g('g15', '新书开箱 · 45 秒', 'cr', '12-17', 'video', { coverArg: '0:45' }),
        g('g16', '晨报 12-22', 'hq', '12-22', 'report', { to: { kind: 'report', id: 'r-brief' } }),
    ]

    const tree: RunTreeItem[] = [
        { itemId: 'i-chip', title: '云朵桌面版上线', employeeId: 'ch', state: 'stuck', now: '卡在 Vercel 权限', kids: [
            { id: 'rn1', kind: '对话', employeeId: 'ch', text: 'Cloudy 的主对话', time: '2 小时 10 分', last: '10:20 起没有新进展' },
            { id: 'rn2', kind: '分身', employeeId: 'ch', text: '部署帮手：每 10 分钟重试一次部署', time: '2 小时', last: '2 分钟前又试了一次', error: 'Vercel 拒绝部署：它不在 acme 团队里' },
            { id: 'rn3', kind: '分身', employeeId: 'ch', text: '城市帮手：核对 40 个城市的名字和坐标', time: '35 分钟', last: '1 分钟前核对完第 27 个' },
        ] },
        { itemId: 'i-week', title: '每周书讯 · 第 51 期', employeeId: 'mk', state: 'busy', now: '还差 1 篇，今天 18:00 交', kids: [
            { id: 'rn4', kind: '对话', employeeId: 'mk', text: '推广策划的主对话', time: '1 小时 20 分', last: '5 分钟前写完第 2 篇' },
            { id: 'rn5', kind: '分身', employeeId: 'mk', text: '写作帮手：写第 3 篇「下雨天适合读的三本书」', time: '18 分钟', last: '刚刚写到第 4 段' },
            { id: 'rn6', kind: '群聊', employeeId: 'cr', text: '和插画师商量第 3 篇的配图', time: '12 分钟', last: '3 分钟前插画师发来 2 张草图' },
        ] },
        { itemId: 'i-home', title: 'Matemind 新页面', employeeId: 'ds', state: 'busy', now: '第二批页面在做', kids: [
            { id: 'rn7', kind: '对话', employeeId: 'ds', text: '店面设计师的主对话', time: '3 小时', last: '1 分钟前交了运行情况页' },
            { id: 'rn8', kind: '分身', employeeId: 'ds', text: '页面帮手：记忆页、定时页', time: '40 分钟', last: '刚刚截完 6 张图' },
        ] },
        { itemId: 'i-mem', title: '记忆按地址重做', employeeId: 'hq', state: 'busy', now: '在做领域建模审计', kids: [
            { id: 'rn9', kind: '对话', employeeId: 'hq', text: 'Matemind 的主对话', time: '5 小时', last: '8 分钟前写完审计第 3 节' },
            { id: 'rn10', kind: '分身', employeeId: 'hq', text: '审计帮手：把 1545 条记忆归到地址', time: '1 小时', last: '刚刚归完 620 条' },
        ] },
    ]

    const settings: SettingsData = {
        summary: '有 1 件要你处理：Vercel 要你重新授权，Cloudy 在等。其余都正常。',
        email: 'you@example.com',
        plan: 'Pro 套餐 · 这个月用了 62%，31 日重置',
        displayName: 'Sam',
        model: 'Opus 5.5',
        thinking: '自动：难的事多想一会儿',
        pushOnlyDecisions: true,
        dailySummary: false,
        pushTo: '手机和这台电脑',
        theme: 'system',
        services: [
            { name: 'GitHub', status: '已连上，3 个仓库能用' },
            { name: 'Vercel', status: '要你重新授权，Cloudy 在等', attention: true },
            { name: 'Obsidian', status: '已连上，记忆会同步到「工作笔记」' },
        ],
    }

    return { employees: EMPLOYEES.map((e) => ({ ...e })), items, groups, inbox, conversations, reports, decisions, memories, asks, schedules, deleted: [], gallery, tree, settings, undo: new Map() }
}

const delay = <T,>(value: T, ms = 120): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))
const clone = <T,>(v: T): T => structuredClone(v)

export function createMockSource(options: { latency?: number; /** See createDeskMock. */ whole?: boolean } = {}): DataSource {
    let s = seed()
    const ms = options.latency ?? 120
    const ok = <T,>(v: T) => delay(clone(v), ms)

    const files: Record<string, EmployeeConfig['files']> = {}, setups: Record<string, EmployeeSetup> = {}, plugins: Record<string, EmployeePlugin[]> = {}
    const pluginsOf = (id: string): EmployeePlugin[] => plugins[id] ?? [{ id: 'dispatch', name: '只对话、分发、合并', what: '先回你的话，长活交给对的同事或分身，收回来核对后合成一份给你', on: s.employees.find((e) => e.id === id)?.position !== 'overseer', level: 'short', levels: [{ value: 'short', label: '短活自己做', what: '超时就派出去' }, { value: 'strict', label: '只派活', what: '和旧版一样' }] }]
    const empById = (id: string | null) => s.employees.find((e) => e.id === id)
    const itemById = (id: string) => {
        const it = s.items.find((i) => i.id === id)
        if (!it) throw new SourceError(noSuch('这件事'), 'not_found')
        return it
    }
    const findDecision = (id: string) => s.decisions.get(id)
    /** Copies of a memory before each change, newest last, for 撤回. */
    const before = new Map<string, MemoryEntry[]>()
    const keep = (m: MemoryEntry) => { before.set(m.id, [...(before.get(m.id) ?? []), clone({ ...m, pinned: !!m.pinned })]) }

    /** Keep every copy of a decision (inbox, item, conversation, report) in step. */
    const applyDecision = (id: string, answer: string | undefined) => {
        const d = findDecision(id)
        if (d) d.answer = answer
        const patch = (x: { decision?: Decision | null } | null | undefined) => {
            if (x?.decision?.id === id) x.decision.answer = answer
        }
        s.inbox.forEach(patch)
        s.reports.forEach(patch)
        s.items.forEach((i) => patch(i.now ?? undefined))
        s.conversations.forEach((c) => c.turns.forEach((t) => {
            if (t.role === 'agent') t.blocks.forEach((b) => { if (b.kind === 'ask' && b.decision.id === id) b.decision.answer = answer })
        }))
    }

    /** A new version of a memory's text. */
    const rewrite = async (id: string, text: string) => {
        const m = s.memories.find((x) => x.id === id)
        if (!m) throw new SourceError(noSuch('这条记忆'), 'not_found')
        keep(m)
        const top = m.versions[0]?.version ?? 0
        m.versions.forEach((v) => { v.current = false })
        m.versions.unshift({ version: top + 1, note: `v${top + 1} · 现在用的 · 你刚改的`, text, diff: [{ del: m.text }, { ins: text }], current: true })
        m.text = text
        return ok(m)
    }

    const desk = createDeskMock({ employees: s.employees.map((e) => e.id), reports: s.reports.map((r) => r.id), items: s.items.map((i) => i.id) }, ok, s.groups, options.whole, () => s.employees.filter((e) => e.position !== 'overseer'))
    const source: DataSource = {
        kind: 'mock',
        ...desk,
        async memoryStages() {
            const n = (stage: MemoryEntry['stage']) => s.memories.filter((m) => m.stage === stage).length
            const at = Date.now() - 9 * 3_600_000
            return ok({ candidate: n('candidate'), active: n('active'), stopped: n('stopped'), nightly: [
                { id: 'n1', memoryId: 'm-noprog', kind: 'new' as const, text: '不用进度条，事项只写现在的状态', note: '', at, undoable: true },
                { id: 'n2', memoryId: 'm-42', kind: 'merged' as const, text: '报告正文一行不超过 42 个字', note: '和「报告别写太长」合成一条', at, undoable: true },
                { id: 'n3', memoryId: 'm-375', kind: 'promoted' as const, text: '截图前 375 和 1440 两个宽度各看一遍', note: '第 3 次提到，从候选变成生效', at, undoable: true },
                { id: 'n4', memoryId: 'm-late', kind: 'expired' as const, text: '晚上不上线', note: '30 天没人再提', at, undoable: true },
            ] })
        },
        async home() {
            const pausedIds = new Set(s.items.filter((i) => i.paused).map((i) => i.id))
            const pausedConvs = new Set(s.conversations.filter((c) => c.itemId && pausedIds.has(c.itemId)).map((c) => c.id))
            const open = s.inbox.filter((e) => !(e.decision?.answer && e.group !== 'done'))
                .filter((e) => !(e.to?.kind === 'item' && pausedIds.has(e.to.id)) && !(e.to?.kind === 'conversation' && pausedConvs.has(e.to.id)))
            const top = s.items.find((i) => i.now?.decision && !i.now.decision.answer && isYours(i) && !i.paused)
            const following = s.items.filter((i) => isYours(i) || i.side === 'team')
            const decided = [...s.undo.keys()].filter((id) => findDecision(id)).reverse().slice(0, 2).map((id) => {
                const d = findDecision(id)!
                const owner = s.items.find((i) => i.now?.decision?.id === id)?.employeeId ?? s.inbox.find((e) => e.decision?.id === id)?.employeeId ?? null
                return { decisionId: id, employeeId: owner, answer: d.answer ?? '', after: d.after ?? '' }
            }).filter((x) => x.answer)
            return ok({
                decided,
                now: top?.now ?? null,
                inbox: open.filter((e) => e.id !== s.inbox.find((x) => x.decision?.id === top?.now?.decision?.id)?.id),
                items: following.sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.updatedAt - a.updatedAt),
                notes: s.items.filter((i) => i.side === 'note'),
                itemCount: following.length,
            })
        },
        async openItems() { return ok(withGroups(s.items.filter((i) => i.side !== 'done'), s.groups)) },
        async items() {
            const n = (side: Item['side']) => s.items.filter((i) => i.side === side && !i.paused).length
            return ok({
                summary: `${n('ask')} 件要你定 · ${n('stuck')} 件卡住 · ${n('given')} 件交给你看 · ${n('team')} 件在做`,
                items: withGroups(s.items, s.groups),
                doneCount: s.items.filter((i) => i.side === 'done').length,
            })
        },
        async item(id) {
            return ok(itemById(id))
        },
        async employees() {
            return ok(s.employees.map(({ id, name, role, domains, texture, state, now, lastDelivery, often, position, pinned, order }) => ({ id, name, role, domains, texture, state, now, lastDelivery, often, position: position ?? 'staff', pinned: !!pinned, order: order ?? null, mainConversationId: s.conversations.find((c) => c.employeeId === id)?.id ?? null })))
        },
        async employee(id) {
            const e = empById(id)
            if (!e) throw new SourceError(noSuch('这位员工'), 'not_found')
            const waitingItem = s.items.find((i) => i.employeeId === id && i.now && !i.now.decision?.answer)
            const isNew = !e.role
            const detail: EmployeeDetail = {
                ...e,
                waiting: waitingItem?.now ?? null,
                domainList: isNew ? [] : (id === 'ds'
                    ? [
                        { name: 'Matemind', now: '第一批高保真，一页一页在交', when: '今天' },
                        { name: '设计系统', now: '方法页新版在预览站，等上线', when: '12-21' },
                        { name: '价签工作台', now: '验收通过；宽屏还要改一行 CSS', when: '12-21' },
                        { name: '招牌', now: '落地页 6 条改动已排期', when: '12-21' },
                    ]
                    : e.domains.split(' · ').map((name) => ({ name, now: e.now, when: '今天' }))),
                deliveries: isNew ? [] : s.items.filter((i) => i.employeeId === id).flatMap((i) => i.deliveries).slice(0, 4),
                recentMemories: isNew ? [] : s.memories.filter((m) => m.stage === 'active' && m.address.kind === 'employee' && m.address.id === id).slice(0, 3).map((m) => ({ id: m.id, text: m.text, src: m.facet })),
                mainConversationId: s.conversations.find((c) => c.employeeId === id)?.id ?? null,
            }
            return ok(detail)
        },
        async conversation(id) {
            // Like the hub, an item id opens that item's conversation (its line).
            const c = s.conversations.find((x) => x.id === id) ?? s.conversations.find((x) => x.itemId === id)
            if (c) return ok({ ...c, turns: c.turns.map((t) => (t.role === 'me' ? { ...t, ...cutBackground(t.text) } : t)) })
            const it = s.items.find((x) => x.id === id)
            if (it) return ok({ id, employeeId: it.employeeId ?? '', itemId: id, title: it.title, status: it.status, state: it.state, turns: [], sessionId: null })
            throw new SourceError(noSuch('这段对话'), 'not_found')
        },
        async earlier() {},
        async reportsHere(refs) {
            return ok(s.reports.filter((r) => refs.includes(r.id)).map((r) => ({ id: r.id, title: r.title, when: r.date, at: 0, refs: [r.id] })))
        },
        async attachment() { return delay(new Blob(['示意文件'], { type: 'text/plain' }), ms) },
        async report(id) {
            const r = s.reports.find((x) => x.id === id)
            if (!r) throw new SourceError(noSuch('这份报告'), 'not_found')
            return ok(r)
        },
        async reportAsset(_reportId, assetId) {
            if (assetId === 'gone') throw new SourceError('这张图不在了', 'not_found')
            const drawn = demoPicture(assetId)
            if (drawn) return delay(new Blob([drawn], { type: 'image/svg+xml' }), ms)
            const hue = [...assetId].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7)
            return delay(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="720" height="960"><rect width="720" height="960" fill="hsl(${hue} 55% 60%)"/><text x="60" y="160" font-size="88" fill="#fff" font-family="sans-serif">${assetId.replace(/[^\w-]/g, '')}</text></svg>`], { type: 'image/svg+xml' }), ms)
        },
        async gallery() {
            return ok(s.gallery)
        },
        async schedules() {
            const failed = s.schedules.find((x) => x.state === 'stuck' && !x.paused)
            const today = s.schedules.filter((x) => x.section === 'today' && !x.paused && x.next !== '在做').length
            return ok({
                summary: [`${s.schedules.length} 个定时`, today ? `今天还要做 ${today} 个` : '今天没有了', s.schedules.some((x) => x.next === '在做') ? '1 个在做' : '', failed ? '1 个昨晚出错了' : ''].filter(Boolean).join(' · '),
                failed: failed ? { id: `n-${failed.id}`, employeeId: failed.employeeId, state: 'stuck', title: '同行菜单对比昨晚没做成：额度用完了', when: '昨晚 23:00', context: '推广策划做到一半停了，今早晨报里少了同行新品这一段。额度今天 00:00 已经恢复，现在再做一次大约要 20 分钟。' } : null,
                schedules: s.schedules,
            })
        },
        async memory() {
            const chapters: MemoryChapter[] = []
            const youEntries = s.memories.filter((m) => m.stage === 'active' && m.address.kind === 'you')
            chapters.push({ id: 'you', kind: 'you', name: '你', meta: '原则、审美和习惯', total: 38, entries: youEntries.slice(0, 4) })
            for (const e of s.employees.filter((x) => ['qh', 'ds', 'mk', 'ch'].includes(x.id))) {
                const entries = s.memories.filter((m) => m.address.kind === 'employee' && m.address.id === e.id && !m.conflict || (m.address.kind === 'employee' && m.address.id === e.id && m.id === 'm-x21'))
                chapters.push({ id: e.id, kind: 'employee', name: e.name, meta: RESIDENT[e.id] ?? '常驻 3/20', employeeId: e.id, total: { qh: 61, ds: 54, mk: 43, ch: 38 }[e.id] ?? entries.length, entries: entries.slice(0, 3) })
            }
            for (const [name, total] of [['读书会', 41], ['会员积分', 177]] as const) {
                chapters.push({ id: `d-${name}`, kind: 'domain', name, domainKey: name, meta: name === '读书会' ? '含已结束的事项「读书会第一期」沉淀的 6 条' : '', total, entries: s.memories.filter((m) => m.address.kind === 'domain' && m.address.name === name) })
            }
            const open = s.asks.filter((a) => !a.answer)
            return ok({ total: 518, summary: `团队记住了 518 条。昨晚新加 6 条、换掉 2 条，有 ${open.length} 件要你定。`, asks: s.asks, chapters })
        },
        async memorySearch(query, f = {}) {
            // Mock chapters use ids 'you', <employee id>, 'd-<name>'; the hub uses coordinate sets. Accept both.
            const inScope = (m: MemoryEntry) => {
                if (!f.scope) return true
                const sc = f.scope
                if (sc === 'you') return m.address.kind === 'you'
                if (sc.startsWith('d-')) return m.address.kind === 'domain' && m.address.name === sc.slice(2)
                if (!sc.startsWith('@')) return m.address.kind === 'employee' && m.address.id === sc
                const want = Object.fromEntries(sc.split(',').map((p) => p.trim().replace(/^@/, '').split(':') as [string, string]))
                return Object.entries(want).every(([k, v]) => (m.coordinates as Record<string, string> | undefined)?.[k] === v)
            }
            const want = f.archived ? 'stopped' : f.stage ?? 'active'
            const inFacet = (m: MemoryEntry) => {
                if (m.stage !== want) return false
                if (!f.facet) return true
                const at = f.facet.indexOf(':')
                return !!m.facetTags?.[f.facet.slice(0, at)]?.includes(f.facet.slice(at + 1))
            }
            if (!query.trim()) {
                const list = s.memories.filter((m) => inScope(m) && inFacet(m))
                return ok({ query, total: list.length, summary: list.length ? `找到 ${list.length} 条。` : '这里还没有记忆。', groups: list.length ? [{ name: list[0].addressLabel.split(' › ')[0], entries: list }] : [], dist: [], facets: [] })
            }
            const words = query.replace(/[，。？?！!「」]/g, ' ').split(/\s+/).filter(Boolean)
            const chars = query.replace(/\s+/g, '')
            const score = (m: MemoryEntry) => {
                let n = 0
                for (const w of words) if (m.text.includes(w)) n += 3
                for (const c of ['活动', '读书会', '记忆', '设计', '书讯', '积分', '天气']) if (chars.includes(c) && m.text.includes(c)) n += 2
                return n
            }
            const hits = s.memories.filter((m) => inScope(m) && inFacet(m)).map((m) => [m, score(m)] as const).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([m]) => m)
            const groups = new Map<string, MemoryEntry[]>()
            for (const m of hits) {
                const k = `${m.addressLabel.split(' › ')[0]} · ${m.facet}`
                groups.set(k, [...(groups.get(k) ?? []), m])
            }
            const dist = new Map<string, number>()
            const facets = new Map<string, number>()
            for (const m of hits) {
                dist.set(m.addressLabel.split(' › ')[0], (dist.get(m.addressLabel.split(' › ')[0]) ?? 0) + 1)
                facets.set(m.facet, (facets.get(m.facet) ?? 0) + 1)
            }
            const conflicts = hits.filter((m) => m.conflict).length
            return ok({
                query,
                total: hits.length,
                summary: hits.length === 0 ? '没找到。换个说法，或者去掉时间筛选再试。' : `找到 ${hits.length} 条${conflicts >= 2 ? '，其中两条说法相反' : ''}。`,
                groups: [...groups].map(([name, entries]) => ({ name, entries })),
                dist: [...dist].map(([name, count]) => ({ name, count })),
                facets: [...facets].map(([name, count]) => ({ name, count })),
            })
        },
        async editMemory(id, patch) {
            const m = s.memories.find((x) => x.id === id)
            if (!m) throw new SourceError(noSuch('这条记忆'), 'not_found')
            if (patch.text !== undefined && patch.text !== m.text) await rewrite(id, patch.text)
            else keep(m)
            if ((patch as { status?: string }).status === 'active') { m.stage = 'active'; m.uses = '做到相关的事才去查' }
            if (patch.pinned !== undefined) m.pinned = patch.pinned
            if (patch.coordinates) {
                m.coordinates = { ...patch.coordinates }
                const c = patch.coordinates
                m.address = c.employee ? { kind: 'employee', id: c.employee } : c.domain ? { kind: 'domain', name: c.domain } : { kind: 'you' }
                m.addressLabel = c.employee && c.domain ? `${s.employees.find((e) => e.id === c.employee)?.name ?? c.employee} › 领域 ${c.domain}` : c.domain ? `领域 ${c.domain}` : c.employee ? (s.employees.find((e) => e.id === c.employee)?.name ?? c.employee) : '你'
            }
            if (patch.facets) {
                m.facetTags = { ...(m.facetTags ?? {}), ...patch.facets }
                const mat = patch.facets.maturity?.[0]
                if (mat) m.facet = ({ fact: '事实', experience: '经验', principle: '原则' } as const)[mat as 'fact'] ?? m.facet
                if (patch.facets.topic) m.topic = patch.facets.topic.join('、')
            }
            return ok(m)
        },
        async memoryEntry(id) {
            const m = s.memories.find((x) => x.id === id)
            if (!m) throw new SourceError(noSuch('这条记忆'), 'not_found')
            return ok(m)
        },
        async runtime() {
            const stuck = s.tree.find((t) => t.state === 'stuck')
            const kids = s.tree.flatMap((t) => t.kids)
            return ok({
                summary: [counted(s.tree), `${kids.filter((k) => k.kind === '分身').length} 个分身`, `${kids.filter((k) => k.kind === '群聊').length} 个群聊`, stuck ? '1 件卡住超过 30 分钟' : ''].filter(Boolean).join(' · '),
                stuck: stuck ? { id: 'n-rt', employeeId: stuck.employeeId, state: 'stuck', title: 'Cloudy 的云朵桌面版部署卡了 2 小时：在等 Vercel 权限', when: '10:20 起', context: 'Vercel 不让 Cloudy 部署，因为它不在 acme 团队里。它每 10 分钟重试一次，已经试了 12 次。你在 Vercel 把它加进团队，它会自己接着部署。', link: { label: '去处理', to: { kind: 'item', id: stuck.itemId } } } : null,
                tree: s.tree,
                last24h: '近 24 小时：做完 41 件，失败 2 件',
            })
        },
        async recentEvents(limit = 30) {
            const now = Date.now()
            const sample: [string, string][] = [
                ['交付', 'Cloudy 的云朵桌面版上线 交付'], ['状态', '云朵桌面版上线：在做 → 卡住'],
                ['记忆', '记忆 写入'], ['收轮', '每周书讯 · 第 51 期 一轮结束（ok）'], ['分身', '记忆按地址重做 开会话：bound'],
            ]
            return ok(sample.slice(0, limit).map(([kind, text], i) => ({ id: 100 - i, at: now - i * 6 * 60_000, when: i === 0 ? '刚刚' : `${i * 6} 分钟前`, kind, text, lineId: null })))
        },
        async me() {
            const openAsks = s.asks.filter((a) => !a.answer).length
            return ok({
                name: s.settings.displayName,
                line: '今天你亲手处理了 4 件事，比昨天少 3 件。',
                schedules: { value: `${s.schedules.length} 个，今天还要做 3 个`, peek: '下一个 14:00：橱窗编辑看新评论', employeeId: 'qh' },
                memory: { value: `518 条，${openAsks} 件要你定`, peek: '橱窗编辑想记下：读书会周一晚 7 点开始', employeeId: 'qh' },
                gallery: { value: `这周 ${s.gallery.length} 份`, peek: '最新：店面设计师的 Matemind 第二批高保真', employeeIds: ['cr', 'ds', 'sa'] },
                runtime: { value: '1 件卡住，其余 6 位员工都在正常干活', peek: 'Cloudy 等你给 Vercel 权限，等了 2 小时', employeeId: 'ch' },
                account: { value: 'Pro 套餐，这个月用了 62%' },
            })
        },
        async itemOfSession(sessionId) {
            return ok(s.tree.find((t) => t.kids.some((k) => k.sessionId === sessionId))?.itemId ?? null)
        },
        async settings() {
            return ok(s.settings)
        },

        async dispatch(input) {
            const e = empById(input.employeeId)
            if (!e) throw new SourceError(noSuch('这位员工'), 'not_found')
            const room = inEnglish() ? 48 : 18, title = input.text.length > room ? `${input.text.slice(0, room).trimEnd()}…` : input.text
            let item: ItemDetail
            if (input.itemId) {
                item = itemById(input.itemId)
                item.side = 'team'
                item.employeeId = e.id
                item.state = 'busy'
                item.status = `刚交给${e.name}，正在做`
                item.updatedAt = Date.now()
            } else {
                item = { id: nextId('i'), title, status: `刚交给${e.name}，正在做`, employeeId: e.id, state: 'busy', side: 'team', updatedAt: Date.now(), summary: input.text, now: null, conversations: [], deliveries: [], memories: [] }
                s.items.unshift(item)
            }
            const files = input.attachments.map((a) => ({ name: a.name, size: formatSize(a.size) }))
            const c: Conversation = {
                id: nextId('c'), employeeId: e.id, itemId: item.id, title: item.title, status: '正在做', state: 'busy', sessionId: null,
                turns: [
                    { id: nextId('t'), role: 'me', text: input.text, files: files.length ? files : undefined },
                    { id: nextId('t'), role: 'agent', employeeId: e.id, when: '刚刚', state: 'busy', text: '', blocks: [], memories: 0, thinking: true },
                ],
            }
            s.conversations.unshift(c)
            item.conversations.unshift({ id: c.id, employeeId: e.id, state: 'busy', say: input.text, ctx: '刚交出去', when: '刚刚' })
            e.state = 'busy'
            e.now = `在做：${title}`
            if (files.length) {
                s.inbox.unshift({ id: nextId('in'), group: 'done', employeeId: null, state: 'done', say: `你给的 ${files.length} 份资料已整理成「资料」`, ctx: files.map((f) => f.name).join('、'), when: '刚刚', material: true, to: { kind: 'item', id: item.id }, createdAt: Date.now() })
            }
            // The employee answers a moment later.
            setTimeout(() => {
                const turn = c.turns[c.turns.length - 1]
                if (turn.role === 'agent') {
                    turn.thinking = false
                    turn.text = `收到。我先理一下要做什么，做完把结果交到收件箱。${files.length ? `你给的 ${files.length} 份资料我已经看过。` : ''}`
                    turn.memories = 3
                }
            }, 1500)
            return delay({ itemId: item.id, conversationId: c.id }, ms)
        },
        async note(title) {
            const it: ItemDetail = { id: nextId('i'), title, status: '你刚记的', employeeId: 'zg', state: 'done', side: 'note', notedAt: '刚刚', updatedAt: Date.now(), summary: '先记下，归主管，还没开工。', now: null, conversations: [], deliveries: [], memories: [] }
            s.items.push(it)
            return ok(it as Item)
        },
        async reply(conversationId, text, attachments) {
            const c = s.conversations.find((x) => x.id === conversationId) ?? s.conversations.find((x) => x.itemId === conversationId)
            if (!c) throw new SourceError(noSuch('这段对话'), 'not_found')
            const files = attachments.map((a) => ({ name: a.name, size: formatSize(a.size) }))
            c.turns.push({ id: nextId('t'), role: 'me', text, files: files.length ? files : undefined })
            const turn: Conversation['turns'][number] = { id: nextId('t'), role: 'agent', employeeId: c.employeeId, when: '刚刚', state: 'busy', text: '', blocks: [], memories: 0, thinking: true }
            c.turns.push(turn)
            c.state = 'busy'
            setTimeout(() => {
                if (turn.role === 'agent') {
                    turn.thinking = false
                    turn.state = 'done'
                    turn.text = '好，我照这个改。改完放进收件箱。'
                    turn.memories = 2
                }
            }, 1500)
            await delay(null, ms)
        },
        async upload(files) {
            return delay(files.map((f) => ({ id: nextId('f'), name: f.name, size: f.size, ref: `mock://${f.name}` })), ms)
        },
        async decide(decisionId, optionId) {
            const d = findDecision(decisionId)
            if (!d) throw new SourceError('这件事已经定过了', 'conflict')
            const opt = d.options.find((o) => o.id === optionId)
            if (!opt) throw new SourceError('没有这个选项', 'invalid_input')
            const prevItems = s.items.map((i) => ({ i, side: i.side, state: i.state, status: i.status }))
            applyDecision(decisionId, opt.label)
            for (const i of s.items) {
                if (i.now?.decision?.id === decisionId) {
                    i.side = 'team'
                    i.state = 'busy'
                    i.status = `已定：${opt.label}`
                }
            }
            s.undo.set(decisionId, () => {
                applyDecision(decisionId, undefined)
                for (const p of prevItems) Object.assign(p.i, { side: p.side, state: p.state, status: p.status })
            })
            await delay(null, ms)
        },
        async undoDecision(decisionId) {
            s.undo.get(decisionId)?.()
            s.undo.delete(decisionId)
            await delay(null, ms)
        },
        async dangers() { return ok([]) },
        async notAsked() { return ok([]) },
        async dismissInbox(id) {
            const at = s.inbox.findIndex((e) => e.id === id), gone = s.inbox[at]
            if (gone) {
                s.inbox.splice(at, 1)
                s.undo.set(id, () => { s.inbox.splice(at, 0, gone) })
            }
            await delay(null, ms)
        },
        async takeBackMessage() {
            await delay(null, ms)
        },
        async closeItem(itemId) {
            s.items = s.items.filter((i) => i.id !== itemId)
            await delay(null, ms)
        },
        async reopenItem(itemId) {
            const i = s.items.find((x) => x.id === itemId)
            if (i) Object.assign(i, { side: 'given', state: 'wait', status: '答完了，等你说', reopens: undefined })
            await delay(null, ms)
        },
        async discardNote(itemId) {
            s.items = s.items.filter((i) => i.id !== itemId)
            await delay(null, ms)
        },
        async takeBackItem(itemId, employeeId, hold) {
            const it = itemById(itemId)
            Object.assign(it, hold ? { side: 'note', state: 'done', status: '先记下，还没开工', employeeId, pauseReason: hold } : { employeeId })
            await delay(null, ms)
        },
        async markItems(ids, mark) {
            for (const it of s.items) if (ids.includes(it.id)) { if (mark.pinned !== undefined) it.pinned = typeof mark.pinned === 'number' ? mark.pinned : mark.pinned ? Date.now() : undefined; if (mark.snoozedUntil !== undefined) it.snoozedUntil = mark.snoozedUntil ?? undefined; if (mark.seen !== undefined && (it.side === 'given' || it.side === 'seen')) it.side = mark.seen === null ? 'given' : 'seen' }
            await delay(null, ms)
        },
        async modelList() { return { items: AGENTS.flatMap((a) => MODELS_OF[a].map((m) => ({ ...m }))), default: DEFAULT_MODEL, machines: { codex: ['Mac mini', 'vm-1'], gemini: ['Mac mini'] } } },
        async setRun(itemId, w) {
            const it = s.items.find((i) => i.id === itemId)
            if (it) it.runs = { model: w.model ?? null, effort: w.effort ?? null, own: w }
            await delay(null, ms)
        },
        async renameItem(itemId, title) {
            const it = s.items.find((i) => i.id === itemId)
            if (it) it.title = title
            await delay(null, ms)
        },
        async snoozeWork(itemId, until) {
            const it = s.items.find((i) => i.id === itemId)
            if (it) Object.assign(it, { paused: until !== null, pauseReason: until === null ? undefined : 'snooze' })
            await delay(null, ms)
        },
        async stopWork() { await delay(null, ms) },
        async releaseWork() { await delay(null, ms) },
        async pauseItem(itemId, paused) {
            const t = s.tree.find((x) => x.itemId === itemId)
            if (t) {
                t.paused = paused
                t.kids.forEach((k) => { k.paused = paused })
            }
            const it = s.items.find((i) => i.id === itemId)
            if (it) {
                it.paused = paused
                it.status = paused ? '暂停' : '接着做了'
            }
            await delay(null, ms)
        },
        async revertMemory(id) {
            const m = s.memories.find((x) => x.id === id)
            const last = before.get(id)?.pop()
            if (m && last) { Object.assign(m, last); return ok(m) }
            // Nothing changed in this visit: undo what the nightly pass did.
            const night = ({ 'm-noprog': 'stopped', 'm-375': 'candidate', 'm-late': 'active', 'm-42': 'active' } as Record<string, MemoryEntry['stage']>)[id]
            if (m && m.versions.length > 1) return rewrite(id, m.versions[1].text)
            if (!m || !night) throw new SourceError('没有上一版', 'invalid_transition')
            m.stage = night
            return ok(m)
        },
        async archiveMemory(id) {
            const m = s.memories.find((x) => x.id === id)
            if (m) { keep(m); m.stage = 'stopped'; m.uses = '停用了，后台没记下原因' }
            await delay(null, ms)
        },
        async setEmployeeRole(employeeId, role) {
            const e = empById(employeeId)
            if (e) e.role = role
            await delay(null, ms)
        },
        async arrangeStaff(change) {
            s.employees = arrangeStaff(s.employees, change)
            await delay(null, ms)
        },
        async staffMachines() {
            return ok([{ id: 'mini', name: 'Mac mini', online: true, isDefault: true, folder: '/Users/me/work' }, { id: 'mbp', name: 'MacBook Pro', online: false, isDefault: false, folder: '/Users/me/work' }])
        },
        async createEmployee({ name, role, model, effort }) {
            if (s.employees.some((e) => e.name === name)) throw new SourceError(`已经有一位叫「${name}」的员工，换个名字`, 'conflict')
            const id = nextId('e')
            s.employees.push({ id, name, role, domains: '还没有领域', texture: 'iris', state: 'done', now: '空闲', lastDelivery: null })
            s.conversations.push({ id: `c-${id}`, employeeId: id, itemId: null, title: name, status: '空闲', state: 'done', turns: [], sessionId: null } as Conversation)
            setups[id] = { model, effort }
            await delay(null, ms)
            return { id, mainConversationId: `c-${id}` }
        },
        async leaving(id) {
            const items = s.items.filter((i) => i.employeeId === id && i.side !== 'done')
            return ok({ items: items.map((i) => ({ id: i.id, title: i.title })), schedules: s.schedules.filter((x) => x.employeeId === id).length, asks: { withItems: items.filter((i) => i.now?.decision).length, other: 0 },
                reports: s.items.filter((i) => i.employeeId === id).flatMap((i) => i.deliveries).length, memories: s.memories.filter((m) => m.address.kind === 'employee' && m.address.id === id).length })
        },
        async removeEmployee(id, name, work) {
            const e = empById(id)
            if (e?.name !== name) throw new SourceError('名字对不上', 'invalid_input')
            const open = s.items.filter((i) => i.employeeId === id && i.side !== 'done')
            for (const i of open) Object.assign(i, work?.to === 'hand' ? { employeeId: work.employeeId } : { side: 'done', status: '做完了' })
            for (const x of s.schedules) if (x.employeeId === id) Object.assign(x, work?.to === 'hand' ? { employeeId: work.employeeId } : { employeeId: s.employees.find((p) => p.position === 'supervisor')?.id ?? x.employeeId, paused: true, section: 'off' })
            s.employees = s.employees.filter((p) => p.id !== id)
            await delay(null, ms)
            return { handed: work?.to === 'hand' ? open.length : 0, closed: work?.to === 'close' ? open.length : 0 }
        },
        async employeeConfig(id) {
            const e = empById(id)
            if (!e) throw new SourceError(noSuch('这位员工'), 'not_found')
            files[id] ??= { soul: `# ${e.name}\n\n- 我是谁：${e.role ?? ''}\n- 我的语气：先说结论，短。\n- 我的边界：花钱、对外发布、删东西，先问。`, agents: '# 怎么干活\n\n1. 先看有没有现成的，再动手。\n2. 做完自己先测一遍，再交。' }
            return ok({
                machine: 'Mac mini', agent: 'claude', model: id === 'ds' ? 'claude-opus-5-5' : null, effort: null, directory: `~/work/${e.name}`, timezone: 'Asia/Shanghai', ...setups[id], files: files[id], filesOpen: id !== 'sa',
                issues: e.role ? [{ id: `is-${id}`, text: '预览站偶尔要刷新两次才出图，原因还没找到。先记着，下次遇到再查一遍日志。', count: 3, when: '昨天' }] : [], month: { delivered: e.role ? 12 : 0, corrected: e.role ? 2 : 0 },
            })
        },
        async employeePlugins(id) { await delay(null, ms); return pluginsOf(id) },
        async setEmployeePlugin(id, plugin, patch) {
            plugins[id] = pluginsOf(id).map((p) => (p.id === plugin ? { ...p, ...patch } : p))
            await delay(null, ms)
            return plugins[id]!
        },
        async setEmployeeSetup(id, patch) {
            setups[id] = { ...setups[id], ...patch }
            await delay(null, ms)
        },
        async saveIdentity(id, file, text) {
            files[id] = { ...files[id], [file]: text }
            await delay(null, ms)
        },
        async editSchedule(id, change) {
            const x = s.schedules.find((y) => y.id === id)
            if (!x) throw new SourceError(noSuch('这个定时'), 'not_found')
            await delay(null, ms)
            if (change.cron) { x.cron = change.cron; x.when = scheduleWhen(change.cron, change.timezone ?? x.timezone).replace(ONCE, ''); x.kind = change.cron.startsWith('@once') ? 'once' : 'repeat'; x.past = false; x.state = 'done' }
            if (change.name) { x.name = change.name; x.what = change.name }
            if (change.prompt) x.prompt = change.prompt
            if (change.timezone) x.timezone = change.timezone
            if (change.employeeId !== undefined) x.employeeId = change.employeeId ?? ''
            if (change.reports !== undefined) { x.reports = !!change.reports; x.reportsChosen = change.reports !== null }
            if (change.paused !== undefined) { x.paused = change.paused; x.section = change.paused ? 'off' : 'later' }
            const at = x.cron ? nextTiming(x.cron, x.timezone ?? localZone(), Date.now()) : null
            x.next = x.paused ? '打开后才排' : at ? nextWords(at, x.timezone ?? localZone()) : x.next
            return clone(x)
        },
        async deleteSchedule(id) {
            await delay(null, ms)
            const i = s.schedules.findIndex((y) => y.id === id)
            if (i >= 0) s.deleted.push(...s.schedules.splice(i, 1))
        },
        async restoreSchedule(id) {
            await delay(null, ms)
            const x = s.deleted.find((y) => y.id === id)
            if (!x) throw new SourceError(noSuch('这个定时'), 'not_found')
            s.deleted = s.deleted.filter((y) => y !== x)
            s.schedules.push(x)
            return clone(x)
        },
        async scheduleRuns(id) {
            const x = s.schedules.find((y) => y.id === id)
            if (!x || x.last === '还没做过') return ok([])
            return ok([
                { id: `${id}-3`, state: x.state === 'stuck' ? 'stuck' as const : 'done' as const, when: '昨天 09:00', words: x.state === 'stuck' ? '没做成：额度用完了' : '做完了', summary: x.state === 'stuck' ? undefined : '昨天回了 18 条，2 条等你定', byHand: false, to: { kind: 'item' as const, id: 'i1' } },
                { id: `${id}-2`, state: 'skipped' as const, when: '周一 09:00', words: '这次跳过：员工暂停着', byHand: false, to: null },
                { id: `${id}-1`, state: 'done' as const, when: '12-18 09:00', words: '做完了', summary: '看完 40 条，回了 12 条', byHand: true, to: { kind: 'item' as const, id: 'i1' } },
            ])
        },
        async employeeTimezone() {
            return localZone()
        },
        async rerunSchedule(id) {
            const x = s.schedules.find((y) => y.id === id) ?? s.schedules.find((y) => y.state === 'stuck')
            if (x) {
                x.state = 'busy'
                x.next = '在做'
                x.nextSub = '约 20 分钟'
            }
            await delay(null, ms)
        },
        async draftSchedule(text) {
            const d = draftFromSentence(text, s.employees)
            if (d.whenLine.endsWith('08:00') && d.employeeId !== 'ds') d.sameTime = '每天 08:00 店面设计师也会发晨报。两份会一起到收件箱。'
            return ok(d)
        },
        async createSchedule(draft) {
            await delay(null, ms)
            const x: Schedule = { id: nextId('s'), employeeId: draft.employeeId ?? 'mk', state: 'done', when: draft.whenLine, what: draft.whoLine.replace(/^[^：]*：/, '').split('\n')[0]!, last: '还没做过', next: '打开后才排', paused: true, reports: draft.reports ?? true, reportsChosen: draft.reports !== undefined, section: 'off', kind: draft.cron?.startsWith('@once') ? 'once' : 'repeat', cron: draft.cron, timezone: draft.timezone, prompt: draft.prompt ?? draft.text, files: draft.attachments?.map((f) => ({ name: f.name, size: formatSize(f.size) })) }
            s.schedules.push(x)
            return clone(x)
        },
    }
    // Work that starts is a new item: what was there before stays as it is, and 撤回 takes away only the new one.
    source.runPlan = async (parts, files) => {
        const r = await desk.runPlan(parts, files)
        for (const p of parts) if (p.kind === 'do' && !p.lineId && p.employeeId) r.started.find((x) => x.partId === p.id)!.lineId = (await source.dispatch({ text: p.title, employeeId: p.employeeId, attachments: files })).itemId
        return r
    }
    // 汇总 and 关闭 touch the items too, which only this file has.
    source.updateGroup = async (id, change) => {
        const g = await desk.updateGroup(id, change)
        if (g && change.op === 'close') for (const i of s.items) if (g.lineIds.includes(i.id)) Object.assign(i, { side: 'done', state: 'done', status: '做完了', handedIn: true })
        if (g && change.op === 'summarize' && !g.summaryLineId) {
            const it: ItemDetail = { id: nextId('i'), title: `${g.title}：汇总`, status: '在汇总', employeeId: 'zg', state: 'busy', side: 'team', updatedAt: Date.now(), summary: '', now: null, conversations: [], deliveries: [], memories: [] }
            s.items.push(it)
            s.groups.find((x) => x.id === id)!.summaryLineId = it.id
        }
        return g
    }
    ;(source as DataSource & { reset(): void }).reset = () => { s = seed() }
    return source
}

export type { Attachment, DispatchInput }
