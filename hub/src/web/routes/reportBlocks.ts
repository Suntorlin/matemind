/**
 * The layout blocks of a report. An agent writes markdown; a fenced block with one of these languages
 * becomes a laid-out part of the page. Each part between "---" lines of a block is markdown again.
 *
 *   stats     one tile per line: value | label | note; a leading * marks the key number
 *   bars      one bar per line: label | value; a leading * marks the bar that matters
 *   timeline  one step per line: when | what | state (done, now, next, blocked)
 *   split     two columns: image and text, or before and after
 *   cards     a grid of cards; a card whose heading says (推荐) is the suggested one
 *   details   folded until the reader opens it; the rest of the fence line is the title
 *   decide    a decision the reader picks (see renderDecision)
 */

export function escapeHtml(input: unknown): string {
    return String(input ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** An option or card marked "(推荐)", "（推荐）" or "(recommended)" is the agent's suggestion. */
export const RECOMMENDED = /\s*[(（]\s*(推荐|recommended)\s*[)）]\s*$/i

export type BlockContext = {
    /** Markdown inside a block, rendered with the report's own renderer. */
    inner: (markdown: string) => string
    /** Inline markdown (bold, code, links) inside one line. */
    inline: (markdown: string) => string
    nextDecision: () => number
}

/** Where fenced code blocks sit in a markdown text, so a rewrite can leave code examples alone. */
export function fencedRanges(markdown: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = []
    let offset = 0
    let open: { start: number; fence: string } | null = null
    for (const line of markdown.split('\n')) {
        const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
        if (fence && !open) open = { start: offset, fence }
        else if (fence && open && fence[0] === open.fence[0] && fence.length >= open.fence.length && line.trim() === fence) {
            ranges.push([open.start, offset + line.length])
            open = null
        }
        offset += line.length + 1
    }
    if (open) ranges.push([open.start, markdown.length])
    return ranges
}

export const LAYOUT_BLOCKS = ['stats', 'bars', 'timeline', 'split', 'cards', 'details', 'decide'] as const

function lines(source: string): string[] {
    return source.split('\n').map((line) => line.trim()).filter(Boolean)
}

function cells(line: string): string[] {
    return line.split('|').map((cell) => cell.trim())
}

/** Parts of a block, split at lines that hold only "---". */
function parts(source: string): string[] {
    return source.split(/^\s*---\s*$/m).map((part) => part.trim()).filter(Boolean)
}

function keyed(line: string): { key: boolean; rest: string } {
    return line.startsWith('*') ? { key: true, rest: line.slice(1).trim() } : { key: false, rest: line }
}

export function renderDecision(source: string, index: number): string {
    const all = lines(source)
    const question = all.find((line) => !/^[-*]\s+/.test(line)) ?? ''
    const options = all.filter((line) => /^[-*]\s+/.test(line)).map((line) => {
        const text = line.replace(/^[-*]\s+/, '')
        return { label: text, value: text.replace(RECOMMENDED, ''), recommended: RECOMMENDED.test(text) }
    })
    const key = escapeHtml(question)
    const buttons = options.map((option) =>
        `<button class="seg${option.recommended ? ' rec' : ''}" type="button" data-opt="${escapeHtml(option.value)}">${escapeHtml(option.label)}</button>`
    ).join('')
    return `<div class="dec" data-dec="${key}"><div class="dq"><span class="no">${index}</span><div>${key}</div></div>`
        + (buttons ? `<div class="opts">${buttons}</div>` : '')
        + `<input class="dnote" placeholder="补充说明（可选）" aria-label="补充说明"></div>\n`
}

function renderStats(source: string, ctx: BlockContext): string {
    const tiles = lines(source).map((line) => {
        const { key, rest } = keyed(line)
        const [value = '', label = '', note = ''] = cells(rest)
        return `<div class="tile${key ? ' key' : ''}"><div class="tv">${ctx.inline(value)}</div>`
            + `<div class="tk">${ctx.inline(label)}</div>${note ? `<div class="tn">${ctx.inline(note)}</div>` : ''}</div>`
    })
    return `<div class="stats">${tiles.join('')}</div>\n`
}

function renderBars(source: string, ctx: BlockContext): string {
    const rows = lines(source).map((line) => {
        const { key, rest } = keyed(line)
        const [label = '', raw = ''] = cells(rest)
        const value = Number.parseFloat(raw.replace(/[^\d.-]/g, ''))
        return { key, label, raw, value: Number.isFinite(value) ? value : 0 }
    })
    const max = Math.max(...rows.map((row) => row.value), 0) || 1
    const anyKey = rows.some((row) => row.key)
    return `<div class="bars">${rows.map((row) => {
        const width = Math.max(0, Math.min(100, (row.value / max) * 100))
        const on = anyKey ? row.key : row.value === max
        return `<div class="bar-row${on ? ' key' : ''}"><div class="bl">${ctx.inline(row.label)}</div>`
            + `<div class="bt"><span style="width:${width.toFixed(1)}%"></span></div><div class="bv">${escapeHtml(row.raw)}</div></div>`
    }).join('')}</div>\n`
}

const STATES: Record<string, string> = {
    done: 'done', 完成: 'done', 已完成: 'done', 通过: 'done',
    now: 'now', 进行中: 'now', 当前: 'now', 现在: 'now',
    next: 'next', 待办: 'next', 计划: 'next', 下一步: 'next',
    blocked: 'blocked', 阻塞: 'blocked', 卡住: 'blocked', 失败: 'blocked'
}

function renderTimeline(source: string, ctx: BlockContext): string {
    const items = lines(source).map((line) => {
        const [when = '', what = '', state = ''] = cells(line)
        const tone = STATES[state.toLowerCase()] ?? 'next'
        return `<li class="tl-item ${tone}"><div class="tlw">${ctx.inline(when)}</div><div class="tlx">${ctx.inline(what)}</div></li>`
    })
    return `<ol class="timeline">${items.join('')}</ol>\n`
}

/** A part that is only an image (or a few) is the media side of a split. */
function isMediaOnly(markdown: string): boolean {
    return /^(\s*!\[[^\]]*\]\([^)]*\)\s*)+$/.test(markdown)
}

function renderSplit(source: string, ctx: BlockContext): string {
    const columns = parts(source)
    const media = columns.length === 2 && (isMediaOnly(columns[0] ?? '') || isMediaOnly(columns[1] ?? ''))
    return `<div class="split${media ? ' media' : ''}">${columns.map((part) =>
        `<div class="col${isMediaOnly(part) ? ' m' : ''}">${ctx.inner(part)}</div>`
    ).join('')}</div>\n`
}

function renderCards(source: string, ctx: BlockContext): string {
    return `<div class="cards">${parts(source).map((part) => {
        const heading = /^#{1,6}\s+(.+)$/m.exec(part)?.[1] ?? ''
        return `<div class="card${RECOMMENDED.test(heading) ? ' rec' : ''}">${ctx.inner(part)}</div>`
    }).join('')}</div>\n`
}

function renderDetails(title: string, source: string, ctx: BlockContext): string {
    return `<details class="fold"><summary>${ctx.inline(title || '展开详情')}</summary><div class="fold-body">${ctx.inner(source)}</div></details>\n`
}

/** The HTML of a layout block, or null when the fence is ordinary code. */
export function renderLayoutBlock(info: string | undefined, source: string, ctx: BlockContext): string | null {
    const [name = '', ...rest] = (info ?? '').trim().split(/\s+/)
    switch (name) {
        case 'stats': return renderStats(source, ctx)
        case 'bars': return renderBars(source, ctx)
        case 'timeline': return renderTimeline(source, ctx)
        case 'split': return renderSplit(source, ctx)
        case 'cards': return renderCards(source, ctx)
        case 'details': return renderDetails(rest.join(' '), source, ctx)
        case 'decide': return renderDecision(source, ctx.nextDecision())
        default: return null
    }
}

const CALLOUTS: Record<string, { tone: string; label: string }> = {
    NOTE: { tone: 'info', label: '说明' },
    TIP: { tone: 'ok', label: '建议' },
    IMPORTANT: { tone: 'key', label: '重点' },
    WARNING: { tone: 'warn', label: '风险' },
    CAUTION: { tone: 'bad', label: '严重' }
}

/** `> [!WARNING]` as the first line of a quote makes a callout; a plain quote stays a quote. */
export function calloutOf(firstLine: string): { tone: string; label: string; rest: string } | null {
    const match = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(firstLine)
    if (!match) return null
    const kind = CALLOUTS[(match[1] ?? '').toUpperCase()]
    return kind ? { ...kind, rest: match[2] ?? '' } : null
}
