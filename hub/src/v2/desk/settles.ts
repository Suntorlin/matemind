/**
 * Do these words of the user settle this card without a press? The employee who got the words says which
 * option they mean; this looks at the words on its own, and only when both name the same option the card is answered. Patterns, no judge.
 * In doubt the card stays and shows the words: a card too many costs a look, a wrong answer is one the user never gave.
 *
 * A card about a step (locks.ts) needs words that name that step: 「上线吧」, not 「可以的」. What costs money, deletes, goes out to others, is
 * pushed, touches data or cannot be taken back needs the thing as well: 「推送吧」 to 「README 推到公开仓库吗？」 names the step only, so that card stays.
 */
import type { Ask } from '@matemind/protocol/v2'
import { alwaysAsk, lockOf } from './locks'
import { changesMind, hasWords, passedOn, sharedTerms, unsure, withoutFiles } from './words'

export type Settles = { ok: true } | { ok: false; why: 'unsure' | 'changed' | 'other' | 'which' | `lock:${string}` }
type Card = Pick<Ask, 'question' | 'options' | 'lock' | 'why'>

const flat = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
/** An option without its remark: 「上线（推荐：都测过了）」, 「米白：最耐看」. */
const bare = (label: string) => label.replace(/\s*[(（][\s\S]*$/, '').replace(/[：:][\s\S]*$/, '').trim() || label
/** What people say around the thing itself. */
const AROUND = /^(?:嗯+|好的?|行|对|那|就|你|我|我们|先|可以|要|都|把|帮我|麻烦)+|(?:吧|呗|啊|呀|哈|啦|了|哦|噢|就行|就好|就可以|就可以了|好了|可以)+$/g
const thing = (text: string) => { let t = flat(text); for (let was = ''; was !== t; ) { was = t; t = t.replace(AROUND, '') } return t }
const YES = /^(?:嗯+|好|好的|好呀|行|行的|可以|可以的|对|对的|同意|没问题|ok|okay|yes|就这样|就这么办|按你说的|按你说的做|照你说的做|按推荐的?)(?:吧|呀|啊|了|哈)?$/
/** 不错 and 差不多 are no 「不」. */
const NO = /不(?!错|过|用问|管|同)|别(?!的|人)|没必要|暂缓|暂停|先放|放着|取消|算了|\b(?:no|not|don't|skip)\b/i
export const isNo = (text: string) => NO.test(text.replace(/差不多|要不要|是不是|能不能|可不可以|没问题/g, ''))
const ORDINAL = /^(?:选|用|要|按|定)?(?:第|选项|方案)?([一二三四五六1-6a-f])(?:个|张|版|号|项|种|条|款)?$/
const NTH = '一二三四五六'

/** The one option these words name, or null. */
export function named(sentence: string, card: Pick<Card, 'question' | 'options'>): number | null {
    const labels = card.options.map((o) => bare(o.label)), keys = labels.map(flat), said = flat(sentence)
    const only = (hits: number[]) => (hits.length === 1 ? hits[0]! : null)
    // The label as it stands. 「不修」 holds 「修」 too: the longest one is meant, and only when nothing else is named beside it.
    const whole = keys.flatMap((k, i) => (k && said.includes(k) ? [i] : [])).sort((a, b) => keys[b]!.length - keys[a]!.length)
    if (whole.length) return whole.every((i) => keys[whole[0]!]!.includes(keys[i]!)) && keys.filter((k) => k === keys[whole[0]!]).length === 1 ? whole[0]! : null
    const clauses = sentence.split(/[，,、]/).map(thing).filter(Boolean)
    if (clauses.length === 1) {
        const nth = ORDINAL.exec(clauses[0]!)?.[1]
        // With numbers in the options, 「2 号」 is one of them and not the second.
        if (nth && !labels.some((l) => /\d|[一二三四五六](?:个|张|版|号|项|种|条|款)/.test(l))) { const i = NTH.includes(nth) ? NTH.indexOf(nth) : /\d/.test(nth) ? Number(nth) - 1 : nth.charCodeAt(0) - 97; return i < labels.length ? i : null }
        if (YES.test(flat(sentence)) && /吗|要不要|是否|可不可以|行不行/.test(card.question)) return only(labels.flatMap((l, i) => (isNo(l) ? [] : [i])))
    }
    // A clause that stands in one option and in no other: 「直接上线」.
    const parts = clauses.flatMap((c) => { const hits = c.length >= 2 ? keys.flatMap((k, i) => (k.includes(c) ? [i] : [])) : []; return hits.length === 1 ? hits : [] })
    if (parts.length) return new Set(parts).size === 1 ? parts[0]! : null
    // Or most of the words of one option, and more than of any other.
    const shared = labels.map((l) => sharedTerms(sentence, l)), best = Math.max(...shared), i = shared.indexOf(best)
    return best >= 2 && best * 2 >= sharedTerms(labels[i]!, labels[i]!) && shared.filter((n) => n * 2 > best).length === 1 ? i : null
}

/** The steps that need the user's own word, by kind. */
const STEPS: readonly RegExp[] = [
    /上线|部署|发版|\b(?:deploy|release|ship)\b/gi,
    /发布|上架|投稿|\b(?:publish|launch)\b/gi,
    /推送|推上去|推到|推(?=吧|了|$)|\bpush\b/gi,
    /合并|合入|合进|合(?=吧|了|$)|\bmerge\b/gi,
    /公开|开源|\bpublic\b/gi,
    /删除?|清空|清掉|清理|下线|下架|归档|撤下|注销|停用|关停|停掉|关掉|回滚|重置|覆盖/g,
    /付款?|买|充值?|花|投放?|续费|订阅|租|采购|下单|积分|预算|封顶|美元|\d\s*万|(?<=\d)\s*元/g,
    /发给|发送|发出|发到|发帖|发邮件|群发|回信|回复|寄|通知|提单|提交|邀请|发(?![布现生版展起明])/g,
    /授权|权限|登录|开通|拉进|放开|绑定|密钥/g,
]
export const stepsIn = (text: string) => STEPS.flatMap((re, i) => (text.search(re) >= 0 ? [i] : []))
export const withoutSteps = (text: string) => STEPS.reduce((t, re) => t.replace(re, ' '), text)
const amounts = (text: string): string[] => (text.normalize('NFKC').match(/\d+(?:\.\d+)?/g) ?? [])

/** Putting our own work live can be followed by the next release. All the other steps cannot, or cost something, or somebody else sees them. */
const LIVE = 0
const ownWord = (card: Card, labels: string[], lock: string | null) =>
    (lock !== null && (lock !== 'publish' || stepsIn([card.question, ...labels].join('\n')).some((s) => s !== LIVE))) || alwaysAsk([card.question, card.why].join('\n'), labels)
/** Whatever is picked. */
export const needsOwnWord = (card: Card): boolean => ownWord(card, card.options.map((o) => o.label), card.lock)

/** To leave it is always the user's to say plainly: nothing is spent or sent by it. */
const leaves = (label: string) => isNo(label) && !stepsIn(label.replace(/(?:先|暂|都)?(?:不|别)[^，,。；;]*/g, '')).length

/**
 * sentence: the whole one the employee's quote stands in; rest: what comes after it in that message; later: what they wrote in the item since;
 * others: the other open questions of the item.
 */
export function settles(card: Card, option: number, said: { sentence: string; rest: string; later: string[] }, others: Card[]): Settles {
    const { sentence, rest, later } = said, label = bare(card.options[option]!.label)
    if (sentence.length > 200 || unsure(sentence)) return { ok: false, why: 'unsure' }
    const touches = (t: string) => named(t, card) !== null || sharedTerms(t, [card.question, ...card.options.map((o) => bare(o.label))].join('\n')) > 0
    if ([rest, ...later].some((t) => changesMind(t) || (unsure(t) && touches(t)))) return { ok: false, why: 'changed' }
    if (named(sentence, card) !== option || isNo(sentence) !== isNo(label)) return { ok: false, why: 'other' }
    const about = (c: Card) => sharedTerms(sentence, [c.question, ...c.options.map((o) => bare(o.label))].join('\n')), all = /都|全部/.test(sentence)
    if (others.length && !(all && others.every((c) => named(sentence, c) !== null)) && (YES.test(flat(sentence)) || others.some((c) => named(sentence, c) !== null || about(c) >= about(card)))) return { ok: false, why: 'which' }
    // The background and the picked option with its remark (「上线（会清掉旧数据）」). What another option would cost does not count.
    const picked = [card.options[option]!.label], lock = lockOf(card.question, picked), own = ownWord(card, picked, lock)
    if ((own || lock) && !leaves(label)) {
        const no: Settles = { ok: false, why: `lock:${lock ?? 'floor'}` }, steps = stepsIn(label).length ? stepsIn(label) : stepsIn(card.question), mine = stepsIn(sentence)
        if (!steps.length || steps.some((s) => !mine.includes(s)) || (lock && lockOf(sentence, []) !== lock)) return no
        if (own) {
            const around = withoutSteps(sentence), object = withoutSteps(label)
            if (later.length || amounts(label).some((n) => !amounts(sentence).includes(n)) || !(sharedTerms(around, `${withoutSteps(card.question.split('\n')[0]!)}\n${object}`) > 0 || (flat(object).length >= 2 && flat(around).includes(flat(object))))) return no
        }
    }
    return { ok: true }
}

/** 「已经删掉了」, 「上线完成」: a hand-in that says the step was taken. Not 「不上线了」 or 「不用发了」. */
export const saysTaken = (why: string): boolean => {
    const t = why.replace(/(?:不|没|未|取消)[^，,。；;]{0,8}/g, ' ')
    return /完成|搞定|已?经?(?:处理|做|办|弄|执行)(?:完|好|了)|已经?(?:处理|执行)/.test(t) || (stepsIn(t).length > 0 && /已|刚|了|过|好|成/.test(t))
}
/** 「如何了」, 「新版有了吗」: they ask how far it is, and may not have seen what was handed in. */
const asksHowFar = (t: string) => t.length <= 16 && (/[？?]$|[吗没呢]$|没有$/.test(t) || /^(?:怎么样|怎样|如何|咋样|进度|进展|最新)/.test(t))
/** 「话说…」, 「另外…」, 「改版那个呢」: on to something else. The first is what Matemind writes when the user moves words to another item (plan). */
const elsewhere = (t: string) => /^刚才那句不算这件的|^(?:话说|另外|对了|顺便|还有)|那个呢/.test(t)
/** Does this message answer what was handed in before it? In doubt not: the card then goes with the next hand-in. */
export const answersHandIn = (text: string): boolean => { const t = withoutFiles(text); return hasWords(text) && !passedOn(text) && !asksHowFar(t) && !elsewhere(t) }
