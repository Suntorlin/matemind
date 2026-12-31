/**
 * What the card of a question says beside the question, so that nobody has to open the report first. Many
 * questions of reports are very short: alone they do not say what they are about.
 *
 * Two sentences of it stand on the card, the rest under 「详细」 (plain.ts). Only words that stand in the report or in ask_user, cut to whole sentences. No model writes anything here, and what is not there is not made up:
 *   background   the first sentence or two of the report, then those of the paragraph the question stands under. A question that stands alone under
 *                「要你定」 takes the sentence that says what the thing is for, or the paragraph that shares most words with it, or none.
 *   note         what an option is good for and what it costs: the remark in brackets behind it (remarkOf), or the line of its section that begins with
 *                its name: 「- **2 店门口**：光线最好。缺点是看不出在河边」, or its row in a table with a column 代价.
 *   pictures     those of its own section; else the ones its options are named after; else, when it asks for a look, those of the nearest section.
 */
import { asksLook, pictureCode } from '@matemind/protocol/v2'
import { binds, joined, sentencesOf, shortly } from './plain'
import { sharedTerms } from './words'

export type Picture = { src: string; alt: string }
export type Card = { /** Two sentences (plain.ts). detail: all of them, when there are more. */ background: string; detail?: string; pictures: Picture[]; /** One an option, in their order. */ notes: (string | null)[] }

/** One screen of a phone holds the question, this and four options. */
const MAX = { lead: 90, own: 110, note: 90, sentences: 2, pictures: 4 } as const
/** 「这张图是给首页定样子用的」: what the thing is for, in a report that says so. */
const PURPOSE = /^这.{1,14}(?:用来|为了)|是给.{1,24}(?:用的|看的)|目的是|^(?:背景|来由|用途)[：:]/
/** So many words in common, and more than the first paragraph has, or a paragraph somewhere else in the report is about another thing. */
const ABOUT = 4

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*(\S*)/
const HEAD = /^\s*#{1,6}\s/
/** Blocks whose content is text again. */
const OPEN = new Set(['split', 'cards'])
const PICTURE = /!\[([^\]]*)\]\(\s*<?((?:asset|https?):[^)\s>]+)>?[^)]*\)/g

/** What the report says of one thing: a line that begins with its name, or its row in a table. */
type Point = { name: string; text: string }
export type Section = { /** Its heading. */ head: string; paras: string[]; points: Point[]; pictures: Picture[]; /** A question stands at the end of it. */ asks: boolean }

/** Marks of markdown off a line that is shown as plain text. */
const plain = (line: string) => line.replace(PICTURE, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*>\s?(?:\[!\w+\])?/, '').replace(/\*\*|__|`|<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
/** Lines of a table, a list or a rule say nothing alone. 「不用答了：…」 is about another question. */
const isProse = (line: string) => !/^\s*(?:\||---|\*\*\*|(?:[-*+]|\d{1,2}[.)、])\s)/.test(line) && !/^\s*\**不用答了/.test(line)

/** 「- **A 书架**：字在左边」, 「**B 窗边。**人像会压字」, 「- 只做第一步：两天」. */
const POINT = [/^\s*(?:[-*+]|\d{1,2}[.)、])?\s*\*\*([^*]{1,40}?)[：:。，,]?\*\*\s*[：:。，,]?\s*(\S.*)$/, /^\s*(?:[-*+]|\d{1,2}[.)、])\s+([^：:。]{1,30})[：:]\s*(\S.*)$/]
const pointOf = (line: string): Point | null => { for (const p of POINT) { const m = p.exec(line); if (m) return { name: plain(m[1]!), text: plain(m[2]!) } } return null }
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(plain)
/** A column that says what one gains or pays. */
const PRICE = /代价|缺点|风险|坏处|好处|优点/

/** The report from the top down, a new section at each heading and behind each question. Code, tables and folded logs are left out; their pictures too. */
export function sectionsOf(lines: string[]): Section[] {
    const none = (head = ''): Section => ({ head, paras: [], points: [], pictures: [], asks: false }), out: Section[] = [none()]
    let para: string[] = [], head: string[] | null = null
    const flush = () => { const text = para.join(' ').trim(); if (text) out.at(-1)!.paras.push(text); para = [] }
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!, fence = FENCE.exec(line)
        if (fence && !OPEN.has(fence[2]!)) {
            flush()
            const mark = fence[1]!
            while (++i < lines.length && !(lines[i]!.trim().startsWith(mark) && !lines[i]!.trim().replace(/[`~]/g, '')));
            if (fence[2] === 'decide') { out.at(-1)!.asks = true; out.push(none()) }
            continue
        }
        if (fence) { flush(); continue }
        if (HEAD.test(line)) { flush(); const at = out.at(-1)!, name = plain(line.replace(/^\s*#+\s*/, '')); if (at.paras.length || at.points.length || at.pictures.length || at.asks) out.push(none(name)); else at.head = name; continue }
        for (const m of line.matchAll(PICTURE)) out.at(-1)!.pictures.push({ src: m[2]!, alt: m[1]!.trim() })
        if (/^\s*\|/.test(line)) {
            const row = cells(line)
            if (!head) head = row
            else if (!/^[\s|:-]+$/.test(line)) { const text = head.flatMap((h, n) => (n && PRICE.test(h) && row[n] ? [`${h}：${row[n]}`] : [])).join('；'); if (row[0] && text) out.at(-1)!.points.push({ name: row[0], text }) }
        } else head = null
        const point = pointOf(line)
        if (point) out.at(-1)!.points.push(point)
        const text = isProse(line) ? plain(line) : ''
        if (text) para.push(text); else flush()
    }
    flush()
    return out
}

/** Whole sentences from the start, as many as fit. One that is too long is left out when another one fits, else cut. A line that only leads to a list (「如下：」) says nothing. */
export function sentences(text: string, max: number, most: number = MAX.sentences): string[] {
    const all = sentencesOf(text).filter((x) => !/[:：]$/.test(x) && !/https?:\/\//.test(x)), out: string[] = []
    let left = max
    for (const s of all.slice(0, most + 1).filter((x) => x.length <= max).slice(0, most)) { if (s.length > left) break; out.push(s); left -= s.length }
    return out.length || !all[0] ? out : [`${all[0].slice(0, max - 1)}…`]
}

/** before: the lines of the report above the question. whole: the sections of all of it. reason: a sentence above the question that recommends something. */
export function cardOf(before: string[], whole: Section[], q: { question: string; options: { label: string; raw: string; recommended: boolean }[]; reason?: string | null }): Card {
    const about = [q.question, ...q.options.map((o) => o.raw)].join('\n'), above = sectionsOf(before), own = above.at(-1)!
    const nearest = (paras: string[]) => paras.map((p, i) => ({ p, i, n: sharedTerms(p, about) })).sort((a, b) => b.n - a.n || a.i - b.i)[0]
    const lead = whole.find((s) => s.paras.length)?.paras[0] ?? '', mine = nearest(own.paras)?.p ?? ''
    const other = mine ? undefined : nearest(whole.flatMap((s) => s.paras).filter((p) => p !== lead))
    const purpose = mine ? undefined : whole.flatMap((s) => [...s.paras, ...s.points.map((p) => `${p.name}：${p.text}`)]).flatMap((p) => p.split(/(?<=[。！？!?])\s*/)).find((x) => PURPOSE.test(x) && x.length <= MAX.own && !lead.includes(x))
    const second = mine || (!purpose && other && other.n >= ABOUT && other.n > sharedTerms(lead, about) ? other.p : '')
    // It recommends something, but maybe not this: only with a word of the option in it.
    const advice = q.reason && q.options.some((o) => o.recommended && sharedTerms(q.reason!, o.label) > 1) ? q.reason : ''
    // A section may be about one option as a whole: its heading is the name then.
    const points = whole.flatMap((s) => [...(s.head && s.paras[0] ? [{ name: s.head, text: s.paras[0] }] : []), ...s.points])
    // What it is for comes before what became of it. What a yes allows may stand in any paragraph above the question.
    const first = sentences(lead, MAX.lead), last = [...sentences(second, MAX.own), ...(advice ? [advice] : []), ...[...own.paras.flatMap(sentencesOf), ...own.points.map((p) => `${p.name}：${p.text}`)].filter(binds)], seen: string[] = []
    const groups = [[...(purpose ? [purpose] : []), ...first], last].map((g) => g.filter((x) => !seen.some((y) => y.includes(x) || x.includes(y)) && seen.push(x)))
    const { short, more } = shortly(groups, about)
    return { background: short, ...(more ? { detail: joined(groups.flat()) } : {}), pictures: picturesFor(q, own, whole, above), notes: q.options.map((o) => noteFor(o.label, own.points) ?? noteFor(o.label, points, true)) }
}

/** The words of a name alone, without 「用」 or 「先」 in front of it. */
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}$]+/gu, '').replace(/^(?:只要|只用|用|选|要|就|先|只)(?=..)/, '')
/** What the report says of an option by its name. Two lines that fit: neither, for nobody can say which. far: not in the section of the question, where 「A」 may be another A. */
function noteFor(label: string, points: Point[], far = false): string | null {
    // 「点心盒：先放到店里试卖」 has its name in front.
    const code = pictureCode(label), name = bare(remarkOf(label).name.split(/[：:，,]/)[0]!)
    const fits = (n: string) => { const [short, long] = n.length < name.length ? [n, name] : [name, n]; return n === name ? n.length > 1 : short.length >= 3 && short.length / long.length >= 0.5 && (long.startsWith(short) || (!far && long.includes(short))) }
    const hits = points.filter((p) => (code && pictureCode(p.name) === code ? !far || sharedTerms(p.name, label) > 0 : fits(bare(p.name))))
    return hits.length === 1 ? sentences(hits[0]!.text, MAX.note, 3).join('') || null : null
}

function picturesFor(q: { question: string; options: { label: string }[] }, own: Section, whole: Section[], above: Section[]): Picture[] {
    const codes = new Set(q.options.flatMap((o) => pictureCode(o.label) ?? [])), named = (list: Picture[]) => { const hit = list.filter((p) => codes.has(pictureCode(p.alt) ?? '')); return new Set(hit.map((p) => pictureCode(p.alt))).size > 1 ? hit : [] }
    const some = (list: Picture[]) => { const hit = named(list); return (hit.length ? hit : list).slice(0, MAX.pictures) }
    if (own.pictures.length) return some(own.pictures)
    const all = whole.flatMap((s) => s.pictures), hit = named(all)
    if (hit.length) return hit.slice(0, MAX.pictures)
    if (!asksLook(q.question)) return []
    const about = [q.question, ...q.options.map((o) => o.label)].join('\n')
    const best = [...above].reverse().filter((s) => s.pictures.length).map((s) => ({ s, n: sharedTerms([...s.paras, ...s.pictures.map((p) => p.alt)].join('\n'), about) })).sort((a, b) => b.n - a.n)[0]
    return best ? some(best.s.pictures) : []
}

/** 「先发给熟人试（只发一次；代价：晚一天）」: the option, and what stands in brackets at its end. A short one (「B（粉）」) belongs to the name. */
export function remarkOf(label: string): { name: string; note: string | null } {
    const text = label.trim()
    if (!/[)）]$/.test(text)) return { name: text, note: null }
    let depth = 0
    for (let i = text.length - 1; i > 0; i--) {
        if (/[)）]/.test(text[i]!)) depth++
        else if (/[(（]/.test(text[i]!) && --depth === 0) { const note = text.slice(i + 1, -1).trim(), name = text.slice(0, i).trim(); return name && note.length >= 5 ? { name, note } : { name: text, note: null } }
    }
    return { name: text, note: null }
}
