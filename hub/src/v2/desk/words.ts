/** What a message of the user says for a question: words of their own, a clear answer, a change of mind. Only patterns, no judge. In doubt: no answer. */

/** What 抖音 and 小红书 put on the clipboard around a link. */
const SHARED = /长?按?复制(?:打开|此条|此链接|这段|后即可)|【小红书】/
const BOILERPLATE = /https?:\/\/\S+|长?按?复制(?:此条消息|此链接|这段话|后即可查看)?|打开(?:抖音|Dou音)(?:搜索)?|直接观看视频|然后去【小红书】就能找到笔记|【小红书】笔记已就绪|看看【[^】]*】/gi

/** Passed on by somebody in the name of the user: 「（Matemind 代转）…」. Not their words. */
export const passedOn = (text: string): boolean => /^\s*[（(][^（()）]{0,20}(?:代转|转告|转述)/.test(text)
/** The words an item began with, without the list of steps Matemind wrote under them (plan/run.ts). */
export const withoutSteps = (text: string): string => text.replace(/\n\n要做的：\n[\s\S]*$/, '')
/** Without the list of files under it. */
export const withoutFiles = (text: string): string => text.replace(/(?:^|\n)\s*Attachments:\n(?:- .*(?:\n|$))+/g, '\n').trim()

/** False when they only pasted a link, a picture or a file. */
export function hasWords(text: string): boolean {
    const own = withoutFiles(text).replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').split('\n').map((line) => {
        if (!SHARED.test(line)) return line.replace(/https?:\/\/[^\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]+/g, ' ')
        // The title in it is not theirs. What stands behind it all may be: 「…直接观看视频！ 照这张的颜色做」.
        const last = [...line.matchAll(BOILERPLATE)].at(-1)!
        return line.slice(last.index + last[0].length).replace(/\S*[@:/]\S*/g, ' ')
    })
    return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(own.join('\n'))
}

/** The whole sentence that the quote stands in, and what comes after it. The last place where it stands. */
export function sentenceOf(text: string, quote: string): { sentence: string; rest: string } {
    const at = text.lastIndexOf(quote), end = at + quote.length, stop = /[\n。！!？?；;]/
    let from = at, to = end
    while (from > 0 && !stop.test(text[from - 1]!)) from--
    if (!stop.test(text[end - 1]!)) while (to < text.length && !stop.test(text[to++]!));
    return { sentence: text.slice(from, to).trim(), rest: text.slice(to) }
}

/**
 * What the user picked on the page of a report and sent as one message (reportTheme.ts): 「1. <question>：<option>」, 「…：未选」, 「…：<option>（<remark>）」.
 * The option they picked for this question, when nothing is added to it. A question that ends in 「吗？」 is not the user asking.
 */
export function pickedOnPage(text: string, question: string, labels: string[]): { line: string; option: number } | null {
    const flat = (t: string) => t.normalize('NFKC').replace(/\s+/g, ' ').trim(), asked = `${flat(question)}:`
    const from = text.split('\n').findIndex((l) => /^二、待决问题\s*$/.test(l.trim()))
    const lines = from < 0 ? [] : text.split('\n').slice(from + 1).map((l) => l.replace(/^\s*\d+\.\s*/, '').trim()).filter((l) => flat(l).startsWith(asked))
    const option = lines.length === 1 ? labels.findIndex((l) => flat(l) === flat(lines[0]!).slice(asked.length).trim()) : -1
    return option < 0 ? null : { line: lines[0]!, option }
}

/** They ask, guess, or set a condition. */
export const unsure = (sentence: string): boolean => /[？?]|吗|呢|是不是|能不能|要不要|可不可以|如果|要是|假如|的话|除非|好像|可能|也许|应该|大概|考虑|再说|再看|再定|看情况|等.{0,12}(?:再|后)|(?:通过|确认|没问题|测完|看过|好)(?:了|之后|以后|后)?(?:再|才)|\b(?:if|maybe|perhaps|unless)\b/i.test(sentence)

/** Words that may take back or turn what they said before. Wide: a miss costs a wrong answer picked beforehand, a false hit one look at the options. */
export const changesMind = (text: string): boolean => /(?<![特区级性类分个])别(?![的人处名])|不要|不用|不对|不行|不上|不发|不推|不做|不改|先不|等等|等一下|等下|等我|慢着|且慢|算了|改成|改为|还是|换|停|撤|取消|暂|回退|退回|\b(?:wait|stop|don't|do not|instead|cancel|hold)\b/i.test(text)

/** Pairs of characters that stand in any question. */
const FILLER = new Set('要不 不要 现在 怎么 没有 是否 可以 这个 那个 一个 什么 哪个 还是 直接 处理 之后 以后 用户 问的 的是 他们 我们 如果 因为 已经 需要 时候 的问 问题'.split(' '))
function terms(text: string): Set<string> {
    const t = text.toLowerCase(), out = new Set<string>(t.match(/[a-z][a-z0-9.-]{2,}/g) ?? [])
    for (const run of t.match(/[㐀-鿿]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
    return out
}
/** How many words that say something two texts share: Latin words, and pairs of Chinese characters. */
export function sharedTerms(a: string, b: string): number {
    const other = terms(b)
    return [...terms(a)].filter((t) => !FILLER.has(t) && other.has(t)).length
}

/** 「默认部署，不用再问」 lets something go ahead; it is not 「不要再提」. */
export const GO_AHEAD = /直接|默认|自主|自行|自动|照做|就(?:做|上|改|推|发)/

const WORDS = new Intl.Segmenter('zh', { granularity: 'word' })
/**
 * The words of a query that say something: two characters and more, cut where a reader would. Pairs of characters alone would also give
 * 「线要」 of 「上线要问」. The cutter does not know every word (重启, 构建): of single characters in a row the pairs are given apart, as a guess.
 */
export function tellingWords(text: string): { sure: string[]; guessed: string[] } {
    const sure = new Set<string>(), guessed = new Set<string>()
    let run = ''
    const flush = () => { for (let i = 0; i < run.length - 1; i++) guessed.add(run.slice(i, i + 2)); run = '' }
    for (const { segment: w, isWordLike } of WORDS.segment(text.normalize('NFKC').toLowerCase())) {
        if (/^[㐀-鿿]$/.test(w)) { run += w; continue }
        flush()
        if (isWordLike && w.length >= 2) sure.add(w)
    }
    flush()
    const telling = (words: Set<string>) => [...words].filter((w) => !FILLER.has(w))
    return { sure: telling(sure), guessed: telling(guessed).filter((w) => !sure.has(w)) }
}
