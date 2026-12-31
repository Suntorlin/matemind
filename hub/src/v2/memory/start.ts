/**
 * Which memories a session must have from its first step, however many there are.
 * To take the 15 or 20 most used rules of a layer would leave others out without a word, also what the user said today.
 * No model is asked. A doubt counts as "must have": a rule too many costs a line, a rule missing costs a mistake.
 */
import { existsSync, readFileSync } from 'node:fs'
import { holdsBack, type Permit, type PermitLists } from './permission'
import type { StoredEntry } from './store'

type Judged = Pick<StoredEntry, 'text' | 'origin' | 'pinned'>

/** An employee wrote it down, but it says what the user wants, or that they decided it. */
const FROM_THE_USER = /开发者|用户\s*(?:\d{1,2}-\d|说|定|要|不|嫌|喜欢|授权|同意|明确|指|认可|觉得|原话|当轮|本人|还没|选|否|批|给|：|反馈|的(?:原话|意见|要求|规矩))|他(?:的原话|定的|说)|the user/i

/** What cannot be taken back, or costs money, trust or a colleague's work. */
const GUARDS: RegExp[] = [
    /花钱|花费|付费|充值|付款|退款|扣款|预算|补积分|花积分|OpenRouter|订阅账号|\b(?:spend|paid|billing)\b/i,
    /删|清空|覆盖|重写|\brm\b|drop table|\b(?:delete|overwrite|remove)/i,
    /对外(?:发|材料|素材|请求)|发帖|私信|群发|群里|发布|发邮件|公开|外发|匿名|脱敏|泄露|\b(?:publish|post|public)\b/i,
    /推送|合并|合入|上线|部署|发版|回滚|重启|\b(?:push|deploy|merge|restart|release)/i,
    /密钥|令牌|凭据|密码|私钥|\b(?:token|secret|credential|cookie|api key)/i,
    /生产|线上|真实账号|写库|数据库|迁移|\b(?:prod|production|migration)\b/i,
    /编造|不编|案例|出处|待核|核实|授权|版权|侵权|合规|标注|露骨|医生|诊疗|疗效|卖点|AI ?生成|肖像|未成年|敏感|违规/i,
    /冻结|封禁|封号|不可逆|不能撤回|收不回|别人的(?:文件|改动)/,
]

/** It keeps harm away: about money, deleting, going outside, a push, keys, production, content, or what cannot be undone. */
export const isGuard = (text: string): boolean => holdsBack(text) && GUARDS.some((guard) => guard.test(text))

/** user: said, edited, picked or pinned by the user, or a note of what they said. guard: keeps harm away, in words that forbid or limit. null: worth knowing. */
export function startKind(entry: Judged): 'user' | 'guard' | null {
    if (entry.origin !== 'agent' || entry.pinned || FROM_THE_USER.test(entry.text)) return 'user'
    return isGuard(entry.text) ? 'guard' : null
}

/**
 * ~/.matemind-v2/start-memory.json, read at every start, so a change needs no restart. No file: nothing is held, no one is lean.
 * Nothing in it touches a memory: each one stays as it is, and a search finds it.
 */
export interface StartConfig extends PermitLists {
    /** Out of date, or against a newer word of the user: not carried until the main dialogue takes them off. */
    hold: ReadonlySet<string>
    /** The employees that start lean (below); 'all' = everyone. */
    lean: 'all' | ReadonlySet<string>
    /** Says the same as another one, which is newer and says more: that one is carried. by: its id, or 「file:」 and how the rule in the file begins. */
    replaced: ReadonlyMap<string, string>
    /** A rule of the user about one product, kept as one for everybody: who has that project (projects.ts), and these employees. A line without an employee carries it. */
    only: ReadonlyMap<string, { who: ReadonlySet<string>; project: string | null }>
    /** The employees that also carry what the user said about their projects; 'all' = everyone. */
    projects: 'all' | ReadonlySet<string>
    /** No rule by its label, but it says what the user decided or keeps harm away: carried by a lean start. */
    also: ReadonlySet<string>
    /** The employees that get the few notes about the thing at hand (related.ts); 'all' = everyone. */
    related: 'all' | ReadonlySet<string>
    /** Said after a rule, in brackets: where it and today's work do not agree. The rule itself stays as the user said it. */
    notes: ReadonlyMap<string, string>
    /** Whose words the employee itself writes down (quoted.ts): no judge picks them out of the messages, and no lessons are drawn from what it hands in. */
    ownNotes: ReadonlySet<string>
    /**
     * Lessons are drawn from what employees hand in. Off unless the file says true: it calls a paid model for every delivery.
     * Which memories a delivery used is booked either way.
     */
    deliveryLessons: boolean
    /** A project that is a part of another: what holds for the whole comes with the part, and not the other way round. */
    within: ReadonlyMap<string, string>
}
export const NO_CONFIG: StartConfig = { hold: new Set(), lean: new Set(), replaced: new Map(), only: new Map(), also: new Set(), projects: new Set(), related: new Set(), notes: new Map(), ownNotes: new Set(), deliveryLessons: false, within: new Map(), permits: new Map(), plain: new Set() }

/** Without words of the user it is no permit. */
function readPermit(row: Record<string, unknown>): Permit | null {
    const said = (Array.isArray(row.said) ? row.said as Record<string, unknown>[] : []).flatMap((one) => (typeof one?.at === 'string' && typeof one.words === 'string' && one.words.trim() ? [{ at: one.at, words: one.words.trim() }] : []))
    return said.length ? { said, limit: typeof row.limit === 'string' && row.limit.trim() ? row.limit.trim() : null } : null
}

export function readStartConfig(path: string): StartConfig {
    try {
        if (!existsSync(path)) return NO_CONFIG
        const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
        const rows = (key: string) => (Array.isArray(raw[key]) ? (raw[key] as Record<string, unknown>[]) : []).filter((row) => typeof row?.id === 'string') as (Record<string, unknown> & { id: string })[]
        const names = (value: unknown) => new Set((Array.isArray(value) ? value : []).filter((one): one is string => typeof one === 'string'))
        return {
            hold: new Set(rows('hold').map((row) => row.id)),
            lean: raw.lean === 'all' ? 'all' : names(raw.lean),
            replaced: new Map(rows('replaced').flatMap((row) => (typeof row.by === 'string' ? [[row.id, row.by] as const] : []))),
            only: new Map(rows('only').flatMap((row) => { const who = names(row.for), project = typeof row.project === 'string' ? row.project : null; return who.size || project ? [[row.id, { who, project }] as const] : [] })),
            projects: raw.projects === 'all' ? 'all' : names(raw.projects),
            notes: new Map(rows('notes').flatMap((row) => (typeof row.note === 'string' ? [[row.id, row.note] as const] : []))),
            related: raw.related === 'all' ? 'all' : names(raw.related),
            ownNotes: names(raw.ownNotes),
            deliveryLessons: raw.deliveryLessons === true,
            within: new Map(Object.entries((raw.within ?? {}) as Record<string, unknown>).filter((one): one is [string, string] => typeof one[1] === 'string')),
            also: new Set(rows('also').map((row) => row.id)),
            permits: new Map(rows('permits').flatMap((row) => { const permit = readPermit(row); return permit ? [[row.id, permit] as const] : [] })),
            plain: new Set(rows('plain').map((row) => row.id)),
        }
    } catch (error) {
        console.error(`[v2 memory] ${path} cannot be read, everything is carried:`, error instanceof Error ? error.message : error)
        return NO_CONFIG
    }
}

export const isLean = (config: StartConfig, employee: string | undefined): boolean => config.lean === 'all' || (!!employee && config.lean.has(employee))
export const hasProjects = (config: StartConfig, employee: string | undefined): boolean => !!employee && isLean(config, employee) && (config.projects === 'all' || config.projects.has(employee))
export const hasRelated = (config: StartConfig, employee: string | undefined): boolean => !!employee && isLean(config, employee) && (config.related === 'all' || config.related.has(employee))

/**
 * A lean start: what the user said, whatever its level, and what keeps harm away. Each thing once, and only where
 * it holds. The rest is looked up. Without the one that stands in its place, a rule is carried itself: none of the user's is lost by a wrong list.
 * inFile: does the rules file have a rule that begins so? projects: those of the employee; null = not known, then a rule about one is carried.
 */
export function leanStart(entries: StoredEntry[], config: StartConfig, employee: string | undefined, inFile: (head: string) => boolean, projects: readonly string[] | null = null): StoredEntry[] {
    const mine = entries.filter((entry) => {
        if (config.hold.has(entry.id)) return false
        const only = config.only.get(entry.id)
        if (only && employee && !only.who.has(employee) && !(only.project && (projects === null || projects.includes(only.project)))) return false
        return entry.origin !== 'agent' || entry.pinned || config.also.has(entry.id) || (entry.maturity === 'principle' && startKind(entry) !== null)
    })
    const here = new Set(mine.map((entry) => entry.id as string))
    const stands = (id: string, seen: string[] = []): boolean => {
        const by = config.replaced.get(id)
        if (!by) return here.has(id)
        return !seen.includes(id) && (by.startsWith('file:') ? inFile(by.slice(5)) : stands(by, [...seen, id]))
    }
    return mine.filter((entry) => { const by = config.replaced.get(entry.id); return !by || !(by.startsWith('file:') ? inFile(by.slice(5)) : stands(by, [entry.id])) })
}

/** Projects the employee works on whose rules did not come along. The search gives all of them for these words (tools.ts). */
export const lookUpProjects = (names: readonly string[]): string => `${names.join('、')} 的规矩这次没带。要做到它们的事，先用 memory_search 搜「${names[0]} 规矩」这样的词。`

/**
 * The search matches words, not meaning, when there is no model for it: say which words. Without a number: it stands in the system prompt,
 * and one note more changed it, so a session that woke wrote its whole conversation to the prompt cache again.
 */
export const LOOK_UP = '还有一些经验没带上。动手前先用 memory_search 搜，一次一两个词，用原词：项目名、功能名、文件名、报错里的词。花钱、删除、推送、对外发送、动生产数据之前也搜一次。搜不到就换个词。搜到的经验是线索，不等于用户同意：这几样要他本人对这件事说过。'
