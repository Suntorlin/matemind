/**
 * Reads the ```decide blocks of a report as questions. The page renders them with renderDecision
 * (hub/src/web/routes/reportBlocks.ts): one question line, then "- option" lines, "(推荐)" on the
 * suggested one. Real reports are looser (surveyed: 759 reports, 1,135 blocks, 22 shapes), so this also
 * reads several questions in one block, "1. question", "[x]" boxes, the question:/options:/label: form,
 * one line cut by "|", and a block that has only options (the question is then the text above it).
 */
import { cardOf, sectionsOf, type Card } from './card'

export type DecideOption = { label: string; recommended: boolean; why: string | null; raw: string }
export type DecideQuestion = { n: number; question: string; why: string | null; options: DecideOption[]; /** What stands in the report about it (card.ts). */ card: Card }

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*(.*)$/
/** Blocks whose content is markdown again: a decide block inside them is still a real one. */
const CONTAINERS = new Set(['details', 'split', 'cards'])

type Block = { before: string[]; body: string[] }

/** decide blocks in document order. A decide block inside another code fence is an example, not a question. */
function blocksOf(lines: string[], out: Block[] = []): Block[] {
    let i = 0
    while (i < lines.length) {
        const open = FENCE.exec(lines[i]!)
        if (!open) {
            i += 1
            continue
        }
        const mark = open[1]!
        let end = i + 1
        while (end < lines.length) {
            const close = FENCE.exec(lines[end]!)
            if (close && close[1]![0] === mark[0] && close[1]!.length >= mark.length && !close[2]!.trim()) break
            end += 1
        }
        const name = open[2]!.trim().split(/\s+/)[0] ?? ''
        const body = lines.slice(i + 1, end)
        if (name === 'decide') out.push({ before: lines.slice(0, i), body })
        else if (CONTAINERS.has(name)) blocksOf(body, out)
        i = end + 1
    }
    return out
}

/** Markdown marks and list numbers off a line that is shown as plain text. */
function plain(line: string): string {
    return line
        .replace(/^\s*(?:#{1,6}\s+|>\s*)+/, '')
        .replace(/^\s*(?:\d{1,2}(?:[.)）]\s+|、\s*)|问题\s*[:：]\s*)/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|`/g, '')
        .trim()
}

// "(推荐)", "（推荐：reason）", "（推荐，reason）", with one level of brackets inside the reason.
const MARK = /\s*[(（]\s*(?:推荐|recommended)\s*(?:[，,:：、；;。]\s*((?:[^()（）]|[(（][^()（）]*[)）])*))?[)）]/i
// "（reason，推荐）"
const MARK_END = /\s*[(（]([^()（）]*)[，,、；;]\s*(?:推荐|recommended)\s*[)）]/i

export function parseOption(source: string): DecideOption {
    const box = /^\[([ xX])\]\s*/.exec(source)
    const raw = plain(box ? source.slice(box[0].length) : source)
    const hit = MARK.exec(raw) ?? MARK_END.exec(raw)
    if (!hit) return { label: raw, recommended: box?.[1]?.toLowerCase() === 'x', why: null, raw }
    const head = raw.slice(0, hit.index).trim()
    const tail = raw.slice(hit.index + hit[0].length).trim()
    const after = /^[:：,，。；;—-]+\s*(.*)$/s.exec(tail)
    const label = after || !tail ? head : `${head} ${tail}`.trim()
    return { label: label || raw, recommended: true, why: clean(hit[1]) ?? clean(after?.[1]), raw }
}

function clean(text: string | undefined): string | null {
    const t = text?.trim().replace(/[。；;，,]+$/, '')
    return t ? t : null
}

type Draft = { question: string; options: DecideOption[] }

const indentOf = (line: string) => line.length - line.trimStart().length
const BULLET = /^\s*[-*+]\s+(.*)$/
const NUMBERED = /^\s*\d{1,2}(?:[.)）]\s+|、\s*)(.*)$/

function draftsOf(body: string[]): Draft[] {
    const lines = body.filter((line) => line.trim())
    if (lines.some((line) => /^\s*question\s*[:：]/i.test(line))) return keyedDrafts(lines)

    // "question | option | option"
    if (lines.length === 1 && !BULLET.test(lines[0]!) && lines[0]!.split('|').length >= 3) {
        const [question = '', ...options] = lines[0]!.split('|').map((part) => part.trim())
        return [{ question: plain(question), options: options.filter(Boolean).map(parseOption) }]
    }

    const bullets = lines.filter((line) => BULLET.test(line))
    if (bullets.length === 0) {
        const numbered = lines.filter((line) => NUMBERED.test(line))
        // "1. option（推荐）" with its detail below: the numbers are the options.
        if (numbered.length >= 2 && numbered.some((line) => MARK.test(line) || MARK_END.test(line))) {
            return [{ question: '', options: numbered.map((line) => parseOption(NUMBERED.exec(line)![1]!)) }]
        }
        // No options at all: every line is its own open question.
        return lines.map((line) => ({ question: plain(line), options: [] })).filter((draft) => draft.question)
    }

    const base = indentOf(bullets[0]!)
    const out: Draft[] = []
    let current: Draft | null = null
    for (const line of lines) {
        const bullet = BULLET.exec(line)
        if (bullet) {
            if (indentOf(line) > base + 1) continue // detail of the option above
            current ??= push(out, '')
            current.options.push(parseOption(bullet[1]!))
            continue
        }
        if (current && current.options.length > 0 && indentOf(line) > base + 1) continue
        const text = plain(line)
        if (!text) continue
        // A text line after options starts the next question; before options it continues this one.
        if (!current || current.options.length > 0) current = push(out, text)
        else current.question = current.question ? `${current.question} ${text}` : text
    }
    return out
}

function push(out: Draft[], question: string): Draft {
    const draft = { question, options: [] }
    out.push(draft)
    return draft
}

/** question: / options: / - label: / description: */
function keyedDrafts(lines: string[]): Draft[] {
    const out: Draft[] = []
    const value = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, '$2')
    for (const line of lines) {
        const m = /^\s*(-\s+)?([a-z_]+)\s*[:：]\s*(.*)$/i.exec(line)
        const key = m?.[2]?.toLowerCase()
        const current = out.at(-1)
        if (key === 'question') push(out, plain(value(m![3]!)))
        else if (!current) continue
        else if (key === 'label') current.options.push(parseOption(value(m![3]!)))
        else if (key === 'description') {
            const option = current.options.at(-1)
            if (!option) continue
            const text = clean(value(m![3]!))
            option.raw += ` ${text ?? ''}`
            if (option.recommended) option.why ??= text
        } else if (key === 'recommended' && /^(true|yes)$/i.test(m![3]!.trim())) {
            const option = current.options.at(-1)
            if (option) option.recommended = true
        } else if (!m && BULLET.test(line)) current.options.push(parseOption(value(BULLET.exec(line)![1]!)))
    }
    return out
}

/** The nearest text line above a block (a heading or a sentence), for a block that has only options. */
function lineAbove(before: string[]): string {
    for (let i = before.length - 1; i >= 0; i--) {
        const line = before[i]!
        if (!line.trim()) continue
        if (FENCE.test(line) || /^\s*(\||!\[|---)/.test(line)) return ''
        return plain(line.replace(BULLET, '$1')).slice(0, 200)
    }
    return ''
}

const REASON = /推荐|建议|recommend/i
const LOOK_BACK = 8

/** The nearest sentence above the block that recommends something. Stops at the heading or block before it. */
function reasonAbove(before: string[]): string | null {
    let seen = 0
    for (let i = before.length - 1; i >= 0 && seen < LOOK_BACK; i--) {
        const line = before[i]!
        if (!line.trim()) continue
        if (/^\s*#{1,6}\s/.test(line) || FENCE.test(line)) return null
        if (/^\s*\|/.test(line)) continue // table rows are data, not a sentence
        seen += 1
        const sentences = plain(line.replace(BULLET, '$1')).split(/(?<=[。！？!?])\s*/).filter(Boolean)
        const hit = sentences.reverse().find((sentence) => REASON.test(sentence) && !/[?？]$/.test(sentence))
        if (hit) return hit.length <= 200 ? hit : `${hit.slice(0, 199)}…`
    }
    return null
}

/** Every question of a report, numbered from 1 in reading order. */
export function parseDecisions(markdown: string): DecideQuestion[] {
    if (!markdown.includes('decide')) return []
    const out: DecideQuestion[] = [], lines = markdown.split(/\r?\n/), whole = sectionsOf(lines)
    for (const block of blocksOf(lines)) {
        for (const draft of draftsOf(block.body)) {
            const question = draft.question || lineAbove(block.before)
            if (!question && draft.options.length === 0) continue
            // One suggestion only: with several marked, none is the recommended one.
            const marked = draft.options.filter((option) => option.recommended)
            if (marked.length > 1) for (const option of marked) option.recommended = false
            const above = marked.length === 1 && !marked[0]!.why ? reasonAbove(block.before) : null, why = marked.length === 1 ? marked[0]!.why ?? above : null
            out.push({ n: out.length + 1, question, why, options: draft.options, card: cardOf(block.before, whole, { question, options: draft.options, reason: above }) })
        }
    }
    return out
}
