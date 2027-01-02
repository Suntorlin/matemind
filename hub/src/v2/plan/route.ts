/**
 * Segments → parts: who does each piece of work, which open item it continues, and what belongs together.
 * Pure: everything it knows comes in as PlanContext. The judge is optional and never needed for an answer.
 *
 * Order for a piece of work: picked or named by the user → an item someone is doing now → the judge, which sees every
 * employee with the duty and the most alike earlier requests → without a judge: duties, domains, past work and past
 * hand-overs → the supervisor. The overseer (小哈) never gets work.
 */
import type { JudgeAnswer, JudgePort, JudgeQuestion, Plan, PlanPart, RunWith } from '@matemind/protocol/v2'
import { CLAUDE_MODELS, MODELS_OF, resolveModel } from '@matemind/protocol/v2'
import { cleanNoun, Duties, readDuty, saysWord, spaced, type Duty, type Evidence } from './duty'
import { History, type Given } from './history'
import { classifyAll, clauseTexts, isCourtesy, PROGRESS, splitSegments, type Classified, type SegmentKind } from './split'
import { contentLength, core, grams, likeness, shorten, stripFiller, tidy, TOPIC_SWITCH } from './text'

export interface PlanEmployee {
    id: string
    name: string
    /** The whole duty text (duty.ts dutyText), or one line of it. */
    role: string | null
    /** 「## 我管什么」 of the employee (areas.ts). Without it the duty text says who they are. */
    areas?: { /** For the judge. */ text: string; words: string[]; /** From things the user moved to them. */ moved: string[] }
    /** Domain names and their aliases, as people say them. */
    domains: string[]
    position: 'staff' | 'supervisor' | 'overseer'
    /** Titles of what this employee did lately, newest first. */
    recent: string[]
}
export interface PlanLine { id: string; title: string; about: string; employeeId: string; updatedAt: number }
/** One earlier hand-over: the words, who got it in the end, and whom the system had suggested. */
export interface PlanSample { words: string; employeeId: string; suggestedId: string | null }
/** over: items finished in the last 30 days (updatedAt = when). They are offered, no work goes to them by itself. */
export interface PlanContext { employees: PlanEmployee[]; lines: PlanLine[]; over?: PlanLine[]; samples: PlanSample[]; given?: Given[]; /** Who handed in the report whose link stands in the words. */ linked?: string | null }

export type Basis = 'picked' | 'named' | 'line' | 'learned' | 'duty' | 'recent' | 'judge' | 'inherit' | 'supervisor' | 'none'
export interface PlannedPart extends PlanPart { basis: Basis | null; words: string }
export interface PlanResult extends Plan { parts: PlannedPart[]; judged: boolean }

export const LIMITS = {
    /** An open item this close to the words is offered as 「带上」. */
    related: 0.3,
    /** More work parts than this in one message: merge once more. */
    parts: 6,
    /** Enough to give it to someone: a product, a whole duty noun or a kind of work. One shared common word is not. */
    minScore: 2.4,
    /** Below this nothing fits; between the two the supervisor gets it and the reason says 没把握. */
    weakScore: 1.1,
    /** The best must beat the second by this much, or nobody is sure. */
    lead: 1.25,
    lineSure: 0.5,
    lineMaybe: 0.25,
    /** Past hand-overs less alike than this say nothing. */
    sample: 0.3,
    judgeSure: 0.5,
    /** 「Nobody fits」 is said too easily: only from here on the supervisor gets it. */
    judgeNone: 0.6,
    /** Below this a guess is no better than the supervisor. */
    judgeWeak: 0.25,
    /** One sentence goes to another employee than the message as a whole only from here on. */
    judgeApart: 0.9,
    /** … or from here on when the rules say the same. */
    judgeAgreed: 0.7,
    /** … or from here on when the user changed the subject (「对了」, 「另外」): then the message as a whole is about nothing. */
    judgeSwitched: 0.45,
    /** Below this the reason says who else it may be. */
    judgeDoubt: 0.6,
    judgeGiven: 4,
    judgeLines: 5,
} as const
import { blocksOf, isRemark, type Sentence } from './keep'
import { planWhole } from './one'
import { commonRun, goalsOf } from './together'

/** 「出一份灯笼海报」 and 「出一份粽子海报」 say nearly the same and are two things: another name stands right before what they share. */
export function isSibling(a: string, b: string): boolean {
    let run = '', x = 0, y = 0
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) { let n = 0; while (a[i + n] && a[i + n] === b[j + n]) n++; if (n > run.length) { run = a.slice(i, i + n); x = i; y = j } }
    const before = (t: string, at: number) => /[㐀-鿿]{2}$/.exec(t.slice(0, at))?.[0]
    const p = before(a, x), q = before(b, y)
    // 「三种常见的树」 and 「两种常见的鸟」: what they share only leads up to the thing itself.
    const after = (t: string, at: number) => /^[㐀-鿿A-Za-z0-9]{1,8}/.exec(t.slice(at + run.length))?.[0]
    const s = after(a, x), t = after(b, y)
    if (run.length >= 3 && run.endsWith('的') && s && t && s !== t && !s.includes(t[0]!) && !t.includes(s[0]!)) return true
    return run.length >= 3 && !!p && !!q && ![...p].some((c) => q.includes(c)) && !COMMON_LEAD.test(p) && !COMMON_LEAD.test(q)
}
/**
 * 「用 Codex 做」「换成 Gemini」「用 GPT-6.2 Sol」. Codex and Gemini are also things that work is about (「用 Gemini 的接口做翻译」), so
 * the name must end there: at a mark, the end, or a word of doing.
 */
function otherModel(text: string): string | undefined {
    const m = /(?:用|换成?|拿|让|交给)\s*(?:最新的?\s*)?(codex|gemini|gpt)(?:[-\s]*(\d(?:\.\d+)?))?(?:[-\s]*(astra|sol|terra|luna|neon|carbon|hydrogen|helium))?(?=\s*(?:$|[，。,.;；!！?？、]|来|去|做|写|查|搜|跑|答|想|看|改|列|试|给我|帮))(?!\s*(?:做|写|出|生成)(?:过)?的)/i.exec(text)
    if (!m) return undefined
    const list = MODELS_OF[m[1]!.toLowerCase() === 'gemini' ? 'gemini' : 'codex'], ver = m[2], kind = m[3]?.toLowerCase()
    return (list.find((x) => (!ver || new RegExp(`-${ver.replace('.', '\\.')}(?:-|$)`).test(x.id)) && (!kind || x.id.endsWith(`-${kind}`))) ?? list[0]!).id
}

/** 「用 Opus，多想一会」: what this work is to run with. A version that is not there = the newest of that name. */
export function runWithOf(text: string): RunWith | undefined {
    const m = /(?:用|换成?|拿|让|交给)\s*(?:最新的?\s*)?(?:claude\s*)?(opus|sonnet|haiku|fable)(?:\s*(\d)[.-](\d))?(?!\s*(?:写|做|出|生成)(?:过)?的)/i.exec(text)
    const name = m?.[1]!?.toLowerCase(), id = m?.[2] ? `claude-${name}-${m[2]}-${m[3]}` : ''
    const model = name ? (CLAUDE_MODELS.some((x) => x.id === id) ? id : resolveModel(name)) : otherModel(text)
    const effort = /(?:不用|别|不要)(?:想太多|多想)|快速(?:回)?答/.test(text) ? 'low' as const : /思考(?:程度)?(?:拉满|开满|最高)|想到底/.test(text) ? 'max' as const : /多想(?:一会|一想|想|一下|几步)|(?:仔细|好好)(?:地)?想|想(?:深|透|清楚)(?:一?点)?|深度思考/.test(text) ? 'xhigh' as const : undefined
    return model || effort ? { ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : undefined
}

/** The user says that it is a new one. */
export const SEPARATE = /单独(?:的)?(?:开)?一件|另(?:外)?(?:开|起)一件|新开一件/
/** 「潮汐那句再改短一点」: it changes something that was made before. */
const CHANGES = /那(?:一)?[句段首篇份版张条页个件]|再(?:改|加|补|短|长|来|写|调|换|减|删)|改(?:短|长|小|大|成)/

/** These lead in to a thing and do not name it: 「改一下首页」, 「看看首页」. */
const COMMON_LEAD = /[一下看改做写出把给让的再个份版些张重新查弄帮要]/

/** 「接着、刚才那个、上次」: the user talks about something that is already there. */
const CONTINUES = /接着|继续|刚才|刚刚|上次|上回|之前(?:那|说|做|的)|昨天(?:那|做|说|的)|正在(?:做|弄|改)|还在(?:做|弄|改)|那(?:件|个活|份|版|篇|条|张|套)/
/** 「给我、帮我订…」: a fresh errand. With no evidence it does not follow the sentence before it. */
/** 还有 and 第二个 add to the same subject; 另外 and 对了 change it. */
export const NEW_SUBJECT = /^(?:另外|对了|除此之外)/
const FRESH = /^(?:你|您)?(?:再|也|先)?(?:帮(?:我|忙)|麻烦|请|给我|让|叫)/

/** 「让所有员工都写一份指南，面包 橱窗 搜索各个部门」: the fields it lists say for whom, not whose work it is. */
const EVERYONE = /(?:所有|全部|全体|每[一]?[个位]|各[个位]?)(?:的)?(?:数字)?(?:员工|同事|业务|板块|部门)/
/** 「请全体员工都交一份小结」: someone has to hand it round and collect it. That is the supervisor, and no question for the judge. */
const TELLS_ALL = /(?:让|叫|请|通知|要求)\s*(?:所有|全部|全体|每[一]?[个位]|各[个位]?)(?:的)?(?:数字)?(?:员工|同事)/
/** 「先看看他拍的短视频」: he was named before, so the words here do not say whose work it is. */
const ABOUT_HIM = /(?<![其吉])[他她](?!们|人|国)/
/** 「为什么点不开」, 「怎么没有呢」: put as a question, meant as a defect. 「跑了没有」 and 「在哪」 only ask. */
const COMPLAINS = /为什么|为啥|怎么[^，,。？?]{0,10}(?:没|不(?!错)|还)|怎么[^。？?]{0,30}没有呢/
/** 「然后把这个海报挂上去」: the thing the sentence before it makes. */
export const goesOnWith = (text: string, before: string): boolean => [...text.matchAll(/(?:这个|这份|这些|这套|那个|那份)([㐀-鿿]{2})/g)].some((m) => before.includes(m[1]!))

/** 「让 A 别用红色」 tells A how, not what. */
const ONLY_HOW = /(?:让|叫|请)[^，,。]{2,24}?(?:别|不要|注意|记得|小心)/
export interface Target { employeeId: string | null; lineId: string | null; basis: Basis; reason: string; sure: boolean }
interface Scored { employee: PlanEmployee; score: number; nouns: string[]; why: 'duty' | 'recent' | 'learned'; evidence: Evidence }

const cleanName = (name: string) => name.replace(/[\p{Extended_Pictographic}\p{S}\s]+/gu, '').trim()

/* -------------------------------------------------------------------- names */

interface Mention { e: PlanEmployee; name: string; at: number }
/** Every place a name of someone who takes work stands in the text. */
export function mentions(text: string, employees: readonly PlanEmployee[]): Mention[] {
    return employees.flatMap((e) => {
        const words = e.name.replace(/[\p{Extended_Pictographic}\p{S}]+/gu, '').trim()
        if (cleanName(words).length < 2) return []
        // 「Oven Planner Owner」 is also said 「oven planner owner」 and 「OvenPlannerOwner」; 「Matemind」 is not in 「Matemindwa」.
        const latin = /^[a-z]/i.test(words)
        const re = new RegExp(`${latin ? '(?<![a-z])' : ''}${words.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '\\$&')).join('\\s*')}${/[a-z]$/i.test(words) ? '(?![a-z])' : ''}`, 'gi')
        return [...text.matchAll(re)].map((m) => ({ e, name: m[0], at: m.index }))
    }).sort((a, b) => a.at - b.at || b.name.length - a.name.length)
}

/** 「别让 / 不要给 / 不用找 X」. Not 「要不要让 X」, 「分别给 X」, 「特别是 X」. */
const NOT_BEFORE = new RegExp('(?:' + [
    '(?:(?<![特分级区识告性派]|(?<![这那一几每两哪])个)别|甭|(?<!要)不要|(?<!用)不用|(?<!必)不必|(?<!需)不需要|(?<!能)不能|(?<!可)不可以|(?<![该应])不(?:应该|该)|(?<!想)不想|不准|不许)(?:再|又|都|先|老|总)*(?:是)?(?:把[^，,。；;！!？?\\n]{1,14}?)?(?:让|叫|找|请|用|麻烦|交给|派给|分给|转给|扔给|给)?',
    '(?<![要能可])不(?:让|找|给|叫|交给|派给)', '不是(?:让|叫|找|给|交给|派给)?', '除了',
].join('|') + ')\\s*@?\\s*$')
/** 「X 就别管了」「X 不用做」. Not 「让 X 别用红色」: that tells X how. */
const NOT_AFTER = /^\s*(?:那边|那里|这边)?\s*(?:你)?(?:就|先|也|都|这次|暂时)*(?:别|甭|不用|不要|不必|不需要)(?:再|来|去)*(?:管|接|碰|掺和|参与|插手|上手|动手|来做|来弄|弄了|做了|弄这|做这|干了|来了)/
const LISTED = /^\s*(?:和|跟|与|或者?|还有|以及|、|,?\s*(?:and|or)\s)\s*(?:让|找|给|交给)?\s*$/i
/** 「Don't ask X」. */
const NOT_BEFORE_EN = /\b(?:do\s+not|don['’]?t|never|not\s+to)\s+(?:ask|tell|have|let|get|(?:give|hand|assign)\s+(?:it|this|that)\s+to)\s+$/i

/** Who the user said must not do it. */
export function refusedEmployees(text: string, employees: readonly PlanEmployee[]): Set<string> {
    const out = new Set<string>()
    let last = null as { end: number; no: boolean } | null
    for (const { e, name, at } of mentions(text, employees.filter((e) => e.position !== 'overseer'))) {
        const before = text.slice(0, at)
        const told = /(?:让|叫|请|告诉|跟)\s*$/.test(before)
        // 「别给 A 和 B」: the no covers the whole list.
        const no: boolean = NOT_BEFORE.test(before) || NOT_BEFORE_EN.test(before) || (NOT_AFTER.test(text.slice(at + name.length)) && !told) || (last?.no === true && LISTED.test(text.slice(last.end, at)))
        if (no) out.add(e.id)
        last = { end: at + name.length, no }
    }
    return out
}

const TOLD = /(?:让|叫|找|请|交给|派给|给|@)\s*$/
/**
 * 「Ask X to …」, 「give it to X」. have, let and get have other uses (「I have Cloudy on my phone」), so they count only where an order
 * begins. Not 「Ask X's users」.
 */
const TOLD_EN = /(?:\b(?:ask|tell)|(?:^|[.!?;,\n]\s*|\b(?:and|then|please|you)\s+)(?:have|let|get)|\b(?:give|hand|assign)\s+(?:it|this|that)\s+to)\s+$/i
const isTold = (text: string, at: number, end: number) => TOLD.test(text.slice(0, at)) || (TOLD_EN.test(text.slice(0, at)) && !/^['’]s\b/i.test(text.slice(end)))
/**
 * The words without names that only say who: 「让 Oven Planner Owner 看下网关」 is not about the item
 * 「Oven Planner 年度检修」. A Latin name that nobody is told is often the product, so it stays.
 */
export function withoutNames(text: string, employees: readonly PlanEmployee[]): string {
    const refused = refusedEmployees(text, employees)
    let out = text
    for (const { e, name, at } of mentions(text, employees).reverse()) if (e.position !== 'overseer' && (/^[㐀-鿿]/.test(name) || refused.has(e.id) || isTold(text, at, at + name.length))) out = `${out.slice(0, at)} ${out.slice(at + name.length)}`
    return out
}

/** How the answer is to be given says nothing about what the work is: 「直接回答，不写报告」, 「写成一份报告给我」, 「等我选了再写」. */
const FORM = /^\s*(?:然后|再|并|最后|都|就)*(?:直接|不(?:用|要|必|需要)?|别|只)?(?:用[^，,。]{0,8})?(?:回答|答复|回复|回我|告诉我|说一下|写报告|出报告|交报告|(?:写|做|整理|汇总)成(?:一份|一个|个)?[^，,。]{0,8}(?:报告|文档|表格|表|清单)|交给我|发给?我|给我(?:看|一份)?|问(?:一下|一声)?我|等我)[^，,。]{0,10}$/
/** What it runs with says nothing about what the work is either. */
const MODEL_WORDS = /(?:用|换成?|拿|模型)\s*(?:最新的?\s*)?(?:claude\s*)?(?:opus|sonnet|haiku|fable)(?:\s*\d(?:[.-]\d)?)?\s*/gi
const matterOf = (text: string, employees: readonly PlanEmployee[]): string => {
    const all = withoutNames(text, employees).replace(/^\s*(?:麻烦|请|让|叫|帮我|帮忙)\s*/, '').split(/(?<=[，,。；;！!？?\n])/)
    const kept = all.map((c) => c.replace(MODEL_WORDS, '')).filter((c) => !FORM.test(c.replace(/[，,。；;！!？?\s]+$/, ''))).join('')
    return kept.trim() ? kept : all.join('')
}

/** Same length, no name: 「数据分析师」 has the verb 分析 in it, and that is not an order. */
function hideNames(text: string, employees: readonly PlanEmployee[]): string {
    let out = text
    for (const { name, at } of mentions(text, employees)) if (/^[㐀-鿿]/.test(name)) out = out.slice(0, at) + '某'.repeat(name.length) + out.slice(at + name.length)
    return out
}

/** 「参考 X 上次那版」「X 做的那张」: talks about the work of X, does not give X work. */
const REFERS_BEFORE = /(?:参考|参照|按照?|照着?|根据|像|学|对比|沿用|仿照?)\s*$/
const REFERS_AFTER = /^\s*(?:上次|上回|之前|昨天|刚才|那[版张个份篇套条]|的(?!话)|[说做写给画定出改]的)/

/** 「A 和 B，一起想几个方案吧」「Matemind，首页打不开」: the message opens with whom it is for. All of them, in order. */
export function addressed(text: string, employees: readonly PlanEmployee[]): PlanEmployee[] {
    const out: PlanEmployee[] = []
    let end = 0
    for (const { e, name, at } of mentions(text, employees.filter((x) => x.position !== 'overseer'))) {
        if (at < end) continue
        const between = text.slice(end, at)
        if (!(out.length ? LISTED : /^[\s，,。@嗯呃哦]*$/).test(between)) break
        out.push(e)
        end = at + name.length
    }
    return out.length && /^\s*(?:[，,：:]|你|一起|帮|麻烦|请)/.test(text.slice(end)) ? out : []
}

export function namedEmployee(text: string, employees: readonly PlanEmployee[]): PlanEmployee | null {
    const pool = employees.filter((e) => e.position !== 'overseer')
    const refused = refusedEmployees(text, employees)
    const hits = mentions(text, pool).filter(({ e }) => !refused.has(e.id))
    // 「让 A 做，参考 B 那版」: the one after 让 wins.
    const told = hits.find(({ name, at }) => isTold(text, at, at + name.length))
    if (told) return told.e
    const opens = addressed(text, pool).find((e) => !refused.has(e.id))
    if (opens) return opens
    // A Latin name is often a product too (「Matemind 的首页」): without 让 or 你 it is evidence, not an address.
    const spoken = hits.find(({ name, at }) => (!/^[\x20-\x7e]+$/.test(name) && !REFERS_BEFORE.test(text.slice(0, at)) && !REFERS_AFTER.test(text.slice(at + name.length))) || /^\s*[，,]?\s*你/.test(text.slice(at + name.length)) || text[at - 1] === '@')
    if (spoken) return spoken.e
    // Voice input gets one character of a name wrong: 让橱床编辑…. Only right after 让 / 交给, and only when one name fits.
    for (const m of text.matchAll(/(?:让|叫|找|请|交给|派给)/g)) {
        const rest = text.slice(m.index + m[0].length)
        const near = pool.filter((e) => {
            const name = cleanName(e.name)
            if (name.length < 3 || refused.has(e.id) || NOT_BEFORE.test(text.slice(0, m.index + m[0].length))) return false
            const said = rest.slice(0, name.length)
            return said.length === name.length && [...name].filter((c, i) => c !== said[i]).length === 1 && said.slice(-2) === name.slice(-2)
        })
        if (near.length === 1) return near[0]!
    }
    return null
}

/* ------------------------------------------------------------------- router */

export class Matcher {
    private readonly staff: PlanEmployee[]
    readonly supervisor: PlanEmployee | null
    readonly overseer: PlanEmployee | null
    private readonly profiles: { e: PlanEmployee; duty: Duty; recent: { title: string; grams: Set<string> }[] }[]
    private readonly duties: Duties
    private readonly lines: { line: PlanLine; title: Set<string>; about: Set<string> }[]
    private readonly lineDf = new Map<string, number>()
    private readonly samples: { s: PlanSample; grams: Set<string> }[]

    /** @param refused who the user said must not do it: they get nothing from duties, open items or past hand-overs. */
    constructor(readonly ctx: PlanContext, private readonly refused: ReadonlySet<string> = new Set()) {
        const boss = ctx.employees.find((e) => e.position === 'supervisor') ?? null
        this.supervisor = boss && !refused.has(boss.id) ? boss : null
        this.overseer = ctx.employees.find((e) => e.position === 'overseer') ?? null
        this.staff = ctx.employees.filter((e) => e.position === 'staff')
        this.profiles = this.staff.map((e) => ({ e, duty: readDuty(cleanName(e.name) === e.name ? e.name : e.name.replace(/[\p{Extended_Pictographic}\p{S}]+/gu, '').trim(), e.role, e.domains, e.areas), recent: e.recent.slice(0, 20).map((title) => ({ title, grams: grams(title) })) }))
        this.duties = new Duties(this.profiles.map((p) => p.duty))
        const workers = new Set(ctx.employees.filter((e) => e.position !== 'overseer' && !refused.has(e.id)).map((e) => e.id))
        this.lines = ctx.lines.filter((l) => workers.has(l.employeeId)).map((line) => ({ line, title: grams(matterOf(line.title, ctx.employees)), about: grams(line.about) }))
        for (const l of this.lines) for (const g of l.title) this.lineDf.set(g, (this.lineDf.get(g) ?? 0) + 1)
        this.samples = ctx.samples.filter((s) => this.staff.some((e) => e.id === s.employeeId)).map((s) => ({ s, grams: grams(s.words) }))
    }

    /** Who can get work here: staff the user did not rule out. */
    get free(): PlanEmployee[] {
        return this.staff.filter((e) => !this.refused.has(e.id))
    }

    employee(id: string): PlanEmployee | null {
        return this.ctx.employees.find((e) => e.id === id) ?? null
    }

    line(id: string): PlanLine | null {
        return this.ctx.lines.find((l) => l.id === id) ?? null
    }

    scores(whole: string, before = ''): Scored[] {
        const all = this.rank(whole, before)
        const free = all.filter((s) => !this.refused.has(s.employee.id))
        // The one it fits best is refused. The next one gets it only for a product of theirs: anything else is a guess.
        return all[0] && free[0] && free[0] !== all[0] && all[0].score > free[0].score && !free[0].evidence.product ? free.map((s) => ({ ...s, score: Math.min(s.score, LIMITS.minScore - 0.1) })) : free
    }

    private rank(whole: string, before: string): Scored[] {
        const text = whole.length > 1200 ? `${whole.slice(0, 900)}，${whole.slice(-300)}` : whole
        const said = grams(text)
        const out = this.profiles.map(({ e, duty, recent }): Scored => {
            const evidence = this.duties.evidence(text, duty, before)
            // Past work supports a duty; alone it counts only when a whole phrase of a title is said.
            let past = 0
            for (const r of recent) {
                const shared = [...r.grams].filter((g) => said.has(g))
                const phrase = sharedPhrase(r.title, text)
                past = Math.max(past, phrase && !this.common(phrase) ? 2.5 : Math.min(1.2, shared.reduce((n, g) => n + (/^[a-z]/.test(g) ? 0.6 : 0.3), 0)))
            }
            let learned = 0
            for (const { s, grams: g } of this.samples) {
                if (s.employeeId !== e.id) continue
                const like = likeness(said, g)
                if (like < LIMITS.sample) continue
                // Only a change by the user is a lesson. A suggestion left as it was may just not have been looked at:
                // counting it would make the system repeat its own mistakes.
                if (s.suggestedId !== s.employeeId) learned = Math.max(learned, like * 8)
            }
            const score = evidence.score + past + learned
            const why = learned > evidence.score + past ? 'learned' : past > evidence.score ? 'recent' : 'duty'
            return { employee: e, score, nouns: evidence.nouns, why, evidence }
        })
        return out.sort((a, b) => b.score - a.score)
    }

    /** A phrase that belongs to a duty or to several employees does not single out one title. */
    private common(phrase: string): boolean {
        return this.profiles.filter((p) => p.duty.text.includes(phrase) || p.recent.some((r) => r.title.includes(phrase))).length > 1
            || this.profiles.some((p) => p.duty.topics.some((t) => t.key.includes(phrase)))
    }

    /** Open items this text may be about, best first. Same score: the one touched last. */
    linesFor(text: string, employeeId: string | null): { line: PlanLine; cover: number; hits: number }[] {
        const said = grams(text)
        if (said.size === 0) return []
        const n = this.lines.length
        const w = (g: string) => (/^[a-z]/.test(g) ? 2 : 1) / Math.sqrt(this.lineDf.get(g) ?? 1) + (n <= 1 ? 0 : 0.01)
        const total = (set: Set<string>) => [...set].reduce((sum, g) => sum + w(g), 0)
        return this.lines
            .filter(({ line }) => !employeeId || line.employeeId === employeeId)
            .map(({ line, title, about }) => {
                const shared = [...said].filter((g) => title.has(g))
                const extra = [...said].filter((g) => !title.has(g) && about.has(g))
                const base = Math.min(total(title), total(said)) || 1
                return { line, cover: Math.min(1, (shared.reduce((s, g) => s + w(g), 0) + 0.3 * extra.reduce((s, g) => s + w(g), 0)) / base), hits: shared.reduce((n, g) => n + (/^[a-z]/.test(g) ? 2 : 1), 0) + 0.5 * extra.length }
            })
            .filter((x) => x.hits >= 1)
            .sort((a, b) => b.cover - a.cover || b.hits - a.hits || b.line.updatedAt - a.line.updatedAt)
    }

    /** The open item this text surely continues. */
    sureLine(words: string, employeeId: string | null): PlanLine | null {
        if (SEPARATE.test(words)) return null
        const text = matterOf(words, this.ctx.employees)
        const goesOn = CONTINUES.test(text), best = this.linesFor(text, employeeId).find((x) => goesOn || !isSibling(matterOf(x.line.title, this.ctx.employees), text))
        if (!best) return null
        if (best.hits >= 3 && best.cover >= LIMITS.lineSure) return best.line
        // 「新手引导第三步卡住了」 names the item 「新手引导流程改版」 by its first words, and no other item has them.
        if (best.cover >= 0.35) {
            const run = sharedPhrase(matterOf(best.line.title, this.ctx.employees), text.slice(0, 300))
            if (run && !this.profiles.some((p) => p.duty.topics.some((t) => t.key.includes(run) || run.includes(t.key))) && this.ctx.lines.filter((l) => l.title.includes(run)).length === 1) return best.line
        }
        return goesOn && best.hits >= 2 && best.cover >= LIMITS.lineMaybe ? best.line : null
    }

    /** A finished item to ask about. It is only a question, so less is enough: words that change something, and two that name it. */
    pastLine(words: string, employeeId: string | null): PlanLine | null {
        const sure = this.sureLine(words, employeeId)
        if (sure || SEPARATE.test(words) || !CHANGES.test(words)) return sure
        const text = matterOf(words, this.ctx.employees)
        return this.linesFor(text, employeeId).find((x) => x.hits >= 1.5 && x.cover >= 0.15 && !isSibling(matterOf(x.line.title, this.ctx.employees), text))?.line ?? null
    }

    toSupervisor(weak = false): Target {
        const no = this.ctx.employees.filter((e) => this.refused.has(e.id) && e.position !== 'overseer').map((e) => e.name.trim())
        if (no.length) {
            const said = `你说了不给${no.slice(0, 2).join('和')}`.replace(/([㐀-鿿])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9])([㐀-鿿])/g, '$1 $2')
            return this.supervisor ? { employeeId: this.supervisor.id, lineId: null, basis: 'supervisor', reason: `${said}，先给主管`, sure: false } : { employeeId: null, lineId: null, basis: 'none', reason: `${said}，请选一位`, sure: false }
        }
        return this.supervisor
            ? { employeeId: this.supervisor.id, lineId: null, basis: 'supervisor', reason: weak ? '不太有把握，先给主管' : '没有对上哪位员工，先给主管', sure: false }
            : { employeeId: null, lineId: null, basis: 'none', reason: '没有对上哪位员工，也还没有主管，请选一位', sure: false }
    }

    onLine(line: PlanLine): Target {
        const who = line.employeeId === this.supervisor?.id ? '主管' : '它'
        const title = lineTitle(line.title)
        return { employeeId: line.employeeId, lineId: line.id, basis: 'line', reason: title ? `${who}手上正在做「${title}」` : `${who}手上正在做这件`, sure: true }
    }

    /** Fixed sentences. A blank is filled only with a whole noun; without one the reason says less, never something broken. */
    dutyReason(s: Scored): { reason: string; basis: Basis } {
        if (s.why === 'learned') return { reason: '上次类似的事你给了它', basis: 'learned' }
        if (s.why === 'recent') return { reason: '它做过类似的事', basis: 'recent' }
        const nouns = s.nouns.filter(cleanNoun).slice(0, 2)
        const lead = nouns.some((n) => /[A-Za-z]/.test(n)) ? nouns.slice(0, 1) : nouns
        return { reason: lead.length ? `${spaced(lead.join('和'))}归它` : '按职责分给它', basis: 'duty' }
    }

    private sure([first, second]: Scored[]): boolean {
        return !!first && first.score >= LIMITS.minScore && (second?.score ?? 0) * LIMITS.lead <= first.score
    }

    /** Whose work this clause is, when its own words leave no doubt. */
    owner(clause: string, before = ''): string | null {
        if (contentLength(clause) < 4) return null
        const named = /(?:让|叫|找|请|交给|派给)/.test(clause) ? namedEmployee(clause, this.ctx.employees) : null
        if (named) return named.id
        const about = withoutNames(clause, this.ctx.employees)
        const line = this.sureLine(about, null)
        if (line) return line.employeeId
        const ranked = this.scores(about)
        // 「Pinecone 想让英国那边的人知道，先列五个渠道」: the first step of the same job, unless it names a product of its own.
        if (before && /^先/.test(core(clause)) && !ranked[0]?.evidence.product && this.scores(before)[0]?.evidence.product) return null
        return this.sure(ranked) && !ranked[0]!.evidence.widgetsOnly ? ranked[0]!.employee.id : null
    }

    /** Names a thing of its own: a product, or this program. Common words of a trade are not enough to tell two things apart. */
    ownSubject(text: string): boolean {
        const ranked = this.scores(withoutNames(text, this.ctx.employees))
        return this.sure(ranked) && (!!ranked[0]!.evidence.product || !!ranked[0]!.evidence.own)
    }

    /** One employee for sentences that are one thing: named in it, else what the judge says of the whole, else the first one that is sure. */
    together(text: string, targets: Target[], judged: Target | null): Target {
        if (new Set(targets.map((t) => `${t.employeeId}|${t.lineId}`)).size === 1) return targets[0]!
        const sure = targets.filter((t) => t.sure && t.employeeId && t.basis !== 'supervisor')
        const named = sure.find((t) => t.basis === 'named')
        if (named || judged?.sure) return named ?? judged!
        if (sure.length && new Set(sure.map((t) => t.employeeId)).size === 1) return sure.find((t) => t.lineId) ?? sure[0]!
        if (judged) return judged
        const t = this.route(text, null, null)
        return t.sure || !sure.length ? t : sure[0]!
    }

    /** 「保存之后怎么还要登录」: a defect of this program put as a question. Who builds it gets it, not 小哈. */
    ownDefect(text: string): boolean {
        if (!COMPLAINS.test(text)) return false
        const ranked = this.scores(withoutNames(text, this.ctx.employees))
        return this.sure(ranked) && ranked[0]!.evidence.own
    }

    /** Cut a segment again where the work goes to someone else: 「短视频晚上发，差评让客服去回」. */
    refine(segments: string[]): string[] {
        return segments.flatMap((segment) => {
            const out: string[] = []
            let current = ''
            let holder: string | null = null
            let told = false
            for (const clause of clauseTexts(segment)) {
                const who = this.owner(clause, current)
                const toldNow = namedEmployee(clause, this.ctx.employees) !== null
                // 「让 A 别用红色，海报重画」: the first clause only says how, so what comes next is the work of A.
                const stays = told && !toldNow && !NEW_SUBJECT.test(stripFiller(clause))
                if (current && who && holder && who !== holder && !stays) {
                    out.push(current)
                    current = ''
                }
                if (who && !stays) { holder = who; told = toldNow && ONLY_HOW.test(clause) }
                current += clause
            }
            return [...out, current]
        })
    }

    route(text: string, picked: string | null, previous: Target | null, before = ''): Target {
        const chosen = picked ? this.employee(picked) : null
        // Picked by hand is final: a name in the words is then only part of what is said.
        const own = chosen && chosen.position !== 'overseer' ? chosen : null
        const named = own ? null : namedEmployee(text, this.ctx.employees)
        const fixed = own ?? named
        if (fixed) {
            const line = this.sureLine(withoutNames(text, this.ctx.employees), fixed.id)
            return { employeeId: fixed.id, lineId: line?.id ?? null, basis: named ? 'named' : 'picked', reason: named ? '你点了名' : '你选了它', sure: true }
        }
        const about = withoutNames(text, this.ctx.employees)
        const line = this.sureLine(about, null)
        if (line) return this.onLine(line)
        // Words written down for the supervisor are the user's word that nobody else gets this. Who fits it best does not matter.
        if (this.supervisor?.areas?.words.some((w) => saysWord(about, w))) return { ...this.toSupervisor(), reason: '说好了这类事归主管', sure: true }
        const ranked = this.scores(about, before)
        const first = ranked[0]
        const fresh = NEW_SUBJECT.test(stripFiller(text)) || FRESH.test(core(text))
        // 「那个按钮也换一下」 after 「Pinecone 的购物车页…」: any page has buttons, so the page named before decides.
        const follows = previous && !fresh && previous.basis !== 'supervisor' && previous.basis !== 'none' ? previous : null
        // Words of a trade (粉丝, 脚本) decide nothing where they are about 「him」 or list everyone: only a product or our own screens do.
        const vague = !first?.evidence.product && !first?.evidence.own && (EVERYONE.test(text) || (before !== '' && ABOUT_HIM.test(text)))
        if (this.supervisor && !this.refused.size && !first?.evidence.product && !first?.evidence.own && TELLS_ALL.test(text)) return { ...this.toSupervisor(), reason: '要所有员工一起做，先给主管', sure: true }
        if (vague) return follows && !EVERYONE.test(text) ? { ...follows, basis: 'inherit' } : this.toSupervisor(true)
        if (this.sure(ranked) && !(follows && first!.evidence.widgetsOnly)) return { employeeId: first!.employee.id, lineId: null, ...this.dutyReason(first!), sure: true }
        // 「颜色也调一下」 names nobody and nothing known: it goes on with the sentence before it.
        if (previous && !fresh) return { ...previous, basis: 'inherit', sure: previous.sure }
        // 「<link of a report> 这个恢复下」: nothing else says whose it is.
        const by = this.free.find((e) => e.id === this.ctx.linked)
        if (by) return { employeeId: by.id, lineId: null, basis: 'recent', reason: '这份报告是它交的', sure: (first?.score ?? 0) < LIMITS.weakScore }
        return this.toSupervisor((first?.score ?? 0) >= LIMITS.weakScore)
    }
}

/** Four Chinese characters in a row that both texts have, from the start of the title first. */
function sharedPhrase(title: string, text: string): string | null {
    for (let i = 0; i + 4 <= title.length; i++) {
        const run = title.slice(i, i + 4)
        if (/^[㐀-鿿]{4}$/.test(run) && text.includes(run)) return run
    }
    return null
}

/** The item as the user is told it: whole when it is short, else its beginning. */
export const calledFor = (title: string): string => lineTitle(title) ?? shorten(title.replace(/^【[^】]*】\s*/, '').replace(/\s+/g, ' ').trim(), 24)

/** An item title short enough to quote, whole; a title that is a paragraph is not quoted. */
function lineTitle(title: string): string | null {
    const t = title.replace(/^【[^】]*】\s*/, '').split(/[：:。，,（(]/)[0]!.trim()
    return t.length >= 2 && t.length <= 18 ? t : null
}

/* -------------------------------------------------------------------- judge */

export const KINDS: Record<string, { covers: string; example?: string }> = {
    do: { covers: 'Asks for work: make, change, fix, find out, write. Also a complaint about a defect, and a request put as a question.', example: '能不能把标题改短一点' },
    rule: { covers: 'A standing rule for all future work.', example: '以后标题都不要超过二十个字' },
    question: { covers: 'Asks for a fact, an opinion or the progress of work. An answer in words is enough.', example: '上周的数据怎么样' },
    ack: { covers: 'Praise, thanks, small talk. Nothing to do.', example: '挺好的，辛苦了' },
    context: { covers: 'Background for the sentence next to it. Asks for nothing by itself.', example: '昨天那版我看过了' },
}

/** The judge is not asked about these: the user said it, or the work is already with someone. */
export const SETTLED: ReadonlySet<Basis> = new Set(['picked', 'named', 'line'])

/** each: also ask of every sentence by itself whose it is. */
export function judgeQuestions(m: Matcher, history: History, segments: string[], unsureKind: number[], unsureWho: number[], each = true): JudgeQuestion[] {
    // One candidate for every question, so the adapter sends one request.
    const candidate = segments.map((s, i) => `[${i + 1}] ${s.trim()}`).join('\n').slice(0, 6000)
    const out: JudgeQuestion[] = unsureKind.map((i) => ({ id: `kind:${i}`, type: 'choice', candidate, options: KINDS, instructions: `\`candidate\` is one voice message from a user to a team of AI employees, cut into numbered sentences. What is sentence [${i + 1}]?` }))
    if (!unsureWho.length) return out
    // Everybody is on the list: the rules know least where the judge is needed, so their ranking must not cut it.
    const options = (text: string): Record<string, { covers: string }> => {
        const before = history.like(text, LIMITS.judgeGiven)
        const list: Record<string, { covers: string }> = {}
        for (const e of m.free) {
            const given = before.get(e.id) ?? []
            list[`employee:${e.id}`] = { covers: `${e.name}. ${[e.areas?.text || e.role?.replace(/\s+/g, ' '), e.domains.slice(0, 4).join('、')].filter(Boolean).join(' / ')}${given.length ? ` Earlier requests the user gave this employee: ${given.map((t) => `「${t}」`).join(' ')}` : ''}` }
        }
        for (const { line, cover } of m.linesFor(text, null).slice(0, LIMITS.judgeLines)) {
            if (cover < LIMITS.lineMaybe) continue
            list[`line:${line.id}`] = { covers: `Goes on with the open item 「${shorten(line.title, 60)}」 of ${m.employee(line.employeeId)?.name ?? 'an employee'}.` }
        }
        // What is written down for the supervisor belongs to nobody on the list, however near somebody seems.
        list.none = { covers: `None of these employees fits, or everybody is asked to do it.${m.supervisor?.areas?.text ? ` Also all of this, which none of them does: ${m.supervisor.areas.text}` : ''}` }
        return list
    }
    const whole = segments.join('')
    const by = m.free.find((e) => e.id === m.ctx.linked)
    const ask = `${by ? `The report linked in it was handed in by ${by.name}; with no other sign it is their work. ` : ''}The user often speaks, with typos. Each option is one employee: what they answer for, and earlier requests like this one. Whom does the user most likely want to do`
    out.push({ id: 'who:all', type: 'choice', candidate, options: options(whole), instructions: `\`candidate\` is one message from the user of a team of AI employees, cut into numbered sentences. ${ask} this?` })
    if (each && segments.length > 1) for (const i of unsureWho) out.push({ id: `who:${i}`, type: 'choice', candidate, options: options(segments[i]!), instructions: `\`candidate\` is one message from the user of a team of AI employees, cut into numbered sentences. ${ask} sentence [${i + 1}]? The other sentences are context.` })
    return out
}

export interface Guess { choice: string; p: number; second: string | null }
export const guess = (a: JudgeAnswer | undefined): Guess | null => {
    const all = Object.entries(a?.probabilities ?? {}).sort((x, y) => y[1] - x[1])
    if (!all[0]) return null
    if (all[0][0] === 'none' && all[0][1] >= LIMITS.judgeNone) return { choice: 'none', p: all[0][1], second: null }
    const [first, second] = all.filter(([k]) => k !== 'none')
    return first ? { choice: first[0], p: first[1], second: second?.[0] ?? null } : null
}
export const top = (a: JudgeAnswer | undefined): string | null => {
    const best = Object.entries(a?.probabilities ?? {}).sort((x, y) => y[1] - x[1])[0]
    return best && best[1] >= LIMITS.judgeSure ? best[0] : null
}

export async function within<T>(ms: number, work: () => Promise<T>): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
        return await Promise.race([work(), new Promise<null>((done) => { timer = setTimeout(() => done(null), ms) })])
    } catch {
        return null // judge down, budget used up, or paid calls refused (freeze, drill): the rules answer
    } finally {
        clearTimeout(timer)
    }
}

const doubtOf = (other: PlanEmployee): string => `不太有把握，也可能是${/^[A-Za-z]/.test(other.name) ? ' ' : ''}${other.name}`

/** Says that something is coming, and asks nobody for anything: 「官网要改版」, 「我们准备搞圣诞活动」. */
const ANNOUNCES = /^(?!.*(?:帮我|麻烦|请|把|一下|修))[^，,。]{0,14}(?:要|准备|打算|计划)(?:改版|重做|升级|上线|发布|更新|换新|推广|开(?:始|张|业)|(?:搞|办|做|出|上|推)[^，,。]{0,10})[：:，,\s]*$/

/* ------------------------------------------------------------------- groups */

interface Group { target: Target; items: number[]; marked: boolean }

function groupWork(work: { i: number; target: Target; text: string }[]): Group[] {
    const groups: (Group & { grams: Set<string> })[] = []
    for (const { i, target, text } of work) {
        const said = grams(text)
        const alone = SEPARATE.test(text), marked = alone || NEW_SUBJECT.test(stripFiller(text))
        const same = alone ? [] : groups.filter((g) => g.target.employeeId === target.employeeId)
        const onLine = target.lineId ? same.find((g) => g.target.lineId === target.lineId) : undefined
        // Two things for one employee stay two only when the user changed the subject and nothing connects them.
        const joined = onLine ?? (target.lineId ? undefined : [...same].reverse().find((g) => target.basis === 'inherit' || !marked || /也|同样|一起/.test(text) || [...said].some((x) => g.grams.has(x))))
        if (joined) {
            joined.items.push(i)
            for (const x of said) joined.grams.add(x)
        } else groups.push({ target, items: [i], marked, grams: said })
    }
    if (groups.length <= LIMITS.parts) return groups
    // Too many: one part per employee, only open items stay apart.
    const merged = new Map<string, Group>()
    for (const g of groups) {
        const key = `${g.target.employeeId}|${g.target.lineId ?? ''}`
        const seen = merged.get(key)
        if (seen) seen.items.push(...g.items)
        else merged.set(key, { ...g, items: [...g.items] })
    }
    return [...merged.values()]
}

/** Says only who, or who not: 「别让 A 弄了，」「这个给 B：」. It is no work of its own; it belongs to the work next to it. */
function onlySaysWho(segment: string, employees: readonly PlanEmployee[]): boolean {
    const names = mentions(segment, employees)
    if (!names.length) return false
    let rest = segment
    for (const { name } of names) rest = rest.replace(name, '')
    rest = rest.replace(/[\s\p{P}\p{S}]+/gu, '')
    return /^(?:别|甭|不要|不用|不必|不需要|不能|不该|不想|不是|不|除了|这[个件次]?|那[个件]?|就|先|也|都|再|还是|改|换|直接|以外|之外|而是|是|把|它|让|叫|找|请|交给|派给|转给|给|麻烦|弄|做|管|接|碰|干|搞|来|去|了|吧|啊|和|跟|或者?)*$/.test(rest)
}

/** The work without the clauses that only say who, for the title. */
export const workOf = (segment: string, employees: readonly PlanEmployee[]): string => {
    const left = clauseTexts(segment).filter((c) => !onlySaysWho(c, employees)).join('')
    return contentLength(left) >= 2 ? left : segment
}

function joinBare(segments: string[], employees: readonly PlanEmployee[]): string[] {
    const out: string[] = []
    let lead = ''
    for (const s of segments) {
        if (onlySaysWho(s, employees)) { lead += s; continue }
        out.push(lead + s)
        lead = ''
    }
    if (!lead) return out
    return out.length ? [...out.slice(0, -1), out.at(-1)! + lead] : [lead]
}

/* --------------------------------------------------------------------- plan */

export interface PlanOptions {
    employeeId?: string | null
    judge?: JudgePort | null
    /** Time left for the judge. */
    judgeMs?: number
    newId?: (i: number) => string
    /** The message is one thing for one employee, never several. one.ts. */
    whole?: boolean
}

/** The sentences of a message and what each is. */
export function hear(text: string, m: Matcher, picked: string | null): { segments: string[]; kinds: Classified[] } {
    const { ctx } = m
    let from = 0
    const cut = joinBare(splitSegments(hideNames(text, ctx.employees)).map((s) => text.slice(from, (from += s.length))), ctx.employees)
    const segments = picked ? cut : joinBare(m.refine(cut), ctx.employees)
    // 「二维码的图找设计师要」: telling someone to do it is work, whatever the verb.
    const told = (t: string) => { const e = namedEmployee(t, ctx.employees); return !!e && (mentions(t, [e]).some(({ at }) => TOLD.test(t.slice(0, at))) || addressed(t, ctx.employees).includes(e)) }
    /** 「让 A 说说哪个颜色好」 is for A, though it reads as a question. 「让 A 写的标题好了吗」 is one. */
    const askedOf = (t: string) => { const c = core(t), e = PROGRESS.test(c) ? null : namedEmployee(t, ctx.employees); return !!e && mentions(c, [e]).some(({ at }) => /^(?:让|叫|找|请|麻烦)\s*$/.test(c.slice(0, at))) }
    const kinds = classifyAll(segments.map((t) => hideNames(t, ctx.employees))).map((k, i) => ((k.kind === 'context' && told(segments[i]!)) || (k.kind === 'question' && askedOf(segments[i]!)) ? { kind: 'do' as const, sure: true } : k.kind === 'question' && !picked && m.ownDefect(segments[i]!) ? { kind: 'do' as const, sure: true } : k))
    return { segments, kinds }
}

/** Whose each sentence of work is, by the rules, in their order. */
export function routeEach(m: Matcher, segments: string[], kind: SegmentKind[], picked: string | null): Map<number, Target> {
    const out = new Map<number, Target>()
    let previous: Target | null = null
    kind.forEach((k, i) => {
        if (k !== 'do') {
            // 「以后封面不要用红色，那两张先换掉」: the rule says what the work after it is about.
            const about = m.route(segments[i]!, null, null)
            if (about.sure) previous = about
            return
        }
        const target = m.route(segments[i]!, picked, previous, segments[i - 1])
        out.set(i, target)
        previous = target
    })
    // 「写一份菜单，然后把这份菜单放到首页」: nobody fits the first half, and the second half says whose it is.
    for (const [i, t] of out) {
        const next = out.get(i + 1)
        if (!picked && t.basis === 'supervisor' && next?.sure && next.basis !== 'supervisor' && goesOnWith(segments[i + 1]!, segments[i]!)) out.set(i, { ...next, basis: 'inherit' })
    }
    return out
}

/** Whom the judge says, next to whom the rules say (t). */
export function byJudge(m: Matcher, best: Guess, t: Target, text: string): Target {
    // The judge is in doubt and the rules are not: their word stands.
    if (t.sure && t.basis !== 'inherit' && best.p < LIMITS.judgeDoubt) return t
    if (best.choice === 'none' || best.p < LIMITS.judgeWeak) return m.toSupervisor(best.choice !== 'none')
    const line = best.choice.startsWith('line:') ? m.line(best.choice.slice(5)) : null
    if (line) return m.onLine(line)
    const id = best.choice.slice('employee:'.length)
    if (!m.employee(id)) return t
    const s = m.scores(text).find((x) => x.employee.id === id)
    const why = s && s.score >= LIMITS.weakScore ? m.dutyReason(s) : { reason: '按职责和以前的事分给它', basis: 'judge' as const }
    const other = best.second?.startsWith('employee:') ? m.employee(best.second.slice('employee:'.length)) : null
    const doubt = best.p < LIMITS.judgeDoubt && other
    return { employeeId: id, lineId: null, basis: 'judge', reason: doubt ? doubtOf(other) : why.reason, sure: !doubt }
}

/** Ids, what it is to run with, and older items that may matter. */
export function finish(parts: Omit<PlannedPart, 'id'>[], text: string, m: Matcher, picked: string | null, id: (i: number) => string = (i) => `p${i + 1}`): PlannedPart[] {
    const { ctx } = m
    const done = ctx.over?.length ? new Matcher({ ...ctx, lines: ctx.over }, picked ? new Set() : refusedEmployees(text, ctx.employees)) : null
    return parts.map((q, i) => {
        // 「用 Codex，今天几号？」: the user says who is to answer, so it is work for that model and no question to 小哈.
        const p = q.kind === 'question' && runWithOf(q.words)?.model ? { ...q, kind: 'do' as const, employeeId: picked ?? null, reason: '', basis: 'supervisor' as const } : q
        // Older things that may matter: shown for the user to pick. A guess is never carried along by itself.
        const fresh = p.kind === 'do' && !p.lineId, about = fresh ? matterOf(p.words, ctx.employees) : ''
        // A finished item the words go on with: asked, never taken. The employee the user named keeps the work.
        const past = fresh && done ? done.pastLine(p.words, p.basis === 'named' || p.basis === 'picked' ? p.employeeId : null) : null
        const near = fresh ? [m, ...(done ? [done] : [])].flatMap((x) => x.linesFor(about, null)).filter((x) => x.line.id !== past?.id && ((x.hits >= 2 && x.cover >= LIMITS.related) || (x.hits >= 1.5 && /^(?!.?[一两三几]).{3}/.test(commonRun(matterOf(x.line.title, ctx.employees), about))))).sort((a, b) => b.cover - a.cover).slice(0, 2) : []
        const run = p.kind === 'do' ? runWithOf(p.words) : undefined
        return { id: id(i), ...p, ...(run ? { with: run } : {}), ...(past ? { past: { lineId: past.id, title: calledFor(past.title), employeeId: past.employeeId, closedAt: past.updatedAt } } : {}), ...(near.length ? { related: near.map((x) => ({ lineId: x.line.id, title: calledFor(x.line.title) })) } : {}) }
    })
}

export async function buildPlan(text: string, ctx: PlanContext, opts: PlanOptions = {}): Promise<PlanResult> {
    const picked = opts.employeeId && ctx.employees.some((e) => e.id === opts.employeeId && e.position !== 'overseer') ? opts.employeeId : null
    // 「别让 A 弄了」 holds for the whole message, except where the user picked A by hand.
    const m = new Matcher(ctx, picked ? new Set() : refusedEmployees(text, ctx.employees))
    if (opts.whole) return planWhole(text, m, picked, opts)
    const thanks = (t: string) => isCourtesy(withoutNames(t, ctx.employees))
    const { segments, kinds } = hear(text, m, picked)
    const kind: SegmentKind[] = kinds.map((k) => k.kind)

    // A statement nobody can place is shown as work, never dropped: the user removes one line, but does not see a lost one.
    const settle = () => {
        if (kind.includes('do')) return
        const alone = kind.every((k): boolean => k === 'context' || k === 'ack')
        // An employee was picked or named, so the words are for them. Only thanks and 「好的」 open nothing.
        if (alone && !thanks(text) && (picked || namedEmployee(text, ctx.employees))) {
            kind.forEach((_, i) => { if (!thanks(segments[i]!)) kind[i] = 'do' })
            return
        }
        kind.forEach((k, i) => { if (k === 'context') kind[i] = contentLength(segments[i]!) >= 6 && (alone || m.owner(segments[i]!)) ? 'do' : 'ack' })
    }

    const routeAll = () => routeEach(m, segments, kind, picked)
    /** A statement about someone else's work is a report to them, not background of the work next to it. */
    const place = (): Map<number, Target> => {
        settle()
        const targets = routeAll()
        if (picked) return targets
        let moved = false
        kind.forEach((k, i) => {
            if (k !== 'context') return
            const who = m.owner(segments[i]!)
            const next = kind.indexOf('do', i)
            const beside = targets.get(next >= 0 ? next : kind.lastIndexOf('do', i))
            if (who && beside && beside.employeeId !== who) { kind[i] = 'do'; moved = true }
        })
        return moved ? routeAll() : targets
    }
    const firstKind = [...kind]
    let targets = place()
    const byRules = targets

    let judged = false
    /** Whom the judge gives the message as a whole. */
    let wholeSaid: Target | null = null
    if (opts.judge) {
        const unsureKind = kinds.flatMap((k, i) => (k.sure || contentLength(segments[i]!) < 2 ? [] : [i]))
        const unsureWho = segments.flatMap((_, i) => {
            const t = targets.get(i)
            return (t ? !SETTLED.has(t.basis) && !(t.basis === 'supervisor' && t.sure) : unsureKind.includes(i) && !picked) ? [i] : []
        })
        const questions = judgeQuestions(m, new History(ctx.given ?? []), segments, unsureKind, unsureWho)
        const answers = questions.length ? await within(opts.judgeMs ?? 1800, () => opts.judge!.ask(questions)) : null
        if (answers) {
            const byId = new Map(answers.map((a) => [a.id, a]))
            kind.splice(0, kind.length, ...firstKind)
            for (const i of unsureKind) {
                const k = top(byId.get(`kind:${i}`))
                if (k && k in KINDS) { kind[i] = k as SegmentKind; judged = true }
            }
            targets = place()
            const whole = guess(byId.get('who:all'))
            if (whole && whole.choice !== 'none' && whole.p >= LIMITS.judgeWeak) {
                const line = whole.choice.startsWith('line:') ? m.line(whole.choice.slice(5)) : null, id = line?.employeeId ?? whole.choice.slice('employee:'.length), other = whole.second?.startsWith('employee:') ? m.employee(whole.second.slice('employee:'.length)) : null
                const sure = whole.p >= LIMITS.judgeDoubt
                // Not sure of the open item: a new one, so that nothing lands in the wrong dialogue.
                if (m.employee(id)) wholeSaid = line && sure ? m.onLine(line) : { employeeId: id, lineId: null, basis: 'judge', reason: !sure && other && other.id !== id ? doubtOf(other) : '按职责和以前的事分给它', sure }
            }
            const apart = segments.some((t, i) => i > 0 && TOPIC_SWITCH.test(stripFiller(t))) ? LIMITS.judgeSwitched : LIMITS.judgeApart
            for (const [i, t] of targets) {
                if (!unsureWho.includes(i) || SETTLED.has(t.basis) || (t.basis === 'supervisor' && t.sure)) continue
                const alone = guess(byId.get(`who:${i}`))
                // One message, two employees: a sentence goes its own way when the judge is very sure, or the rules say the same.
                const agreed = t.sure && (alone?.p ?? 0) >= LIMITS.judgeAgreed && alone?.choice === `employee:${t.employeeId}`
                const best = alone && (!whole || agreed || alone.p >= apart) ? alone : whole
                if (!best) continue
                judged = true
                targets.set(i, byJudge(m, best, t, segments[i]!))
            }
        }
    }

    // 「官网要改版，文案让 A 写，页面让 B 做」: the first sentence says what it is all about. It is nobody's own item.
    if (!picked) segments.forEach((t, i) => {
        if (!ANNOUNCES.test(tidy(t)) || namedEmployee(t, ctx.employees)) return
        const who = new Set<string>()
        for (let j = i + 1; j < segments.length && !/[。！？!?；;\n]\s*$/.test(segments[j - 1]!); j++) { const e = namedEmployee(segments[j]!, ctx.employees); if (e) who.add(e.id) }
        if (who.size >= 2) { kind[i] = 'context'; targets.delete(i) }
    })

    // Not sure that these are several things = one thing, for one employee. keep.ts says where a cut stands.
    const sentences = segments.flatMap((text, i): Sentence[] => (kind[i] !== 'do' && kind[i] !== 'question' ? [] : [{
        i, text, about: withoutNames(text, ctx.employees), question: kind[i] === 'question', sure: kinds[i]!.sure && kinds[i]!.kind === kind[i],
        employeeId: picked ?? targets.get(i)?.employeeId ?? null, named: targets.get(i)?.basis === 'named',
        // Whose a mere statement is, only the rules know: the judge must name somebody, also for 「（部署测试）」.
        placed: !!targets.get(i)?.sure && (kinds[i]!.kind !== 'context' || !!byRules.get(i)?.sure), known: !!byRules.get(i)?.sure && byRules.get(i)?.basis !== 'inherit', own: () => m.ownSubject(text), refused: refusedEmployees(text, ctx.employees),
    }]))
    /** Held together although they looked like several things: a list of steps would be the message once more, sentence by sentence. */
    const glued = new Set<number>()
    for (const block of blocksOf(sentences, !!picked)) {
        if (block.length < 2) continue
        const does = block.filter((x) => !x.question)
        // A remark beside a question (「（部署测试）」, 「只回数字」) is no work of its own.
        if (!does.length || (!picked && block.some((x) => x.question && x.sure) && does.every((x) => isRemark(x.text) || (kinds[x.i]!.kind === 'context' && !x.placed)))) { for (const x of does) { kind[x.i] = 'question'; targets.delete(x.i) } continue }
        const whole = m.together(block.map((x) => x.text).join(''), does.map((x) => targets.get(x.i)!), wholeSaid)
        if (does.length < block.length || does.some((x) => targets.get(x.i)!.employeeId !== whole.employeeId)) for (const x of block) glued.add(x.i)
        for (const x of block) { kind[x.i] = 'do'; targets.set(x.i, whole) }
    }

    // Background goes to the work after it, else to the work before it, else there is nothing to do with it.
    const work = [...targets].sort(([a], [b]) => a - b).map(([i, target]) => ({ i, target, text: segments[i]! }))
    const groups = groupWork(work)
    const owner = new Map<number, Group>()
    for (const g of groups) for (const i of g.items) owner.set(i, g)
    const extra = new Map<Group, number[]>()
    kind.forEach((k, i) => {
        if (k !== 'context') return
        const next = kind.findIndex((x, j) => j > i && x === 'do')
        const at = next >= 0 ? next : kind.lastIndexOf('do', i)
        if (at < 0) return
        const g = owner.get(at)!
        extra.set(g, [...(extra.get(g) ?? []), i])
    })

    const parts: (Omit<PlannedPart, 'id'> & { at: number })[] = groups.map((g) => {
        const all = g.items.map((i) => tidy(workOf(segments[i]!, ctx.employees))), points = g.items.some((i) => glued.has(i)) ? all.slice(0, 1) : all
        const from = [...g.items, ...(extra.get(g) ?? [])].sort((a, b) => a - b)
        const lead = shorten(points[0]!, points.length > 1 ? 32 : 40)
        return {
            kind: 'do', title: points.length > 1 ? `${lead}，等 ${points.length} 处` : lead, points: points.length > 1 ? points : [],
            employeeId: g.target.employeeId, reason: g.target.reason, lineId: g.target.lineId, segments: from,
            ...(g.target.lineId && m.line(g.target.lineId) ? { lineTitle: calledFor(m.line(g.target.lineId)!.title) } : {}),
            basis: g.target.basis === 'inherit' ? 'supervisor' : g.target.basis, words: from.map((i) => segments[i]).join('').trim(), at: g.items[0]!,
        }
    })
    const flat = (k: SegmentKind) => kind.flatMap((x, i) => (x === k ? [i] : []))
    for (const i of flat('rule')) parts.push({ kind: 'rule', title: shorten(tidy(segments[i]!), 60), points: [], employeeId: null, reason: '记成规矩，大家都照做', lineId: null, segments: [i], basis: null, words: tidy(segments[i]!), at: i })
    // 「一周有几天？只回数字」: background right next to a question is how to answer it, so it goes with the question (it was
    // taken for a 「好的」 and lost, as background only ever went to work). It says nothing of its own: no point, only words.
    // Only when there is no work: with work, background already goes to it (above).
    const withQuestion = new Set(kind.includes('do') ? [] : kinds.flatMap((x, i) => (x.kind === 'context' && kind[i] !== 'do' && kind[i] !== 'question' && (kind[i - 1] === 'question' || kind[i + 1] === 'question') ? [i] : [])))
    for (const i of withQuestion) kind[i] = 'context'
    const together = (k: 'question' | 'ack', reason: string, employeeId: string | null) => {
        const asked = flat(k)
        if (!asked.length) return
        const from = k === 'question' ? [...asked, ...withQuestion].sort((a, b) => a - b) : asked
        const points = asked.map((i) => tidy(segments[i]!))
        parts.push({ kind: k, title: points.length > 1 ? `${shorten(points[0]!, 32)}，等 ${points.length} 处` : shorten(points[0]!), points: points.length > 1 ? points : [], employeeId, reason, lineId: null, segments: from, basis: null, words: from.map((i) => segments[i]).join('').trim(), at: from[0]! })
    }
    together('question', m.overseer ? '小哈来答' : '还没有小哈，没人能答', m.overseer?.id ?? null)
    together('ack', '不用做什么', null)
    parts.sort((a, b) => a.at - b.at)
    const planned = finish(parts.map(({ at: _at, ...q }) => q), text, m, picked, opts.newId)
    const goals = goalsOf(planned, segments, (t) => matterOf(t, ctx.employees), (t) => mentions(t, ctx.employees).length > 0)
    return { segments, parts: planned, ...(goals.length ? { groups: goals } : {}), judged }
}
