/**
 * Small text helpers shared by split.ts and route.ts. No I/O.
 * Voice input is the main source: few stops, long comma chains, filler words, homophones.
 */

/** Filler words at the start of a clause. They carry no meaning and never start a new job by themselves. */
const LEAD_FILLER = /^(?:[\s，,。、.…！!？?；;：:]+|嗯+|呃+|额+|啊+|哦+|噢+|哎呀?|唉|诶|哈+|那个|这个(?=[，,\s])|就是说?|就(?=[，,])|然后(?:呢|就是说?|的话)?|所以(?:说)?(?=[，,\s])|反正|其实|OK(?=[，,。\s])|ok(?=[，,。\s])|对(?=[，,。])|好(?=[，,])|行(?=[，,]))/

/** Words that announce a new subject. */
export const TOPIC_SWITCH = /^(?:另外|对了|还有(?:就是|一?(?:个|件|点)(?:事|事情|问题)?)?|再就是|再有就是|除此之外|顺便|第[一二三四五六](?:[个点件条]|个事情?|件事)?(?=就?是|呢|[，,、：:\s]|把|帮|让)|其次|最后(?:一个|一点)?(?=就?是|[，,]|把|帮|让))/

const TRAIL = /[\s，,。、.…！!？?；;：:~～]+$/
const TRAIL_PARTICLE = /(?:好吧|好吗|行吗|可以吗|可以不|对吧|对不对|呗|哈|吧|呀|啊|哦|嘛|啦)$/

export function stripFiller(text: string): string {
    let out = text
    for (;;) {
        const next = out.replace(LEAD_FILLER, '')
        if (next === out) return out
        out = next
    }
}

/** The clause without fillers and without a subject marker. */
export function core(text: string): string {
    let out = stripFiller(text)
    for (;;) {
        const next = stripFiller(TOPIC_SWITCH.test(out) ? out.replace(TOPIC_SWITCH, '').replace(/^(?:呢?[？?，,\s]*)?(?:就是说?|是(?!不是|否))?[。\s]*/, '') : out)
        if (next === out) return out
        out = next
    }
}

/** Letters and digits only: how much a clause really says. */
export function contentLength(text: string): number {
    return core(text).replace(/[\s\p{P}\p{S}]+/gu, '').replace(/^(?:好吧|对吧|对不对|是吧|你知道|怎么说)$/, '').length
}

/** 「你是什么模型」: the 你 is what it is about, not a way to ask. */
const POLITE = /^(?!(?:你|您)(?:是|叫|有|会))(?:你|您)?(?:先)?(?:能不能|可不可以|可以|能|麻烦|请|要不(?!要))?(?:你|您)?(?:再)?(?:帮我们?|帮忙|麻烦你?|给我(?=把|做|写|查|整理)|请)?(?:再)?(?:把(?=这个事))?/

/** A point as the user reads it: their words, minus fillers, politeness and trailing particles. */
export function tidy(text: string): string {
    let out = core(text.replace(/\s*\n+\s*/g, '，'))
    const polite = core(out.replace(POLITE, ''))
    if (contentLength(polite) >= 3) out = polite
    for (;;) {
        const next = out.replace(TRAIL, '').replace(TRAIL_PARTICLE, '')
        if (next === out || next.length < 2) break
        out = next
    }
    return out.trim() || text.trim()
}

/** Cut a title at a clause end when it is long. */
export function shorten(text: string, max = 40): string {
    if (text.length <= max) return text
    const head = text.slice(0, max)
    const at = Math.max(head.lastIndexOf('，'), head.lastIndexOf(','), head.lastIndexOf('。'))
    return at >= 8 ? head.slice(0, at) : `${head.slice(0, max - 1)}…`
}

/* ------------------------------------------------------------------ grams */

/** Words every request has. They become gaps, so no bigram crosses them. */
const STOP = new RegExp([
    '能不能', '可不可以', '是不是', '有没有', '为什么', '怎么样', '看一下', '一下子?', '一点', '一个', '一些', '一版', '一份', '这个', '那个', '这些', '那些', '这边', '那边', '这里', '那里', '里面', '上面', '下面',
    '帮我们?', '麻烦', '给我', '发我', '告诉', '我们', '你们', '他们', '自己', '大家', '现在', '今天', '明天', '昨天', '刚才', '刚刚', '上次', '之前', '以后', '每次', '永远', '一律', '然后', '就是', '另外', '还有', '对了', '顺便',
    '应该', '可以', '需要', '觉得', '感觉', '有点', '看看', '什么', '怎么', '哪些', '不要', '继续', '接着', '没有', '不是', '还是', '或者', '以及', '所有', '全部', '重新', '问题', '事情', '东西', '地方',
    '用户', '整理', '处理', '检查', '更新', '优化', '修改', '调整', '负责', '工作', '员工', '任务', '完成', '进行', '相关', '各种', '专门',
    // Single characters only when they are never part of a content word (not 对, 会, 上: 对比, 会员, 上线).
    '[的了吧吗呢啊呀嘛哦把被让叫给跟和与您你我他她它们这那都也还再又很]',
].join('|'), 'g')

/** Content features of a text: Chinese bigrams and whole Latin words. */
export function grams(text: string): Set<string> {
    const out = new Set<string>()
    const clean = text.toLowerCase().replace(/https?:\/\/\S+/g, ' ')
    for (const word of clean.match(/[a-z][a-z0-9+_-]+/g) ?? []) out.add(word)
    for (const run of clean.replace(STOP, ' ').match(/[㐀-鿿]+/g) ?? []) {
        for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
    }
    return out
}

/** Dice over grams: symmetric likeness of two short texts, 0..1. */
export function likeness(a: Set<string>, b: Set<string>): number {
    if (a.size === 0 || b.size === 0) return 0
    let shared = 0
    for (const g of a) if (b.has(g)) shared += 1
    return (2 * shared) / (a.size + b.size)
}
