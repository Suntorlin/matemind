/**
 * The words of the pages in the language of the user. The build puts the calls in (i18n/transform.ts); nobody writes them.
 * The dictionary is there before the first page module runs (boot.ts), so words kept in constants are right as well.
 */
export type Dictionary = Record<string, string>

let words: Dictionary | null = null, said: { whole: Set<string>; made: RegExp[] } | null = null
export const setWords = (d: Dictionary | null) => { words = d; said = null }
export const inEnglish = () => words !== null

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
/** A label inside a sentence: 「Loading report」. A name keeps its capital. */
const mid = (v: string) => (/^(?:Claude|Codex|Gemini|Git|GitHub|Matemind|Xiaoha|I)\b/.test(v) ? v : v.charAt(0).toLowerCase() + v.slice(1))
/** 「{0} 件」 → 「{0|item|items}」: the value picks the form, and is not written; 「{0} {0|item|items}」 writes both. {0:day}: 一 → Mon. {0:mid}: Report → report. */
const fill = (text: string, args: unknown[]) =>
    text.replace(/\{(\d+)(?::(day|mid)|\|([^|}]*)\|([^}]*))?\}/g, (_, i: string, as?: string, one?: string, many?: string) => {
        const v = args[Number(i)]
        return as === 'mid' ? mid(String(v)) : as ? DAYS['日一二三四五六'.indexOf(String(v))] ?? String(v) : one === undefined ? String(v) : Number(v) === 1 ? one : many!
    })

export function t(key: string, ...args: unknown[]): string {
    const text = words?.[key] ?? key
    return args.length ? fill(text, args) : text
}

/** For a word of two meanings: 打开 is 「Turn on」 at a switch and 「Open」 at an item. The dictionary has the common one; this says the other one in its place. */
export const inTwo = (zh: string, english: string) => (words ? english : zh)

const told = new Set<string>()
/** A refusal of the hub that was put in English: it may stand in front of the user too. */
export const tell = (text: string) => { if (words) told.add(text); return text }

/** An English sentence of the pages, not one of a library or a machine: only ours may stand in front of the user. */
export function isOurs(text: string): boolean {
    if (!words) return false
    if (told.has(text)) return true
    said ??= {
        whole: new Set(Object.values(words)),
        made: Object.values(words).filter((w) => /\{\d/.test(w) && w.replace(/\{[^}]*\}/g, '').replace(/[^a-z]/gi, '').length > 7)
            .map((w) => new RegExp(`^${w.split(/\{[^}]*\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*')}$`)),
    }
    return said.whole.has(text) || said.made.some((r) => r.test(text))
}

/* ------------------------------------------------------------ what the hub wrote */
let hub: { whole: Dictionary; made: { re: RegExp; text: string }[] } | null = null
/** The longest sentence first: of two that fit, it says more. */
export const setHubWords = (d: Dictionary | null) => {
    const size = (zh: string) => zh.replace(/\{\d+\}/g, '').length
    hub = d && {
        whole: d,
        made: Object.keys(d).filter((zh) => /\{\d/.test(zh)).sort((a, b) => size(b) - size(a))
            .map((zh) => ({ re: new RegExp(`^${zh.split(/\{\d+\}/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([\\s\\S]+?)')}$`), text: d[zh]! })),
    }
}
/** A sentence of the hub in English, or as it is. Its values stand in the order of their numbers. */
export function fromHub(text: string): string {
    if (!hub || text.length > 600 || !/[一-鿿]/.test(text)) return text
    if (Object.hasOwn(hub.whole, text)) return hub.whole[text]!
    // Several of them, one after another: the pattern of the first would take the rest for its value.
    const list = text.split('。').filter((x) => x.trim())
    if (list.length > 1) { const each = list.map(partOf); if (each.every((x, i) => x !== list[i])) return each.map((x) => `${x}.`).join(' ') }
    for (const { re, text: to } of hub.made) { const m = re.exec(text); if (m) return fill(to, m.slice(1).map(partOf)) }
    return text
}
/** A value: another sentence of the hub, or several (「2 件卡住，1 件等你定」), or words of a person, which stay. */
const partOf = (x: string) => { const parts = x.split('，'), each = parts.map(fromHub); return each.every((y, i) => y !== parts[i]) ? each.join(', ') : fromHub(x) }

const ALWAYS = new Set(['reason', 'note', 'lead', 'message', 'next', 'why', 'detail']), OWN = new Set(['title', 'question', 'label', 'context'])
const NAMES = new Set(['name', 'employeeName', 'role'])
/** Rows the hub writes from the first word to the last: a problem, a summary, a question about a memory. */
const isOwn = (v: Record<string, unknown>) => /^(?:fault|digest|violation)$/.test(String(v.kind)) || String((v.payload as { source?: unknown } | undefined)?.source ?? '').startsWith('memory:')
/** An answer of the hub with its own sentences in English. What people and employees wrote stays. */
export function hubInEnglish<T>(data: T): T {
    if (!hub) return data
    const { whole } = hub
    const go = (v: unknown, key: string, own: boolean): unknown => {
        if (typeof v === 'string') return ALWAYS.has(key) || (own && OWN.has(key)) ? fromHub(v) : NAMES.has(key) && Object.hasOwn(whole, v) ? whole[v] : v
        if (Array.isArray(v)) return v.map((x) => go(x, key, own))
        if (!v || typeof v !== 'object') return v
        const mine = own || isOwn(v as Record<string, unknown>)
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, k, mine)]))
    }
    return go(data, '', false) as T
}
