/**
 * Does a newer report of the same employee ask this again?
 *   same    every option is there once more and the question reads alike: the old question goes, the new one stays.
 *   maybe   something of it is alike. It is only said (「可能过时」): a wrong guess must not take a question away.
 * Measured on 39 open questions: one pair was the same (系列方向怎么定 / 系列方向定哪个), six were maybe.
 */
import type { DecideQuestion } from './decide'

const bare = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
function pairs(text: string): Set<string> {
    const t = bare(text), out = new Set<string>()
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
    return out
}
/** How much two texts share, 0 to 1 (pairs of characters). */
export function alike(a: string, b: string): number {
    if (bare(a) === bare(b)) return 1
    const x = pairs(a), y = pairs(b)
    if (!x.size || !y.size) return 0
    let shared = 0
    for (const p of x) if (y.has(p)) shared++
    return (2 * shared) / (x.size + y.size)
}
/** 先投 100 and 先投 200 read alike and are not the same thing. */
const numbers = (text: string) => (text.normalize('NFKC').match(/\d+(?:\.\d+)?/g) ?? []).sort().join()

/** Shorter ones (「怎么定？」) fit any subject: there the options must be alike too. */
const TELLING = 6
/**
 * Did the user answer this very question in another report of the same item? Only said beside the question (「你 18:56 在《…》里选了…」),
 * so the options may differ: 奶油米 there, 奶油 here. The words of the question must be nearly the same, and so must its numbers.
 */
export function sameAsked(a: { question: string; options: string[] }, b: { question: string; options: () => string[] }): boolean {
    if (numbers(a.question) !== numbers(b.question) || alike(a.question, b.question) < 0.85) return false
    if (Math.min(bare(a.question).length, bare(b.question).length) >= TELLING) return true
    const other = b.options()
    return a.options.length > 0 && a.options.reduce((n, x) => n + Math.max(0, ...other.map((y) => alike(x, y))), 0) / a.options.length >= 0.5
}

/** The question without the remarks in brackets behind it: 「要不要也修？（上次说过一半）」 asks 「要不要也修？」. */
const stem = (question: string) => bare(question.trim().replace(/(?:\s*[(（][^()（）]*[)）])+$/, ''))
/**
 * The same report asks it in other words after the user settled it. Only a remark or a sign may differ. With an answer the chosen option must still be there: 「封面用几号？」
 * with new pictures is a new round. Closed means that the user does not want to be asked, whatever the options are.
 */
export function rewordedOnly(now: { question: string; options: string[] }, before: { question: string; choice: string | null; closed: boolean }): boolean {
    const a = stem(now.question)
    if (a.length < 4 || a !== stem(before.question) || (numbers(now.question.replace(/[(（][^()（）]*[)）]/g, '')) !== numbers(before.question.replace(/[(（][^()（）]*[)）]/g, '')))) return false
    return before.closed || (before.choice !== null && now.options.some((o) => bare(o) === bare(before.choice!)))
}

/** 「第二版」, 「第 3 步」: another one of a row is another question. */
const nths = (text: string) => (text.normalize('NFKC').match(/第\s*[\d一二三四五六七八九十]+/g) ?? []).map((t) => t.replace(/\s/g, '')).sort().join()
/** 「#1234」: long enough to be the name of one thing. */
const names = (text: string): string[] => text.normalize('NFKC').match(/\d{3,}/g) ?? []
/**
 * The judge took a new question for one that the user closed (repeats.ts). Do the words say so too? The judge alone is too free:
 * it takes the words of a menu for those of a page, or a new plan for an old one. So the question must read
 * alike, or be about the same number, and one way to answer it must be there again. A question too many costs the user a look; one that is gone is never seen.
 */
export function sameDecision(now: { question: string; options: string[] }, closed: { question: string; options: string[] }): boolean {
    const a = names(now.question), b = names(closed.question), shared = a.some((n) => b.includes(n))
    if (nths(now.question) !== nths(closed.question) || (a.length && b.length && !shared)) return false
    const asks = alike(now.question, closed.question)
    if (asks < (shared ? 0.3 : 0.5)) return false
    // 「上线」 and 「先不上」 fit any question: they count only when the question is nearly word for word the same.
    return now.options.some((x) => closed.options.some((y) => alike(x, y) >= 0.5 && (asks >= 0.85 || Math.min(bare(x).length, bare(y).length) >= 4)))
}

type Asked = { question: string; q: DecideQuestion; lineId: string | null }

export function askedAgain(old: Asked, now: Asked): 'same' | 'maybe' | null {
    const asks = alike(old.question, now.question), a = old.q.options.map((o) => o.label), b = now.q.options.map((o) => o.label)
    const sameLine = !!old.lineId && old.lineId === now.lineId
    const best = a.map((x) => { const at = b.map((y) => alike(x, y)), max = Math.max(0, ...at); return { max, to: b[at.indexOf(max)] ?? '', from: x } })
    const mean = best.length ? best.reduce((n, x) => n + x.max, 0) / best.length : 0
    // 「上线」 and 「先不上」 fit any question, so they prove nothing.
    const telling = a.length > 0 && a.reduce((n, x) => n + bare(x).length, 0) / a.length >= 6
    const oneToOne = a.length > 0 && a.length === b.length && new Set(best.map((x) => x.to)).size === a.length && best.every((x) => x.max >= 0.8 && numbers(x.from) === numbers(x.to))
    if (oneToOne && numbers(old.question) === numbers(now.question) && (telling ? asks >= 0.5 : asks >= 0.95 && sameLine && bare(old.question).length >= 8)) return 'same'
    return (telling && mean >= 0.6) || (sameLine && asks >= 0.7) || (asks >= 0.5 && mean >= 0.5) ? 'maybe' : null
}
