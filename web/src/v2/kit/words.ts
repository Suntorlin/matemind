import { inEnglish, isOurs } from '@/i18n/runtime'

/**
 * The words pages use. One term per thing (PRD §三): 事项、员工、报告、规矩、要你定.
 * Never on screen outside 我 › 运行情况: 会话、分身、线、主线、hub、scope, raw ids, cron, error codes.
 */

/** Cut to fit. A Chinese character is as wide as two letters, so a short English phrase gets twice the room, and is cut between words. */
function cut(t: string, max: number): string {
    if (!inEnglish() || max >= 80 || /[一-鿿]/.test(t)) return t.length > max ? `${t.slice(0, max)}…` : t
    if (t.length <= max * 2) return t
    const s = t.slice(0, max * 2 + 1), at = s.lastIndexOf(' ')
    return `${(at > max ? s.slice(0, at) : s.slice(0, -1)).replace(/[\s,.:;·]+$/, '')}…`
}

/** First line as a short plain phrase, without markdown marks. */
export function plain(text: string | null | undefined, max = 80): string {
    const line = (text ?? '').split('\n').find((l) => l.trim()) ?? ''
    const t = line.replace(/!\[[^\]]*]\([^)]*\)/g, '').replace(/\[([^\]]+)]\([^)]*\)/g, '$1').replace(/^[#>\-*\s]+/, '').replace(/[*_`]+/g, '').trim()
    return cut(t, max)
}

/** A note under a title is only worth a line when it adds something the title does not say. */
export function addsTo(title: string, note: string | null | undefined): string {
    const n = plain(note, 120)
    if (!n) return ''
    const key = (s: string) => s.replace(/[\s，。、：:；;（）()「」…]/g, '')
    const a = key(title), b = key(n)
    return a.startsWith(b.slice(0, 14)) || a.includes(b) || b.startsWith(a) ? '' : n
}

/** No answer from the server, or a gateway in front of it answers. It may work again by itself, so the page tries again (lib/recover.ts). */
export function unreachable(error: unknown): boolean {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return true
    const m = (error as { message?: string } | null)?.message ?? ''
    return /^服务器没(响应|有回应)|^连不上服务器|^现在没有网络|Failed to fetch|Load failed|NetworkError|fetch failed|^The server d(?:oes|id) not answer|^Cannot reach the server|^No network|[（(]50[234][）)]|HTTP 50[234]/i.test(m)
}

/** A thing that is not there, when nobody said which. Never 「它不在了」: the user cannot know what 它 is (12-25: 「什么叫做不在了」). */
const MISSING = '服务器上没有这个内容，可能已经删掉了'

/**
 * Plain words for a failure. Error codes and HTTP numbers never show. Three different things: this device has no
 * network, the server cannot be reached (no answer, or a gateway in front of it answers), the server answered with an error.
 */
export function why(error: unknown): string {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return '现在没有网络'
    const e = error as { code?: string; message?: string } | null
    if (e?.code === 'forbidden') return '登录过期了，重新登录一次'
    const m = e?.message ?? '', said = (/[一-鿿]/.test(m) || isOurs(m)) && !/hub|HTTP|[（(]\d{3}[）)]|Error/.test(m) ? m.replace(/[。.]$/, '') : null
    // What the server says of it names the thing, who changed it and when. Only without such words the page says the general thing.
    if (e?.code === 'not_found') return said ?? MISSING
    if (unreachable(error)) return '连不上服务器'
    if (/[（(]501[）)]/.test(m)) return '服务器还没有这个功能'
    return said ?? '服务器出错了'
}

/** The server said no, and why. The same thing again gets the same answer, so there is no 重试. */
export const saysNo = (error: unknown) => ['paused', 'invalid_input', 'not_found', 'forbidden', 'conflict', 'invalid_transition'].includes((error as { code?: string } | null)?.code ?? '')

/** The button for another try, for a toast. None when the same thing again gets the same answer. */
export const orAgain = (error: unknown, label: string, run: () => void): { label: string; run: () => void }[] => (saysNo(error) ? [] : [{ label, run }])

/** A thin rule of Chinese typesetting: a space between Chinese and Latin words. 「交给Matemind了」 → 「交给 Matemind 了」. */
export const spaced = (text: string) => text.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9%])([\u4e00-\u9fff])/g, '$1 $2')

/** When something was handed in or asked, exact enough to tell two of one day apart: 14:10 today, else 12-26 16:20. */
export function stamp(at: number, now = Date.now()): string {
    const d = new Date(at), two = (n: number) => String(n).padStart(2, '0'), time = `${two(d.getHours())}:${two(d.getMinutes())}`
    return d.toDateString() === new Date(now).toDateString() ? time : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`
}
