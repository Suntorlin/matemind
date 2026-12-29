/**
 * What goes along with every thing that was cut out of a message: the whole
 * message word for word, which sentences are for this thing, who has the others, and the page he looked at. It stands under the
 * words as background (BACKGROUND_MARK), so the item page still begins with the sentences of this thing and shows the rest folded.
 */
import type { Database } from 'bun:sqlite'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { safeLine } from '../lines/conclusion'
import { secretSpans } from './history'
import { shorten, tidy } from './text'

/** Who has other sentences of the message. segments: which. title: what the thing is called there. */
export interface Share { segments: number[]; who: string; title?: string; ref?: string }

const HIDDEN = '〔这句里像有密钥，没有带过来〕'
/** The sentences as this thing gets them: one of others that carries a secret stays out, because who has this thing was not given it. */
function told(segments: readonly string[], own: ReadonlySet<number>): string[] {
    const spans = secretSpans(segments.join(''))
    let at = 0
    return segments.map((s, i) => {
        const from = at, to = (at += s.length)
        return own.has(i) || !spans.some(([a, b]) => a < to && b > from) ? s : `${HIDDEN}${/\s*$/.exec(s)![0]}`
    })
}

/** Sentences that stand next to each other are quoted as one. */
function quote(segments: readonly string[], which: Iterable<number>): string {
    const runs: number[][] = []
    for (const i of [...new Set(which)].sort((a, b) => a - b)) { const last = runs.at(-1); if (last && last.at(-1) === i - 1) last.push(i); else runs.push([i]) }
    return runs.map((r) => tidy(r.map((i) => segments[i] ?? '').join(''))).filter(Boolean).map((t) => `「${shorten(t.replace(/\s+/g, ' '), 60)}」`).join('')
}

/** all: the whole message. own: the sentences of this thing. me: who does it, for an employee that is called by name in the words and took it for a colleague. */
export function wholeWords(all: readonly string[], own: readonly number[], others: readonly Share[], files: number, me = ''): string {
    const mine = new Set(own), taken = new Set([...mine, ...others.flatMap((o) => o.segments)]), segments = told(all, mine)
    const rows = others.flatMap((o) => { const left = quote(segments, o.segments.filter((i) => !mine.has(i))); if (!left) return []
        // A title is cut out of the words, so it can have a piece of the secret in it.
        const hidden = o.title !== undefined && (secretSpans(o.title).length > 0 || o.segments.some((i) => segments[i] !== all[i]))
        return [`- ${left}：${o.who}${o.title === undefined ? '' : hidden ? '在做' : `在做「${safeLine(o.title, 60)}」`}${o.ref ? `（line/${o.ref}）` : ''}`] })
    const nobody = quote(segments, segments.flatMap((_, i) => (taken.has(i) ? [] : [i])))
    if (nobody) rows.push(`- ${nobody}：没有交代给谁`)
    return [
        '用户的整段原话，以及哪几句归这件。',
        // The page cuts at the last mark: one inside the words of the user must not be it.
        '—— 原话开始 ——', segments.join('').trim().replaceAll(BACKGROUND_MARK, BACKGROUND_MARK.replace('】', ' 】')), '—— 原话结束 ——',
        `归这件${me ? `，${me}` : ''}：${quote(segments, mine)}`,
        ...(rows.length ? ['归别的事，仅供理解，这件不要做：', ...rows] : []),
        ...(files ? [`他一起发的 ${files} 个附件全都带上了，有的可能是给别的事的。`] : []),
    ].join('\n')
}

/* ------------------------------------------------------- the page he looked at */

/** From the address of the page that sent the words (Referer). Only what can be named; the start page says nothing. */
export function viewedPage(db: Database, namespace: string, address: string | null): string | null {
    if (!address) return null
    let url: URL
    try { url = new URL(address) } catch { return null }
    const [, page, raw] = url.pathname.split('/')
    let id = ''
    try { id = decodeURIComponent(raw ?? '') } catch { return null }
    const one = (sql: string, ...p: string[]) => { try { return (db.query(sql).get(...p) as { t: string | null } | null)?.t ?? null } catch { return null } }
    const report = (r: string | null) => { const t = r ? one('SELECT title AS t FROM reports WHERE namespace = ? AND id = ?', namespace, r) : null; return t ? `报告「${safeLine(t, 60)}」（report/${r}）` : null }
    if (page === 'items' && id) {
        const t = one('SELECT coalesce(s.title, substr(s.brief, 1, 60)) AS t FROM line_specs s WHERE s.namespace = ? AND s.line_id = ?', namespace, id), r = report(url.searchParams.get('r'))
        return t ? [`事项「${safeLine(t, 60)}」（line/${id}）`, ...(r ? [r] : [])].join('里的') : r
    }
    if (page === 'r') return report(id)
    if (page === 'staff' && id) { const t = one('SELECT name AS t FROM employees WHERE namespace = ? AND id = ?', namespace, id); return t ? `员工「${safeLine(t, 60)}」（employee/${id}）的页面` : null }
    return page === 'handover' ? '「交班」页' : null
}
