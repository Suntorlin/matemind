/**
 * Do these words of the user settle this card without a press? The employee who got the words says which
 * option they mean; this looks at the words on its own, and only when both name the same option the card is answered. Patterns, no judge.
 * In doubt the card stays and shows the words: a card too many costs a look, a wrong answer is one the user never gave.
 *
 * A card about a step (locks.ts) needs words that name that step: 「上线吧」, not 「可以的」. What costs money, deletes, goes out to others, is
 * pushed, touches data or cannot be taken back needs the thing as well: 「推送吧」 to 「README 推送到公开仓库吗？」 names the step only, so that card stays.
 *
 * Spoken words have no full stops. 「B2吧，但是边框太粗，…」 is one sentence, and a doubt about
 * something else in it must not hold up the answer. So a card without a step is also read by the part of the sentence that names the option (byPart), and an
 * option that begins with a mark (「A4 蓝底」, 「B，字在下面」) is named by that mark.
 *
 * 「按推荐做」 names the recommended option, on a card without a step only: said of several questions at once, it would go for a refund too, which
 * the user had not named. With other questions open it needs 「都」, or a word of the question before it (「封面按推荐」).
 */
import type { Ask } from '@matemind/protocol/v2'
import { alwaysAsk, lockOf } from './locks'
import { changesMind, hasWords, passedOn, sharedTerms, unsure, withoutFiles } from './words'

export type Settles = { ok: true } | { ok: false; why: 'unsure' | 'changed' | 'other' | 'which' | `lock:${string}` }
type Card = Pick<Ask, 'question' | 'options' | 'lock' | 'why'>
type Asked = Pick<Card, 'question' | 'options'>

const flat = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
/** An option without its remark: 「上线（推荐：都测过了）」, 「米白：最耐看」. */
const bare = (label: string) => label.replace(/\s*[(（][\s\S]*$/, '').replace(/[：:][\s\S]*$/, '').trim() || label
/** What people say around the thing itself. */
const AROUND = /^(?:嗯+|好的?|行|对|那|就|你|我|我们|先|可以|要|都|把|帮我|麻烦)+|(?:吧|呗|啊|呀|哈|啦|了|哦|噢|就行|就好|就可以|就可以了|好了|可以)+$/g
const thing = (text: string) => { let t = flat(text); for (let was = ''; was !== t; ) { was = t; t = t.replace(AROUND, '') } return t }
const YES = /^(?:嗯+|好|好的|好呀|行|行的|可以|可以的|对|对的|同意|没问题|ok|okay|yes|就这样|就这么办|按你说的|按你说的做|照你说的做)(?:吧|呀|啊|了|哈)?$/
/** An option that says yes itself: 「可以，就这样」, 「行，就放这里」. */
const SAYS_YES = /^(?:可以|行|对|好的?|同意|没问题)(?:$|[，,、：:。；;的\s])/
/** 不错 and 差不多 are no 「不」. */
const NO = /不(?!错|过|用问|管|同)|别(?!的|人)|没必要|暂缓|暂停|先放|放着|取消|算了|\b(?:no|not|don't|skip)\b/i
export const isNo = (text: string) => NO.test(text.replace(/差不多|要不要|是不是|能不能|可不可以|没问题/g, ''))
/** 「按推荐做」, 「都照你的建议来吧」, 「封面用推荐的」, and what stands before it. */
const ADVICE = /^(.*?)(?:(?:按|照|依)(?:照|着)?(?:你|您)?(?:们)?的?(?:推荐|建议)|(?:用|选|要)(?:你|您)?的?推荐(?=的))的?(?:选项|方案|那[个版张款种])?(?:来|做|办|走|定|弄|执行|处理)?(?:就行|就好|就可以|即可)?(?:吧|了|哈|呗|啊)?$/
const ADVICE_LEAD = /^(?:嗯+|好的?|行|可以的?|那|就|都|全部|全|先|直接|统一|我?觉得|你)+/
const NOT_ADVICE = /不|别|没|除|以外|只有|谁|哪|怎么|什么/
/** The recommended option, when these words take it for this question. */
function advised(sentence: string, card: Asked): number | null {
    const lead = ADVICE.exec(flat(sentence))?.[1], at = card.options.flatMap((o, i) => (o.recommended ? [i] : []))
    if (lead === undefined || at.length !== 1 || NOT_ADVICE.test(lead)) return null
    const of = lead.replace(ADVICE_LEAD, '')
    return !of || sharedTerms(of, card.question) > 0 ? at[0]! : null
}
const ORDINAL = /^(?:选|用|要|按|定)?(?:第|选项|方案)?([一二三四五六1-6a-f])(?:个|张|版|号|项|种|条|款)?$/
const NTH = '一二三四五六'

/** The mark an option begins with: 「A4 蓝底」, 「B，字在下面」. */
const codeAt = (label: string) => /^\s*([A-Z]\d{0,2})(?![A-Za-z0-9])/.exec(label.normalize('NFKC'))?.[1] ?? null
/** Not the b of 「web」 or of 「a-b」. A small letter alone is too often a word. */
const codesIn = (text: string) => [...text.normalize('NFKC').matchAll(/(?<![A-Za-z0-9_.#/-])(?:[A-Z]\d{0,2}|[a-z]\d{1,2})(?![A-Za-z0-9_./-])/g)].map((m) => m[0].toUpperCase())
/** The marks of a card, null for an option without one. A mark that another option speaks of (「只用 A1」) tells nothing. */
function codesOf(card: Pick<Card, 'options'>): (string | null)[] {
    const labels = card.options.map((o) => o.label), own = labels.map(codeAt)
    return own.filter(Boolean).length < 2 ? own.map(() => null) : own.map((c, i) => (c && labels.every((l, j) => j === i || !codesIn(l).includes(c)) ? c : null))
}
const parts = (sentence: string) => sentence.split(/[，,]/)
const TAKES = /[用选要定按取好行]|吧|可以|喜欢|不错|满意|\bok\b/i
/** 「A4 有点丑」, 「B 要改」, 「除了 B」: they speak of it and do not take it. */
const FAULTS = /[丑假难怪太没别像糊脏改换调修删重完]|差(?!不多)|不(?!错)|有点|已经|除了|以外|去掉|做/
/** The option these words take by its mark. none: no mark in them. unclear: more than one, one the card does not have, or not taken. */
function byCode(sentence: string, card: Pick<Card, 'options'>): number | 'none' | 'unclear' {
    const codes = codesOf(card), said = new Set(codesIn(sentence))
    if (![...said].some((c) => codes.includes(c))) return 'none'
    if (said.size !== 1) return 'unclear'
    const [code] = said, at = parts(sentence).filter((p) => codesIn(p).length)
    return at.every((p) => thing(p) === code!.toLowerCase() || (TAKES.test(p) && !FAULTS.test(p))) ? codes.indexOf(code!) : 'unclear'
}

/** The one option these words name, or null. */
export function named(sentence: string, card: Asked): number | null {
    const coded = byCode(sentence, card), advice = advised(sentence, card)
    if (typeof coded === 'number') return coded
    if (advice !== null) return advice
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
        if (YES.test(flat(sentence)) && /吗|要不要|是否|可不可以|行不行/.test(card.question)) { const yes = labels.flatMap((l, i) => (SAYS_YES.test(l) ? [i] : [])); return only(yes.length ? yes : labels.flatMap((l, i) => (isNo(l) ? [] : [i]))) }
        // The first words of one option are all they say: 「上线吧」 to 「上线，整站一起上」, beside 「先不上线，还要改」.
        const head = labels.flatMap((l, i) => (clauses[0]!.length >= 2 && thing(parts(l)[0]!) === clauses[0] ? [i] : []))
        if (head.length === 1) return head[0]!
    }
    // A clause that stands in one option and in no other: 「直接上线」.
    const inOne = clauses.flatMap((c) => { const hits = c.length >= 2 ? keys.flatMap((k, i) => (k.includes(c) ? [i] : [])) : []; return hits.length === 1 ? hits : [] })
    if (inOne.length) return new Set(inOne).size === 1 ? inOne[0]! : null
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

/** 「按推荐做，菜单改动可以上线」 to 「后端修复现在上线吗？」: the step is there, and beside it stands a thing this question does not speak of. */
const ofAnother = (sentence: string, step: number, card: Card) => {
    const at = parts(sentence).filter((p) => stepsIn(p).includes(step)), asked = [card.question, ...card.options.map((o) => o.label)].join('\n')
    return at.length > 0 && at.every((p) => { const of = thing(withoutSteps(p)).replace(/^(?:直接|现在|今晚|马上|尽快|一起|全部|都)+|(?:直接|现在|今晚|马上|尽快|一起|全部|都)+$/g, ''); return of.length >= 2 && sharedTerms(of, asked) === 0 })
}

/** Merging our own work is the only step, and the words have it: then the mark of the option is the thing (「用 B，…弄完以后合并」). Nothing that costs, deletes, goes out or touches data. */
const MERGE = 3
const onlyMerges = (card: Card, picked: string) => {
    const without = (t: string) => t.replace(STEPS[MERGE]!, ' '), rest = { ...card, question: without(card.question), why: card.why && without(card.why) }, label = [without(picked)]
    return stepsIn(picked).includes(MERGE) && !stepsIn(card.question).length && lockOf(rest.question, label) === null && !ownWord(rest, label, null)
}

const HANGS = /如果|要是|假如|的话|除非|再说|再看|再定|考虑|看情况|等.{0,12}(?:再|后)|先不|先别|先放|暂|算了|重[做来新出]|再(?:出|来|做|给)|不行|不满意|都不/
const ASKS = /[？?]|吗|呢|是不是|能不能|可不可以|要不要|行不行|怎么/
/**
 * The part of a spoken sentence that names the option, when the other parts take nothing back: no condition, no other option, no question behind
 * it, no doubt about this very thing. Null: read the sentence as a whole. Only for a card that needs no word of the user for a step.
 */
function byPart(card: Card, option: number, sentence: string, quote: string): string | null {
    const all = parts(sentence), at = all.reduce((last, p, i) => ((quote.includes(p.trim()) || p.includes(quote)) && namesPlainly(p, card, option) ? i : last), -1)
    if (all.length < 2 || at < 0 || unsure(all[at]!)) return null
    const about = [card.question, ...card.options.map((o) => bare(o.label))].join('\n')
    const against = all.some((p, i) => i !== at && (HANGS.test(p) || ![null, option].includes(named(p, card)) || byCode(p, card) === 'unclear' || (unsure(p) && sharedTerms(p, about) > 0) || (i > at && (changesMind(p) || ASKS.test(p)))))
    return against ? null : all[at]!.trim()
}
/** By its mark, by its whole label, or as the recommended one. 「可以」 and a word in common are too little for a part. */
function namesPlainly(part: string, card: Card, option: number): boolean {
    const label = flat(bare(card.options[option]!.label))
    return named(part, card) === option && (byCode(part, card) === option || advised(part, card) === option || (label.length >= 2 && flat(part).includes(label)))
}

/**
 * sentence: the whole one the employee's quote stands in; rest: what comes after it in that message; later: what they wrote in the item since;
 * quote: what the employee copied; others: the other open questions of the item.
 */
export function settles(card: Card, option: number, said: { sentence: string; rest: string; later: string[]; quote?: string }, others: Card[]): Settles {
    const whole = read(card, option, said, others)
    if (whole.ok || !said.quote || said.sentence.length > 200) return whole
    const picked = [card.options[option]!.label], lock = lockOf(card.question, picked)
    if ((lock || ownWord(card, picked, lock)) && !leaves(bare(picked[0]!))) return whole
    const part = byPart(card, option, said.sentence, said.quote)
    return part !== null && read(card, option, { ...said, sentence: part }, others).ok ? { ok: true } : whole
}

function read(card: Card, option: number, said: { sentence: string; rest: string; later: string[] }, others: Card[]): Settles {
    const { sentence, rest, later } = said, label = bare(card.options[option]!.label)
    if (sentence.length > 200 || unsure(sentence)) return { ok: false, why: 'unsure' }
    const touches = (t: string) => named(t, card) !== null || sharedTerms(t, [card.question, ...card.options.map((o) => bare(o.label))].join('\n')) > 0
    if ([rest, ...later].some((t) => changesMind(t) || (unsure(t) && touches(t)))) return { ok: false, why: 'changed' }
    const advice = advised(sentence, card) === option
    if (named(sentence, card) !== option || (!advice && isNo(sentence) !== isNo(label))) return { ok: false, why: 'other' }
    // A mark that no other question has says which one is meant.
    const coded = byCode(sentence, card) === option
    if (coded && HANGS.test(sentence)) return { ok: false, why: 'unsure' }
    const about = (c: Card) => sharedTerms(sentence, [c.question, ...c.options.map((o) => bare(o.label))].join('\n')), all = /都|全部/.test(sentence)
    if (others.length && !(all && others.every((c) => named(sentence, c) !== null)) && (YES.test(flat(sentence)) || others.some((c) => named(sentence, c) !== null || (!coded && about(c) >= about(card))))) return { ok: false, why: 'which' }
    // The background and the picked option with its remark (「上线（会清掉旧数据）」). What another option would cost does not count.
    const picked = [card.options[option]!.label], lock = lockOf(card.question, picked), own = ownWord(card, picked, lock)
    // They took what was recommended and did not say what: never enough for a step, also not to leave it.
    if (advice && (own || lock)) return { ok: false, why: `lock:${lock ?? 'floor'}` }
    if ((own || lock) && !leaves(label)) {
        const no: Settles = { ok: false, why: `lock:${lock ?? 'floor'}` }, steps = stepsIn(label).length ? stepsIn(label) : stepsIn(card.question), mine = stepsIn(sentence)
        if (!steps.length || steps.some((s) => !mine.includes(s)) || (lock && lockOf(sentence, []) !== lock)) return no
        if (!own && !coded && steps.every((s) => ofAnother(sentence, s, card))) return { ok: false, why: 'which' }
        if (own) {
            const around = withoutSteps(sentence), object = withoutSteps(label)
            if (coded && !later.length && onlyMerges(card, picked[0]!)) return { ok: true }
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
