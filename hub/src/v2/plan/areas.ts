/**
 * Who answers for what: one list for everybody. The one source is the part 「## 我管什么」 in the AGENTS.md of each
 * employee, one line per area:
 *
 *   - 领域：例子｜用户会怎么说、用、顿号、隔开
 *   - 用户换过来的词：词、词            ← written by the hub when the user moved a thing here; delete what does not fit
 *   - 也做这些项目：Acme、Loafy    ← projects the areas do not name; not in the list, only for the rules of a project (memory/projects.ts)
 *
 * The router (route.ts) reads all of it for every message. Employees look it up with find kind=employee.
 * An employee without this part is in the list with the first sentence of 「我是谁」.
 */
import { hasSecret } from './history'

export interface Area { area: string; example: string; words: string[] }
export interface Areas { list: Area[]; /** Words of things the user moved here, newest first. */ moved: string[]; /** Projects it works on beside its areas. */ projects?: string[] }
export interface Person { id: string; name: string; position: 'staff' | 'supervisor' | 'overseer'; /** duty.ts dutyText of SOUL.md. */ duty: string; areas: Areas }

/** All rows of find together, with the address and the state of each (REF). */
export const LIST_MAX = 1500
const REF = 30
export const MOVED_LABEL = '用户换过来的词'
const HEAD = /^##\s*我管什么\s*$/, MOVED = new RegExp(`^\\s*[-*]\\s*${MOVED_LABEL}\\s*[：:]`)
const PROJECTS = /^\s*[-*]\s*也做这些项目\s*[：:]/
const MOVED_MAX = 12, MOVED_EACH = 4
const FIRST = 40

const words = (text: string) => [...new Set(text.split(/[、,，;；]/).map((w) => w.trim()).filter((w) => w.length >= 2 && w.length <= 24))]

export function readAreas(agents: string): Areas {
    const out: Areas = { list: [], moved: [] }
    let inside = false
    for (const line of agents.split('\n')) {
        if (/^#{1,2}\s/.test(line)) { inside = HEAD.test(line.trim()); continue }
        if (!inside || !/^\s*[-*]\s/.test(line)) continue
        if (MOVED.test(line)) { out.moved = words(line.replace(MOVED, '')); continue }
        if (PROJECTS.test(line)) { out.projects = words(line.replace(PROJECTS, '')); continue }
        const [said = '', more = ''] = line.replace(/^\s*[-*]\s*/, '').split(/[｜|]/), at = said.search(/[：:]/)
        const area = (at < 0 ? said : said.slice(0, at)).trim(), example = at < 0 ? '' : said.slice(at + 1).trim()
        if (area) out.list.push({ area, example, words: words(more) })
    }
    return out
}

/** Nothing written down: the first sentence of who it is. */
const areasOf = (p: Person): Area[] => {
    if (p.areas.list.length) return p.areas.list
    // 「我管两件事：1. …」: the first of them says more than that.
    const first = p.duty.replace(/^[^\n]{0,40}?管[一二两三四五六七八]件事[：:。\s]*/, '').trim().split(/[。；;\n]/)[0]!.replace(/^(?:我是|我负责|我管|负责)/, '').trim()
    return first ? [{ area: first.length > FIRST ? `${first.slice(0, FIRST - 1)}…` : first, example: '', words: [] }] : []
}

/** Who stands last takes what nobody else does, so the supervisor closes the list. */
const ORDER = { staff: 0, overseer: 1, supervisor: 2 } as const
const rowOf = (p: Person, words: number): string => {
    const areas = areasOf(p).map((a) => `${a.area}${a.example ? `，如：${a.example}` : ''}${words && a.words.length ? `，常说：${a.words.slice(0, words).join('、')}` : ''}`)
    return areas.length ? `${p.name}：${areas.join('；')}` : p.name
}

/**
 * Who answers for what, a row each, for find kind=employee. It is looked up and stands in no start. query: only who it fits; it fits nobody = everybody, so that a question in other words still gets an answer.
 */
export function areaRows(people: readonly Person[], query = ''): { id: string; row: string }[] {
    const q = query.trim().toLowerCase(), list = [...people].sort((a, b) => ORDER[a.position] - ORDER[b.position])
    const fits = (p: Person) => [p.name, ...areasOf(p).flatMap((a) => [a.area, a.example])].some((t) => t.toLowerCase().includes(q)) || [p.name, ...areasOf(p).flatMap((a) => a.words)].some((w) => q.includes(w.toLowerCase()) || w.toLowerCase().includes(q))
    const found = q ? list.filter(fits) : list, shown = found.length ? found : list
    // Everybody at once stays short: as many of the words of each as there is room for.
    for (let words = 8; ; words--) {
        const rows = shown.map((p) => ({ id: p.id, row: rowOf(p, words) }))
        if (words === 0 || rows.reduce((n, r) => n + r.row.length + REF, 0) <= LIST_MAX) return rows
    }
}

/** The same, for the one judge question: with the words users say. */
export const forRouter = (p: Pick<Person, 'areas'>): string =>
    [...p.areas.list.map((a) => `${a.area}${a.example ? `（如：${a.example}）` : ''}${a.words.length ? `，用户会说：${a.words.join('、')}` : ''}`), ...(p.areas.moved.length ? [`用户把说到这些的事换给过它：${p.areas.moved.join('、')}`] : [])].join('；')

/* ----------------------------------------------- words of what the user moved */

/** Words any thing can have. They would pull everything to whoever got the last one. */
const COMMON = /^(?:问题|按钮|页面|网页|网站|修复?|改|报告|东西|事情|这个|那个|这里|那里|这些|那些|这样|那样|怎么|为什么|什么|哪里|时候|感觉|觉得|可以|能不能|是不是|有没有|没有|不是|还是|一下|一个|一些|一直|所有|全部|每个|现在|今天|昨天|明天|刚才|之前|以后|最近|最新|目前|后来|然后|另外|其他|直接|需要|应该|支持|处理|完成|继续|开始|方案|内容|功能|用户|员工|数据|产品|项目|工作|任务|版本|代码|测试|上线|部署|发布|优化|调整|设计|分析|整理|研究|看看|看下|帮我|我们|你们|他们|自己|大家|特别|非常|有点|正常|使用|不能|不会|不要|不用|知道|发现|出现|显示|点击|打开|关闭|进入|返回|链接|图片|视频|文件|截图|附件|文字|标题|安装|之后|以前|公司|东西|重要|其实|这么|那么|比较|可能|已经|或者|因为|所以|如果|但是|而且|就是|的话|一样|不同|完整|整体|情况|结果|效果|名字|地方|部分|方向|机制|系统|模型|开发|运营|推荐|参考|更新|需求|社群|糟糕|清楚|恢复|修改|删除|添加|增加|https?|www|com|the|and|for|you|your|with|this|that|bug|app|api|web|ai|ok|url)$/i

/** Words with one of these are how it is said, not what about: 「太长」「看到」「都不能」. */
const FILLER = /[的了我你他她它这那哪怎么不没别被把在和跟是有要都太很好多少几看说做给让去来吧吗呢啊哦]/

/** The words of a message that say what it is about: whole words, none that any message can have, none from a text with a secret. */
export function telling(text: string, known: (word: string) => boolean): string[] {
    if (hasSecret(text)) return []
    const own = text.replace(/https?:\/\/\S+/g, ' ').replace(/@\S+/g, ' ').slice(0, 300), out: string[] = []
    for (const s of new Intl.Segmenter('zh', { granularity: 'word' }).segment(own)) {
        const w = s.segment.trim()
        if (!s.isWordLike || w.length < 2 || w.length > 16 || /\d{3,}/.test(w) || /^\d/.test(w) || COMMON.test(w) || FILLER.test(w) || out.some((x) => x.toLowerCase() === w.toLowerCase()) || known(w)) continue
        out.push(w)
        if (out.length === MOVED_EACH) break
    }
    return out
}

/** AGENTS.md with these words added to, or taken out of, the line of moved words. null: nothing changes. */
export function withMoved(agents: string, change: { add?: readonly string[]; drop?: readonly string[] }): string | null {
    const was = readAreas(agents), same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
    const add = (change.add ?? []).filter((w) => !was.list.some((a) => a.words.some((x) => same(x, w))))
    const now = [...add, ...was.moved.filter((w) => !add.some((x) => same(x, w)) && !(change.drop ?? []).some((x) => same(x, w)))].slice(0, MOVED_MAX)
    if (now.join('、') === was.moved.join('、')) return null
    const lines = agents.split('\n'), head = lines.findIndex((l) => HEAD.test(l.trim()))
    const row = now.length ? [`- ${MOVED_LABEL}：${now.join('、')}`] : []
    if (head < 0) return row.length ? `${agents.trimEnd()}\n\n## 我管什么\n${row[0]}\n` : null
    let end = lines.findIndex((l, i) => i > head && /^#{1,2}\s/.test(l))
    if (end < 0) end = lines.length
    const at = lines.findIndex((l, i) => i > head && i < end && MOVED.test(l))
    if (at >= 0) lines.splice(at, 1, ...row)
    else {
        while (end > head + 1 && !lines[end - 1]!.trim()) end--
        lines.splice(end, 0, ...row)
    }
    return lines.join('\n')
}
