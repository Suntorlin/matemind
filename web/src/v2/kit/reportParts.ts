import type { Action, Decision } from '../api/model'

/** The layout blocks an agent can write in a report (same list as hub reportBlocks.ts). */
const BLOCKS = ['stats', 'bars', 'timeline', 'split', 'cards', 'details', 'decide'] as const
export type BlockKind = (typeof BLOCKS)[number]
/** A question in a report. No options = the user answers in words. note = what an option means, when the agent wrote it. */
export type ReportDecision = Omit<Decision, 'options'> & { options: (Action & { note?: string })[] }
export type Part =
    | { kind: 'md'; text: string }
    | { kind: 'head'; id: string; text: string }
    | { kind: 'decide'; decisions: ReportDecision[] }
    | { kind: Exclude<BlockKind, 'decide'>; info: string; text: string }
export type Parsed = { /** The H1 at the top. The page shows the title itself, so it is not in parts. */ title: string | null; parts: Part[]; decisions: ReportDecision[]; outline: { id: string; label: string }[] }

/** 「（推荐）」, and with a reason: 「（推荐，改动最小）」. The reason stays in the label, in brackets. */
const RECOMMENDED = /\s*[(（]\s*(?:([^()（）]{1,20})[,，]\s*)?(?:推荐|recommended)\s*(?:[:：,，;；、。]\s*([^()（）]*(?:[(（][^()（）]*[)）][^()（）]*)*))?[)）]\s*/i
export const unmark = (t: string) => t.replace(/[*`]+/g, '').replace(/(^|\s)_+|_+(?=\s|$)/g, '$1').trim()

function optionOf(raw: string, n: number, note?: string): ReportDecision['options'][number] {
    const label = unmark(raw), hit = RECOMMENDED.exec(label)
    const rest = hit ? [hit[1], hit[2]].map((x) => x?.trim()).filter(Boolean).join('，') : ''
    const text = hit ? label.replace(RECOMMENDED, rest ? `（${rest}）` : ' ').trim() : label
    return { id: `o${n}`, label: text || '推荐的', primary: !!hit, ...(note ? { note: unmark(note) } : {}) }
}

/** 「question: … options: - label: … description: …」: agents write the tool's own fields now and then. */
function fieldsOf(text: string): { question: string; options: { label: string; note?: string }[] }[] {
    const out: { question: string; options: { label: string; note?: string }[] }[] = []
    for (const raw of text.split('\n')) {
        const m = /^\s*(?:-\s+)?(question|label|description)\s*:\s*(.*)$/.exec(raw)
        const v = m?.[2]!.trim().replace(/^(["'])(.*)\1$/, '$2') ?? ''
        const cur = out[out.length - 1]
        if (m?.[1] === 'question') out.push({ question: v, options: [] })
        else if (m?.[1] === 'label' && cur) cur.options.push({ label: v })
        else if (m?.[1] === 'description' && cur?.options.length && v) cur.options[cur.options.length - 1]!.note = v
    }
    return out
}

function decisionsOf(text: string): Omit<ReportDecision, 'id'>[] {
    if (/^\s*(?:-\s+)?question\s*:/m.test(text) && /^\s*(?:-\s+)?label\s*:/m.test(text)) {
        return fieldsOf(text).map((d) => ({ question: unmark(d.question), options: d.options.map((o, i) => optionOf(o.label, i, o.note)) }))
    }
    const rows = text.split('\n').filter((l) => l.trim())
    const bullets = rows.some((l) => /^\s*[-*]\s+\S/.test(l))
    if (!bullets) {
        // One line, cells between bars: 「question | option | option」.
        if (rows.length === 1 && rows[0]!.split(' | ').length > 2) {
            const [q = '', ...opts] = rows[0]!.split(' | ')
            return RECOMMENDED.test(q) ? [{ question: '选一个', options: [q, ...opts].map((o, i) => optionOf(o, i)) }] : [{ question: unmark(q), options: opts.map((o, i) => optionOf(o, i)) }]
        }
        // A numbered list with one item recommended is the options, not several questions.
        const numbered = rows.filter((l) => /^\d+[.、)]\s*/.test(l))
        if (numbered.length > 1 && numbered.some((l) => RECOMMENDED.test(l))) {
            const d: Omit<ReportDecision, 'id'> = { question: '选一个', options: [] }
            for (const l of rows) {
                if (/^\d+[.、)]\s*/.test(l)) d.options.push(optionOf(l.replace(/^\d+[.、)]\s*/, ''), d.options.length))
                else if (d.options.length) { const o = d.options[d.options.length - 1]!; o.note = [o.note, unmark(l)].filter(Boolean).join(' ') } else d.question = unmark(l)
            }
            return [d]
        }
        return rows.map((l) => ({ question: unmark(l.replace(/^\d+[.、)]\s*/, '')), options: [] }))
    }
    const out: Omit<ReportDecision, 'id'>[] = []
    let cur: Omit<ReportDecision, 'id'> | null = null
    for (const raw of rows) {
        const line = raw.trim(), opt = /^[-*]\s+(?:\[[ xX]?]\s*)?(.+)$/.exec(line)
        if (opt) {
            if (!cur) out.push(cur = { question: '选一个', options: [] })
            cur.options.push(optionOf(opt[1]!, cur.options.length))
        } else if (cur?.options.length && /^\s{2,}/.test(raw)) {
            // An indented line under an option explains the option.
            const o = cur.options[cur.options.length - 1]!
            o.note = [o.note, unmark(line)].filter(Boolean).join(' ')
        } else if (cur && !cur.options.length) cur.question = `${cur.question} ${unmark(line)}`
        else out.push(cur = { question: unmark(line.replace(/^\d+[.、)]\s*/, '')), options: [] })
    }
    return out
}

export const anchorOf = (label: string) => `s-${label.replace(/[^\p{L}\p{N}]+/gu, '').slice(0, 40)}`

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*(\S*)\s*(.*)$/
/** An opening fence. 「```a```」 on one line is inline code, not a fence. */
const opens = (line: string) => { const f = FENCE.exec(line); return f && !(f[1]![0] === '`' && `${f[2]}${f[3]}`.includes('`')) ? f : null }
const closes = (line: string, fence: string) => { const f = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line); return !!f && f[1]!.startsWith(fence) }

/**
 * Agents fold a log as ```details with a longer ```` pair inside. By the letter ```` closes the block and its twin swallows
 * the rest of the report. When a longer bare fence has a twin and the block still closes after it, the pair is code inside.
 */
function innerCode(all: string[], i: number, fence: string): number {
    const f = /^(`{4,}|~{4,})\s*$/.exec(all[i]!)
    if (!f || f[1]![0] !== fence[0] || f[1]!.length <= fence.length) return -1
    const twin = all.findIndex((l, j) => j > i && l.trim() === f[1])
    if (twin < 0) return -1
    for (let j = twin + 1; j < all.length; j++) { if (all[j]!.trim() === fence) return twin; if (opens(all[j]!)) return -1 }
    return -1
}

/** <details><summary>x</summary>…</details> becomes a details block, as the share page does. Code examples stay. */
function rawDetails(markdown: string): string {
    if (!/<details/i.test(markdown)) return markdown
    const code: [number, number][] = []
    let at = 0, open: { from: number; fence: string } | null = null
    for (const line of markdown.split('\n')) {
        if (open) { if (closes(line, open.fence)) { code.push([open.from, at + line.length]); open = null } } else { const f = opens(line); if (f) open = { from: at, fence: f[1]! } }
        at += line.length + 1
    }
    return markdown.replace(/<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi, (m, title: string, body: string, pos: number) => {
        if (code.some(([a, b]) => pos >= a && pos < b)) return m
        const ticks = '`'.repeat(Math.max(3, ...(body.match(/`+/g) ?? []).map((r) => r.length + 1)))
        return `\n${ticks}details ${title.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n${body.trim()}\n${ticks}\n`
    })
}

/** Splits report markdown into headings, text, layout blocks and decisions. It never throws and drops no text. */
export function parseReport(markdown: string): Parsed {
    const parts: Part[] = [], used = new Map<string, number>()
    let title: string | null = null
    let buf: string[] = [], block: { fence: string; kind: BlockKind; info: string; lines: string[] } | null = null, code: string | null = null
    const flush = () => { const text = buf.join('\n').replace(/^\n+|\s+$/g, ''); if (text) parts.push({ kind: 'md', text }); buf = [] }
    const end = () => {
        if (!block) return
        const text = block.lines.join('\n')
        if (block.kind !== 'decide') parts.push({ kind: block.kind, info: block.info, text })
        else { const decisions = decisionsOf(text); if (decisions.length) parts.push({ kind: 'decide', decisions: decisions.map((d) => ({ ...d, id: '' })) }) }
        block = null
    }
    const all = rawDetails(markdown.replace(/\r\n?/g, '\n')).split('\n')
    for (let i = 0; i < all.length; i++) {
        const line = all[i]!
        if (block) {
            const inner: number = innerCode(all, i, block.fence)
            if (inner > i) { block.lines.push(...all.slice(i, inner + 1)); i = inner } else if (closes(line, block.fence)) end(); else block.lines.push(line)
            continue
        }
        if (code) { buf.push(line); if (closes(line, code)) code = null; continue }
        const f = opens(line)
        if (f && (BLOCKS as readonly string[]).includes(f[2]!)) { flush(); block = { fence: f[1]!, kind: f[2] as BlockKind, info: f[3]!.trim(), lines: [] }; continue }
        if (f) code = f[1]!
        const h = f ? null : /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line)
        if (!h) { buf.push(line); continue }
        flush()
        if (h[1] === '#' && title === null && !parts.length) { title = unmark(h[2]!); continue }
        const id = anchorOf(unmark(h[2]!)), n = used.get(id) ?? 0
        used.set(id, n + 1)
        parts.push({ kind: 'head', id: n ? `${id}-${n + 1}` : id, text: h[2]! })
    }
    end(); flush()
    // Decisions folded into another block count too: they are still questions to the user.
    const decisions = parts.flatMap((p) => (p.kind === 'decide' ? p.decisions : 'info' in p && /^ {0,3}(`{3,}|~{3,})\s*decide/m.test(p.text) ? parseReport(p.text).decisions : []))
    decisions.forEach((d, i) => { d.id = `q${i}` })
    return { title, parts, decisions, outline: parts.flatMap((p) => (p.kind === 'head' ? [{ id: p.id, label: unmark(p.text) }] : [])) }
}

const bare = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
export const sameQuestion = (a: string, b: string) => { const x = bare(a), y = bare(b); return !!x && (x === y || (Math.min(x.length, y.length) > 7 && (x.startsWith(y) || y.startsWith(x)))) }

/** The parts to show in the text when some questions already stand beside it. A heading left with nothing goes too. */
export function shownParts(parts: Part[], beside: string[]): Part[] {
    let cut = false
    const left = parts.flatMap((p): Part[] => {
        if (p.kind !== 'decide') return [p]
        const decisions = p.decisions.filter((d) => !beside.some((q) => sameQuestion(q, d.question)))
        if (decisions.length === p.decisions.length) return [p]
        cut = true
        return decisions.length ? [{ kind: 'decide', decisions }] : []
    })
    if (!cut) return parts
    const emptyBefore = new Set(parts.filter((p, i) => p.kind === 'head' && (!parts[i + 1] || parts[i + 1]!.kind === 'head')))
    return left.filter((p, i) => !(p.kind === 'head' && !emptyBefore.has(p) && (!left[i + 1] || left[i + 1]!.kind === 'head')))
}

const COMMON = new Set(['这个', '一个', '什么', '怎么', '可以', '推荐', '先不', '不做', '我们', '你的', '现在', '已经', '没有', '哪个', '哪张', '是否', '要不', '不要']) // i18n: raw
/** Words to compare by: two-character pairs of Chinese, whole words and numbers of the rest. */
function wordsOf(t: string): Set<string> {
    const out = new Set<string>()
    for (const run of t.toLowerCase().match(/[㐀-鿿]+|[a-z0-9.%]+/g) ?? []) {
        if (/^[a-z0-9.%]/.test(run)) { if (run.length > 1) out.add(run); continue }
        for (let i = 0; i + 1 < run.length; i++) { const w = run.slice(i, i + 2); if (!COMMON.has(w)) out.add(w) }
    }
    return out
}

/** The question is about how something looks: 「封面用哪张？」, 「这版画面行不行？」. The Chinese and English words of the employees, not ours. */
const LOOKS = /(?:哪|几)\s*(?:一)?\s*(?:张|幅|款|套图|版画面|个?(?:封面|形象|造型|画风|风格|配色|颜色|场景|字体|logo|标志|图标|镜头))|(?:封面|形象|造型|画风|风格|配色|颜色|字体|logo|标志|图标|海报|插图|头图|首图|主视觉|角色图|关键帧|概念图)[^？?]{0,8}(?:用哪|选哪|哪个|哪种|怎么选|定哪|行不行|行吗|可以吗|好看吗|对吗)|(?:画面|样子|图|界面|长相|脸|动画|原型|截图|效果)[^，,。？?]{0,10}(?:行不行|行吗|可以吗|好看吗|对吗|像吗|顺吗|满意)|\bwhich (?:cover|image|picture|logo|style|colou?r|look)\b/i // i18n: raw
/** 「A 书架」, 「B：窗边」, 「3 号」: what an option calls the picture it means. */
const codeOf = (label: string) => /^(?:用|选|要|就)?\s*(?:方案|版本|图)?\s*([A-H]|\d{1,2}\s*号|第[一二三四五六1-9]张)(?![A-Za-z0-9.%])/.exec(label)?.[1]?.replace(/\s/g, '') // i18n: raw
/**
 * Nobody can choose here without seeing a picture of the report. Only when that is plain: the question asks for a look and its section has a
 * picture, or two of the options are named like the pictures. In doubt no: then the options stand on the card, and the report is one tap away.
 */
export function pictureFor(parsed: Parsed, d: { question: string; options: { label: string }[] }): boolean {
    const pictures = parsed.parts.flatMap((p) => (p.kind === 'head' || p.kind === 'decide' ? [] : [...p.text.matchAll(/!\[([^\]]*)]\(/g)].map((m) => m[1]!.trim())))
    if (!pictures.length || /价|费|多少钱/.test(d.question)) return false // i18n: raw
    const named = new Set(d.options.flatMap((o) => { const code = codeOf(o.label); return code && pictures.some((c) => codeOf(c) === code) ? [code] : [] }))
    if (named.size > 1) return true
    if (!LOOKS.test(d.question)) return false
    const near = new Set(refsFor(parsed, `${d.question} ${d.options.map((o) => o.label).join(' ')}`).map((r) => r.id))
    let at = ''
    return parsed.parts.some((p) => { if (p.kind === 'head') { at = p.id; return false } return p.kind !== 'decide' && (near.has(at) || !at) && /!\[[^\]]*]\(/.test(p.text) })
}

/**
 * The sections worth a jump for one question, in reading order. A section counts by the words it shares with the question:
 * three times in its heading, and less for a word that many sections use. Only sections near the best one stay.
 */
export function refsFor(parsed: Parsed, about: string, max = 4): { id: string; label: string }[] {
    const want = wordsOf(about), secs: { id: string; label: string; body: string }[] = []
    for (const p of parsed.parts) {
        if (p.kind === 'head') secs.push({ id: p.id, label: unmark(p.text), body: '' })
        else if (p.kind !== 'decide' && secs.length) secs[secs.length - 1]!.body += `\n${p.text}`
    }
    const words = secs.map((s) => ({ l: wordsOf(s.label), b: wordsOf(s.body) }))
    const weight = new Map([...want].map((w) => [w, 1 / Math.max(1, words.filter((x) => x.l.has(w) || x.b.has(w)).length)]))
    const scored = secs.map((s, i) => { const { l, b } = words[i]!; let n = 0, named = false; for (const [w, k] of weight) { n += l.has(w) ? 3 * k : b.has(w) ? k : 0; named ||= l.has(w) && k >= 0.5 } return { s, i, n, named } }).filter((x) => x.s.body.trim())
    const least = Math.max(1.5, Math.max(0, ...scored.map((x) => x.n)) * 0.4)
    return scored
        .filter((x) => x.named || x.n >= least)
        .sort((a, b) => b.n - a.n || a.i - b.i).slice(0, max).sort((a, b) => a.i - b.i)
        .map(({ s }) => ({ id: s.id, label: s.label.replace(/^(?:[一二三四五六七八九十]+|\d+(?:\.\d+)*)[.、．]\s*/, '') }))
}
