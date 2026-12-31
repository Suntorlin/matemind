import type { EmployeePlugin } from '@matemind/protocol/v2'
import { fromHub, hubInEnglish, inTwo, tell } from '@/i18n/runtime'
import { READ_MS, Silent, WRITE_MS, answered } from '@/lib/silence'
import type { Work } from './steps'
import { API_V2_BASE, DANGER_RULE, HANG_RULES, LINE_KINDS, REOPENS, V2_ROUTES, cannotRun, modelName, type GoneAsk, type ItemStanding, type SaidBefore, type V2Body, type V2Response, type V2RouteName } from '@matemind/protocol/v2'
import type {
    AgentState,
    Attachment,
    Conversation,
    Decision,
    DeliveryRef,
    Employee,
    EmployeeConfig,
    EmployeeDetail,
    GalleryCell,
    HomeData,
    IdentityFile,
    InboxEntry,
    InboxGroup,
    Item,
    ItemDetail,
    MeOverview,
    MemoryAsk,
    MemoryEntry,
    MemoryFacet,
    MemoryOverview,
    MemorySearchResult,
    NowBlock,
    Report,
    RunNode,
    RunTreeItem,
    Runtime,
    Schedule,
    ScheduleOverview,
    ScheduleRun,
    SettingsData,
    Turn,
} from './model'
import { goneStaff } from './gone'
import { TEXTURES_ORDER, counted, isSystemIssue, isYours, isUnstarted, pauseLine, pauseText } from './model'
import { NoAnswer, SourceError, noSuch, tooLong, type DataSource } from './source'
import { cutBackground, withGroups } from './together'
import type { ItemGroup, Lost } from './desk'
import { draftFromSentence } from './draft'
import { spaced } from '../kit/words'
import { Reads, hintsOf, touch, type Hint } from './reads'
import { localZone, momentWords, nextWords, scheduleWhen, ONCE } from './scheduleTime'
import { RUNS_MAX } from './scheduleRuns'
import { EVENT_LABEL, ONLY_HINTS, type EventNames } from './events'

type Resp<N extends V2RouteName> = V2Response<N>
type InboxItemV2 = Resp<'inboxList'>['items'][number]
type ItemSummaryV2 = Resp<'itemList'>['items'][number]
type LineNodeV2 = Resp<'itemGet'>['tree']
type DeliveryV2 = Resp<'itemGet'>['deliveries'][number]
type MemoryEntryV2 = Resp<'memoryGet'>['entry']
type EmployeeCardV2 = Resp<'employeeList'>['items'][number]
type ScheduleV2 = Resp<'scheduleList'>['items'][number]

export { scheduleWhen }

/* ----------------------------------------------------------------- helpers */

const rid = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)

/**
 * The words of a refused call for the page. The hub gives a message and what to do next. A half in English is for a
 * session, not for the user; a text over a limit comes as the list of a checker and says only how long it may be.
 */
export function refusalWords(message: string, next?: string): string {
    const zh = (t: string) => /[一-鿿]/.test(t), end = (t: string) => t.replace(/[。.\s]+$/, '')
    if (message.startsWith('[')) try {
        const long = (JSON.parse(message) as { code?: string; maximum?: number; origin?: string; type?: string }[]).find((i) => i.code === 'too_big' && (i.origin ?? i.type) === 'string')
        if (long) return tooLong(long.maximum!)
    } catch { /* not such a list */ }
    // The trial freeze: the same words wherever it says no.
    if (message.includes('试用冻结期')) return '还在试用，员工先都暂停着，等你放开'
    if (!next || (zh(message) && !zh(next))) return fromHub(message)
    return zh(next) && !zh(message) ? fromHub(next) : `${end(fromHub(message))}（${end(fromHub(next))}）`
}

/** The minute of a change, for a sentence that says who changed what: 「18:57」, on another day 「12-24 18:57」. */
export function minuteOf(ts: number, now = Date.now()): string {
    const d = new Date(ts), two = (n: number) => String(n).padStart(2, '0'), time = `${two(d.getHours())}:${two(d.getMinutes())}`
    return d.toDateString() === new Date(now).toDateString() ? time : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${time}`
}
/** What became of a question that is not there any more, from what the hub has on record. What it does not know is left out. */
export function goneWords(g: Omit<GoneAsk, 'id'>, who?: string): string {
    if (!g.reportId) return '服务器上没有这道题了'
    if (g.title === null) return '这道题所在的报告已经删掉了'
    if (!g.updatedAt) return '报告里没有这道题'
    return who ? `${who} ${minuteOf(g.updatedAt)} 更新了报告，里面没有这道题了` : `报告 ${minuteOf(g.updatedAt)} 更新过，里面没有这道题了`
}
/** What the user answered to the same question in another report. */
/** A question that went by itself: the hub says why, beside the contract. */
const wentBy = (x: { state: string }) => { const { why } = x as { why?: string }; return x.state === 'closed' && why ? { lost: { why: fromHub(why) } } : {} }
export const saidWords = (s: SaidBefore) => { const at = minuteOf(s.at), title = cleanTitle(s.title), said = s.answer.length > 40 ? `${s.answer.slice(0, 40)}…` : s.answer; return s.picked ? `你 ${at} 在《${title}》里选了「${said}」` : `你 ${at} 在《${title}》里说了「${said}」` }
/** What the user should know before they choose: only what they answered to the same question in another report. What they wrote in the dialogue leaves no mark on a card. */
export const hintOf = (a: { said?: SaidBefore }) => (a.said ? saidWords(a.said) : undefined)
/** What that means for what the user just did. */
const NOT_KEPT: Partial<Record<V2RouteName, string>> = { askAnswer: '你的选择没记下', askMute: '规矩没有立', askReopen: '什么都没有撤' }
/** The hub answers in English that it does not have it: the thing by its name. The first that fits. */
const THINGS: [RegExp, string][] = [[/^report/, '这份报告'], [/^employee/, '这位员工'], [/^memory/, '这条记忆'], [/^schedule/, '这个定时'], [/^(?:item|line)/, '这件事'], [/^conversation/, '这段对话'], [/^inbox/, '这条提醒']]

/** "刚刚", "5 分钟前", "09:10", "昨天", "周一", "12-18". */
export function when(ts: number | null | undefined, now = Date.now()): string {
    if (!ts) return ''
    const d = now - ts
    if (d < 60_000) return '刚刚'
    if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟前`
    const a = new Date(ts)
    const b = new Date(now)
    const sameDay = a.toDateString() === b.toDateString()
    const hhmm = `${String(a.getHours()).padStart(2, '0')}:${String(a.getMinutes()).padStart(2, '0')}`
    if (sameDay) return hhmm
    const y = new Date(now - 86_400_000)
    if (a.toDateString() === y.toDateString()) return '昨天'
    if (d < 6 * 86_400_000) return `周${'日一二三四五六'[a.getDay()]}`
    return `${String(a.getMonth() + 1).padStart(2, '0')}-${String(a.getDate()).padStart(2, '0')}`
}

/** How long something has waited, as a duration: 「5 分钟」「2 小时」「3 天」. when() gives a time of day after an hour, so 「等了 02:42」 read wrong. */
export function waited(ts: number, now = Date.now()): string {
    const d = Math.max(0, now - ts)
    if (d < 60_000) return '不到 1 分钟'
    if (d < 3_600_000) return `${Math.floor(d / 60_000)} 分钟`
    if (d < 86_400_000) return `${Math.floor(d / 3_600_000)} 小时`
    return `${Math.floor(d / 86_400_000)} 天`
}

function textureOf(id: string, avatar: string | null): EmployeeDetail['texture'] {
    if (avatar && (TEXTURES_ORDER as readonly string[]).includes(avatar)) return avatar as EmployeeDetail['texture']
    let h = 0
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
    return TEXTURES_ORDER[h % TEXTURES_ORDER.length]
}

/** The card cuts the role at 80 characters. Editing a cut text would lose its end, so read the whole line from SOUL.md. */
export function wholeRole(role: string | null, soul: string): string | null {
    if (!role?.endsWith('…')) return role
    const head = role.slice(0, -1)
    const line = soul.split('\n').find((l) => l.includes(head))
    return line ? line.slice(line.indexOf(head)).trim() : role
}

const CARD_STATE: Record<EmployeeCardV2['state'], AgentState> = { idle: 'done', working: 'busy', waiting_user: 'wait', offline: 'off', paused: 'off' }

/** A helper, or the dialogue of an employee. They are no items, so they stand in none of the four. */
function lineState(status: string, paused: boolean): AgentState {
    if (paused && status !== 'closed' && status !== 'failed') return 'off'
    switch (status) {
        case 'blocked': return 'wait'
        case 'failed': return 'stuck'
        case 'delivered': return 'wait'
        case 'closed': return 'done'
        default: return 'busy'
    }
}

/** 小哈 answers it at once: the hub holds the item so that no employee starts on it. For the user it does not stand still. */
const isQuick = (s: { pauseReason?: string | null }) => s.pauseReason === 'quick'
const isHeld = (s: { paused: boolean; pauseReason?: string | null }) => s.paused && !isQuick(s)

/** Where it stands, as the hub says (hub lines/standing.ts). An older hub does not say it: then it is only over or not. */
const standing = (s: ItemSummaryV2): ItemStanding => s.standing ?? (s.line.status === 'closed' || s.line.status === 'failed' ? { place: 'none', out: 'over' } : { place: 'doing' })
const STUCK_WORDS = { unopened: () => '交出去了，还没人开工', start: () => '会话起不来', quiet: (since: number) => `卡住 ${waited(since)}了` } as const
export const hangWords = (h: { why: keyof typeof STUCK_WORDS; since: number }) => STUCK_WORDS[h.why](h.since)

const waitWords = (w: NonNullable<ItemStanding['waits']>, late: boolean) => (late ? `还没等到${w.who}：${w.what}` : `在等${w.who}：${w.what}`)

export function lineStatusLine(s: ItemSummaryV2): string {
    // Over is over, also with a hold left on it.
    if (s.line.status === 'closed') return '做完了'
    if (s.line.status === 'failed') return '没做成'
    const at = standing(s), delivered = s.line.status === 'delivered'
    if (at.place === 'ask') return at.stuck ? `等你定，也${hangWords(at.stuck)}` : '等你定'
    if (at.place === 'stuck') return hangWords(at.stuck!)
    if (at.waits) return waitWords(at.waits, at.place === 'given')
    if (isQuick(s)) return !delivered ? '等小哈回答' : s.lastDelivery ? `小哈答的：${firstLine(s.lastDelivery.text, 24)}` : '小哈答了'
    // Then paused, with its reason, the same line 运行情况 shows.
    if (s.paused) return pauseLine((s as { pauseReason?: string | null }).pauseReason)
    // A noted item belongs to its owner (主管 when nobody was picked, AD-35) and has not started.
    if (at.out === 'noted') return `先记下，归${s.employeeName ?? '主管'}，还没开工`
    if (at.place === 'given') return !delivered ? s.line.status === 'blocked' ? '在等你' : '答完了，等你说' : s.lastDelivery ? `交了：${firstLine(s.lastDelivery.text, 24)}，等你看` : '交了，等你看'
    if (at.out === 'seen') return '看过了'
    if (at.out === 'over' && s.line.kind === 'main') return '收起来了，说一句就回来'
    if (at.out === 'passed') return '交给派它的员工了'
    if (at.place === 'none') return delivered ? '交了，等你看' : '' // 挂起, and nothing of it had to be stopped
    if (s.line.status === 'opening') return '正在开工'
    if (delivered) return '在接着做'
    // Running with no session: the session quit and the hub is starting it again, or will mark the line failed
    // after a few tries. Resident lines may sit without a session.
    if (!s.line.currentSessionId && s.line.kind !== 'main' && s.line.kind !== 'key') return '断了，正在重新接上'
    return s.activeChildCount > 0 ? `在做，开着 ${s.activeChildCount} 个帮手` : '在做'
}

const firstLine = (t: string, n = 60) => {
    const one = t.split('\n').find((l) => l.trim()) ?? ''
    const clean = one.replace(/^#+\s*/, '').trim()
    return clean.length > n ? `${clean.slice(0, n)}…` : clean.replace(/[：:，,。；;]+$/, '')
}

/**
 * A title people can scan. Work moved from the old system carries a whole brief as its title, in 【】:
 * 【the title】 → the title · 【tag，more】rest → tag：rest · a 【】 that only holds a link is dropped · an open 「（…」 tail is cut.
 */
export function cleanTitle(title: string): string {
    let t = title.trim()
    const m = /^【([^】]*)】?\s*([\s\S]*)$/.exec(t)
    if (m) {
        const tag = m[1].trim(), rest = m[2].trim()
        t = !rest ? tag : !tag || /https?:/.test(tag) ? rest : `${tag.split(/[，,。；;]/)[0]}：${rest}`
    }
    t = t.replace(/[（(][^）)]*(?:…|\.\.\.)$/, '').replace(/[。；;，,\s]+$/, '')
    return t || title.trim()
}

function itemSide(s: ItemSummaryV2): Item['side'] {
    const { place, out } = standing(s)
    if (place === 'doing') return 'team'
    if (place !== 'none') return place
    if (out === 'over') return 'done'
    if (out === 'seen' || out === 'passed') return 'seen'
    // 挂起 and 暂停 take it off the four (screens: isSnoozed, isPaused). What it is under that says what can be done with it.
    return out === 'noted' || (s.line.status === 'opening' && s.line.kind !== 'main') ? 'note' : s.paused ? 'team' : 'given'
}
const STATE_OF: Record<Item['side'], AgentState> = { ask: 'wait', stuck: 'stuck', given: 'wait', team: 'busy', note: 'done', done: 'done', seen: 'done' }

/** 归档 is no more. What was put away with it and never closed reads as closed; 重启 lets the mark go. */
const putAway = (i: Item, archived: boolean): Item => (archived && i.side !== 'done' && !i.resident /* the hub looks if words came after it */ ? { ...i, side: 'done', state: 'done', status: '关了' } : i)

/** mains: employee id → its main line. */
function toItem(s: ItemSummaryV2, mains?: Map<string, string>): Item {
    const main = mains?.get(s.employeeId ?? ''), side = itemSide(s), at = standing(s)
    // A run that is over was over when it handed in. The system closes it later, and that is no news.
    const last = s.schedule && s.lastDelivery && side !== 'team' ? s.lastDelivery.createdAt : s.lastActivityAt
    return {
        id: s.line.id,
        title: isMachineTitle(s.title) ? untitledLine(s.line.kind, s.employeeName ?? '') : s.line.kind === 'main' ? fromHub(s.title) : cleanTitle(cutBackground(s.title).text),
        ...(s.line.kind === 'main' ? { resident: true as const } : {}),
        status: lineStatusLine(s),
        employeeId: s.employeeId,
        state: s.line.status === 'failed' ? 'stuck' : isHeld(s) && side !== 'done' ? 'off' : STATE_OF[side],
        side,
        ...(at.stuck ? { hangs: { line: at.stuck.lineId, why: at.stuck.why, since: at.stuck.since } } : {}),
        ...(at.waits ? { waits: true } : {}),
        ...(s.busy && side !== 'done' ? { running: true } : {}),
        ...(at.resultAt === undefined ? {} : { resultAt: at.resultAt }),
        notedAt: side === 'note' ? when(s.line.createdAt) : undefined,
        paused: isHeld(s),
        ...(isQuick(s) ? { quick: true } : { pauseReason: s.pauseReason ?? undefined }),
        updatedAt: last,
        when: when(last),
        createdAt: s.line.createdAt,
        reopens: s.line.status !== 'failed' && (REOPENS.includes(s.line.kind) || s.line.kind === 'main'),
        handedIn: s.line.status === 'closed' || (s.line.status === 'delivered' && (at.place === 'given' || at.out === 'seen' || at.out === 'passed')) || undefined,
        ...(s.asleep ? { asleep: true } : {}),
        // The time is over and nothing came: that is why it is here, not what it said before.
        last: at.waits && at.place === 'given' ? waitWords(at.waits, true) : s.conclusion ?? (s.lastDelivery ? cleanTitle(firstLine(s.lastDelivery.text, 80)) : undefined),
        ...(s.schedule ? { schedule: s.schedule } : {}),
        ...(s.helper ? { helper: s.helper } : {}),
        migrated: (s as { legacyRef?: string | null }).legacyRef ? true : undefined,
        // A parent that is not the owner's main line = handed over. The hub moves the parent with the owner now (T9), so the same
        // parent says nothing: isHanded then reads the owner. Moved work on a draft hold cannot be told until the hub says it.
        handed: s.line.parentId && main && s.line.parentId !== main ? true : undefined,
    }
}

function toDeliveryRef(d: DeliveryV2): DeliveryRef {
    return {
        id: d.id,
        title: firstLine(d.text, 40) || '交付',
        kind: d.reportId ? 'report' : d.links.length ? 'link' : 'result',
        when: when(d.createdAt),
        at: d.createdAt,
        reportId: d.reportId,
        url: d.links[0] ?? null,
        sub: d.acceptance === 'accepted' ? '你收下了' : d.acceptance === 'rejected' ? '你打回了' : undefined,
    }
}

/** The question alone, of 「哪种风格？选好后我再动笔…」. */
const headline = (text: string) => { const line = text.trim().split('\n')[0]!, m = /^(.{3,}?[？?])(.*)$/.exec(line); return m && !/[？?]/.test(m[2]!) && !/^\s*[（(」』”"]/.test(m[2]!) ? m[1]! : line }

/** Undefined: no question, or one the user has nothing more to do with (不用定了, or it was taken back), which has no answer to show. */
function inboxDecision(i: InboxItemV2): Decision | undefined {
    if (i.kind !== 'decision' || i.status === 'dismissed' || (i.status === 'done' && !i.payload.answer)) return undefined
    return {
        id: i.id,
        // The background its employee wrote behind the question is not the question.
        question: headline(i.payload.question),
        options: i.payload.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended ?? false })),
        // Only a done item counts as answered: after 撤销 (reopen) the hub keeps the old answer on an open item.
        answer: i.status === 'done' && i.payload.answer ? i.payload.options.find((o) => o.id === i.payload.answer)?.label ?? i.payload.answer : undefined,
    }
}

const GROUP_OF: Record<InboxItemV2['kind'], InboxGroup> = { decision: 'reply', violation: 'reply', fault: 'stuck', delivery: 'done', digest: 'done' }

/** Who asked, in words: a raw source (memory:promote:<id>, line:<id>) never shows (no raw values). */
export function sourceLine(source: string): string {
    if (source.startsWith('memory:conflict:')) return '两条记忆说法冲突，要你定留哪条'
    if (source.startsWith('memory:conflicts:')) return '几组记忆说法冲突，要你定怎么留'
    if (source.startsWith('memory:promote:')) return '一条经验要不要升为原则'
    if (source.startsWith('memory:facet_value:')) return '记忆里出现了新的分面值'
    if (source.startsWith('memory:layer:')) return '记忆里出现了新的一层'
    if (source.startsWith('memory:domain:')) return '记忆里出现了新的领域'
    if (source.startsWith('memory:')) return '记忆要你定'
    return ''
}

/** The cards of a schedule: the one of its bad runs (hub monitor/runs.ts), and the hand-ins (hub lines/runReports.ts). */
const SCHEDULE_CARD = /^(?:rule:watch\.run_watchdog|delivery):schedule:([^:]+)/

/** itemOf: the item a line belongs to that is none itself. */
export function toInbox(i: InboxItemV2, itemOf: Record<string, string> = {}): InboxEntry {
    const hang = i.kind === 'fault' && HANG_RULES.includes(i.payload.ruleKey)
    const schedule = SCHEDULE_CARD.exec(i.dedupeKey ?? '')?.[1]
    const ctx = (() => {
        switch (i.kind) {
            case 'decision': return i.payload.question === i.title ? sourceLine(i.payload.source) : i.payload.question
            case 'delivery': return firstLine(i.payload.excerpt, 50)
            case 'violation': return `和你说过的「${i.payload.principle}」对不上`
            case 'fault': return firstLine(i.payload.detail, 50)
            case 'digest': return i.payload.digest === 'morning' ? '晨报 · 点开看昨晚交了什么' : '每日体检'
        }
    })()
    const to = (() => {
        // every row goes into its item (a report opens there on its own page); a row with no item opens
        // in place. Faults and memory decisions no longer jump to 运行情况 or 记忆.
        const report = (i.kind === 'delivery' || i.kind === 'digest') && i.payload.reportId ? i.payload.reportId : undefined
        // A hand-in opens its item at the newest answer: more may have come after the card.
        // It named its own report, and the card opened another page.
        const pinned = i.kind === 'delivery' ? undefined : report
        // A fault or a decision may name its line only in target / source ('line:<id>').
        const named = i.kind === 'fault' ? /^line:(.+)$/.exec(i.payload.target)?.[1] : i.kind === 'decision' ? /^line:(.+)$/.exec(i.payload.source)?.[1] : undefined
        const line = i.lineId ?? named
        if (line) return { kind: 'item' as const, id: line, ...(pinned ? { report: pinned } : {}) }
        if (report) return { kind: 'report' as const, id: report }
        // A run that never came up has no item: the schedule lists its runs.
        if (schedule) return { kind: 'schedule' as const, id: schedule }
        // The user puts it right in 设置 (hub/src/index.ts writes this one).
        if (i.kind === 'fault' && (i.payload.ruleKey === 'backup' || i.payload.ruleKey === 'cleanup')) return { kind: 'url' as const, url: `/me/settings?g=${i.payload.ruleKey === 'cleanup' ? 'data' : 'backup'}` }
        return null
    })()
    // Some hub items repeat the title at the start of the detail; then the second line says nothing new.
    const head = i.title.slice(0, 12)
    // A machine ref (machine:<id>, issue:<id>) says nothing to a person, so the line stays empty then.
    const ctxLine = ctx && head && ctx.startsWith(head) ? '' : ctx
    // A row with nowhere to go opens in place with everything the hub said (it said 「没有更多内容了」).
    const STAT: Record<string, string> = { interruptions: '打扰', reworks: '返工', stuck: '卡住', heals: '自愈', idleRules: '空转的规则' }
    const detail = [
        i.kind === 'fault' ? i.payload.detail : i.kind === 'violation' ? `依据：${i.payload.evidence}` : '',
        i.kind === 'digest' ? Object.entries(i.payload.stats).map(([k, v]) => `${STAT[k] ?? k} ${v}`).join(' · ') : '',
    ].map((x) => x.trim()).filter(Boolean)
    return {
        detail,
        ...(hang ? { hang } : {}), ...(schedule ? { schedule } : {}), ...(i.kind === 'delivery' ? { handIn: true } : {}), ...(i.lineId ? { item: itemOf[i.lineId] ?? i.lineId } : {}),
        // One that could not start is over or held: there is no session to let go.
        ...(hang && i.lineId && i.kind === 'fault' && i.payload.ruleKey !== 'spawn_failed' ? { release: i.lineId } : {}),
        id: i.id,
        group: GROUP_OF[i.kind],
        employeeId: i.employeeId,
        state: i.kind === 'fault' ? 'stuck' : i.kind === 'decision' || i.kind === 'violation' ? 'wait' : 'done',
        // Its title says 连续 N 次 itself; the count is how often it was told.
        say: i.count > 1 && !(schedule && i.kind === 'fault') ? `${i.title}（${i.count} 次）` : i.title,
        ctx: ctxLine,
        when: when(i.updatedAt),
        brief: i.kind === 'digest',
        decision: inboxDecision(i),
        to,
        createdAt: i.createdAt,
    }
}

function facetOf(m: MemoryEntryV2): MemoryFacet {
    const kind = m.facets.kind?.[0]?.value ?? m.facets.type?.[0]?.value ?? ''
    if (/原则|principle/.test(kind)) return '原则'
    if (/审美|taste|aesthetic/.test(kind)) return '审美'
    if (/习惯|habit/.test(kind)) return '习惯'
    if (/事实|fact/.test(kind)) return '事实'
    // No kind facet: the maturity says it (facets.maturity, denormalized as m.maturity). fact was read as 经验 before.
    const maturity = String(m.facets.maturity?.[0]?.value ?? m.maturity ?? '')
    if (/principle|原则/.test(maturity)) return '原则'
    if (/fact|事实/.test(maturity)) return '事实'
    return '经验'
}

function addressOf(m: MemoryEntryV2, names: Map<string, string>): { address: MemoryEntry['address']; label: string } {
    const c = m.coordinates
    const parts: string[] = []
    let address: MemoryEntry['address'] = { kind: 'you' }
    if (c.employee) {
        address = { kind: 'employee', id: c.employee }
        parts.push(names.get(c.employee) ?? c.employee)
    }
    if (c.domain) {
        if (!c.employee) address = { kind: 'domain', name: domainName(c.domain) }
        parts.push(`领域 ${domainName(c.domain)}`)
    }
    if (c.item) parts.push(`事项 ${c.item}`)
    if (parts.length === 0) parts.push('你')
    return { address, label: parts.join(' › ') }
}

function srcOf(ref: string): { label: string; to: MemoryEntry['srcRefs'][number]['to'] } {
    const [k, id] = ref.split(':', 2)
    if (k === 'report') return { label: '报告', to: { kind: 'report', id } }
    if (k === 'line') return { label: '事项', to: { kind: 'item', id } }
    if (k === 'decision') return { label: '你定的', to: null }
    if (k === 'session') return { label: '对话', to: null }
    // Migrated from v1 (legacy:v1:<uuid>): the id means nothing to a person.
    if (k === 'legacy') return { label: '从旧版迁来', to: null }
    // Any other machine ref (kind:id) is not shown as is.
    if (id !== undefined && /^[a-z_]+$/.test(k)) return { label: '其他来源', to: null }
    return { label: ref, to: null }
}

function toMemory(m: MemoryEntryV2, names: Map<string, string>, versions: MemoryEntryV2[] = []): MemoryEntry & { lastUsedAt?: number; replaced?: boolean } {
    const { address, label } = addressOf(m, names)
    const srcRefs = m.sourceRefs.map(srcOf)
    const origin = { user_said: '你说的', user_edit: '你写的', material: '从你给的资料里来', decision: '你定的', agent: '员工自己总结的' }[m.origin] ?? '没记下来源'
    const more = m as MemoryEntryV2 & { lastUsedAt?: number | null; blockedCount?: number } // not in the contract yet: read when the hub sends them
    const all = [m, ...versions.filter((v) => v.version !== m.version)].sort((a, b) => b.version - a.version)
    return {
        id: m.id,
        text: m.text,
        facet: facetOf(m),
        topic: m.facets.topic?.[0]?.value,
        address,
        addressLabel: label,
        src: `${origin}，${when(m.createdAt)} 记下`,
        srcRefs: srcRefs.length ? srcRefs : [{ label: origin, to: null }],
        uses: m.status === 'superseded' ? '被新的一条取代了' : m.status === 'archived' ? '停用了，后台没记下原因' : m.maturity === 'principle' || m.pinned ? '每次开工都带上' : '做到相关的事才去查',
        pinned: m.pinned,
        counts: { mentioned: m.support, carried: m.recallCount, used: m.usedCount, ...(more.blockedCount === undefined ? {} : { blocked: more.blockedCount }) },
        ...(more.lastUsedAt ? { lastUsedAt: more.lastUsedAt } : {}),
        ...(m.status === 'superseded' ? { replaced: true } : {}),
        stage: m.status === 'candidate' ? 'candidate' : m.status === 'active' ? 'active' : 'stopped',
        updatedAt: m.updatedAt,
        coordinates: { ...m.coordinates },
        facetTags: Object.fromEntries(Object.entries(m.facets).map(([k, vs]) => [k, vs.map((v) => v.value)])),
        isNew: Date.now() - m.createdAt < 86_400_000,
        versions: all.map((v) => ({
            version: v.version,
            note: `v${v.version}${v === m ? ' · 现在用的' : ''} · ${when(v.updatedAt)}`,
            text: v.text,
            current: v === m,
        })),
    }
}

/** Chapter title line. An employee's chapter carries its resident memory (moved here from the employee page): 常驻 17/20.
 *  The design adds 「30 天用上 N 次」; the hub has no 30-day use count yet, so that part waits. */
export function residentMeta(c: { resident: number; summary: string | null }, card?: { residentUsed: number; residentLimit: number }): string {
    if (card && card.residentLimit > 0) return `常驻 ${card.residentUsed}/${card.residentLimit}`
    return c.summary ?? `常驻 ${c.resident} 条`
}

/** The memory block the hub puts in front of a line's first prompt (「## 记忆（带上了 23 条…」). Not something the user said. */
const MEMORY_BLOCK = /^(?:【实例说明】[^\n]*\n\n)?##\s*记忆（带上了\s*(\d+)\s*条/
/** A line opened by another line starts with 「[trigger] line/<id> <the task>」: the task is what the user gave. */
const TRIGGER = /^\[trigger\]\s+line\/\S+\s*/

/** 「[message] line/<id> thread=<id>」 or 「[trigger] line/<id>」 at the start of a part: routing, not words. */
const ENVELOPE_HEAD = /^\[(?:message|trigger|result|deliver|ask|tell|notice)\](?:\s+from [^\n]*?(?=\s+line\/[\w-]+(?:\s|$)))?\s+line\/[\w-]+(?:\s+(?:reply|thread|delivery)=\S+)*[ \t]*\n?/

/**
 * One round can carry several queued messages, joined by 「\n\n---\n\n」, each with a routing head
 *. Each part becomes the user's own line:
 * the head and a leading 「[user]」 go; 「[decision] a」 (an answer the inbox passed on) reads 「你定了：a」.
 */
/** An answer as the employee gets it (「问题：… 你的决定：…（b）」), in the user's own few words. */
function decided(said: string, labels?: Map<string, string>): string {
    const m = /^问题：([\s\S]*?)\n你的决定：([\s\S]+)$/.exec(said)
    if (!m) return `你定了：${labels?.get(said) ?? said}`
    return `${headline(m[1]!)}\n我定了：${m[2]!.replace(/（[a-z0-9_-]{1,12}）/i, '').replace(/[（(](?:推荐|[^（()）\n]*代价[：:])[^）)\n]*[）)]/, '').trim()}`
}

export function unwrapEnvelope(text: string, optionLabels?: Map<string, string>): string[] {
    const parts = text.split(/\n\n---\n\n/).map((part) => {
        // 【系统代交】: a note to the one who gets it. For the user the words are enough.
        let t = part.replace(ENVELOPE_HEAD, '').replace(/^\[user\]\s*/, '').replace(/^【系统代交】[^\n]*\n+/, '').replace(/\n\(Answer with send kind=result thread=\S+\)\s*$/, '').trim()
        const d = /^\[decision\]\s*(.+)$/s.exec(t)
        if (d) t = decided(d[1].trim(), optionLabels)
        // 「《报告》我定了：问题？ → 选项。」: the report stands below, so only the question and the choice.
        const picks = /^《[^\n]+?》我定了：([\s\S]+)$/.exec(t)?.[1]?.split('\n').map((x) => /^(?:[-\d.、\s]*)(.+?) → (.+?)。?$/.exec(x.trim()))
        if (picks?.length && picks.every(Boolean)) t = picks.map((x) => `${x![1]}\n我定了：${x![2]}`).join('\n')
        return t
    }).filter(Boolean)
    return parts.length ? parts : [text]
}

/**
 * Line messages as the conversation shows them.
 * - The injected memory block is not a turn; its count goes on the next answer as the small 「带上了 N 条记忆」 link.
 * - A trigger message is the task the user gave (compose / 交给员工), so it shows as the user's turn, without the machine ref.
 * - A line message with no sender is also the user's (compose and follow-ups). Messages from another line say so.
 */
const FILES = /\n*Attachments:\n((?:- .+(?:\n|$))+)\s*$/
/** The words, and the files listed after them (attachments.ts describe on the hub). */
export function splitFiles(text: string): [string, { name: string; size: string; url?: string }[]] {
    const m = FILES.exec(text)
    if (!m) return [text, []]
    const files = m[1]!.trim().split('\n').map((l) => { const f = /^- (.+?) \(([^,()]*), (\d+) bytes\)/.exec(l), url = / · (\/api\/v2\/attachments\/att_[a-z0-9]+)$/.exec(l)?.[1]; return { ...(url ? { url } : {}), name: f?.[1] ?? l.slice(2).split(':')[0]!, size: f ? `${Math.max(1, Math.round(Number(f[3]) / 1024))} KB` : '' } })
    return [text.slice(0, m.index).trim(), files]
}

/** Errors the agent wrote down in the place of an answer, where the hub does not mark them. Short: an answer may well start with a quote of one. */
const NO_ANSWER = /^(Failed to authenticate\b|API Error\b|OAuth token (?:has )?expired\b|Invalid API key\b|Please run \/login\b|You've hit your\b[^\n]*\blimit\b|You're out of usage credits\b|Credit balance is too low\b|Prompt is too long\b)/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
/** Whose account an error is about: Codex and Gemini say their name first. */
const whose = (t: string) => /^(Codex|Gemini)\b/.exec(t)?.[1] ?? 'Claude'
/** Why there is no answer, in words. Null: the text is an answer. */
export function noAnswer(text: string, failed?: boolean): string | null {
    const t = text.trim(), it = whose(t), account = `员工用的 ${it} 账号`
    const model = t.length < 800 ? cannotRun(t) : null
    if (model) return `${account}用不了 ${modelName(model)}`
    if (!failed && !(t.length < 800 && NO_ANSWER.test(t))) return null
    if (/model not found|model .{0,60}not (?:supported|exist|available)/i.test(t)) return `${account}用不了这个模型`
    if (/authenticat|OAuth|API key|\/login|\b40[13]\b|not logged in|sign in/i.test(t)) return `${account}登录过期了，要重新登录`
    if (/\brate.?limit/i.test(t) && it !== 'Claude') return `${it} 那边太忙，没接上`
    if (/\blimit\b|usage credits|credit balance|quota/i.test(t)) {
        const m = /resets (\w{3})\w* (\d{1,2})(?:,| at)? (\d{1,2})(?::(\d{2}))?\s*(am|pm)/i.exec(t), month = MONTHS.indexOf(m?.[1]!.toLowerCase() ?? '') + 1
        return `${account}额度用完了${m && month ? `，${month}/${m[2]} ${(Number(m[3]) % 12) + (m[5]!.toLowerCase() === 'pm' ? 12 : 0)}:${m[4] ?? '00'} 恢复` : ''}`
    }
    if (/too long|context/i.test(t)) return '这段对话太长，它读不下了'
    if (/\b(429|529)\b|overload|rate.?limit/i.test(t)) return `${it} 那边太忙，没接上`
    if (/timed? ?out|ECONN|network|connection|fetch failed/i.test(t)) return `和 ${it} 的连接断了`
    return `${it} 那边出错了`
}
/** Codex or Gemini cannot go on by trying again (its login, its quota, the model): then another one is offered. */
export const needsAnother = (raw: string) => cannotRun(raw) !== null || (whose(raw.trim()) !== 'Claude' && /登录过期|额度用完|用不了|logged out|used up its quota|cannot use/.test(noAnswer(raw, true) ?? ''))

/** The head of a message that somebody else than the user sent, and who. */
const FROM = /^\[(ask|tell|message|result|deliver|notice|trigger)\]\s+from ([^\n]*?)\s+line\/[\w-]+(?=\s|$)/
const whoIs = (from: string, names?: Map<string, string>) => (from === 'Matemind' ? '系统' : names?.get(/employee\/([\w-]+)/.exec(from)?.[1] ?? '') ?? '另一位员工')

/** The words with which an item changed hands (hub: scheduler.tellNewOwnerInTx), as a part of a round. */
const HANDED = /^(?:\[notice\][^\n]*\n)?\[Matemind 换人\] employee\/(\S+) -> employee\/(\S+) by=(user|employee)\n([\s\S]*)$/
const handed = (m: { role: string; text: string }) => { const h = m.role === 'agent' ? null : HANDED.exec(m.text); return h && { from: h[1]!, to: h[2]!, byEmployee: h[3] === 'employee', note: h[4]!.split(/(?:^|\n)---\n/)[0]!.trim() } }
/**
 * One round can carry it together with words of the user: each stands for itself. The last words of the one who gave it away come
 * a second or two after it: they belong to what the user said before, so they stand in front of it.
 */
function apartFromHanded<T extends { id: string; role: string; text: string; sessionId?: string | null }>(items: T[]): T[] {
    const each = items.flatMap((m) => {
        if (m.role === 'agent' || !m.text.includes('[Matemind 换人]')) return [m]
        const parts = m.text.split(/\n\n---\n\n/), moves = parts.filter((text) => handed({ role: m.role, text })), rest = parts.filter((p) => !moves.includes(p))
        return moves.length ? [...moves.map((text, i) => ({ ...m, id: i ? `${m.id}-m${i}` : m.id, role: 'system', text })), ...(rest.length ? [{ ...m, id: `${m.id}-w`, text: rest.join('\n\n---\n\n') }] : [])] : [m]
    })
    const out: T[] = [], sessions = new Set<string>()
    let at = -1, gone = new Set<string>()
    for (const m of each) {
        const sid = m.sessionId
        if (handed(m)) { if (at < 0 || !handed(out.at(-1)!)) at = out.length; gone = new Set([...sessions].filter((x) => x !== sid)) }
        else if (at >= 0 && m.role === 'agent' && sid && gone.has(sid)) { out.splice(at++, 0, m); continue }
        if (sid) sessions.add(sid)
        out.push(m)
    }
    return out
}
/** names: employee id → name, for what another employee sent. */
export function toTurns(all: Array<{ id: string; role: string; text: string; sessionId?: string | null; from?: string | null; fromEmployeeId?: string | null; createdAt: number; attachments: Array<{ name: string; size: number }>; waiting?: boolean; job?: boolean; failed?: boolean; colleague?: boolean; roundId?: string | null; about?: { rounds: string[]; toUser: boolean } }>, employeeId: string, optionLabels?: Map<string, string>, names?: Map<string, string>, reports: { id: string; title: string; at: number[] }[] = [], given: { id: string; text: string; at: number; /** 小哈 answered: its id. */ by?: string }[] = [], /** An item, not the dialogue of an employee about many things. */ oneThing = true): Turn[] {
    const turns: Turn[] = [], times: number[] = []
    // Whom this one talks to now, when it is not the user.
    let peer: string | null = null
    // The round was started by a hand-in or a notice, not by the user.
    let late = false
    // The rounds of the user's words this page is about, and whether the round that speaks is about something else. A page without words of the user has nothing to be about.
    let asked = new Set<string>(), other = false
    const hears = (m: { id: string; text: string; roundId?: string | null }) => { asked = new Set([...(goesOn(m.text) ? asked : []), m.roundId ?? m.id]); other = false }
    let carried = 0, before = 0
    // Who had the item then: before the words that handed it over, the one named there. A session belongs to one employee, the one it was started for.
    const items = apartFromHanded(all), had: string[] = [], whoseSession = new Map<string, string>()
    let holder = employeeId
    for (let i = items.length - 1; i >= 0; i--) {
        const h = handed(items[i]!), sid = items[i]!.sessionId
        had[i] = holder
        if (h) { if (sid && !whoseSession.has(sid)) whoseSession.set(sid, h.to); holder = h.from }
    }
    items.forEach((m, i) => { if (m.sessionId) { if (!whoseSession.has(m.sessionId)) whoseSession.set(m.sessionId, had[i]!); had[i] = whoseSession.get(m.sessionId)! } })
    const others: boolean[] = []
    for (const [n, m] of items.entries()) {
        while (times.length < turns.length) times.push(before)
        if (n) others[n - 1] = other
        before = m.createdAt
        // A decision that waits stands at its question on the right, with 撤回. As a page of its own it would hide the last report.
        if (m.waiting && /^《[^\n]*?》我定了：/.test(m.text)) continue
        const mem = MEMORY_BLOCK.exec(m.text)
        if (m.role !== 'agent' && mem) { carried += Number(mem[1]); continue }
        const move = handed(m)
        if (move) {
            const name = (id: string) => names?.get(id) ?? inTwo('员工', 'the employee')
            peer = null
            turns.push({ id: m.id, role: 'me', text: spaced(move.byEmployee ? `${name(move.from)}把这件交给${name(move.to)}了` : `你把这件交给${name(move.to)}了`) + (move.note ? `：${move.note}` : ''), files: [], moved: move.from, ...(m.waiting ? { waiting: true } : {}) })
            continue
        }
        // The files stand at the end of the text, as a list with their places on the disk: that list is for the employee.
        const [said, listed] = splitFiles(m.text), files = [...m.attachments.map((a) => ({ name: a.name, size: `${Math.round(a.size / 1024)} KB` })), ...listed]
        // Between employees: a step on the page of what the user asked. One round can carry words of the user too, so part by part.
        const heads = m.role !== 'agent' && (m.colleague || m.role === 'system') ? said.split(/\n\n---\n\n/).map((text) => ({ text, head: FROM.exec(text) })) : []
        if (heads.some((x) => x.head)) {
            let mine = false, gave = false, who = ''
            heads.forEach(({ text, head }, i) => {
                const id = heads.length > 1 ? `${m.id}-${i}` : m.id, last = turns.at(-1), words = cutBackground(unwrapEnvelope(text, optionLabels).join('\n\n'))
                // A line across the words of the other one is no new message.
                if (!/^\[\w+\]\s/.test(text) && i && last?.role === 'peer') { last.text += `\n\n${text}`; return }
                if (!head || head[1] === 'trigger') { mine = true; turns.push({ id, role: 'me', ...words, files: i === heads.length - 1 ? files : [], ...(head ? { from: whoIs(head[2]!, names) } : {}) }); return }
                who = whoIs(head[2]!, names)
                const way = head[1] === 'result' || head[1] === 'deliver' ? 'gave' : head[1] === 'ask' ? 'asked' : 'said'
                if (way === 'gave' || head[1] === 'notice') gave = true
                turns.push({ id, role: 'peer', who, way, text: words.text })
            })
            // What this one says then is a step too when it answers the other one. When the other one only hands in, or the user spoke
            // as well, the words are for the user: the answer to what they asked is most often there.
            peer = mine || gave ? null : who
            if (mine) hears(m)
            else {
                // From before the hub knew it: in an item all but a notice is taken to be about the item; the dialogue of an employee can be about anything.
                const { rounds = [], toUser = oneThing && heads.some((x) => x.head && x.head[1] !== 'notice') } = m.about ?? {}
                // It asks the user, or hands in to them: that counts too, unless it is known to be about other words of theirs.
                other = asked.size > 0 && !rounds.some((r) => asked.has(r)) && (rounds.length > 0 || !toUser)
            }
            late = gave && !mine
            continue
        }
        // compose / 交给员工 arrive as role=line with no sender: the user said them.
        // What the user picked is queued by the system for them.
        if (m.role === 'user' || (m.role === 'system' && /^(?:\[user\]\s*)?\[decision\]/.test(m.text)) || (m.role === 'line' && (!m.from || TRIGGER.test(m.text)))) {
            const parts = unwrapEnvelope(said, optionLabels)
            peer = null
            late = false; hears(m)
            parts.forEach((part, i) => {
                // The list of files may also stand between the words and what was put under them.
                const { text: own, background } = cutBackground(part), [text, more] = background ? splitFiles(own) : [own, []]
                turns.push({ id: parts.length > 1 ? `${m.id}-${i}` : m.id, role: 'me', text, files: [...more, ...(i === parts.length - 1 ? files : [])], ...(background ? { background } : {}), ...(m.waiting ? { waiting: true } : {}), ...(m.job ? { job: true } : {}) })
            })
            continue
        }
        if (peer && m.role === 'agent' && !m.failed && !noAnswer(m.text)) { turns.push({ id: m.id, role: 'peer', who: peer, way: 'told', text: m.text }); continue }
        // Another employee, or the system: a question to this one, so it opens a page like the user's own, and says who asks.
        if (m.role === 'line') { late = false; hears(m); turns.push({ id: m.id, role: 'me', ...cutBackground(unwrapEnvelope(said, optionLabels).join('\n\n')), files, from: (m.fromEmployeeId && names?.get(m.fromEmployeeId)) || '另一位员工' }); continue }
        const why = m.role === 'agent' ? noAnswer(m.text, m.failed) : null
        turns.push({ id: m.id, role: 'agent', employeeId: m.from ?? had[n]!, when: when(m.createdAt), text: why ? '' : m.text, blocks: [], memories: carried, state: why ? 'stuck' : 'done', ...(why ? { error: why, raw: m.text } : {}), ...(late ? { late: true as const } : {}), ...(late && other ? { aside: 'other' as const } : {}) })
        carried = 0
    }
    others.push(other)
    while (times.length < turns.length) times.push(before)
    // Words with more words right behind them were said on the way; so was what the tools of a session put into the dialogue.
    turns.forEach((t, i) => { if (t.role === 'agent' && !t.error && (turns[i + 1]?.role === 'agent' || TOOL_WORDS.test(t.text))) t.aside ??= 'step' })
    // A report stands with the answer of the question it was written for, also when the words do not name it.
    for (const r of reports) for (const at of new Set(r.at)) {
        const next = turns.findIndex((t, i) => opens(t) && times[i]! > at), end = next < 0 ? turns.length : next
        const t = turns.slice(0, end).findLast((x) => x.role === 'me' || (x.role === 'agent' && !x.error))
        if (t?.role === 'agent' && !t.blocks.some((b) => b.kind === 'report' && b.reportId === r.id)) t.blocks.push({ kind: 'report', title: r.title, reportId: r.id })
    }
    // What was handed in without a report has no other place to be read whole. Said in the answer already: not once more.
    for (const g of given) {
        const next = turns.findIndex((t, i) => opens(t) && times[i]! > g.at)
        // 小哈 answered the first question. An employee hears that question only when the user says more, so then it is newer than its answer.
        const first = g.by && !turns.slice(0, Math.max(next, 0)).some((t) => t.role === 'me') ? turns.findIndex((t) => t.role === 'me') : -1
        const end = first >= 0 ? first + 1 : next < 0 ? turns.length : next, start = turns.slice(0, end).findLastIndex(opens) + 1
        if (saysIt(turns.slice(start, end).map((t) => t.text).join('\n'), g.text)) continue
        turns.splice(end, 0, { id: `given:${g.id}`, role: 'agent', employeeId: g.by ?? had[items.findLastIndex((m) => m.createdAt <= g.at)] ?? employeeId, when: when(g.at), text: g.text, blocks: [], memories: 0, state: 'done', ...(others[items.findLastIndex((m) => m.createdAt <= g.at)] || RAW_ROUND.test(g.text) ? { late: true as const, aside: 'other' as const } : {}) })
        times.splice(end, 0, g.at)
    }
    // The employee who goes on is given the answer of 小哈 too: it stands on the page already.
    return turns.filter((t) => t.role !== 'peer' || !given.some((g) => g.by && g.text.trim() === t.text.trim()))
}

/** The user asks how it goes, or says yes to what is there, and nothing else: that is about what was said before it. */
const HOW_IS_IT = /^.{0,16}(?:如何了|怎么样了|咋样了|好了[吗没么]|好了没有|完了[吗没么]|完成了[吗没么]|上线了[吗没么]|有了吗|进展|进度|有结论|有结果|还没好|没好[吗啊])[^\n]{0,14}$/
const SAYS_YES = /^(?!.*(?:不|别|[？?]))(?=.{1,24}$).*(?:上线|继续|接着|就这个|就按|推送|合并|发布|做吧|可以|好的|同意|确定)/
const goesOn = (text: string) => { const t = cutBackground(text).text.replace(/^\[\w+\]\s*/, '').trim(); return HOW_IS_IT.test(t) || SAYS_YES.test(t) }

/** The words that started a round, handed in as if they were the answer. */
const RAW_ROUND = /^\s*\[(?:trigger|notice|result|deliver|tell|ask|message)\]\s+(?:from|line\/)/
/** Not said by anybody: a picture that was read, and what a hook answered. */
const TOOL_WORDS = /^\s*(?:\[Image: original \d|Stop hook feedback:)/

/** A round starts here: words of the user, or of another employee to this one. */
const opens = (t: Turn) => (t.role === 'me' && !t.waiting) || (t.role === 'peer' && t.way !== 'told')

const words = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
/** Most lines of `text` stand in `said`. */
function saysIt(said: string, text: string): boolean {
    const all = words(said), lines = text.split('\n').map(words).filter((l) => l.length >= 2)
    // One character (「7」) stands in many words by chance: it is said only as a line of its own.
    if (!lines.length) return !words(text) || said.split('\n').some((l) => words(l) === words(text))
    return lines.filter((l) => all.includes(l)).length / lines.length >= 0.7
}

/**
 * A memory ask's card: the question is the title, the memory itself a short grey quote (design).
 * The hub may put the memory text in payload.question and the question in the item title
 * (「这条经验要升为原则吗？（9 次）」), so take whichever reads as a question.
 */
export function askTitle(itemTitle: string, question: string): { title: string; context?: string } {
    const isQ = (t: string) => /[？?](\s*[（(]\d+\s*(?:次|times)[)）])?\s*$/.test(t.trim())
    if (itemTitle === question) return { title: question }
    if (isQ(itemTitle) && !isQ(question)) return { title: itemTitle, context: question }
    if (isQ(question) && !isQ(itemTitle)) return { title: question, context: itemTitle }
    return itemTitle.length <= question.length ? { title: itemTitle, context: question } : { title: question, context: itemTitle }
}

/**
 * How a domain name reads everywhere (「acme领域」 → 「Acme 领域」).
 * A Latin name starts with a capital; callers put a space between it and Chinese text.
 */
/** Display names of domains (memoryRegistry.domains: key and aliases → label), filled once per hub source. */
const DOMAIN_LABELS = new Map<string, string>()
export function setDomainLabels(list: { key: string; label: string; aliases: string[] }[]) {
    for (const d of list) for (const k of [d.key, ...d.aliases]) if (d.label.trim()) DOMAIN_LABELS.set(k.trim().toLowerCase(), d.label.trim())
}
/** A domain as people read it: its registry label (市场周会), else the key with a capital first letter. */
export function domainName(d: string): string {
    const t = d.trim()
    const label = DOMAIN_LABELS.get(t.toLowerCase())
    if (label) return label
    return /^[a-z]/.test(t) ? t[0].toUpperCase() + t.slice(1) : t
}

/** A title that is an id, not words: 「main」「key:shop-ops」「shop-ops」「run_2」, or the kind of the line, which the hub sends when it has no words (「session」). */
export function isMachineTitle(t: string | null | undefined): boolean {
    const x = (t ?? '').trim()
    return !x || (LINE_KINDS as readonly string[]).includes(x) || /^[a-z][a-z0-9]*(?:[-_:.][a-z0-9]+)+$/.test(x)
}

/**
 * The one fallback for a line's name everywhere (运行情况, items, conversations, 最近动静, 我).
 * Words first: title, then brief, then goal; an id-like title (「shop-ops」 on 运行情况) is skipped,
 * and the last resort is 「<employee>的<kind>」.
 */
export function lineTitle(spec: { title?: string | null; brief?: string | null; goal?: string | null }, kind: string, who: string): string {
    if (!isMachineTitle(spec.title)) return spec.title!.trim()
    return firstLine(spec.brief ?? '', 30) || firstLine(spec.goal ?? '', 30) || untitledLine(kind, who)
}

/** A line with no title, brief or goal: name it by its kind and its employee, never 「没有标题的事」. */
export function untitledLine(kind: string, who: string): string {
    const what = ({ main: '主线', key: '常驻线', session: '对话', clone: '分身', task: '任务', subtask: '子任务', review: '复核', chat: '群聊', ask: '提问', tell: '留言', run: '定时运行', run_light: '定时运行' } as Record<string, string>)[kind] ?? '一件事'
    return who ? `${who}的${what}` : what
}

/**
 * What a schedule does, in words: its name without what the row already shows (dates, times, 「只做一次」) and without ids.
 * 「只做一次 · 12-19 18:00 · 12-18 上线影响复查 · 24h」 → 「上线影响复查，24h」.
 */
export function scheduleTask(name: string): string {
    const lead = /^\s*(?:只做一次|一次性|\d{4}-\d{2}-\d{2}|\d{1,2}-\d{1,2}|\d{1,2}[:：]\d{2}|[·,，|｜\-—]+)\s*/
    let t = name.trim()
    while (lead.test(t)) t = t.replace(lead, '')
    t = t.replace(/\s*[（(](?:只做)?一次(?:性)?[)）]\s*$/, '')
        .replace(/\s*\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}(?:-[0-9a-f-]{4,})?\b\s*/g, '')
        .replace(/\s*·\s*/g, '，').trim()
    return t || name.trim()
}

function toSchedule(s: ScheduleV2, now = Date.now()): Schedule {
    const today = s.nextRunAt ? new Date(s.nextRunAt).toDateString() === new Date(now).toDateString() : false
    const once = /^@once\s+(.+)$/.exec(s.cron)
    const kind = once ? 'once' : s.cron === '@manual' ? 'manual' : 'repeat'
    // A one-time schedule switches itself off when it runs, so its result still counts after that.
    const live = s.enabled || kind === 'once', status = s.lastRun?.status ?? ''
    const [prompt, files] = splitFiles(s.prompt)
    return {
        id: s.id,
        employeeId: s.employeeId ?? '',
        state: live && /fail|error/.test(status) ? 'stuck' : live && /^(claimed|prepared|started|running)$/.test(status) ? 'busy' : 'done',
        when: kind === 'manual' ? '不定时' : scheduleWhen(s.cron, s.timezone).replace(ONCE, ''),
        what: scheduleTask(s.name || firstLine(s.prompt, 40)),
        last: s.lastRun ? `上次 ${when(s.lastRun.at)}：${runWords(s.lastRun)}` : '还没做过',
        next: !s.enabled ? '打开后才排' : s.nextRunAt ? nextWords(s.nextRunAt, s.timezone, now) : '没排上时间',
        nextSub: s.enabled && s.mode === 'main' ? '在它的主对话里做' : undefined,
        paused: !s.enabled,
        held: !!s.held,
        // Nothing is done today while all of them stand still.
        section: !s.enabled ? 'off' : today && !s.held ? 'today' : 'later',
        kind,
        // Its time is over. Still switched on = it is about to run.
        past: !!once && !s.enabled && new Date(once[1]!).getTime() < now,
        cron: s.cron,
        timezone: s.timezone,
        name: s.name,
        prompt,
        files,
        filesText: files.length ? s.prompt.trimStart().slice(prompt.length) : '',
        targetLineId: s.targetLineId,
        lastLineId: s.lastRun?.lineId ?? null,
        reports: s.reports,
        reportsChosen: s.reportsBy === 'user',
    }
}

function toRun(r: Resp<'scheduleRuns'>['items'][number], inMain: boolean, now = Date.now()): ScheduleRun {
    const report = r.reportId ?? undefined
    return {
        id: r.id,
        state: r.status === 'running' ? 'busy' : r.status === 'failed' ? 'stuck' : r.status,
        when: momentWords(r.at, localZone(), now),
        words: r.late ? '做完了，但超时了' : runWords(r),
        summary: r.summary ? firstLine(r.summary.replace(/[*_`#]+/g, ''), 120) : undefined,
        byHand: r.byHand,
        fine: r.status === 'done' && !r.late && !/^[*#\s]*要用户处理/.test(r.summary ?? ''),
        // In the main dialogue there is no item of its own: the report, or that dialogue.
        to: inMain && report ? { kind: 'report', id: report } : r.lineId ? { kind: 'item', id: r.lineId, report } : null,
    }
}

/** How many schedules, in one sentence. 定时 and 我 both show this one, so the numbers cannot differ. Expired ones are apart. */
export function scheduleCount(list: Pick<Schedule, 'past' | 'paused'>[]): string {
    const live = list.filter((s) => !s.past), on = live.filter((s) => !s.paused).length, gone = list.length - live.length
    const now = !live.length ? '' : !on ? `${live.length} 个都暂停着` : on === live.length ? `${on} 个都开着` : `开着 ${on} 个，暂停 ${live.length - on} 个`
    return [now, gone ? `${now ? '另有 ' : ''}${gone} 个过期了` : ''].filter(Boolean).join('，')
}

/**
 * A schedule run in words, no 「跑」: 在做 / 做完了 / 没做成：<reason> / 这次跳过：<reason>.
 * The reason is the run's note when the hub sends it (lastRun.note); without one there is no reason to show.
 */
export function runWords(r: { status: string; note?: string | null }): string {
    const why = runReason(r.note)
    if (r.status === 'failed' || /fail|error/.test(r.status)) return why ? `没做成：${why}` : '没做成'
    if (r.status === 'skipped') return why ? `这次跳过：${why}` : '这次跳过'
    if (/^(claimed|prepared|started|running|queued)$/.test(r.status)) return '在做'
    return '做完了'
}
const RUN_REASON: Record<string, string> = { paused: '员工暂停着', deleted: '定时删掉了', closed: '中途关了', line_failed: '员工没能做下去' }
/** The note of a run is a word of the hub, words of the employee, or an error for the log. The last one is not shown. */
function runReason(note?: string | null): string {
    const n = note?.trim() ?? ''
    if (!n || RUN_REASON[n]) return RUN_REASON[n] ?? ''
    if (/not_found|no main line|not found/i.test(n)) return '那位员工已经不在了'
    return /[\u4e00-\u9fff]/.test(n) && !/Error|Refusal/.test(n) ? firstLine(n, 80) : '没能开工'
}

/** An account as a person knows it: its name, the front of its email, or the end of its id. v1 sends 「unknown」 when it does not know. */
export function accountName(raw: string): string {
    const t = raw.trim()
    if (!t || t === 'unknown') return '一个 Claude 账号'
    if (t.includes('@')) return `Claude 账号 ${t.split('@')[0]}`
    if (/^(?:account-)?[0-9a-f]{8}(?:-?[0-9a-f]{4,})*$/i.test(t) || /^[\w-]{16,}$/.test(t)) return `尾号 ${t.slice(-4)} 的 Claude 账号`
    return `Claude 账号 ${t}`
}

/* Every raw word an event can carry (hub/src/v2: memory/tools.ts summarize, lines/scheduler.ts, inbox, events/module.ts). */
const EVENT_WORDS: Record<string, Record<string, string>> = {
    memory: { created: '记下了一条记忆', candidate: '记下了一条候选记忆', merged: '把一条记忆并进了已有的', superseded: '用新的说法换掉了一条记忆', conflict: '发现两条记忆说法不一样', dropped: '有一条没有记下来', ingest: '从资料里读了记忆', undo: '撤回了一次记忆改动' },
    status: { opening: '正在开工', running: '接着做了', blocked: '在等你', delivered: '交了', closed: '结束了', failed: '没做成' },
    paused: { trial: '试用期都先暂停着', draft: '先记下，还没开工', user: '你暂停的', spawn_failed: '几次都没开起来' },
    round: { success: '做完一轮', failed: '有一轮没做成', aborted: '有一轮中途停了' },
    rebound: { open: '开了新会话', account: '换了账号接着做', compact: '整理了上下文接着做', resume: '接回原来的会话', wake: '被叫醒了', retry: '重新试了一次' },
    spawn: { requested: '正在开会话', bound: '会话开好了', failed: '会话没开成', stopped: '会话停了' },
    inbox: { decision: '有一件事要你定', delivery: '有一份东西交到收件箱', violation: '有一处和你的规矩对不上', fault: '收件箱多了一个问题', digest: '收件箱来了一份汇总' },
    account: { ok: '能用了', quota: '额度用完了', auth_failed: '登录失效了' },
    job: { 'memory.nightly': '夜间记忆整理', 'monitor.health': '每日体检', health_daily: '每日体检', 'events.archive': '旧动静归档' },
}

/** An event on 运行情况 in words. An unknown word gets a general sentence, never the raw word or an id. */
export function plainEvent(e: Resp<'opsEvents'>['items'][number], names: EventNames, machine: (id: string) => string): string {
    const d = e.data, word = (kind: string, v: unknown, or: string) => EVENT_WORDS[kind][String(v ?? '').split(':')[0]] ?? or
    const found = e.lineId ? names.line(e.lineId) : '', line = !found || /^(?:线|Line) [0-9a-f-]+$/.test(found) ? '一件事' : found
    const rule = (() => { const t = names.rule(String(d.ruleKey ?? '')).replace(/^方案第 \d+ 行[：:]/, ''); return /[\u4e00-\u9fff]/.test(t) ? fromHub(t) : '一条系统规则' })()
    switch (e.type) {
        case 'line_opened': return `${line}：开始了`
        case 'line_status': return `${line}：${word('status', d.to, '状态变了')}`
        case 'line_paused': return `${line}：暂停了${EVENT_WORDS.paused[String(d.reason)] ? `，${EVENT_WORDS.paused[String(d.reason)]}` : ''}`
        case 'line_resumed': return `${line}：接着做了`
        case 'enqueued': return `${line}：收到一条消息，排着队`
        case 'round_claimed': return `${line}：开始新的一轮`
        case 'round_end': return `${line}：${word('round', d.outcome, '一轮结束了')}`
        case 'round_uncertain': return `${line}：有一轮没回音，正在查`
        case 'delivered': return `${line}：交了${d.late ? '，迟了' : ''}`
        case 'rebound': return `${line}：${word('rebound', d.reason, '换了会话接着做')}`
        case 'spawn': return `${line}：${word('spawn', d.status, '会话有变动')}`
        case 'heal': return `系统自己修${d.ok ? inTwo('好了', '') : '，没修好'}：${rule}`
        case 'rule_hit': return rule
        case 'user_message': return `你给「${line}」发了消息`
        case 'user_decision': return /[\u4e00-\u9fff]/.test(String(d.choice ?? '')) ? `你定了：${String(d.choice)}` : '你定了一件事'
        case 'memory_written': return word('memory', d.action, '记忆有变动')
        case 'memory_recalled': return `${e.lineId ? `${line}：` : ''}带上了 ${Number(d.count) || '几'} 条记忆`
        case 'inbox_item': return word('inbox', d.kind, '收件箱多了一项')
        case 'job_run': if (String(d.job).startsWith('memory.left_out:')) { const [, n, ...who] = String(d.job).split(':'); return `${who.join(':')}开工时有 ${n} 条记忆没带上` }
            return `${word('job', d.job, '后台整理')}${d.ok ? '做完了' : '没做成'}`
        case 'account_state': return `${accountName(String(d.accountId ?? ''))}：${word('account', d.state, '状态变了')}`
        case 'machine_state': return `${machine(String(d.machineId ?? '')).replace(/[!-~]$/, '$& ')}${d.online ? '连上了' : '断开了'}`
        case 'tool_call': return `${line}：用了一次工具`
        case 'approval_wait': return `${line}：在等你批准`
        default: return `${line}：有新动静`
    }
}

/** "@user:default,@employee:x" → { user: 'default', employee: 'x' }. */
export function parseCoordinate(coordinate: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const part of coordinate.split(',')) {
        const m = part.trim().replace(/^@/, '').match(/^([^:]+):(.*)$/)
        if (m) out[m[1]] = m[2]
    }
    return out
}

/* ----------------------------------------------------------------- source */

/** How the hub source reaches the hub: full URL for a path, and the live bearer token. */
export interface HubLink {
    url(path: string): string
    token(): string | null
}

/**
 * Lines that work for another line: their item is that line. But a line right under a main line is an item of its own,
 * whatever its kind: what the user hands out runs as a clone there (the hub lists it so too, AD-12).
 */
const HELPER = new Set<string>(['clone', 'subtask', 'review'])
const itemOf = (l: { id: string; kind: string; parentId: string | null }, mains: Map<string, string>) => (HELPER.has(l.kind) && l.parentId && ![...mains.values()].includes(l.parentId) ? l.parentId : l.id)

/** How the event stream (live.tsx) keeps the source up to date. */
export interface Follow {
    /** Something changed there: what it touches is read again the next time a view needs it. */
    hint(h: Hint): void
    /** Up: what is here is the newest until a hint says otherwise. */
    up(on: boolean): void
    /** Nothing here is sure any more. mine: only what a write of the user in another tab can change. */
    all(mine?: boolean): void
    /** When the first thing on the lists changes by time alone, in ms from now; null = nothing known. */
    dueIn(): number | null
    /** That time is over: what it changed is read again the next time a view needs it. */
    due(): void
    /** No page has this report any more, so its text goes. */
    left(reportId: string): void
    /** Events after this one, as hints. null = too many, or not to be had. since: only those of this time (this device's clock). */
    missed(after: number, since?: number): Promise<Hint[] | null>
}

type CallOptions<N extends V2RouteName> = { params?: Record<string, string>; query?: Record<string, string | number | undefined>; body?: V2Body<N> | FormData }
/** They are asked with POST and change nothing. */
const ONLY_ASKS = new Set<V2RouteName>(['composePlan', 'uploadAttachment'])

/** The clocks of the hub and of this device are equal to about this. Read a moment too early, the answer would be the old one. */
const CLOCKS_MS = 1_500
/** More than this and it is quicker to read the page again. */
export const MISSED = 500

type ReportSummary = Resp<'reportGet'>['summary']
/** refs says only by which names it was asked for. */
const sameReport = (a: ReportSummary, b: ReportSummary) => (Object.keys({ ...a, ...b }) as (keyof ReportSummary)[]).every((k) => k === 'refs' || a[k] === b[k])

export function createHubSource(link: HubLink): DataSource & { follow: Follow } {
    const reads = new Reads()
    function call<N extends V2RouteName>(name: N, opts: CallOptions<N> = {}): Promise<Resp<N>> {
        if (reads.keeps(name)) return reads.get(name, opts.params ?? {}, opts.query ?? {}, () => (name === 'reportGet' ? (sendReport(opts as CallOptions<'reportGet'>) as Promise<Resp<N>>) : send(name, opts)))
        if (V2_ROUTES[name].method === 'GET' || ONLY_ASKS.has(name)) return send(name, opts)
        // Also when it failed: it may have reached the hub.
        return send(name, opts).finally(() => { reads.markAll(); const id = opts.params?.lineId; if (id && isItem(id)) again.add(id) })
    }
    /**
     * A report can be a page of nine megabytes, and most of what makes it doubtful (a delivery elsewhere, a write of the
     * user, a break of the stream) did not touch it. So first its summary: when that is the same, the text is too.
     */
    async function sendReport(opts: CallOptions<'reportGet'>): Promise<Resp<'reportGet'>> {
        const id = opts.params?.id ?? '', had = reads.had<Resp<'reportGet'>>('reportGet', opts.params ?? {}, opts.query ?? {})
        // A picture whose file is not there may come back, and then the summary stays as it is (hub identity/queries.ts).
        if (had && !had.html?.includes(';matemind-blob,sha256:')) {
            const now = await send('reportList', { query: { refs: id } }).then((r) => r.items[0], () => undefined)
            if (now && sameReport(now, had.summary)) return had
        }
        return send('reportGet', opts)
    }
    async function send<N extends V2RouteName>(name: N, opts: CallOptions<N>): Promise<Resp<N>> {
        const def = V2_ROUTES[name]
        let path = def.path.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(opts.params?.[k] ?? ''))
        const q = Object.entries(opts.query ?? {}).filter(([, v]) => v !== undefined && v !== '')
        if (q.length) path += `?${new URLSearchParams(q.map(([k, v]) => [k, String(v)])).toString()}`
        const headers = new Headers()
        const token = link.token()
        if (token) headers.set('authorization', `Bearer ${token}`)
        const isForm = opts.body instanceof FormData
        if (opts.body !== undefined && !isForm) headers.set('content-type', 'application/json')
        const ask = (signal?: AbortSignal) => fetch(link.url(`${API_V2_BASE}${path}`), {
            method: def.method,
            headers,
            body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
            signal,
        })
        let res: Response
        try {
            // A file on its way up is silent too, for as long as it takes.
            res = isForm ? await ask() : await answered(ask, def.method === 'GET' ? READ_MS : WRITE_MS)
        } catch (e) {
            throw e instanceof Silent ? new NoAnswer('服务器没响应') : new SourceError('服务器没响应', 'unavailable')
        }
        if (!res.ok) {
            // 501 = the hub has the route in the contract but not built yet. Say so; never fill it with demo data.
            let message = res.status === 501 ? 'hub 还没做好这一块（501）' : res.status >= 500 ? `hub 出错了（${res.status}）` : `HTTP ${res.status}`
            let lost: Lost | undefined
            let code = res.status === 404 ? 'not_found' : res.status === 401 ? 'forbidden' : 'unavailable'
            try {
                const parsed = (await res.json()) as { message?: string; code?: string; next?: string; gone?: GoneAsk }
                if (parsed.message && res.status !== 501) message = tell(refusalWords(parsed.message, parsed.next))
                if (parsed.code) code = parsed.code
                const thing = THINGS.find(([re]) => re.test(name))?.[1]
                if (parsed.gone) lost = await lostWords(parsed.gone)
                if (lost) message = tell([lost.why, NOT_KEPT[name]].filter(Boolean).join('，'))
                else if (parsed.code === 'not_found' && thing && !/[一-鿿]/.test(parsed.message ?? '')) message = tell(noSuch(thing))
            } catch { /* not json */ }
            throw new SourceError(message, code, lost)
        }
        return hubInEnglish((await res.json()) as Resp<N>)
    }

    /** The routes v2 keeps from v1 (/api/employees/…, /api/machines). */
    async function v1<T>(method: 'GET' | 'PUT' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
        const token = link.token()
        let res: Response
        try {
            res = await fetch(link.url(`/api${path}`), { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
        } catch { throw new SourceError('服务器没响应', 'unavailable') }
        if (method !== 'GET') reads.markAll()
        const data = await res.json().catch(() => null) as (T & { error?: string }) | null
        if (!res.ok || !data) throw new SourceError(data?.error ? tell(fromHub(data.error)) : '服务器没有回应', res.status === 404 ? 'not_found' : res.status === 401 ? 'forbidden' : 'unavailable')
        return data
    }

    let namesCache: Promise<Map<string, string>> | null = null
    // Domain labels ride along with the first name lookup: most pages that print a domain await names() first.
    let labelsLoaded: Promise<void> | null = null
    const domainLabels = () => (labelsLoaded ??= call('memoryRegistry').then((r) => { if (r.domains) setDomainLabels(r.domains) }).catch(() => { labelsLoaded = null }))
    // A failed read is not kept: the next page asks again instead of showing no names until a reload.
    const names = () => (namesCache ??= Promise.all([call('employeeList'), domainLabels()]).then(([r]) => new Map([...(r.gone ?? []), ...r.items].map((e) => [e.id, e.name]))).catch(() => { namesCache = null; return new Map() }))

    const becameOf = async (g: Omit<GoneAsk, 'id'>) => goneWords(g, g.employeeId && g.updatedAt ? (await names()).get(g.employeeId) : undefined)

    const lostWords = async (g: GoneAsk): Promise<Lost> => ({ why: await becameOf(g), ...(g.said ? { said: saidWords(g.said) } : {}) })

    let mainsCache: Promise<Map<string, string>> | null = null, mainIds = new Set<string>()
    const overseer = () => call('employeeList').then((r) => r.items.find((e) => e.position === 'overseer')?.id).catch(() => undefined)
    const mainLines = () => (mainsCache ??= call('employeeList').then((r) => { const m = new Map(r.items.flatMap((e) => (e.mainLineId ? [[e.id, e.mainLineId] as const] : []))); mainIds = new Set(m.values()); return m }).catch(() => { mainsCache = null; return new Map() }))

    const toEmployee = (c: EmployeeCardV2, i: number): Employee => ({
        id: c.id,
        name: c.name,
        role: c.role,
        domains: c.domains.map(domainName).join(' · ') || '还没有领域',
        texture: textureOf(c.id, c.avatar),
        state: CARD_STATE[c.state],
        // One set of employee states: 在做 / 空闲 / 暂停 (a trial hold too); 离线 apart.
        now: c.state === 'waiting_user' ? '在做 · 等你回复' : c.state === 'working' ? `在做 · ${c.openItems} 件事` : c.state === 'paused' ? pauseText((c as { pauseReason?: string }).pauseReason) : c.state === 'offline' ? '离线' : c.asleep ? '休眠' : '空闲',
        // No page shows it, so the 200 newest reports are not read for it. latestMemory is a memory, not a delivery.
        lastDelivery: null,
        often: i < 5 && (c.position ?? 'staff') === 'staff',
        machine: c.machineId ?? undefined,
        position: c.position ?? 'staff',
        pauseReason: c.state === 'paused' ? c.pauseReason ?? 'user' : undefined,
        mainConversationId: c.mainLineId,
        pinned: c.pinned ?? false,
        order: c.sortOrder ?? null,
        createdAt: c.createdAt,
        ...(c.gone ? { gone: true } : {}),
    })

    const allItems = async (status: 'active' | 'done' | 'all' = 'all') => {
        const out: ItemSummaryV2[] = []
        let cursor: string | undefined
        for (let page = 0; page < 5; page++) {
            const r = await call('itemList', { query: { status, limit: 200, cursor } })
            out.push(...r.items)
            if (!r.nextCursor) break
            cursor = r.nextCursor
        }
        return out
    }

    /** Every item read so far, by line. What is over does not change by itself, so after the first time only the open ones are read. */
    let whole: { at: number; by: Map<string, ItemSummaryV2> } | null = null
    const WHOLE_MS = 10 * 60_000
    /** Over, and something happened there all the same (a new name): read once more. */
    const again = new Set<string>()
    const over = (i: ItemSummaryV2) => i.line.status === 'closed' || i.line.status === 'failed'
    const isItem = (id: string) => !!whole?.by.has(id)
    const everyItem = async (): Promise<ItemSummaryV2[]> => {
        if (reads.live && whole && Date.now() - whole.at < WHOLE_MS) {
            const { by } = whole, open = await allItems('active'), here = new Set<string>(open.map((i) => i.line.id))
            const ask = [...new Set([...[...by.values()].filter((i) => !over(i) && !here.has(i.line.id)).map((i) => i.line.id), ...[...again].filter((id) => !here.has(id))])]
            if (ask.length <= 8) {
                // It left the open ones: over, or gone (a note that was taken back).
                { const gone = new Set<string>(ask); reads.mark((e) => e.name === 'itemGet' && gone.has(e.params.lineId!)) }
                const left = await Promise.all(ask.map((id) => call('itemGet', { params: { lineId: id } }).then((r) => r.item, (e: SourceError) => { if (e.code === 'not_found') return null; throw e })))
                for (const i of open) by.set(i.line.id, i)
                ask.forEach((id, n) => { again.delete(id); const i = left[n]; if (i) by.set(id, i); else by.delete(id) })
                return [...by.values()].sort((a, b) => b.line.createdAt - a.line.createdAt)
            }
        }
        // The whole list stops after 1000, newest first. What is still open must not fall off it: 收件箱 reads this list too.
        const at = Date.now(), [open, all] = await Promise.all([allItems('active'), allItems('all')]), has = new Set(all.map((i) => i.line.id))
        const list = [...all, ...open.filter((i) => !has.has(i.line.id))]
        whole = { at, by: new Map(list.map((i) => [i.line.id, i])) }
        again.clear()
        return list
    }
    /** The items as the pages show them: with the marks of the user, and the bunch they are in. */
    const dressed = async (read: Promise<ItemSummaryV2[]>) => {
        const [all, mains, groups, marks] = await Promise.all([read, mainLines(), source.groups().then((g) => (groupsKnown = g), () => groupsKnown), call('itemMarks').then((r) => new Map(r.items.map((m) => [m.lineId, m]))).catch(() => new Map<string, never>())])
        return withGroups(all.map((i): Item => { const m = marks.get(i.line.id) as { pinnedAt: number | null; archivedAt: number | null; snoozedUntil: number | null } | undefined; return { ...putAway(toItem(i, mains), !!m?.archivedAt), pinned: m?.pinnedAt ?? undefined, snoozedUntil: m?.snoozedUntil ?? undefined } }), groups)
    }
    const itemTitle = async (id: string): Promise<string | null> => {
        const read = whole?.by.get(id) ?? (await reads.peek<Resp<'itemList'>>('itemList', {}, { status: 'active', limit: 200 })?.catch(() => null))?.items.find((i) => i.line.id === id)
        return read ? read.title : call('itemGet', { params: { lineId: id } }).then((x) => x.item.title).catch(() => null)
    }

    /** The newest questions, open or answered. Which ones are open the list of open ones says: a new one makes only that list old (reads.ts), and one that was put off is not in it. */
    const decisions = async (): Promise<InboxItemV2[]> => {
        const [all, open] = await Promise.all([call('inboxList', { query: { status: 'all', kind: 'decision', limit: 100 } }), call('inboxList', { query: { status: 'open', limit: 200, per: 'kind' } }).catch(() => null)])
        const asked = open?.items.filter((i) => i.kind === 'decision'), has = new Set(asked?.map((i) => i.id))
        return [...(asked ?? []), ...all.items.filter((i) => !has.has(i.id) && (!asked || i.status === 'done' || i.status === 'dismissed'))]
    }

    const nowFromDecision = (i: InboxItemV2): NowBlock | null => {
        const d = inboxDecision(i)
        if (!d || !i.employeeId) return null
        return {
            id: i.id,
            employeeId: i.employeeId,
            state: 'wait',
            title: i.title,
            when: `等了 ${waited(i.createdAt)}`,
            // source is often a machine ref (system:deploy, line:<id>, memory:conflict:<id>); show only words a person reads.
            context: i.kind === 'decision' && !/^[a-z_]+:/.test(i.payload.source) ? i.payload.source : '',
            decision: d,
            link: i.lineId ? { label: '看这件事', to: { kind: 'item', id: i.lineId } } : undefined,
        }
    }

    const treeKids = (node: LineNodeV2, employeeId: string | null, out: RunNode[] = [], depth = 0): RunNode[] => {
        for (const c of node.children) {
            const kind = ({ clone: '分身', chat: '群聊', task: '任务', subtask: '任务', review: '任务', run: '定时', run_light: '定时' } as Record<string, RunNode['kind']>)[c.line.kind] ?? '对话'
            out.push({
                id: c.line.id,
                kind,
                employeeId: c.spec.employeeId ?? employeeId ?? '',
                text: `${'　'.repeat(depth)}${lineTitle(c.spec, c.line.kind, '')}`,
                last: `最近：${when(c.line.updatedAt)}`,
                time: c.line.closedAt ? '结束了' : when(c.line.createdAt),
                error: c.line.status === 'failed' ? '没做成' : undefined,
                ...(c.line.status === 'closed' || c.line.status === 'failed' ? { over: true } : {}),
                sessionId: c.line.currentSessionId,
                paused: c.paused,
            })
            treeKids(c, employeeId, out, depth + 1)
        }
        return out
    }

    /** Request ids of a dispatch that went the hand-over way. */
    const handedOver = new Set<string>()

    /**
     * An edit keeps the old text as an entry of its own (superseded), and so does taking an edit back (archived). Those are
     * versions of one memory: only one of them is the memory, the one in use, else the one that stopped last.
     */
    const chains = new Map<string, Promise<MemoryEntryV2[]>>()
    const headOf = (versions: MemoryEntryV2[]) => versions.find((v) => v.status === 'active' || v.status === 'candidate') ?? [...versions].sort((a, b) => b.updatedAt - a.updatedAt || b.version - a.version)[0]
    const stoppedEntries = async (scope?: string): Promise<MemoryEntryV2[]> => {
        const all = (await call('memorySearch', { query: { ...(scope ? { scope } : {}), status: 'archived,superseded', limit: 2000 } })).hits.map((h) => h.entry)
        const kept = await Promise.all(all.map(async (m) => {
            // A first version that was only stopped has no other version in use: no need to ask.
            if (m.status === 'archived' && m.version === 1 && !all.some((x) => x.version > 1)) return true
            const key = `${m.id} ${m.updatedAt}`
            if (!chains.has(key)) chains.set(key, call('memoryGet', { params: { id: m.id } }).then((r) => r.versions))
            const versions = await chains.get(key)!.catch(() => { chains.delete(key); return [] })
            return !versions.length || headOf(versions).id === m.id
        }))
        return all.filter((_, i) => kept[i])
    }

    /** What was read of each dialogue so far, oldest first, without what waits. before: where the next older part starts; null = that is all. */
    type Msg = Resp<'conversation'>['items'][number]
    /** The steps of rounds, by line and round: a part read before keeps its own. */
    const worked = new Map<string, Map<string, Work>>()
    const keepWork = (id: string, list?: ({ roundId: string } & Work)[]): Work[] => { const m = worked.get(id) ?? new Map<string, Work>(); if (talks.has(id)) worked.set(id, m); for (const { roundId, ...w } of list ?? []) m.set(roundId, w); return [...m.values()].sort((a, b) => a.since - b.since) }
    const talks = new Map<string, { items: Msg[]; before: string | null }>()
    /** Only of the dialogues read last. One from before that is read from its newest part again, like after a reload. */
    const keepTalk = (id: string, talk: { items: Msg[]; before: string | null }) => { talks.delete(id); talks.set(id, talk); for (const k of talks.keys()) { if (talks.size <= TALKS) break; talks.delete(k); worked.delete(k) } }
    const PART = 200, TALKS = 20

    // One failed read must not take every bunch of the list apart.
    let groupsKnown: ItemGroup[] | null = null

    const follow: Follow = {
        hint(h) {
            touch(reads, h, (id) => isItem(id) || mainIds.has(id))
            if ((h.type === 'line' || h.type === 'message' || h.type === 'delivery') && whole?.by.has(h.lineId) && over(whole.by.get(h.lineId)!)) again.add(h.lineId)
            // Somebody new has a main line; a new name comes with the list of employees.
            if (h.type === 'employee') void namesCache?.then((n) => { if (!n.has(h.employeeId)) namesCache = mainsCache = null })
        },
        up(on) { reads.live = on },
        all(mine) { reads.markAll(); if (!mine) whole = namesCache = mainsCache = null },
        dueIn() { const at = reads.nextDue(); return at === null ? null : Math.max(0, at + CLOCKS_MS - reads.skew - Date.now()) },
        left(id) { reads.drop('reportGet', { id }, {}) },
        due() {
            const now = Date.now() + reads.skew
            // The end of a 挂起 stands on the marks, and moves the item too.
            if ((reads.nextDue() ?? Infinity) <= now) { reads.passed(now); reads.mark((e) => e.name === 'itemList' && e.query.status === 'active') }
        },
        async missed(after, since) {
            const token = link.token(), asked = Date.now()
            try {
                const res = await fetch(link.url(`${API_V2_BASE}/ops/events?after=${after}&limit=${MISSED}`), { headers: token ? { authorization: `Bearer ${token}` } : {} })
                if (!res.ok) return null
                const { items } = (await res.json()) as Resp<'opsEvents'>
                if (items.length >= MISSED) return null
                // The clock of this device may be wrong by minutes. The header has whole seconds.
                const there = Date.parse(res.headers.get('date') ?? '')
                if (!Number.isNaN(there)) reads.skew = Math.abs(there - asked) < 2_000 ? 0 : there - asked
                const from = since === undefined ? 0 : since - 2_000 + (Number.isNaN(there) ? 0 : there - asked)
                return items.filter((e) => e.at >= from).flatMap(hintsOf)
            } catch { return null }
        },
    }

    const source: DataSource & { follow: Follow } = {
        kind: 'hub',
        follow,
        async asks() { return (await call('askList')).items },
        async asksOfItem(itemId, reports) { return (await call('askOfItem', { params: { lineId: itemId }, query: reports.length ? { reports: reports.join() } : {} })).items },
        async markItems(lineIds, mark) { await call('itemMark', { body: { lineIds, ...mark } }) },
        async answerAsk(id, answer, requestId = rid()) { return call('askAnswer', { params: { id }, body: { ...answer, requestId } }) },
        async askStates(ids) {
            try { const { items } = await call('askStates', { query: { ids: ids.join() } }); if (items.some((x) => x.state === 'gone')) reads.mark((e) => e.name === 'reportGet'); return await Promise.all(items.map(async (x) => ({ id: x.id, state: x.state, answer: x.answer, ...(x.gone ? { lost: await lostWords(x.gone) } : {}), ...wentBy(x) }))) }
            // An older hub cannot say it. Then the page leaves them as they are.
            catch (e) { if (e instanceof SourceError && e.code === 'not_found') return []; throw e }
        },
        async asksLater() { return (await call('askList')).later ?? [] },
        async markAsks(ids, mark, requestId = rid()) {
            try {
                const r = await call('askMark', { body: { ids, ...mark, requestId } })
                return { gone: await Promise.all((r.gone ?? []).map(async (g) => ({ id: g.id, why: await becameOf(g) }))), decided: r.decided ?? [] }
            } catch (e) {
                // An older hub refuses when none of them waits any more. There is nothing left to put away, so that is no failure.
                const code = e instanceof SourceError && !/HTTP/.test(e.message) ? e.code : ''
                if (code === 'not_found') return { gone: ids.map((id) => ({ id, why: '' })), decided: [] }
                if (code === 'invalid_transition' && mark.op !== 'open') return { gone: [], decided: ids }
                throw e
            }
        },
        async reopenAsk(id) { await call('askReopen', { params: { id }, body: { requestId: rid() } }) },
        async muteAsk(id, requestId = rid()) { const r = await call('askMute', { params: { id }, body: { requestId } }); return { memoryId: r.memoryId, rule: r.rule } },
        async plan(text, employeeId) { return call('composePlan', { body: { text, employeeId } }) },
        async runPlan(parts, files, requestId = rid(), groups) { const r = await call('composeRun', { body: { parts, ...(groups?.length ? { groups } : {}), attachmentIds: files.map((f) => f.id), requestId } }); return { started: r.started, failed: r.failed ?? [], ...(r.groups ? { groups: r.groups } : {}) } },
        // A hub from before has no such list: then no item says that it belongs to one, and nothing offers it.
        async groups() { try { return (await call('groupList')).items } catch (e) { if (e instanceof SourceError && (e.code === 'not_found' || /[（(]501[）)]/.test(e.message))) return null; throw e } },
        async createGroup(title, lineIds, requestId = rid(), summaryLineId) { return (await call('groupCreate', { body: { title, lineIds, ...(summaryLineId ? { summaryLineId } : {}), requestId } })).group },
        async updateGroup(id, change, requestId = rid()) { return (await call('groupUpdate', { params: { id }, body: { ...change, requestId } })).group },
        async handover() { return (await call('handoverGet')).handover },
        async overview() { return call('overviewGet') },
        // The hub counts every stored version; the page counts entries, so 停用 has the number of its list.
        async memoryStages() {
            const [r, stopped] = await Promise.all([call('memoryStages'), stoppedEntries().catch(() => null)])
            return stopped ? { ...r, stopped: stopped.length } : r
        },
        async home(): Promise<HomeData> {
            const [inbox, items, recent] = await Promise.all([
                call('inboxList', { query: { status: 'open', limit: 200, per: 'kind' } }),
                allItems('active'),
                // Decisions answered in the last 10 minutes: they stay as one 「已选…撤销」 line (an open list leaves them out).
                call('inboxList', { query: { status: 'all', kind: 'decision', limit: 100 } }).catch(() => ({ items: [] as InboxItemV2[] })),
            ])
            const entries = inbox.items.map((i) => toInbox(i, inbox.itemOf))
            const firstDecision = inbox.items.find((i) => i.kind === 'decision' && i.status !== 'done' && i.employeeId)
            const now = firstDecision ? nowFromDecision(firstDecision) : null
            const mapped = items.map((i) => toItem(i))
            const following = mapped.filter((i) => isYours(i) || i.side === 'team')
            return {
                decided: recent.items
                    .filter((i): i is Extract<InboxItemV2, { kind: 'decision' }> => i.kind === 'decision' && i.status === 'done' && !!i.payload.answer && Date.now() - i.updatedAt < 10 * 60_000)
                    .sort((a, b) => b.updatedAt - a.updatedAt)
                    .slice(0, 2)
                    .map((i) => ({ decisionId: i.id, employeeId: i.employeeId, answer: inboxDecision(i)?.answer ?? '', after: '' })),
                now,
                inbox: entries.filter((e) => e.id !== now?.id && !(e.decision?.answer)),
                items: following.sort((a, b) => ({ stuck: 0, wait: 1, busy: 2, done: 3, off: 3 })[a.state] - ({ stuck: 0, wait: 1, busy: 2, done: 3, off: 3 })[b.state] || b.updatedAt - a.updatedAt),
                notes: mapped.filter((i) => i.side === 'note'),
                itemCount: following.length,
            }
        },
        async openItems() { return dressed(allItems('active')) },
        async items() {
            const items = await dressed(everyItem())
            const rows = items.filter((i) => !i.helper), n = (side: Item['side']) => rows.filter((i) => i.side === side && !i.paused).length, held = rows.filter((i) => i.side === 'team' && i.paused).length
            return {
                // Paused items are not 在做 (else all of them read as 员工在做).
                summary: `${n('ask')} 件要你定 · ${n('stuck')} 件卡住 · ${n('given')} 件交给你看 · ${n('team')} 件在做${held ? ` · ${held} 件暂停` : ''}`,
                items,
                doneCount: rows.filter((i) => i.side === 'done').length,
            }
        },
        async item(id): Promise<ItemDetail> {
            const r = await call('itemGet', { params: { lineId: id } })
            const base = toItem(r.item)
            if (base.side !== 'done' && base.paused && r.tree.spec.legacyRef) base.status = pauseLine(base.pauseReason, true)
            const inbox = await call('inboxList', { query: { status: 'open', kind: 'decision', limit: 100 } })
            const ask = inbox.items.find((i) => i.lineId === id && i.kind === 'decision')
            const convs = [r.tree, ...r.tree.children].filter((n) => n.line.currentSessionId || n === r.tree)
            return {
                ...base,
                // What it is for. The brief of moved work is a note on how far it was, not a purpose.
                summary: r.tree.spec.goal || (r.tree.spec.legacyRef ? '' : splitFiles(cutBackground(r.tree.spec.brief ?? '').text)[0]),
                now: ask ? nowFromDecision(ask) : null,
                runs: r.runs,
                conversations: convs.map((n) => ({
                    id: n.line.id,
                    employeeId: n.spec.employeeId ?? base.employeeId ?? '',
                    state: lineState(n.line.status, isHeld(n)),
                    say: n === r.tree ? `${r.item.employeeName ?? inTwo('员工', 'the employee')}的主对话` : lineTitle(n.spec, n.line.kind, ''),
                    ctx: n.spec.goal ?? '',
                    when: when(n.line.updatedAt),
                    quiet: n.line.status === 'closed',
                })),
                deliveries: r.deliveries.map(toDeliveryRef),
                memories: r.injectedMemories.map((m) => ({ id: m.memoryId, text: m.text, src: m.used ? '用上了' : '带上了' })),
            }
        },
        async employees() {
            const [r] = await Promise.all([call('employeeList'), domainLabels()])
            namesCache = Promise.resolve(new Map([...(r.gone ?? []), ...r.items].map((e) => [e.id, e.name])))
            for (const e of r.gone ?? []) goneStaff.set(e.id, e.name)
            return r.items.map((c, i) => toEmployee(c, i))
        },
        async employee(id) {
            const [r, n, { items: reports, nextCursor }, own] = await Promise.all([
                call('employeeGet', { params: { id } }), names(),
                call('reportList', { query: { employeeId: id, kind: 'delivery', limit: 30 } }).catch(() => ({ items: [], nextCursor: null })),
                call('memorySearch', { query: { scope: `@user:default,@employee:${id}`, limit: 100 } }).then((x) => x.hits.map((h) => h.entry)).catch(() => null),
            ])
            const base = toEmployee(r.card, 0)
            const waitingItem = r.items.find((i) => standing(i).place === 'ask')
            return {
                ...base,
                role: wholeRole(r.card.role, r.identity.soul),
                waiting: waitingItem ? { id: waitingItem.line.id, employeeId: id, state: 'wait', title: `${base.name}在等你：${waitingItem.title}`, when: when(waitingItem.lastActivityAt), context: lineStatusLine(waitingItem), link: { label: '去看看', to: { kind: 'item', id: waitingItem.line.id } } } : null,
                domainList: r.card.domains.map((d) => {
                    const it = r.items.find((i) => i.title.includes(d))
                    return { name: domainName(d), now: it ? `${it.title}：${lineStatusLine(it)}` : '没有在做的事', when: it ? when(it.lastActivityAt) : '', itemId: it?.line.id }
                }),
                // What it handed in: its reports, plus results without a report. A report of its own chat belongs to no item.
                deliveries: [
                    ...reports.map((x) => ({ id: x.id, title: cleanTitle(x.title), kind: 'report' as const, when: when(x.updatedAt), at: x.updatedAt, reportId: x.id, itemId: x.lineId && x.lineId !== r.card.mainLineId ? x.lineId : undefined })),
                    ...r.items.filter((i) => i.lastDelivery && !i.lastDelivery.reportId).map((i) => ({ ...toDeliveryRef(i.lastDelivery!), title: cleanTitle(firstLine(i.lastDelivery!.text, 80)), itemId: i.line.id })),
                ].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
                moreDeliveries: !!nextCursor,
                // The ones it carries into work most.
                recentMemories: [...(own ?? r.recentMemories)].sort((a, b) => b.recallCount - a.recallCount || Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt).slice(0, 20)
                    .map((m) => ({ id: m.id, text: firstLine(m.text, 200), src: toMemory(m, n).facet, uses: m.recallCount ? `${m.recallCount} 次` : undefined })),
                mainConversationId: r.card.mainLineId,
            }
        },
        async employeeConfig(id): Promise<EmployeeConfig> {
            const e = encodeURIComponent(id), since = Date.now() - 30 * 86_400_000
            const [own, v2, live, machines, metrics, reports] = await Promise.all([
                v1<{ employee: { machineId: string; directory: string; agent: string; model: string | null; timezone: string } }>('GET', `/employees/${e}`),
                call('employeeGet', { params: { id } }),
                // Read through the machine that holds the files. It fails when that machine is away: then the copy v2 has is shown, read-only.
                v1<{ soul: string; agents: string }>('GET', `/employees/${e}/identity`).catch(() => null),
                v1<{ machines: { id: string; metadata: { displayName?: string; host?: string } | null }[] }>('GET', '/machines').then((r) => r.machines).catch(() => []),
                v1<{ metrics: { corrections: { count: number } } }>('GET', `/employees/${e}/metrics?since=${since}`).then((r) => r.metrics).catch(() => null),
                call('reportList', { query: { employeeId: id, kind: 'delivery', limit: 200 } }).catch(() => ({ items: [], nextCursor: null })),
            ])
            const delivered = reports.items.filter((r) => r.updatedAt >= since).length
            const m = machines.find((x) => x.id === own.employee.machineId)?.metadata
            return {
                machine: m ? m.displayName || m.host || null : null,
                agent: own.employee.agent, model: own.employee.model, effort: v2.card.settings?.effort ?? null, directory: own.employee.directory, timezone: own.employee.timezone,
                files: { soul: live?.soul ?? v2.identity.soul, agents: live?.agents ?? v2.identity.agents }, filesOpen: !!live,
                issues: v2.issues.map((i) => ({ id: i.id, text: i.text, count: i.count, when: when(i.updatedAt) })),
                month: { delivered, more: !!reports.nextCursor && delivered === reports.items.length, corrected: metrics?.corrections.count ?? 0 },
            }
        },
        async employeePlugins(id) { return (await call('employeePlugins', { params: { id } })).items },
        async setEmployeePlugin(id, plugin, patch) { return (await call('employeePluginSet', { params: { id, plugin }, body: patch })).items },
        async setEmployeeSetup(id, patch, back) {
            const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v || null])) as V2Body<'employeePatch'>
            // Is the folder there? Only its machine knows. It does not answer when it is away, and it does not read ~.
            const there = !patch.directory || back ? true : patch.directory.startsWith('~') ? null : await v1<{ employee: { machineId: string } }>('GET', `/employees/${encodeURIComponent(id)}`)
                .then((r) => v1<{ exists: Record<string, boolean> }>('POST', `/machines/${encodeURIComponent(r.employee.machineId)}/paths/exists`, { paths: [patch.directory!] })).then((r) => r.exists[patch.directory!.trim()] ?? null).catch(() => null)
            if (there === false) throw new SourceError('那台机器上没有这个目录', 'invalid_input')
            await call('employeePatch', { params: { id }, body }).catch((x: SourceError) => {
                // The hub names the folders it allows; its own words are not for the page.
                const roots = /MATEMIND_ALLOWED_WORKDIRS \(([^)]+)\)/.exec(x.message)?.[1]
                throw roots ? new SourceError(`只能用 ${roots.replaceAll(', ', '、')} 下面的目录`, 'invalid_input') : x
            })
            return there === null ? { unchecked: true } : undefined
        },
        async saveIdentity(id, file, text, was) {
            const path = `/employees/${encodeURIComponent(id)}/identity`
            const now = await v1<Record<IdentityFile, string>>('GET', path)
            if (now[file] !== was) throw new SourceError('这份文件刚被别处改过，没有盖掉它', 'conflict')
            await v1('PUT', path, { file, content: text })
            namesCache = null
        },
        async conversation(id): Promise<Conversation> {
            const [msgs, item, staff, mains, written] = await Promise.all([
                call('conversation', { params: { lineId: id }, query: { limit: PART } }),
                call('itemGet', { params: { lineId: id } }).catch(() => null),
                names(), mainLines(),
                call('reportList', { query: { lineId: id, limit: 100 } }).then((r) => r.items.filter((x) => x.lineId === id && x.writtenAt)).catch(() => []),
            ])
            // The newest part again, in front of it what was read before. No overlap = more came in between than one part.
            const said = msgs.items.filter((m) => !m.waiting), known = talks.get(id), joint = known && said[0] ? known.items.findIndex((m) => m.id === said[0]!.id) : -1
            const talk = known && msgs.hasMore && (joint >= 0 || !said.length) ? { items: said.length ? [...known.items.slice(0, joint), ...said] : known.items, before: known.before } : { items: said, before: msgs.hasMore ? msgs.before ?? null : null }
            keepTalk(id, talk)
            const employeeId = item?.item.employeeId ?? item?.tree.spec.employeeId ?? ''
            const asks = (await decisions().catch(() => [] as InboxItemV2[])).filter((i) => i.lineId === id && i.kind === 'decision')
            // 「[decision] a」 in a round names the option by id; read it as the option's words from this line's decisions.
            const optionLabels = new Map(asks.flatMap((a) => (a.kind === 'decision' ? a.payload.options.map((o) => [o.id, o.label] as [string, string]) : [])))
            // 小哈 has the question of the user, so it does not wait for anybody to see it.
            const quick = !!item && isQuick(item.item), xiaoha = item?.deliveries.some((d) => d.sourceRef?.startsWith('quick:overseer')) ? await overseer() : undefined
            const turns = toTurns([...talk.items, ...msgs.items.filter((m) => m.waiting).map((m) => (quick ? { ...m, waiting: false } : m))], employeeId, optionLabels, staff, written.map((r) => ({ id: r.id, title: r.title, at: [r.writtenAt!, r.updatedAt] })),
                (item?.deliveries ?? []).filter((d) => !d.reportId && d.lineId === id).map((d) => ({ id: d.id, text: d.text, at: d.createdAt, ...(d.sourceRef?.startsWith('quick:overseer') ? { by: xiaoha } : {}) })), item?.item.line.kind !== 'main' && item?.item.line.kind !== 'key')
            // How each answer came about hangs on the last words of its round.
            const at = new Map([...talk.items.map((m) => [m.id, m.createdAt] as const), ...(item?.deliveries ?? []).map((d) => [`given:${d.id}`, d.createdAt] as const)]), works = keepWork(id, msgs.work)
            for (const w of works) if (w.until !== null) { const t = turns.findLast((x) => x.role === 'agent' && !!at.get(x.id) && at.get(x.id)! >= w.since && at.get(x.id)! <= w.until! + 5_000); if (t?.role === 'agent') { t.work = w; if (t.aside === 'step' && !TOOL_WORDS.test(t.text)) delete t.aside } }
            // Open decisions of this line hang under the last answer.
            const lastAgent = [...turns].reverse().find((t) => t.role === 'agent')
            if (lastAgent && lastAgent.role === 'agent') for (const a of asks) { const d = inboxDecision(a); if (d) lastAgent.blocks.push({ kind: 'ask', decision: d }) }
            const st = !item ? 'done' : item.item.line.kind === 'main' || item.item.line.kind === 'key' ? lineState(item.item.line.status, isHeld(item.item)) : toItem(item.item).state
            // Busy also after it handed in: then the status of the line stays 「交了」 while it works on what the user said next.
            const last = turns.at(-1), busy = msgs.busy ?? (item?.item.line.status === 'running' && last?.role === 'me')
            // The round that runs has not come to its end: what it said so far was said on the way.
            const runs = works.at(-1)
            if (busy && runs?.until === null) for (const t of turns) if (t.role === 'agent' && !t.error && (at.get(t.id) ?? 0) >= runs.since && !t.id.startsWith('given:')) t.aside ??= 'step'
            // It stands after what it works on, in front of the words that wait their turn. Left out while words waited, the page of the
            // running one said 「还没答」 and stood still, as if the new words had broken it off.
            const queue = turns.findIndex((t) => t.role === 'me' && t.waiting), here = queue < 0 ? turns.length : queue
            if (item && busy && here > 0) turns.splice(here, 0, { id: 'thinking', role: 'agent', employeeId, when: '', text: '', blocks: [], memories: 0, thinking: true, ...(works.at(-1)?.until === null ? { work: works.at(-1) } : {}) })
            return {
                id,
                employeeId,
                // The item is the line itself, or the one a helper works for. Never the root: moved work hangs under its
                // employee's main line, and 继续 on such an item released that main line.
                itemId: item ? itemOf(item.item.line, mains) : null,
                title: !item ? '对话' : isMachineTitle(item.item.title) ? untitledLine(item.item.line.kind, '') : cleanTitle(item.item.title),
                status: item ? lineStatusLine(item.item) : '',
                state: st,
                turns,
                sessionId: item?.item.line.currentSessionId ?? null,
                ...(busy ? { busy: true } : {}), ...(msgs.stopped ? { stopped: true } : {}), ...(msgs.stopping ? { stopping: msgs.stopping } : {}),
                ...(quick && item.item.line.status !== 'delivered' ? { asksXiaoha: true } : {}),
                lineKind: item?.item.line.kind,
                ...(talk.before ? { earlier: true } : {}),
            }
        },
        async earlier(id) {
            // A part can be all tool calls, with no words in it: read on until there is something to show.
            for (let got = 0; !got; ) {
                const before = talks.get(id)?.before
                if (!before) return
                const r = await call('conversation', { params: { lineId: id }, query: { limit: PART, before } }), now = talks.get(id)
                if (now?.before !== before) return // the dialogue was read anew on the way
                keepTalk(id, { items: [...r.items, ...now.items], before: r.hasMore ? r.before ?? null : null })
                keepWork(id, r.work)
                got = r.items.length
            }
        },
        async reportsHere(refs) {
            const parts: string[][] = []
            for (let i = 0; i < refs.length; i += 100) parts.push(refs.slice(i, i + 100))
            const all = (await Promise.all(parts.map((p) => call('reportList', { query: { refs: p.join() } })))).flatMap((r) => r.items)
            return all.sort((a, b) => b.updatedAt - a.updatedAt).map((x) => ({ id: x.id, title: cleanTitle(x.title), when: when(x.updatedAt), at: x.updatedAt, refs: x.refs ?? [x.id] }))
        },
        async attachment(url) {
            if (!/^\/api\/v2\/attachments\/att_[a-z0-9]+$/.test(url)) throw new SourceError('地址不对', 'invalid_input')
            const token = link.token()
            let res: Response
            try { res = await fetch(link.url(url), { headers: token ? { authorization: `Bearer ${token}` } : {} }) } catch { throw new SourceError('服务器没响应', 'unavailable') }
            // Taken away by the cleanup of old attachments (hub/src/cleanup). The text of the report stays.
            if (res.status === 410) throw new SourceError('已清理', 'cleaned')
            if (!res.ok) throw new SourceError(res.status === 404 ? '文件不在了' : '文件没取到', res.status === 404 ? 'gone' : res.status === 401 ? 'forbidden' : 'unavailable')
            return res.blob()
        },
        async report(id): Promise<Report> {
            const r = await call('reportGet', { params: { id } })
            const md = r.markdown.replace(/^#\s+.*\n+/, '')
            const paras = md.split(/\n{2,}/)
            const leadIdx = paras.findIndex((p) => p.trim() && !p.trim().startsWith('#') && !p.trim().startsWith('|') && !p.trim().startsWith('<'))
            const lead = leadIdx >= 0 ? paras[leadIdx].trim() : ''
            const body = paras.filter((_, i) => i !== leadIdx).join('\n\n')
            const title = r.summary.lineId ? await itemTitle(r.summary.lineId) : null
            return {
                // :id may be a share token; the files of a report need its own id.
                id: r.summary.id,
                title: r.summary.title,
                employeeId: r.summary.employeeId,
                date: when(r.summary.updatedAt),
                readMinutes: Math.max(1, Math.round(r.markdown.length / 500)),
                lead,
                stats: [],
                body,
                markdown: r.markdown,
                page: !!r.html,
                html: r.html ?? undefined,
                itemId: r.summary.lineId,
                item: (r as { itemId?: string }).itemId,
                itemTitle: title,
                conversationId: r.summary.lineId,
                conversationTitle: title,
                decision: null,
                shareUrl: r.summary.shareToken ? `${location.origin}/share/r/${r.summary.shareToken}` : null,
            }
        },
        async reportAsset(reportId, assetId) {
            const token = link.token()
            let res: Response
            try { res = await fetch(link.url(`/api/reports/${encodeURIComponent(reportId)}/assets/${encodeURIComponent(assetId)}`), { headers: token ? { authorization: `Bearer ${token}` } : {} }) } catch { throw new SourceError('服务器没响应', 'unavailable') }
            // Taken away by the cleanup of old attachments (hub/src/cleanup). The text of the report stays.
            if (res.status === 410) throw new SourceError('已清理', 'cleaned')
            if (!res.ok) throw new SourceError(res.status === 404 ? '文件不在了' : '文件没取到', res.status === 404 ? 'not_found' : res.status === 401 ? 'forbidden' : 'unavailable')
            return res.blob()
        },
        async gallery(): Promise<GalleryCell[]> {
            const r = await call('reportList', { query: { limit: 100 } })
            return r.items.map((x) => ({
                id: x.id,
                title: x.title,
                date: when(x.updatedAt),
                employeeId: x.kind === 'material' ? null : x.employeeId,
                cover: x.kind === 'material' ? 'file' : 'report',
                coverArg: x.kind === 'material' ? '资料' : undefined,
                waiting: x.status === 'open' || x.status === 'waiting',
                to: { kind: 'report', id: x.id },
            }))
        },
        async schedules(): Promise<ScheduleOverview> {
            const r = await call('scheduleList')
            // One-time ones in the order of their date, after the ones that repeat.
            const items = [...r.items.filter((s) => !s.cron.startsWith('@once')), ...r.items.filter((s) => s.cron.startsWith('@once')).sort((a, b) => a.cron.localeCompare(b.cron))]
            const list = items.map((s) => toSchedule(s))
            const failed = list.find((s) => s.state === 'stuck')
            const raw = failed ? r.items.find((s) => s.id === failed.id) : null
            return {
                summary: scheduleCount(list),
                failed: failed && raw ? { id: `n-${failed.id}`, employeeId: failed.employeeId, state: 'stuck', title: `${failed.what}上次没做成`, when: raw.lastRun ? when(raw.lastRun.at) : '', context: '可以现在再做一次，或者改时间。' } : null,
                schedules: list,
                held: !!r.held,
            }
        },
        async memory(): Promise<MemoryOverview> {
            const [book, inbox, n, cards] = await Promise.all([call('memoryBook'), decisions().then((items) => ({ items })), names(), call('employeeList').then((r) => r.items).catch(() => [] as Resp<'employeeList'>['items'])])
            const asks: MemoryAsk[] = inbox.items
                .filter((i): i is Extract<InboxItemV2, { kind: 'decision' }> => i.kind === 'decision' && i.payload.source.startsWith('memory:') && !!inboxDecision(i))
                .map((i) => {
                    const d = inboxDecision(i)!
                    // payload.source = 'memory:<conflict|promote|facet_value|layer|domain>:<id>'
                    const raw = (i.payload.source.split(':')[1] ?? 'conflict').replace('conflicts', 'conflict')
                    const kind = (raw === 'facet_value' ? 'facet' : raw) as MemoryAsk['kind']
                    return { id: i.id, kind, employeeId: i.employeeId, tag: { conflict: '冲突', promote: '升原则', facet: '新分面值', layer: '新地址层', domain: '领域变动' }[kind] ?? '要你定', ...askTitle(i.title, d.question), options: d.options, answer: d.answer }
                })
            // No entries here: the memory page reads whole stages with memorySearch, so 16 more calls would be wasted.
            const chapters = book.chapters.map((c) => {
                // A chapter coordinate is a set: "@user:default,@employee:e7,@domain:读书会".
                const parts = parseCoordinate(c.coordinate)
                const kind: 'you' | 'employee' | 'domain' = parts.domain ? 'domain' : parts.employee ? 'employee' : 'you'
                const name = kind === 'employee' ? n.get(parts.employee) ?? `员工 ${parts.employee}` : kind === 'domain' ? domainName(parts.domain) : '你'
                return { id: c.coordinate, kind, name, meta: residentMeta(c, kind === 'employee' ? cards.find((e) => e.id === parts.employee) : undefined), employeeId: kind === 'employee' ? parts.employee : undefined, domainKey: kind === 'domain' ? parts.domain : undefined, total: c.total, entries: [] }
            })
            const total = book.chapters.reduce((a, c) => a + c.total, 0)
            const open = asks.filter((a) => !a.answer).length
            return { total, summary: `团队记住了 ${total} 条，有 ${open} 件要你定。`, asks, chapters }
        },
        async memorySearch(q, f = {}): Promise<MemorySearchResult> {
            // q empty: the hub lists the whole slice. With q it searches the entries of that status, best first, 30 at most;
            // track 0: the user only looks, so nothing is counted as 带进工作.
            const query = { ...(q ? { q, track: '0' as const } : {}), ...(f.scope ? { scope: f.scope } : {}), ...(f.facet ? { facet: f.facet } : {}), ...(f.stage === 'stopped' ? { status: 'archived,superseded' } : f.archived ? { status: 'archived' } : f.stage === 'candidate' ? { status: 'candidate' } : {}), limit: q ? 30 : 2000 }
            const [r, n] = await Promise.all([
                f.stage === 'stopped' && !q && !f.facet ? stoppedEntries(f.scope).then((es) => ({ total: es.length, hits: es.map((entry) => ({ entry })) })) : call('memorySearch', { query }), names(),
            ])
            const entries = r.hits.map((h) => toMemory(h.entry, n))
            const groups = new Map<string, MemoryEntry[]>()
            for (const m of entries) {
                const k = `${m.addressLabel.split(' › ')[0]} · ${m.facet}`
                groups.set(k, [...(groups.get(k) ?? []), m])
            }
            const count = (f: (m: MemoryEntry) => string) => [...entries.reduce((acc, m) => acc.set(f(m), (acc.get(f(m)) ?? 0) + 1), new Map<string, number>())].map(([name, c]) => ({ name, count: c }))
            return {
                query: q,
                total: r.total,
                summary: entries.length ? `找到 ${r.total} 条。` : q ? '没找到。换个说法再试。' : '这里还没有记忆。',
                groups: [...groups].map(([name, es]) => ({ name, entries: es })),
                dist: count((m) => m.addressLabel.split(' › ')[0]),
                facets: count((m) => m.facet),
            }
        },
        async memoryEntry(id) {
            const [first, n] = await Promise.all([call('memoryGet', { params: { id } }), names()])
            // An old version leads to the memory it belongs to; the page has no place of its own for it.
            const head = first.entry.status === 'active' || first.entry.status === 'candidate' || !first.versions.length ? first.entry : headOf(first.versions)
            const r = head.id === id ? first : await call('memoryGet', { params: { id: head.id } })
            const m = toMemory(r.entry, n, r.versions)
            m.srcRefs = r.sources.map(srcOf)
            return m
        },
        async runtime(): Promise<Runtime> {
            const [ops, lines, n] = await Promise.all([call('opsOverview'), call('opsLines', { query: { include: 'active' } }), names()])
            const tree: RunTreeItem[] = lines.roots.map((r) => {
                const held = isHeld(r)
                const emp = r.spec.employeeId ?? ''
                const who = emp ? n.get(emp) ?? inTwo('员工', 'the employee') : ''
                const title = lineTitle(r.spec, r.line.kind, who)
                const state = lineState(r.line.status, held)
                return {
                    itemId: r.line.id,
                    title,
                    employeeId: emp,
                    state,
                    now: isQuick(r) && r.line.status === 'opening' ? '等小哈回答' : held ? pauseLine((r as { pauseReason?: string | null }).pauseReason, !!r.spec.legacyRef) : ({ opening: '正在开工', running: '在做', blocked: '在等你', delivered: '交了，等你看', closed: '做完了', failed: '没做成' } as Record<string, string>)[r.line.status] ?? '',
                    paused: held,
                    pauseReason: held ? (r as { pauseReason?: string }).pauseReason : undefined,
                    ...(r.line.kind === 'main' || r.line.kind === 'key' ? { resident: true } : {}),
                    kids: [{ id: r.line.id, kind: '对话' as const, employeeId: emp, text: `${n.get(emp) ?? inTwo('员工', 'the employee')}的主对话`, last: `最近：${when(r.line.updatedAt)}`, time: when(r.line.createdAt), sessionId: r.line.currentSessionId, paused: held }, ...treeKids(r, emp)],
                }
            })
            const stuckItem = tree.find((t) => t.state === 'stuck' || t.kids.some((k) => k.error))
            const badAccounts = ops.accounts.filter((a) => a.state !== 'ok')
            const clones = tree.flatMap((t) => t.kids).filter((k) => k.kind === '分身').length
            const chats = tree.flatMap((t) => t.kids).filter((k) => k.kind === '群聊').length
            return {
                summary: [counted(tree), `${clones} 个分身`, `${chats} 个群聊`, `排队 ${ops.queue.pending} 条`, ops.lines.stuck ? `${ops.lines.stuck} 件卡住` : '', badAccounts.length ? `${badAccounts.length} 个账号不能用` : ''].filter(Boolean).join(' · '),
                stuck: stuckItem ? { id: `n-${stuckItem.itemId}`, employeeId: stuckItem.employeeId, state: 'stuck', title: `${stuckItem.title}卡住了`, when: '', context: stuckItem.kids.find((k) => k.error)?.error ?? stuckItem.now, link: { label: '去处理', to: { kind: 'item', id: stuckItem.itemId } } } : null,
                tree,
                last24h: ops.heals24h ? `近一天系统自己修好 ${ops.heals24h} 次` : '',
                accounts: ops.accounts.map((a) => ({ ...a, label: accountName(a.label || a.id) })),
                machines: ops.machines,
            }
        },
        async itemOfSession(sessionId) {
            const { roots } = await call('opsLines', { query: { include: 'all' } })
            // A line that moved here from the old app names its old session in its brief.
            const old = `/sessions/${sessionId}`
            const find = (list: LineNodeV2[]): LineNodeV2 | undefined => {
                for (const n of list) { const hit = n.line.currentSessionId === sessionId || n.spec.brief?.includes(old) ? n : find(n.children); if (hit) return hit }
                return undefined
            }
            const n = find(roots)
            return n ? itemOf(n.line, await mainLines()) : null
        },
        async dangers(itemId) {
            const r = await call('inboxList', { query: { status: 'all', limit: 100, per: 'kind', rule: DANGER_RULE, under: itemId } })
            // An older hub does not know the filter and answers with everything.
            return r.items.flatMap((i) => {
                if (i.kind !== 'fault' || i.payload.ruleKey !== DANGER_RULE) return []
                const said = i.payload.target.startsWith('record:') ? /^依据：([\s\S]*?)\n退回：([\s\S]*)$/.exec(i.payload.detail) : null, unsaid = r.unsaid?.[i.id]
                return [{ id: i.id, what: i.title.replace(/^(?:危险命令：|Dangerous command: )/, ''), employeeId: i.employeeId, item: i.lineId ? r.itemOf?.[i.lineId] ?? i.lineId : null, when: when(i.updatedAt), ...(i.count > 1 ? { times: i.count } : {}), ...(said ? { record: { why: said[1]!, back: said[2]! } } : {}), ...(unsaid ? { unsaid } : {}) }]
            })
        },
        async notAsked(itemId) {
            const { items } = await call('askHeld', { query: {} })
            // An older hub does not say itemId, and nothing is shown.
            return items.filter((h) => (h as { itemId?: string | null }).itemId === itemId).map((h) => ({ id: h.id, question: h.question.split('\n')[0]!, why: fromHub(h.how), when: when(h.at), askId: (h as { askId?: string }).askId }))
        },
        async recentEvents(limit = 30) {
            // One newest-first read (order=desc): the hub returns the latest `limit` events.
            // Some of them are no news: then the next older ones take their place, a few times at most.
            const news: Resp<'opsEvents'>['items'] = []
            for (let before: number | undefined, n = 0; news.length < limit && n < 4; n++) {
                const { items } = await call('opsEvents', { query: { order: 'desc', limit, ...(before === undefined ? {} : { before }) } })
                news.push(...items.filter((e) => !ONLY_HINTS.has(e.type)))
                if (items.length < limit) break
                before = Math.min(...items.map((e) => e.id))
            }
            // Line titles from the line forest (items as a fallback while opsLines is 501); rule names from opsRules.
            const titles = new Map<string, string>()
            const forest = await call('opsLines', { query: { include: 'all' } }).catch(() => null)
            const who = await names()
            const walk = (node: LineNodeV2) => { titles.set(node.line.id, lineTitle(node.spec, node.line.kind, (node.spec.employeeId && who.get(node.spec.employeeId)) || '')); node.children.forEach(walk) }
            forest?.roots.forEach(walk)
            if (!forest) (await allItems('all').catch(() => [])).forEach((i) => titles.set(i.line.id, i.title))
            const ops = await call('opsOverview').catch(() => null)
            const machine = (id: string) => ops?.machines.find((m) => m.id === id)?.name ?? '一台机器'
            const rules = await call('opsRules').catch(() => ({ items: [] as Resp<'opsRules'>['items'] }))
            const words: EventNames = {
                line: (id) => (id ? titles.get(id) ?? `线 ${id.slice(0, 8)}` : '系统'),
                rule: (key) => rules.items.find((r) => r.key === key)?.description || key,
            }
            return news.sort((a, b) => b.id - a.id).slice(0, limit).map((e) => ({ id: e.id, at: e.at, when: when(e.at), kind: EVENT_LABEL[e.type] ?? e.type, text: plainEvent(e, words, machine), lineId: e.lineId }))
        },
        async me(): Promise<MeOverview> {
            // A read that fails leaves its line empty: 「0 个」 for something that was not read would be made up.
            const [me, sched, book, inbox, lines, ops, n] = await Promise.all([
                call('me'),
                call('scheduleList').catch(() => null),
                call('memoryBook').catch(() => null),
                call('inboxList', { query: { status: 'open', limit: 200, per: 'kind' } }).catch(() => null),
                call('opsLines', { query: { include: 'active' } }).catch(() => null),
                call('opsOverview').catch(() => null),
                names(),
            ])
            const signIn = (ops?.accounts ?? []).filter((a) => a.state === 'auth_failed').length
            const enabled = (sched?.items ?? []).filter((s) => s.enabled && s.nextRunAt).sort((a, b) => a.nextRunAt! - b.nextRunAt!)
            const next = enabled[0]
            const memAskList = (inbox?.items ?? []).filter((i) => i.kind === 'decision' && i.payload.source.startsWith('memory:'))
            const memAsk = memAskList[0]
            const memAsks = memAskList.length
            // No employee on the decision (memory:promote of a Acme memory with @user and @domain:acme only):
            // name the domain from the memory's coordinates instead.
            const memId = memAsk && !memAsk.employeeId && memAsk.kind === 'decision' ? memAsk.payload.source.split(':')[2] : undefined
            const memDomain = memId ? await call('memoryGet', { params: { id: memId } }).then((r) => r.entry.coordinates.domain ?? null).catch(() => null) : null
            const stuck = (lines?.roots ?? []).filter((r) => r.line.status === 'failed' && !r.paused).length
            const issues = (inbox?.items ?? []).filter((i) => isSystemIssue(toInbox(i))).length
            const stuckRoot = lines?.roots.find((r) => r.line.status === 'failed' && !r.paused)
            const waiting = (inbox?.items ?? []).filter((i) => i.kind === 'decision' || i.kind === 'violation').length
            // 在做 = not paused; paused lines are counted apart (21 「在做」 were all paused).
            const held = lines ? lines.roots.filter(isHeld).length : 0
            const active = lines ? lines.roots.length - held : 0
            const nameOf = (id: string | null | undefined) => (id ? n.get(id) ?? inTwo('员工', 'the employee') : '')
            return {
                name: me.name,
                // One plain sentence about today, never instance or version numbers. Nothing with 0.
                line: [waiting ? `${waiting} 件等你` : '', active ? `${active} 件在做` : '', held ? `${held} 件暂停` : ''].filter(Boolean).join('，'),
                schedules: {
                    value: sched ? scheduleCount(sched.items.map((s) => toSchedule(s))) : '',
                    peek: sched?.held ? '试用期都先不做' : next ? `下一个 ${new Date(next.nextRunAt!).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}：${nameOf(next.employeeId)}${firstLine(next.name || next.prompt, 20)}` : '没有排着的',
                    employeeId: next?.employeeId ?? null,
                },
                memory: {
                    // Count what the user can act on (memory decisions in the inbox); memoryBook.pendingDecisions can disagree.
                    value: book ? `${book.chapters.reduce((a, c) => a + c.total, 0)} 条生效${memAsks ? `，${memAsks} 件要你定` : ''}` : '',
                    peek: memAsk ? `${nameOf(memAsk.employeeId) || (memDomain ? `${domainName(memDomain)} 领域` : '记忆')}想让你定：${firstLine(memAsk.title, 24)}` : '都定完了',
                    employeeId: memAsk?.employeeId ?? null,
                    asking: !!memAsk,
                },
                // The wall has its own list (/api/gallery); 我 reads its count there. The report list is cut at 50, so its length is not a count.
                gallery: { value: '', peek: '', employeeIds: [] },
                runtime: {
                    value: !lines ? '' : [stuck ? `${stuck} 件卡住` : signIn ? '' : '没有卡住的', signIn ? `${signIn} 个账号要重新登录` : '', issues ? `${issues} 条遗留问题` : '', active ? `${active} 件在做` : '', held ? `${held} 件暂停` : ''].filter(Boolean).join('，'),
                    peek: stuckRoot ? `${nameOf(stuckRoot.spec.employeeId)}的「${firstLine(lineTitle(stuckRoot.spec, stuckRoot.line.kind, ''), 16)}」卡住了` : '',
                    employeeId: stuckRoot?.spec.employeeId ?? null,
                },
                account: { value: '账号池、机器、通知' },
            }
        },
        async settings(): Promise<SettingsData> {
            const me = await call('me').catch(() => null)
            return {
                summary: '模型、账号池和机器在「高级」里改。',
                email: '—',
                plan: '看账号池',
                displayName: me?.name ?? '你',
                model: 'Opus 5.5',
                thinking: '自动',
                pushOnlyDecisions: true,
                dailySummary: false,
                pushTo: '这台设备',
                theme: (localStorage.getItem('v2.theme') as SettingsData['theme']) ?? 'system',
                services: [],
            }
        },

        async dispatch(input, requestId = rid()) {
            if (input.itemId) {
                // A noted item, or work that changes hands: give it to the employee (releases the draft pause), with the words.
                const cur = await call('itemGet', { params: { lineId: input.itemId } })
                // A noted item starts, and running work changes hands. Every item has an owner (AD-35), so
                // 「not started」 tells a noted item, not a missing owner.
                // A retry goes the same way: the first try may have handed it over and lost only the answer.
                if (handedOver.has(requestId) || itemSide(cur.item) === 'note' || cur.item.employeeId !== input.employeeId) {
                    handedOver.add(requestId)
                    await call('itemAssign', { params: { lineId: input.itemId }, body: { employeeId: input.employeeId, note: cleanTitle(cur.item.title) === input.text ? undefined : input.text, requestId } })
                    if (input.attachments.length) await call('compose', { body: { text: input.text, attachmentIds: input.attachments.map((a) => a.id), to: { kind: 'line', lineId: input.itemId }, requestId: `${requestId}:files` } })
                    return { itemId: input.itemId, conversationId: input.itemId }
                }
            }
            const r = await call('compose', {
                body: {
                    text: input.text,
                    attachmentIds: input.attachments.map((a) => a.id),
                    to: input.itemId ? { kind: 'line', lineId: input.itemId } : { kind: 'new_item', employeeId: input.employeeId },
                    requestId,
                },
            })
            return { itemId: input.itemId ?? r.lineId, conversationId: r.lineId }
        },
        async note(title, requestId = rid()) {
            const r = await call('itemCreate', { body: { title: firstLine(title, 120), text: title, attachmentIds: [], employeeId: null, start: false, requestId } })
            return toItem(r.item)
        },
        async reply(lineId, text, attachments, requestId = rid()) {
            const r = await call('compose', { body: { text, attachmentIds: attachments.map((a) => a.id), to: { kind: 'line', lineId }, requestId } })
            return r.lineId === lineId ? undefined : r.lineId
        },
        async upload(files): Promise<Attachment[]> {
            const out: Attachment[] = []
            for (const f of files) {
                const fd = new FormData()
                fd.append('file', f)
                const a = await call('uploadAttachment', { body: fd })
                out.push({ id: a.id, name: a.name, size: a.size, ref: a.url })
            }
            return out
        },
        async decide(decisionId, optionId) {
            await call('inboxAct', { params: { id: decisionId }, body: { action: 'answer', choice: optionId } })
        },
        async undoDecision(decisionId) {
            await call('inboxAct', { params: { id: decisionId }, body: { action: 'reopen' } })
        },
        async dismissInbox(id) {
            await call('inboxAct', { params: { id }, body: { action: 'dismiss' } })
        },
        async takeBackMessage(id) {
            await call('messageTakeBack', { params: { id } })
        },
        async closeItem(itemId) {
            await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'close', cascade: true, requestId: rid() } })
        },
        async reopenItem(itemId, requestId = rid()) {
            await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'reopen', requestId } })
            // Back in the list, whatever took it off: 挂起, 知道了, or 归档 of an older version.
            await call('itemMark', { body: { lineIds: [itemId], archived: false, snoozedUntil: null, seen: null } })
        },
        async discardNote(itemId) {
            // Not there = it went on an earlier try whose answer was lost.
            await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'discard', requestId: rid() } }).catch((e: SourceError) => { if (e.code !== 'not_found') throw e })
        },
        async takeBackItem(itemId, employeeId, hold) {
            const now = employeeId ? (await call('itemAssign', { params: { lineId: itemId }, body: { employeeId, requestId: rid() } })).item.pauseReason : null
            // After the assign: it lets go of this hold, but not on trial, where the hold is still there.
            if (hold && now !== hold) await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'pause', reason: hold, requestId: rid() } })
        },
        async modelList() { return call('modelList') },
        async setRun(itemId, w) {
            await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'settings', ...w, requestId: rid() } })
        },
        async renameItem(itemId, title) {
            await call('lineUpdate', { params: { lineId: itemId }, body: { op: 'rename', title, requestId: rid() } })
        },
        async snoozeWork(itemId, until) {
            await call('lineUpdate', { params: { lineId: itemId }, body: until === null ? { op: 'resume', reason: 'snooze', requestId: rid() } : { op: 'pause', reason: 'snooze', ...(until ? { until } : {}), requestId: rid() } })
        },
        async stopWork(lineId) {
            await call('lineUpdate', { params: { lineId }, body: { op: 'stop', requestId: rid() } })
        },
        async releaseWork(lineId) {
            await call('lineUpdate', { params: { lineId }, body: { op: 'release', requestId: rid() } })
        },
        async pauseItem(itemId, paused, until) {
            await call('lineUpdate', { params: { lineId: itemId }, body: paused ? { op: 'pause', reason: 'user', ...(until ? { until } : {}), requestId: rid() } : { op: 'resume', requestId: rid() } })
        },
        // Editing the text makes a new version with a NEW id; undo returns the restored version, also another id.
        // Always read back by the id the hub returns, and the page switches to it.
        async editMemory(id, patch) {
            const r = await call('memoryEdit', { params: { id }, body: patch })
            // The hub answers ok but keeps a superseded entry as it is; say so instead of pretending.
            const want = (patch as { status?: string }).status
            if (want && r.entry.status !== want) throw new SourceError('它已经被新的一条取代了', 'invalid_transition')
            return source.memoryEntry(r.entry.id)
        },
        async revertMemory(id) {
            const r = await call('memoryUndo', { params: { id } })
            return source.memoryEntry(r.entry.id)
        },
        async archiveMemory(id) {
            await call('memoryEdit', { params: { id }, body: { status: 'archived' } })
        },
        async setEmployeeRole(employeeId, role, was) {
            if (was !== undefined) {
                const r = await call('employeeGet', { params: { id: employeeId } })
                if (wholeRole(r.card.role, r.identity.soul) !== was) throw new SourceError('这句刚被别处改过，没有盖掉它', 'conflict')
            }
            await call('employeePatch', { params: { id: employeeId }, body: { role } })
            namesCache = null
        },
        async arrangeStaff(change) {
            if ('ids' in change) await v1('POST', '/employees/order', { ids: change.ids })
            else await v1('PATCH', `/employees/${encodeURIComponent(change.id)}`, { pinned: change.pinned })
        },
        async staffMachines() {
            return (await call('employeeMachines')).items
        },
        async createEmployee(input, requestId = rid()) {
            const { card } = await call('employeeCreate', { body: { ...input, requestId } as V2Body<'employeeCreate'> })
            namesCache = mainsCache = null
            return { id: card.id, mainConversationId: card.mainLineId }
        },
        async leaving(id) {
            return call('employeeLeaving', { params: { id } })
        },
        async removeEmployee(id, name, work, requestId = rid()) {
            const r = await call('employeeRemove', { params: { id }, body: { name, work, requestId } })
            namesCache = mainsCache = null
            return r
        },
        async editSchedule(id, { paused, ...change }, was) {
            const r = await call('schedulePatch', { params: { id }, body: { ...change, ...(paused === undefined ? {} : { enabled: !paused }), ...(was && Object.keys(was).length ? { was } : {}) } })
            return toSchedule(r.item)
        },
        async deleteSchedule(id) {
            await call('scheduleDelete', { params: { id } })
        },
        async restoreSchedule(id) {
            return toSchedule((await call('scheduleRestore', { params: { id } })).item)
        },
        async scheduleRuns(id) {
            const [runs, all] = await Promise.all([call('scheduleRuns', { params: { id }, query: { limit: RUNS_MAX } }), call('scheduleList')])
            const inMain = all.items.find((s) => s.id === id)?.mode === 'main'
            return runs.items.map((r) => toRun(r, inMain))
        },
        async employeeTimezone(id) {
            return (await call('employeeGet', { params: { id } })).card.settings?.timezone || 'Asia/Shanghai' // the fallback of the hub
        },
        async rerunSchedule(id, requestId = rid()) {
            await call('scheduleRunNow', { params: { id }, body: { requestId } })
        },
        async draftSchedule(text) {
            const list = await source.employees().catch(() => [] as Employee[])
            return draftFromSentence(text, list)
        },
        async createSchedule(draft, requestId = rid()) {
            if (!draft.employeeId) throw new SourceError('没认出是哪位员工。在句子里写上员工的名字。', 'invalid_input')
            // New schedules start disabled on the v2 instance (safety switch); the list shows the new one first, with a button to turn it on.
            // The row shows who and when, so the name is only the task (「橱窗编辑：看昨天的数据」 → 「看昨天的数据」).
            const name = firstLine(draft.whoLine.replace(/^[^：:]*[：:]\s*/, ''), 40) || firstLine(draft.text, 40)
            const r = await call('scheduleCreate', { body: { employeeId: draft.employeeId, name, cron: draft.cron ?? '0 8 * * *', timezone: draft.timezone, prompt: draft.prompt ?? draft.text, attachmentIds: draft.attachments?.map((a) => a.id), mode: 'isolated', enabled: false, ...(draft.reports === undefined ? {} : { reports: draft.reports }), requestId } })
            return toSchedule(r.item)
        },
    }
    return source
}
