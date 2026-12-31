/**
 * The user writes in the box of a question 「都不是，我说……」. Do they decide, or do they ask? 「这是做什么用的」 is no decision, and must not
 * close the question. One place for it: the hub, which takes the answer, and every page with such a box.
 *
 * Read part by part. A part asks when it has a word of asking and is no wish (「能不能再大一点」) and no order to go and look (「看看能不能…」).
 * Their words ask when one part asks and no part decides: 「用 B，多少钱？」 decides, and the question goes along with it.
 * In doubt they ask: then the question stays, which costs one more press. A question taken for a decision is an answer nobody gave.
 */

/** 「没什么」, 「怎么都行」, 「不管谁」: words of asking that ask nothing. */
const NOT_ASKED = /没(?:有)?(?:什么|啥)|(?:什么|啥|怎么|多少|谁|哪个|哪里)(?:\S{0,3})?(?:都|也)|(?:不管|无论|随便)(?:什么|啥|怎么|多少|谁|哪)\S{0,3}|什么的/g
/** What or why: always asks, also in 「看下这是什么」. */
const OPEN = /什么|啥|干嘛|干吗|为何|谁|哪(?!怕)|多少|几(?:个|点|号|天|条|版|次)(?:啊|呢|了)?$|怎么(?!样)|如何|咋/
/** Yes or no, and 「怎么样了」. In an order to look into it they are part of the order. */
const YES_NO = /有没有|是不是|会不会|能不能|能否|可不可以|要不要|是否|有无|怎么样|怎样|[吗么嘛]$|呢$|^(?:这|那|你|它|他)?.{0,4}是.+还是|还是.*[啊呀呢]$/
/** 「再大一点行不行」, 「灯光要不要换一个」, 「是不是可以更短」: a wish, said politely. */
const WISH = /(?:要不要|能不能|能否|可不可以|是否可以|是不是可以|是不是|有没有可能).{0,16}(?:再|更|换|一点|一些|应该|多一?些|少一?些)|是不是(?:应该|可以|要|得)|有没有可能.{0,16}也/
/** 「我不是说用 B 吗」 says it once more. */
const SAID_BEFORE = /不(?:是|就)(?:已经|早就|都)?(?:说|让|要|讲)|不是.{0,4}(?:说过|定过|讲过)/
/** An order to go and look: what it is about is not asked of us now. */
const LOOK = /^(?:那|然后|你|再|先|就|请|帮我|给我|麻烦)*(?:看看|看下|看一下|研究|调研|查|检查|核对|确认|问问|问下|试试|想想|给我|帮我|出一|列一)/
const ENDS_ASKING = /[吗么嘛]$/
/** Clear in any part: 「不管」, 「直接上」, 「就这样」. */
const FIRM = /不用|不要|不需要|不必|不管|别(?!的|人|家)|无所谓|都行|都可以|随便|^(?:那|就|你|我|先|可以)*直接|完全可以|尽量|就(?:这|那)(?:样|么)|就(?:行|好|可以)|同意|没问题/
/** Clear where nothing is asked beside it. */
const DECIDES = /^(?:那|就|我|我们|还是|然后|但是|嗯|好的?|行|对)*(?:用|选|定|要|只(?!是|有|能|不过)|先|都(?!是|完|没|有|好|已|在)|全部(?:都|要|做|上|改|修|一起|用|按|推|删|合|放|留|停|$)|上线|推送|推|合并|删|改|做|放|发|停|关(?!于|键)|保持|保留|继续|回到|去掉|加|换|按|照|让|交给|可以|行(?!为|业)|好(?=的|了|啊|呀|吧|$)|对(?=的|了|$)|不(?!错|是|会|知|懂|太|理解|明白|清楚|确定|觉得|记得|认识|喜欢|好))|^(?:我?(?:觉得|感觉))?(?:可以|好|行|嗯+|对|是|ok|okay|yes|no)(?:的|啊|呀|了|哈)?$/i
/** 「用 B 吧」 decides; 「应该是吧」, 「太大了吧」, 「我没说要吧」 guess. */
const LETS = /吧$/, GUESS = /应该|太|总不能|可能|估计|本来|不是|没|(?<!就.{0,8}|都.{0,8})了吧$/
/** English asks with its first word. */
const ENGLISH = /^(?:what|why|how|which|who|when|where|is|are|do|does|did|can|could|should|would|will)\b(?!.*[\u3400-\u9fff])/i
/** The list a report sends: every remark in it is for its own place, and they are sent on purpose. */
const NOTES = /^\s*\d+\s*条批注|^《[^\n]*》批注/

type Part = 'asks' | 'decides' | 'says'
function read(raw: string): Part {
    const mark = /[？?]$/.test(raw), t = raw.replace(/[？?！!~～\s]+$/, '').replace(NOT_ASKED, ' ').trim()
    if (!t) return mark ? 'asks' : 'says'
    if (SAID_BEFORE.test(t) && ENDS_ASKING.test(t)) return 'decides'
    if (WISH.test(t)) return 'decides'
    const open = OPEN.test(t), asks = open || YES_NO.test(t) || ENGLISH.test(t)
    if (asks && LOOK.test(t) && !open && !ENDS_ASKING.test(t)) return 'decides'
    if (asks && (ENDS_ASKING.test(t) || mark)) return 'asks'
    if (FIRM.test(t)) return 'decides'
    if (asks) return 'asks'
    if (mark) return 'asks'
    return DECIDES.test(t) || (LETS.test(t) && !GUESS.test(t)) ? 'decides' : 'says'
}

const flat = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
/** 「海边，多久能好？」: a part that is one of the options, by its first words. */
const isOption = (part: string, labels: readonly string[]) => { const t = flat(part); return t.length >= 2 && !/[?？]$/.test(part) && labels.some((l) => { const head = flat(l.split(/[（(，,：:；;]/)[0]!); return head.length >= 2 && (t === head || t === flat(l)) }) }

/** True when these words ask something and decide nothing. labels: the options of the question they were written for. */
export function asksBack(text: string, labels: readonly string[] = []): boolean {
    if (NOTES.test(text)) return false
    // Spoken words have a space where a comma would stand: 「可以吗 这个纸」.
    const parts = (text.normalize('NFKC').replace(/(?<=[\u3400-\u9fff])[^\S\n]+(?=[\u3400-\u9fff])/g, ',').match(/[^\n,。.!！;；?？]+[?？]?|[?？]/g) ?? []).map((p) => p.trim()).filter(Boolean)
        // 「…要等我看，还是直接印」: the other half of the question.
        .reduce<Part[]>((out, p) => [...out, out.at(-1) === 'asks' && /^还是/.test(p) ? 'asks' : isOption(p, labels) ? 'decides' : read(p)], [])
    return parts.includes('asks') && !parts.includes('decides')
}
