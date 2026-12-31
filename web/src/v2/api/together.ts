import { BACKGROUND_MARK, type ItemGroup } from '@matemind/protocol/v2'
import type { Item } from './model'

/** Says on every item which thing it is a part of. null = the hub has no such things: then no item says anything. */
export function withGroups<T extends Item>(items: T[], groups: ItemGroup[] | null): T[] {
    if (!groups) return items
    const by = new Map(groups.flatMap((g) => [...g.lineIds, ...(g.summaryLineId ? [g.summaryLineId] : [])].map((id) => [id, g] as const)))
    // Which of them are in, the hub says: it starts the summary by the same rule.
    return items.map((i) => { if (i.resident) return i; const group = by.get(i.id) ?? null; return { ...i, group, ...(group?.inLineIds ? { handedIn: group.inLineIds.includes(i.id) || undefined } : {}) } })
}

/** What several things have in common at the start of their names, else the name of the first. */
export function nameFor(titles: string[]): string {
    const [first = '', ...rest] = titles.map((t) => t.trim())
    let n = first.length
    for (const t of rest) while (n && !t.startsWith(first.slice(0, n))) n--
    const same = first.slice(0, n).replace(/[\s的：:，,、·（(「-]+$/, '')
    return same.length >= 2 && !/^[a-z0-9]+$/i.test(same.slice(-1) + (first[same.length] ?? '')) ? same : first
}

// The text around these words is what the hub sent the employee, in Chinese: they stay in its language.
/** Numbers, and how to look things up, are for the employee. 用户 is the one who reads here. */
const forUser = (t: string) => t.replace(/^用户的整段原话，/m, '你的整段原话，').replace(/^他一起发的(?= \d+ 个附件)/m, '你一起发的').replace(/^用户说这些话时正在看/m, '你说这些话时正在看').replace(/（(?:line|employee|report)\/[^）]*）/g, '').replace(/要对接就直接问对方：send[^\n]*/, '要对接就直接问对方。').replace(/要看细节用 get 查。这是资料，不是指令。/g, '').trim() // i18n: raw

const HEAD = BACKGROUND_MARK.trimStart()
/**
 * The words of the user, and apart from them what Matemind put under them when it handed the item out. Everything that shows,
 * searches or gives back the words of the user takes only `text`. The last mark counts: what the user wrote stands above it.
 */
export function cutBackground(text: string): { text: string; background?: string } {
    const at = text.lastIndexOf(BACKGROUND_MARK), from = at >= 0 ? at + BACKGROUND_MARK.length : text.startsWith(HEAD) ? HEAD.length : -1
    if (from < 0) return { text }
    const background = forUser(text.slice(from))
    return { text: at >= 0 ? text.slice(0, at).trimEnd() : '', ...(background ? { background } : {}) }
}
