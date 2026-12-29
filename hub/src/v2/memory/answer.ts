/**
 * What an answer of the user stands for. Not any words on a card are a yes to what the card asks: some are written
 * against it. Only a picked option, or plain words of consent to a yes-or-no question,
 * can make a memory hold. A question, 「如何了」, another wish: the answer is on record, and nothing else happens. No model is asked here; a
 * doubt is no consent.
 */
import { bareLabel, headOf } from '../lines/conclusion'
import { similarity } from './adapters/similarity'

/**
 * picked: one of the options. agreed: a plain yes to a yes-or-no question. refused: a plain no in their own words.
 * open: anything else they wrote.
 */
export type Answer = { kind: 'picked' | 'agreed' | 'refused' | 'open'; question: string; /** The option, or their own words. */ said: string }

/** How desk.say starts and ends what the user wrote on a memory card. Under it stand the memories, in the words of agents. */
export const CARD_NOTE = '我在记忆卡上写了：', CARD_ASKED = '\n\n那张卡问的是：'
/** The user's own words of a message: without the card they were written on. */
export const withoutCard = (text: string): string => (text.startsWith(CARD_NOTE) ? text.split(CARD_ASKED)[0]!.slice(CARD_NOTE.length) : text)

const YES = /^(?:(?:好|行|可以|同意|没问题|对|是|就这样|就这么(?:办|做|定)|(?:都)?按(?:你(?:说|推荐|建议)的|推荐|建议)(?:办|做|来)?|ok|okay|yes|sure|agreed?)(?:的|呀|啊|吧|哈|啦|嘛)*)+$/
const NO = /^(?:不(?!过|错|仅|只|管|知道|确定|清楚|太)|别(?!的|人)|先不|都不|算了|no\b)/i
const bare = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
const sentences = (text: string) => text.split(/(?<=[。！？!?；;\n])/u).map((part) => part.trim()).filter(Boolean)
const ASKS = /(?:[？?]|[吗呢])\s*$|^(?:现在|这个|那个)?(?:如何|怎么样|怎样|好|完|搞定|做到哪|到哪)了?[啊呀吧]?[。.!！]*$/
/** Every sentence of it only asks something, or how far things are. */
export const onlyAsks = (text: string): boolean => sentences(text).length > 0 && sentences(text).every((part) => ASKS.test(part))
/** A question that yes answers. */
const YES_OR_NO = /[吗么][？?]?$|是否|要不要|可不可以|能不能|行不行|好不好|对不对/

/** note: what they wrote beside a picked option. Their words count then, not the option. */
export function readAnswer(input: { question: string; options: string[]; choice: string; note?: string | null }): Answer {
    const { question } = input, option = input.options.includes(input.choice) ? input.choice : null
    // An answer given in the dialogue (asks.ts answerSaid): Matemind found the option, the user wrote only the sentence.
    const words = (input.note ?? (option === null ? input.choice : '')).trim().replace(/^在对话里说的：「([\s\S]*)」$/, '$1')
    if (option !== null && (!words || YES.test(bare(words)))) return { kind: 'picked', question, said: option }
    const said = option === null ? words : `${bareLabel(option)}。${words}`
    if (/[？?]/.test(words) || onlyAsks(words)) return { kind: 'open', question, said }
    if (option === null && YES.test(bare(words)) && YES_OR_NO.test(headOf(question).trim())) return { kind: 'agreed', question, said }
    return { kind: option === null && NO.test(words) ? 'refused' : 'open', question, said }
}

/** Is there anything in it to keep as a memory? Words that are neither an option nor a plain yes or no only when they name a rule themselves. */
export const worthKeeping = (answer: Answer): boolean => answer.kind !== 'open' || (holdsFromNowOn(answer.said) && !onlyAsks(answer.said))

/** An option that takes back, limits or puts off what was asked. */
const HOLDS_BACK = /^(?:不|别|先|都[不先]|暂|等|再|只|照旧|维持|保持|改|要改|还要|还是|其他|有几条|换)|先[不只让试]|不(?:同意|可以|做|改|行|对)|试(?:一|用|跑|做)|批注|我来说/
const ACCEPTS = /^(?:可以|好|行|是|对|要|同意|没问题|(?:都|就)?按(?:推荐|建议|这))/

/** As alike as this, the question with its answer, or the answer alone, speaks of the same thing as a memory. */
const SAME_WORDS = 0.4
export const isAbout = (answer: Answer, memory: string): boolean => {
    const said = bareLabel(answer.said)
    return similarity(said, memory) >= SAME_WORDS || similarity(`${headOf(answer.question)}${said}`, memory) >= SAME_WORDS
}
/**
 * Can this answer be a yes to a memory? A second lock beside the judge, who reads the question too, and an agent wrote that: the answer
 * accepts what was asked, or says it itself, and in much the same words. When it is not enough, nothing of the user is lost: what they
 * picked becomes a memory of its own.
 */
export function canAdopt(answer: Answer, memory: string): boolean {
    if (answer.kind !== 'agreed' && answer.kind !== 'picked') return false
    const label = bareLabel(answer.said)
    if (answer.kind === 'picked' && HOLDS_BACK.test(label)) return false
    return answer.kind === 'agreed' || ACCEPTS.test(label) ? isAbout(answer, memory) : similarity(label, memory) >= SAME_WORDS
}

/** Freezing, banning and content safety: an answer never puts such a memory away by itself. */
export const HANDS_OFF = /内容(?:审核|安全)|冻结|封禁|封号|违规|未成年/i

/** The memory an answer becomes: with an option what was asked and picked, with their own words first what they wrote. */
export const answerText = ({ kind, question, said }: Answer): string =>
    kind === 'picked' ? `${question.trim()} —— 选了：${said.trim()}` : kind === 'agreed' ? `${question.trim()} —— 他回的是：${said.trim()}` : `${said.trim()}（用户回答「${headOf(question)}」时写的）`

/**
 * Words that say a thing holds from now on, at the start of a clause. Without a model nothing else makes a rule of what the
 * user says or picks. 「登录以后跳回首页」 and 「两周以后提醒我」 mean 「after」, 「永远在转圈」 is a defect: no rules.
 */
const FROM_NOW_ON = /(?:^|[，,。；;！!？?：:\n]\s*)(?:请|记住|麻烦)?\s*(?:以后(?!再说|再看|再做|再弄|有机会|[端台续面缀果期])|今后|从(?:现在|今天)(?:开始|起)|永远(?:不|别|要|都)|一律|凡是)|\bfrom now on\b|(?:^|[.!?;\n]\s*)(?:please )?(?:always|never)\b(?! mind| \w*[^s\W]s\b)/i
/** Of a decision or an answer on a report only the choice is the user's; an agent wrote the question. */
export const usersPart = (text: string): string => {
    const picked = /[\s\S]*—— (?:选了|他回的是)：/.exec(text)
    if (picked) return text.slice(picked[0].length)
    const answer = text.startsWith('《') && text.includes('》我定了：') ? text.lastIndexOf(' → ') : -1
    return (answer >= 0 ? text.slice(answer + 3) : text).replace(/（用户回答「[\s\S]*」时写的）$/, '')
}
export const holdsFromNowOn = (text: string): boolean => FROM_NOW_ON.test(usersPart(text))
/** Without a model that reads: the sentences of the user that say so themselves, and nothing around them. */
export const lastingSentences = (text: string): string => usersPart(text).split(/(?<=[。！？!?；;\n])/u).filter((part) => FROM_NOW_ON.test(part) && !/[？?]\s*$/.test(part)).join('').trim()
