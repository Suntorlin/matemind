/**
 * Two sentences stand on the card of a question, the rest under 「详细」. Behind many lines of numbers and arrangements among employees the
 * user cannot tell what to decide.
 *
 * Which two: those the user can read, in their order. A sentence with a number (「#12」), a branch, a file or a word only employees use is left to 「详细」;
 * where the number only stands beside the words for it, the number goes and the sentence stays. Nothing is written anew: 「详细」 has every word as it was.
 *
 * Never under 「详细」: what a yes also allows (「选前两项，也同意…」, 「同意后我会推送」), what cannot be taken back, and the only place that says what it
 * costs. Nobody may agree to something they did not see. These take the two places first, and stand there also when there are three of them.
 */

/** Numbers and names of things only employees look up, and words for how they work. 「上线」 and 「推送」 are the user's own. */
const HOUSE = /#\d+|\b[A-Z]{2,}-\d+|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b|\b(?:feat|fix|ship|chore|release)[/-][\w.-]+|(?:~|(?<![\w:/]))\/[\w.-]+\/[\w./-]*|line\/|主会话|分身|会话|分支|快照|\b(?:preview|PR|main|hub|runner|CI|commit|worktree)\b/i
const BINDS = /同意(?:后|就|的话|包括|之前)|(?:也|即|就|代表|等于)同意|上线包括|不再(?:另外)?问你|收不回|找不回|撤不回|回不来|不可(?:恢复|撤[销回]|逆)|(?:不能|无法)(?:恢复|撤[销回]|退回)/
const AMOUNT = /[$¥€]\s?\d|\d[\d,.]*\s*(?:万|元|美元|美金|积分)/

/** What a yes also allows, and what cannot be taken back. */
export const binds = (sentence: string): boolean => BINDS.test(sentence)
/** What a choice brings with it beside its own words: the price of an option, why it is recommended, and what a yes allows as well. A lock reads these too. */
export const termsOf = (card: { why?: string | null; notes: (string | null | undefined)[]; about?: string }): string[] => [card.why, ...card.notes, ...sentencesOf(card.about ?? '').filter(binds)].filter((x): x is string => !!x)
export const isHouse = (sentence: string): boolean => HOUSE.test(sentence)

/** 「菜单语言（#12）」, 「你说过 #12「…」」: the number stands beside the words for the same thing. In 「#34 早已上线」 it is the thing itself, so it stays, and the sentence is not plain. */
const withoutNumbers = (s: string) => s.replace(/^(?:主会话|派活的人)[^，,：:。]{0,4}[，,：:]\s*/, '').replace(/\s*[(（]\s*#\d+(?:\s*[、,，和+]\s*#\d+)*\s*[)）]/g, '').replace(/\s*#\d+\s*(?=「)/g, '')
/** One point of a list says little without the others. */
const LISTED = /^(?:[-*]|\d{1,2}[.、)）])\s*/

const depth = (s: string) => (s.match(/[「（(“]/g)?.length ?? 0) - (s.match(/[」）)”]/g)?.length ?? 0)
/** 。 inside 「…」 ends no sentence. */
export const sentencesOf = (text: string): string[] => text.split(/\n+/).flatMap((line) => line.split(/(?<=[。！？!?])\s*/).reduce<string[]>((out, s) => { if (out.length && depth(out.at(-1)!) > 0) out[out.length - 1] += s; else out.push(s); return out }, [])).map((s) => s.trim()).filter(Boolean)
/** One after the other; a sentence without its mark gets room. */
export const joined = (list: string[]): string => list.reduce((all, x) => (!all || /[。！？…」]$/.test(all) ? all + x : `${all} ${x}`), '')

/** groups: the sentences by where they come from; each gives its first plain one before any gives a second. about: the question and its options. more: something was left out or changed. */
export function shortly(groups: string[][], about: string, most = 2): { short: string; more: boolean } {
    const all = groups.flat().map((s, i) => ({ s, i, plain: withoutNumbers(s) })), price = AMOUNT.test(about) ? undefined : all.find((x) => AMOUNT.test(x.s))
    const take = new Set(all.filter((x) => binds(x.s) || x === price))
    let from = 0
    const free = groups.map((g) => { const mine = all.slice(from, from += g.length); return mine.filter((x) => !isHouse(x.plain) && !LISTED.test(x.s) && !/[:：]$/.test(x.plain)) })
    for (let n = 0; take.size < most && free.some((g) => g.length > n); n++) for (const g of free) if (take.size < most && g[n]) take.add(g[n]!)
    const shown = [...take].sort((a, b) => a.i - b.i).map((x) => x.plain)
    return { short: joined(shown), more: shown.length < all.length || shown.some((s, i) => s !== all[i]!.s) }
}
