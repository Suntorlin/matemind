import { asksBack } from '@matemind/protocol/v2'
import type { Ask } from './desk'
import type { Item, ItemDetail, Report } from './model'
import { createMockSource } from './mock'
import type { DataSource } from './source'

/** Demo of one item with several questions out of several reports, for /preview.html?demo=card. All of it is made up. */
const H = 3_600_000, T = '```'
export function createCardSource(options: { latency?: number; /** Two more questions on the card. */ more?: boolean } = {}): DataSource {
    const base = createMockSource(options), now = new Date(), at = (h: number, m: number, day = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - day, h, m).getTime()
    const t = { draft: at(10, 5, 2), plan: at(16, 20, 1), done: at(0, 1) + Math.max(0, now.getTime() - at(0, 1)) * 0.8 }
    const people = [['p1', '活动策划', 'lagoon'], ['p2', '页面设计', 'rose'], ['p3', '内容编辑', 'ocean'], ['p4', '主管', 'lilac']] as const
    const report = (id: string, title: string, when: string, lines: string[]): Report => ({ id, title, employeeId: 'p1', date: when, readMinutes: 2, lead: '', stats: [], body: '', markdown: [`# ${title}`, '', ...lines].join('\n'), itemId: 'it-1', item: 'it-1', itemTitle: '读书会报名页', conversationId: null, conversationTitle: null, decision: null })
    const reports = [
        report('rp-1', '报名页初稿', '12-25', ['先出了一版文字稿，三段：什么时候、谁来讲、怎么报名。', '', '## 内容', '', '时间定在周六下午两点，地点在市图书馆三楼。']),
        report('rp-2', '报名页方案', '12-26', ['报名页分三步：看介绍、填表、收到确认。整张表 40 秒能填完。', '', '## 表格收哪些信息', '', '必填两项：称呼和人数。手机号只在要发短信时才用得上，收了要多写一段隐私说明。', '', '| 收什么 | 填完的人 |', '| --- | --- |', '| 称呼、人数 | 92% |', '| 再加手机号 | 71% |', '', '## 开场前提醒', '', '能发短信，也能发日历邀请。短信要有手机号才能发。', '', '## 要你定的', '', `${T}decide`, '报名表要收手机号吗？', '- 收', '- 不收（推荐）', '', '开场前几点发短信提醒？', '- 上午 9 点（推荐）', '- 开场前 1 小时', T]),
        report('rp-3', '报名页做好了，手机和电脑都走通', '今天', ['页面做好了，手机和电脑各走了一遍，从打开到报上名用 38 秒。还差首图没定。', '', '## 首图两张', '', '![A 书架](asset://A) ![B 窗边](asset://B)', '', 'A 是书架，字放在左边。B 是窗边的座位，人像在右边，手机上字会压到人。', '', '## 走查结果', '', '| 设备 | 用时 | 结果 |', '| --- | --- | --- |', '| 手机 | 38 秒 | 通过 |', '| 电脑 | 31 秒 | 通过 |', '', '## 接下来', '', '首图定了就能发预览链接。', '', '## 要你定的', '', `${T}decide`, '首图用哪张？', '- 用 A 书架（推荐）', '- 用 B 窗边', T]),
    ]
    const ask = (id: string, r: number | null, question: string, options: string[], rec: number, createdAt: number, more: Partial<Ask> = {}): Ask => ({ id, question, why: null, options: options.map((label, n) => ({ id: `o${n}`, label, recommended: n === rec })), employeeId: 'p1', lineId: 'it-1', reportId: r === null ? null : reports[r]!.id, title: r === null ? '' : reports[r]!.title, lock: null, createdAt, ...more })
    let open: Ask[] = [
        ask('q-pic', 2, '首图用哪张？', [], 0, t.done, { background: '页面做好了，手机和电脑各走了一遍，从打开到报上名用 38 秒。还差首图没定。', pictures: [{ src: 'asset://A', alt: 'A 书架' }, { src: 'asset://B', alt: 'B 窗边' }],
            options: [{ id: 'o0', label: '用 A 书架', recommended: true, name: '用 A 书架', note: '字放在左边' }, { id: 'o1', label: '用 B 窗边', recommended: false, name: '用 B 窗边', note: '人像在右边，手机上字会压到人' }] }),
        ask('q-phone', 1, '报名表要收手机号吗？', ['收', '不收'], 1, t.plan),
        ask('q-sms', 1, '开场前几点发短信提醒？', ['上午 9 点', '开场前 1 小时'], 0, t.plan),
        ...(options.more ? [ask('q-name', 0, '页面标题写「读书会」还是「共读夜」？', ['读书会', '共读夜'], 0, t.draft), ask('q-seat', 0, '一场最多收多少人？', ['20 人', '30 人'], 0, t.draft)] : []),
        ask('q-menu', null, '茶歇备几种点心？', ['两种', '四种'], 0, now.getTime() - 5 * H, { employeeId: 'p3', lineId: 'it-2', title: '读书会茶歇' }),
        ask('q-list', null, '书单先放 10 本，还是等 30 本齐了再放？', ['先放 10 本', '等齐 30 本再一起放出来'], 0, now.getTime() - 26 * H, { employeeId: 'p2', lineId: 'it-3', title: '共读书单页' }),
    ]
    const over = new Map<string, { ask: Ask; answer?: string; why?: string }>()
    const item = (id: string, title: string, employeeId: string, side: Item['side'], status: string, last?: string): ItemDetail => ({ id, title, status, employeeId, state: side === 'team' ? 'busy' : side === 'given' ? 'done' : 'wait', side, updatedAt: now.getTime() - H, resultAt: t.done, last, summary: '', now: null, conversations: [], memories: [], deliveries: [] })
    const items = [
        { ...item('it-1', '读书会报名页', 'p1', 'ask', '等你定首图'), deliveries: [t.draft, t.plan, t.done].map((x, n) => ({ id: `d${n}`, title: reports[n]!.title, kind: 'report' as const, when: reports[n]!.date, reportId: reports[n]!.id, at: x })) },
        item('it-2', '读书会茶歇', 'p3', 'ask', '等你定点心'), item('it-3', '共读书单页', 'p2', 'ask', '等你定先放几本'),
        item('it-4', '活动海报改字', 'p2', 'given', '改好了', '标题从 14 个字减到 8 个'), item('it-5', '往期回顾整理', 'p3', 'given', '整理完了', '6 期都补了照片和一句话介绍'),
        item('it-6', '签到流程走查', 'p1', 'team', '在走第 2 遍'), item('it-7', '嘉宾介绍排版', 'p2', 'team', '在排第 3 位嘉宾'),
    ]
    const ms = options.latency ?? 80, ok = <V,>(v: V) => new Promise<V>((r) => setTimeout(() => r(structuredClone(v)), ms))
    const find = <V extends { id: string }>(l: V[], id: string) => { const x = l.find((y) => y.id === id); if (!x) throw Object.assign(new Error('没有这个'), { code: 'not_found' }); return x }
    return new Proxy(base, { get(target, prop: string) {
        const own: Record<string, unknown> = {
            employees: async () => ok((await base.employees()).slice(0, people.length).map((e, n) => ({ ...e, id: people[n]![0], name: people[n]![1], texture: people[n]![2], role: '', domains: '', now: '', lastDelivery: null, state: 'done', position: n === 3 ? 'supervisor' : 'staff' }))),
            home: async () => ok({ decided: [], now: null, inbox: [], items: [], notes: [], recent: [], itemCount: 0 }),
            openItems: async () => ok(items), items: async () => ok({ summary: '', items, doneCount: 0 }), item: async (id: string) => ok(find(items, id)), handover: async () => ok(null), groups: async () => ok([]),
            report: async (id: string) => ok(find(reports, id)),
            reportsHere: async (refs: string[]) => ok(reports.filter((r) => refs.includes(r.id)).map((r) => ({ id: r.id, title: r.title, when: r.date, at: 0, refs: [r.id] }))),
            reportAsset: async (_: string, id: string) => {
                const books = [...Array(14)].map((_, n) => `<rect x="${330 + (n % 7) * 52}" y="${n < 7 ? 70 : 280}" width="40" height="150" rx="4" fill="hsl(${20 + n * 9} 45% ${46 + (n % 3) * 8}%)"/>`).join('')
                const art = id === 'A' ? `<rect width="720" height="480" fill="#efe6d8"/>${books}<rect x="310" y="222" width="380" height="8" fill="#8a6a4a"/><rect x="310" y="432" width="380" height="8" fill="#8a6a4a"/>` : '<rect width="720" height="480" fill="#dfe9ee"/><rect x="60" y="50" width="330" height="300" rx="8" fill="#f7fbfd" stroke="#8fa9b5" stroke-width="10"/><path d="M225 50v300M60 200h330" stroke="#8fa9b5" stroke-width="8"/><circle cx="545" cy="190" r="52" fill="#d3a183"/><path d="M450 420q95-230 190 0z" fill="#55788a"/>'
                return new Promise((r) => setTimeout(() => r(new Blob([`<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480">${art}<text x="40" y="${id === 'A' ? 240 : 440}" font-size="36" fill="#333" font-family="sans-serif">周六下午读书会</text></svg>`], { type: 'image/svg+xml' })), ms))
            },
            asks: async () => ok(open), asksLater: async () => ok([]),
            asksOfItem: async (_: string, l: string[]) => ok([...open.map((a) => ({ ...a, old: false, answer: null })), ...[...over.values()].map((o) => ({ ...o.ask, old: false, answer: o.answer ?? o.why ?? '' }))].filter((a) => a.reportId && l.includes(a.reportId))),
            askStates: async (ids: string[]) => ok(ids.map((id) => { const o = over.get(id); return !o ? { id, state: 'open' } : o.why ? { id, state: 'closed', lost: { why: o.why } } : { id, state: 'answered', answer: o.answer } })),
            answerAsk: async (id: string, x: { optionId?: string; note?: string; decided?: true }) => {
                if (x.note && !x.decided && asksBack(x.note, find(open, id).options.map((o) => o.label))) return ok({ stillOpen: true, asked: true })
                const a = find(open, id), answer = x.note ?? a.options.find((o) => o.id === x.optionId)?.label ?? ''
                over.set(id, { ask: a, answer }); open = open.filter((y) => y !== a)
                const sms = open.find((y) => y.id === 'q-sms')
                if (id === 'q-phone' && answer === '不收' && sms) { over.set(sms.id, { ask: sms, why: '因为你选了「不收」，这题不用答了' }); open = open.filter((y) => y !== sms) }
                await ok(null)
                return undefined
            },
            reopenAsk: async (id: string) => { const o = over.get(id); if (o) { over.delete(id); open = [...open, o.ask] } await ok(null) },
            markAsks: async (ids: string[]) => { for (const id of ids) { const o = over.get(id); if (o) { over.delete(id); open = [...open, o.ask] } } return ok({ gone: [], decided: [] }) },
        }
        if (prop in own) return own[prop]
        const v = (target as unknown as Record<string, unknown>)[prop]
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
    } })
}
