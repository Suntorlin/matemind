/**
 * Where a message may be cut in two. Most messages that look like several things
 * are one thing: a pasted link with 「这个账号研究下」, a defect and the question why. One thing cut in two costs more than
 * two things left in one: the employee has all the words either way, and the user can still open another item.
 *
 * So a cut stands only when the words say it:
 *   - the user deals it out by name (「短视频周五发，订单让客服去回」)
 *   - the user changes the subject (「另外」, 「对了」, 「单独一件」)
 *   - the user counts on (「还有」, 「第二个」, 「然后」), both sides are surely somebody's, and nothing connects them
 *   - two whole sentences, each about a product of its own, and nothing connects them
 *   - a whole question that leans on nothing said before or after it
 */
import { NEW_SUBJECT, SEPARATE, goesOnWith } from './route'
import { contentLength, core, grams, stripFiller, TOPIC_SWITCH } from './text'

export interface Sentence {
    i: number
    text: string
    /** Without the names of employees. */
    about: string
    question: boolean
    /** The rules are sure of its kind. */
    sure: boolean
    employeeId: string | null
    named: boolean
    /** Surely the work of employeeId. */
    placed: boolean
    /** … and so by the rules, not only by the judge. */
    known: boolean
    /** Names a product of its own. Asked for only where it counts: it takes time. */
    own: () => boolean
    /** Employees the user does not want for it. */
    refused: ReadonlySet<string>
}

/** 「这个怎么弄」, 「他还差什么」, 「能行吗」: means nothing without the sentence beside it. */
const LEANS = /^(?:这|那|它|他|她|其|只|能行|行不行|可以吗|怎么|为什么|为啥|是不是|是有|有没有|还|也|都|又|给[他她它])/
const COUNTS_ON = /^[\s嗯呃啊，,]*(?:那个)?(?:然后|再就是|再有|接着|\d+\s*[.、)）])/
/** 「后台很慢，让 A 看看」: says who is to do it, not another thing to do. */
const NO_OBJECT = /^(?:让|叫|找|请|交给|派给|给|帮我|帮忙|去|来|赶紧|先|再|也|就)*(?:看|查|处理|修|跟进|弄|搞|改|做|研究|安排|解决|负责|想|优化|写|出|试|管|接)?(?:一?下|看|一看|理|掉|好|办法|了|吧|呢|啊)*$/
const STOP = /[。！？!?；;\n]\s*$/
const ERRAND = /^(?:你|您)?(?:帮(?:我|忙)|麻烦)/
/** Put as a question. 「同步一下测试进度」 asks about progress, and is an order. */
const ASKS = /[？?]|[吗呢]\s*$|没有?[。\s]*$|什么|怎么样|多少|几[个点条天次件位]|谁|哪|多久/
/** Only the near past counts, and 20,000 characters stay fast. */
const NEAR = 12
const connected = (a: string, b: string): boolean => { const x = grams(a); return [...grams(b)].some((g) => x.has(g)) }

/** 「（部署测试）」: all of it in brackets. It is said about the sentence beside it. */
export const isRemark = (text: string): boolean => /^\s*[（(【[][^）)】\]]*[）)】\]]\s*$/.test(text)
const saysAnother = (text: string): boolean => SEPARATE.test(text) || NEW_SUBJECT.test(stripFiller(text))

/** Is b another thing than the sentences before it (at)? */
export function isApart(at: readonly Sentence[], b: Sentence): boolean {
    const lead = stripFiller(b.text), said = at.slice(-NEAR).map((x) => x.about).join('')
    if (saysAnother(b.text)) return true
    if (isRemark(b.text) || at.every((x) => isRemark(x.text))) return false
    const countsOn = TOPIC_SWITCH.test(lead) || COUNTS_ON.test(b.text)
    if (at.every((x) => x.question) && b.question) return false
    const question = b.question ? b : at.every((x) => x.question) ? at.at(-1)! : null
    if (question) {
        if (!question.sure || !ASKS.test(question.text) || contentLength(question.text) < 6 || LEANS.test(core(question.text)) || (question === at.at(-1) && LEANS.test(core(b.text)))) return false
        // The work beside it must be work by itself, not background that nobody could place.
        return (b.question ? at.some((x) => !x.question && (x.sure || x.placed)) : b.sure || b.placed) && !connected(said, b.about)
    }
    const before = at.filter((x) => !x.question).reverse(), who = before.find((x) => x.named) ?? before.find((x) => x.placed)
    if (b.named) {
        const other = before.find((x) => x.named || x.known)
        return other ? other.employeeId !== b.employeeId && !NO_OBJECT.test(core(b.about).replace(/[\s\p{P}]+/gu, '')) : before.some((x) => x.refused.has(b.employeeId!))
    }
    // 「帮我订个酒店，然后…」: a whole order that fits nobody is not for whoever gets the next one.
    const errand = !who && countsOn && at.at(-1)!.sure && ERRAND.test(core(at.at(-1)!.text))
    if (!(who || errand) || !b.placed || who?.employeeId === b.employeeId || connected(said, b.about) || goesOnWith(b.text, said)) return false
    return countsOn || (STOP.test(at.at(-1)!.text) && b.sure && b.own() && before.slice(0, NEAR).some((x) => x.own()))
}

/** The sentences of work and the questions, in order, as the things they are. picked: all of it is for one employee, so only the user cuts it. */
export function blocksOf(sentences: readonly Sentence[], picked = false): Sentence[][] {
    const out: Sentence[][] = []
    for (const s of sentences) { const at = out.at(-1); if (at && !(picked ? saysAnother(s.text) : isApart(at, s))) at.push(s); else out.push([s]) }
    return out
}
