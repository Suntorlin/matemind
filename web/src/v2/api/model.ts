/**
 * View models for the v2 web pages.
 * Pages read only these shapes. A DataSource (mock or hub) fills them.
 * The hub contracts live in shared/src/v2; the hub source maps them to these shapes.
 */
import { inTwo } from '@/i18n/runtime'
import type { ItemGroup, RunWith } from '@matemind/protocol/v2'
import type { Work } from './steps'

/** The eyes of an agent orb. wait = waits for you, busy = works, stuck = blocked, done = idle or delivered,
 *  off = paused, not reachable, or not known: never drawn as done. */
export type AgentState = 'wait' | 'busy' | 'stuck' | 'done' | 'off'

export const TEXTURES_ORDER = ['lagoon', 'rose', 'citrus', 'ocean', 'ember', 'fern', 'orchid', 'lilac'] as const
export type Texture = (typeof TEXTURES_ORDER)[number] | 'iris'

export interface Action {
    id: string
    label: string
    /** primary = the recommended choice. */
    primary?: boolean
    /** What it is good for and what it costs. name: the label without that. */
    note?: string
    name?: string
}

export interface Decision {
    id: string
    question: string
    options: Action[]
    /** What it is about, and the pictures it asks about, from its report or its employee. */
    background?: string
    /** All of it, when that is a part. */
    detail?: string
    pictures?: { src: string; alt: string }[]
    reportId?: string | null
    /** The option the user chose. Set while undo is still possible. */
    answer?: string
    /** One line that says what happens after the answer. */
    after?: string
}

export interface Employee {
    id: string
    name: string
    /** One sentence: what this employee is responsible for. Null = not written yet. */
    role: string | null
    /** Short domain line, for example "读书会 · 橱窗 · 通知". */
    domains: string
    texture: Texture
    state: AgentState
    /** One sentence about what it does now. */
    now: string
    lastDelivery: string | null
    /** Shown in the composer row of often-used employees. */
    often?: boolean
    machine?: string
    /** AD-35: staff (default), supervisor (主管, owns items nobody was picked for), overseer (小哈, takes no work). */
    position?: EmployeePosition
    /** Set while the employee is held: 'trial' = the whole instance is on trial, else the hub's reason. */
    pauseReason?: string
    /** Its own dialogue, for 「跟他说」. */
    mainConversationId?: string | null
    pinned?: boolean
    /** Its place in the order the user dragged. null = never dragged. */
    order?: number | null
    createdAt?: number
    /** The user removed this employee: only its history is left. */
    gone?: boolean
}

/** A machine a new employee can live on. folder: where the folders of employees are there. null = nowhere yet. */
export type StaffMachine = { id: string; name: string; online: boolean; isDefault: boolean; folder: string | null }
export type NewEmployee = { name: string; role: string; machineId: string; model: string | null; effort: string | null }
/** What an employee has when the user is about to remove it. */
export type Leaving = { items: { id: string; title: string }[]; schedules: number; asks: { /** They go where their item goes. */ withItems: number; other: number }; reports: number; memories: number }
/** What becomes of the open work and the schedules. null = there are none. */
export type LeavingWork = { to: 'close' } | { to: 'hand'; employeeId: string } | null

/** The user arranges the staff: a whole new order (no ids = no order of the user any more), or one pin. */
export type StaffChange = { ids: string[] } | { id: string; pinned: boolean }

/** The user's order: pinned first, then as dragged, then the ones never dragged. 0 = the user has not said, so a list keeps its own order there. */
export function staffOrder(a?: Employee, b?: Employee): number {
    const x = a?.order ?? Infinity, y = b?.order ?? Infinity
    return Number(!!b?.pinned) - Number(!!a?.pinned) || (x === y ? 0 : x - y)
}

/** The list as the hub gives it after a change (hub identity/queries.ts employees()). Doing one twice changes nothing more. */
export function arrangeStaff<T extends Employee>(list: T[], change: StaffChange): T[] {
    const at = 'ids' in change ? new Map(change.ids.map((id, i) => [id, i])) : null
    return list.map((e) => (at ? { ...e, order: at.get(e.id) ?? null } : 'id' in change && e.id === change.id ? { ...e, pinned: change.pinned } : e))
        .sort((a, b) => staffOrder(a, b) || (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

export type EmployeePosition = 'staff' | 'supervisor' | 'overseer'
export const POSITION_LABEL: Record<EmployeePosition, string> = { staff: '', supervisor: '主管', overseer: '小哈 · 总管' }

export interface EmployeeDomain {
    name: string
    now: string
    when: string
    /** The item this domain is busy with, when there is one: the row opens it. */
    itemId?: string
}

export interface DeliveryRef {
    id: string
    title: string
    kind: 'report' | 'link' | 'file' | 'result'
    when: string
    reportId?: string | null
    url?: string | null
    /** One line of feedback or result, for example "首页还可以". */
    sub?: string
    /** When it was delivered (ms), for the page order. */
    at?: number
    /** The item it was delivered for: a click opens the item on this report's page. */
    itemId?: string
}

export interface MemoryRef {
    id: string
    text: string
    /** Where it came from, short: "你说的", "原则", "经验". */
    src: string
    /** How often it went into work: 「4 次」. Undefined = not yet. */
    uses?: string
}

export interface EmployeeDetail extends Employee {
    /** The thing it waits on you for, shown as the big block. */
    waiting: NowBlock | null
    domainList: EmployeeDomain[]
    deliveries: DeliveryRef[]
    /** There are older ones than these. */
    moreDeliveries?: boolean
    recentMemories: MemoryRef[]
    mainConversationId: string | null
}

export type IdentityFile = 'soul' | 'agents'
/** 员工 › 设置. What the hub keeps about how an employee runs. */
export interface EmployeeConfig {
    /** Null = its machine is not connected, so its name is not known here. */
    machine: string | null
    agent: string
    model: string | null
    /** How long it thinks: low … max. null = the default. */
    effort: string | null
    directory: string
    timezone: string
    files: Record<IdentityFile, string>
    /** The files can be written now: the machine that holds them is connected. */
    filesOpen: boolean
    issues: { id: string; text: string; count: number; when: string }[]
    /** Last 30 days. more: at least that many. corrected = how often the user corrected it. */
    month: { delivered: number; more?: boolean; corrected: number }
}

/** What a session of this employee starts with. null or empty = the default. It counts from the next start, not in a session that runs. */
export type EmployeeSetup = Partial<Pick<EmployeeConfig, 'model' | 'effort' | 'directory' | 'timezone'>>

/** The big block at the top of a page: the one thing that needs you most. */
export interface NowBlock {
    id: string
    employeeId: string
    state: AgentState
    title: string
    when: string
    context: string
    steps?: { text: string; sub?: string; you?: boolean }[]
    decision?: Decision
    /** Secondary link, for example "看对比报告". */
    link?: { label: string; to: LinkTarget }
}

export type LinkTarget =
    | { kind: 'item'; id: string; report?: string }
    | { kind: 'conversation'; id: string }
    | { kind: 'report'; id: string }
    | { kind: 'employee'; id: string }
    | { kind: 'schedule'; id: string }
    | { kind: 'url'; url: string }

export type InboxGroup = 'reply' | 'stuck' | 'today' | 'done'
export const INBOX_GROUP_ORDER: InboxGroup[] = ['reply', 'stuck', 'today', 'done']
export const INBOX_GROUP_LABEL: Record<InboxGroup, string> = {
    reply: '等你回复',
    stuck: '卡住',
    today: '今天截止',
    done: '交付了',
}

export interface InboxEntry {
    id: string
    group: InboxGroup
    employeeId: string | null
    state: AgentState
    say: string
    ctx: string
    when: string
    /** Morning report or a scheduled result. */
    brief?: boolean
    /** Material the user uploaded and the team filed. */
    material?: boolean
    decision?: Decision
    to: LinkTarget | null
    createdAt: number
    /** Its line hangs: 放开它 ends the session and starts it anew. */
    release?: string
    /** It says that something hangs or cannot start (卡住了), not only that something happened. */
    hang?: boolean
    /** Something was handed in. */
    handIn?: boolean
    /** The item it belongs to, also when it names a line under it. */
    item?: string
    /** The schedule it speaks of. An alert speaks of all its runs, a hand-in of one. */
    schedule?: string
    /** The whole text for a row that opens in place (no item to go to): the full detail and any numbers. */
    detail?: string[]
}

/**
 * One line of the 操作记录. 危险命令: a command that an employee ran and the monitor wrote down. record: what an employee did on a word the user
 * gave before, in its own words. Nobody has to do anything.
 */
export interface Danger { id: string; what: string; employeeId: string | null; /** Its item; the dialogue of the employee when it belongs to none. */ item: string | null; when: string; /** How often, when more than once. */ times?: number; record?: { why: string; back: string }; /** How many times of a push or a release have no record that fits. */ unsaid?: number }

/** A question that did not come to the user, and why: their own words, or that it is done as they said. */
/** askId: it stood on the card and went by itself; it can be brought back. */
export interface NotAsked { id: string; question: string; why: string; when: string; askId?: string }

/**
 * Where an item stands. The hub says it (ItemStandingSchema) and every page and number reads it; no page works it out.
 * ask, stuck, given: 要你定, 卡住了, 交给你看的. team: 在做, or with `paused` it stands still. note: 先记下. seen: still open, the user
 * pressed 知道了 on what it gave, or it went to the employee who sent it out. done: over.
 */
export type ItemSide = 'ask' | 'stuck' | 'given' | 'team' | 'done' | 'note' | 'seen'
/** The user has the next move. */
export const isYours = (i: Pick<Item, 'side'>) => i.side === 'ask' || i.side === 'stuck' || i.side === 'given'

export interface Item {
    /** Its idle process was ended to save memory; the next words wake it. */
    asleep?: boolean
    id: string
    title: string
    /** One sentence about where it stands now. No progress numbers. */
    status: string
    employeeId: string | null
    state: AgentState
    side: ItemSide
    /** It hangs: which line to let go, and why. With ask too: its row says both. */
    hangs?: { line: string; why: 'quiet' | 'start' | 'unopened'; since: number }
    /** It waits for somebody else than the user; status says for whom. */
    waits?: boolean
    /** Something runs on it or under it, also while it asks. */
    running?: boolean
    /** With given: when the newest thing to look at came (知道了 sends it). */
    resultAt?: number
    /** For a noted item: when the user wrote it down. */
    notedAt?: string
    /** 小哈 answers it, no employee has it until the user says more. */
    quick?: boolean
    /** The user paused it and everything under it. */
    paused?: boolean
    /** Why (the hub's pause hold reason: trial / user / spawn_failed …), when the hub sends it. Shown only in 概览. */
    pauseReason?: string
    updatedAt: number
    /** When something last happened to it, in words. */
    when?: string
    createdAt?: number
    /** What was handed in last, one line. */
    last?: string
    /** Came from the old system and has not gone on yet. Undefined = the hub does not say. */
    migrated?: boolean
    /** On top of the list, and since when. */
    pinned?: number
    /** 挂起: off the list until this time (ms). A time in the past = it came back by itself. */
    snoozedUntil?: number
    /** It went to another employee than the one it stood under. Undefined = the hub does not say (it stands under nobody). */
    handed?: boolean
    /** It is over, or its result is with the user. */
    handedIn?: boolean
    /** Once it is over, what the user says in it opens it again. Not: work from the old system, and what failed. */
    reopens?: boolean
    /** The dialogue of its employee, here because the user wrote in it. Off the list is all that can be done with it: it never ends. */
    resident?: true
    /** An employee sent it out by itself. It has no row on the list; the page of the employee has it. of: the item its work counts in; null = none, so 收件箱 shows it itself when it needs the user. */
    helper?: { of: string | null }
    /** The thing it is a part of. null = it stands alone. Undefined = the hub does not say. */
    group?: ItemGroup | null
    /** It is one run of this schedule. at: when it started. */
    schedule?: { id: string; name: string; reports: boolean; /** The user chose 不用汇报. */ quiet: boolean; at: number }
    /** Only on a row of the list that stands for several items (screens/Bunch.tsx). */
    bunch?: Bunch
}
/** Several items that are one thing. members: without the summary. lead: the one that needs the user most. */
export type Bunch = { group: ItemGroup; members: Item[]; summary: Item | null; lead: Item; /** The members are the runs of this schedule, newest first. group only holds their name then: the hub has no such group. */ schedule?: string }

export interface ConversationRef {
    id: string
    employeeId: string
    state: AgentState
    say: string
    ctx: string
    when: string
    quiet?: boolean
}

export interface ItemDetail extends Item {
    summary: string
    now: NowBlock | null
    /** What its next session runs with. own: set on this item. */
    runs?: { model: string | null; effort: RunWith['effort'] | null; own: RunWith }
    conversations: ConversationRef[]
    deliveries: DeliveryRef[]
    memories: MemoryRef[]
}

export type Block =
    | { kind: 'report'; title: string; reportId: string; kpis?: { value: string; label: string }[]; chart?: boolean }
    | { kind: 'ask'; decision: Decision }
    | { kind: 'files'; files: { name: string; size: string }[] }

export type Turn =
    | { id: string; role: 'me'; text: string; files?: { name: string; size: string; /** Where the app gets it. */ url?: string }[]; pending?: boolean; /** No session has it yet: it can be taken back. */ waiting?: boolean; /** What the thing was opened with: it is taken back with the thing, not alone. */ job?: boolean; /** Who asks, when it is not the user. */ from?: string; /** What Matemind sent along under these words. */ background?: string; /** Here the item changed hands: who had it before. */ moved?: string }
    /** Words between employees: a step of the work, not a page of the dialogue. way: what the other one did, or 'told' = this one answered. */
    | { id: string; role: 'peer'; who: string; way: 'asked' | 'said' | 'gave' | 'told'; text: string }
    | { id: string; role: 'agent'; employeeId: string; when: string; text: string; blocks: Block[]; memories: number; state?: AgentState; error?: string; /** The error as it came. */ raw?: string; thinking?: boolean; /** What it is doing while thinking, e.g. 在读文件 */ doing?: string; /** Said after somebody handed something in, not right after the user spoke. */ late?: true; /** Not how it stands. step: said on the way, more came in the same round. other: not about the words of the user on this page (a schedule, a notice, what a colleague wanted). */ aside?: 'step' | 'other'; /** How this answer came about; while thinking: what is done so far. */ work?: Work }

export interface Conversation {
    /** He works on something now, also when the thing was handed in before. */
    busy?: boolean
    /** The user broke off the last answer. */
    stopped?: boolean
    /** The user said stop and he still goes on. stuck: the stop does not reach him, 放开它 does. */
    stopping?: { since: number; stuck: boolean }
    /** 小哈 is asked, and has not answered: no employee has this. */
    asksXiaoha?: boolean
    id: string
    employeeId: string
    itemId: string | null
    /** "读书会第一期 · 等你选地方": item title and one status line. No progress. */
    title: string
    status: string
    state: AgentState
    turns: Turn[]
    /** The raw Matemind session, for the workbench links (terminal, files). */
    sessionId: string | null
    /** The line kind (main / key / task / clone …): an employee's main line is a chat, the rest are items. */
    lineKind?: string
    /** There are older words than these; DataSource.earlier gets the next part. */
    earlier?: boolean
}

export interface Report {
    id: string
    title: string
    employeeId: string | null
    date: string
    readMinutes: number
    lead: string
    stats: { value: string; label: string }[]
    chart?: boolean
    /** Markdown body. */
    body: string
    /** The report as written, blocks and decisions included. */
    markdown?: string
    /** The report is a whole web page (a gallery, a prototype), not text: show it in a frame. */
    page?: boolean
    /** That web page itself. */
    html?: string
    /** Whoever handed it in: what is said about it goes there. */
    itemId: string | null
    /** The item that is a part of, also when a helper under it handed it in. None: the dialogue of an employee. */
    item?: string
    itemTitle: string | null
    conversationId: string | null
    conversationTitle: string | null
    decision: Decision | null
    /** Hosted share link, when the report lives on the report service. */
    shareUrl?: string | null
}

export type MemoryFacet = '原则' | '审美' | '习惯' | '经验' | '事实'

export interface MemoryVersion {
    version: number
    note: string
    text: string
    /** Diff against the previous version: [kept, removed, added] runs. */
    diff?: { del?: string; ins?: string; keep?: string }[]
    current?: boolean
}

export interface MemoryEntry {
    id: string
    text: string
    facet: MemoryFacet
    topic?: string
    /** Address: "you" or an employee id or a domain name. */
    address: { kind: 'you' } | { kind: 'employee'; id: string } | { kind: 'domain'; name: string }
    addressLabel: string
    src: string
    srcRefs: { label: string; to: LinkTarget | null }[]
    uses: string
    /** Numbers for the memory page. Undefined = the hub does not count it yet. */
    counts?: { mentioned: number; carried: number; used: number; blocked?: number }
    stage?: 'candidate' | 'active' | 'stopped'
    updatedAt?: number
    pinned?: boolean
    /** Raw address of the entry, layer → value, e.g. { user: 'default', employee: 'x' }. */
    coordinates?: Record<string, string>
    /** Raw facet tags, facet key → values, e.g. { maturity: ['experience'], topic: ['活动时间'] }. */
    facetTags?: Record<string, string[]>
    conflict?: boolean
    isNew?: boolean
    versions: MemoryVersion[]
}

export type MemoryAskKind = 'conflict' | 'promote' | 'facet' | 'layer' | 'domain'

export interface MemoryAsk {
    id: string
    kind: MemoryAskKind
    employeeId: string | null
    tag: string
    title: string
    context?: string
    pair?: { left: { text: string; src: string }; right: { text: string; src: string } }
    options: Action[]
    answer?: string
}

export interface MemoryChapter {
    id: string
    kind: 'you' | 'employee' | 'domain'
    name: string
    meta: string
    employeeId?: string
    /** A domain chapter's registry key: its name can be renamed in place (memoryDomainPatch). */
    domainKey?: string
    total: number
    entries: MemoryEntry[]
}

export interface MemoryOverview {
    total: number
    summary: string
    asks: MemoryAsk[]
    chapters: MemoryChapter[]
}

export interface MemorySearchResult {
    query: string
    total: number
    summary: string
    groups: { name: string; entries: MemoryEntry[] }[]
    dist: { name: string; count: number }[]
    facets: { name: string; count: number }[]
}

export type RunKind = '对话' | '分身' | '群聊' | '任务' | '定时'

export interface RunNode {
    id: string
    kind: RunKind
    employeeId: string
    text: string
    last: string
    time: string
    error?: string
    sessionId?: string | null
    paused?: boolean
    /** Closed, or it failed. */
    over?: boolean
}

export interface RunTreeItem {
    itemId: string
    title: string
    employeeId: string
    state: AgentState
    now: string
    paused?: boolean
    /** Why it is paused, from the hub's pause hold (trial / user / spawn_failed), when the hub sends it. */
    pauseReason?: string
    /** The standing dialogue of an employee, not a thing to do. */
    resident?: boolean
    kids: RunNode[]
}

export interface Runtime {
    summary: string
    stuck: NowBlock | null
    tree: RunTreeItem[]
    last24h: string
    accounts?: { id: string; label: string; state: 'ok' | 'quota' | 'auth_failed' | 'unknown'; resetsAt: number | null }[]
    machines?: { id: string; name: string; online: boolean; sessions: number }[]
}

export interface Schedule {
    id: string
    employeeId: string
    state: AgentState
    when: string
    what: string
    last: string
    next: string
    nextSub?: string
    paused: boolean
    /** On or off, it is not done now: nothing is, during the trial. It starts by itself after that. */
    held?: boolean
    section: 'today' | 'later' | 'off'
    /** once = one date, manual = no time: it starts only by hand. */
    kind?: 'repeat' | 'once' | 'manual'
    /** A one-time schedule whose date is over. */
    past?: boolean
    /** The raw cron, to put the old time back. Never shown. */
    cron?: string
    /** Whose clock the time is on (IANA name). */
    timezone?: string
    /** Its name as it is stored, to put it back; `what` leaves out what the row already shows. */
    name?: string
    /** The whole instruction, without the list of its files. */
    prompt?: string
    /** Its files, and the text that lists them for the employee. */
    files?: { name: string; size: string }[]
    filesText?: string
    /** It is done in this dialogue of the employee, not on its own. */
    targetLineId?: string | null
    /** The item of the last run. */
    lastLineId?: string | null
    /** 要汇报: its results come to 收件箱. Not: they stay in its runs. Undefined = the hub cannot say it. */
    reports?: boolean
    /** The user chose that. Not: its results are where they were before there was a choice. */
    reportsChosen?: boolean
}

/** What the user can change. Only what is given changes. */
export interface ScheduleChange {
    name?: string
    prompt?: string
    cron?: string
    timezone?: string
    employeeId?: string | null
    targetLineId?: string
    paused?: boolean
    /** null: back to nobody chose it. */
    reports?: boolean | null
}
/** What the changed parts were when the user began. When one is something else by now, the change is refused with 'conflict'. */
export type ScheduleWas = Partial<Pick<ScheduleChange, 'name' | 'prompt' | 'cron' | 'timezone' | 'employeeId'>>

export interface ScheduleRun {
    id: string
    state: 'busy' | 'done' | 'stuck' | 'skipped'
    /** 今天 09:05, on the clock of the user. */
    when: string
    /** 做完了 / 没做成：<reason> / 这次跳过：<reason> / 在做. */
    words: string
    /** The first line of what came out of it. */
    summary?: string
    byHand: boolean
    /** Done in time, and the user has nothing to do for it. */
    fine?: boolean
    to: LinkTarget | null
}

export interface ScheduleDraft {
    /** Absent = 要汇报, and nobody chose it. */
    reports?: boolean
    text: string
    employeeId: string | null
    whoLine: string
    whoSub: string
    whenLine: string
    whenSub: string
    whereLine: string
    whereSub: string
    sameTime?: string
    /** Five-field cron read from the sentence. */
    cron?: string
    /** Absent = the employee's own timezone, as the hub decides it. */
    timezone?: string
    /** What to do, without when and who. Absent = the whole sentence. */
    prompt?: string
    attachments?: Attachment[]
}

export interface ScheduleOverview {
    summary: string
    failed: NowBlock | null
    schedules: Schedule[]
    /** A new one would not be done now either. */
    held?: boolean
}

export type CoverKind = 'report' | 'chart' | 'image' | 'tiles' | 'video' | 'web' | 'sheet' | 'file' | 'audio'

export interface GalleryCell {
    id: string
    title: string
    /** Employee id, or null when the user gave it (material). */
    employeeId: string | null
    date: string
    cover: CoverKind
    coverArg?: string
    waiting?: boolean
    remembered?: boolean
    to: LinkTarget | null
}

export interface MeOverview {
    name: string
    line: string
    schedules: { value: string; peek: string; employeeId: string | null }
    /** asking: a memory decision waits; with no employeeId (a domain or the user's own memory) the row shows the plain orb. */
    memory: { value: string; peek: string; employeeId: string | null; asking?: boolean }
    gallery: { value: string; peek: string; employeeIds: string[] }
    runtime: { value: string; peek: string; employeeId: string | null }
    account: { value: string }
}

export interface SettingsData {
    summary: string
    email: string
    plan: string
    displayName: string
    model: string
    thinking: string
    pushOnlyDecisions: boolean
    dailySummary: boolean
    pushTo: string
    theme: 'light' | 'dark' | 'system'
    services: { name: string; status: string; attention?: boolean }[]
}

export interface DecidedNote {
    decisionId: string
    employeeId: string | null
    answer: string
    after: string
}

export interface HomeData {
    /** Decisions answered just now. Each shows one line with undo; the next thing moves up. */
    decided: DecidedNote[]
    now: NowBlock | null
    inbox: InboxEntry[]
    items: Item[]
    notes: Item[]
    /** Items the user follows (all except done). */
    itemCount: number
}

export interface Attachment {
    id: string
    name: string
    size: number
    /** The hub path or the mock blob url. */
    ref: string
}

export interface DispatchInput {
    text: string
    employeeId: string
    attachments: Attachment[]
    /** Turn a noted item into work. */
    itemId?: string
}

export interface DispatchResult {
    itemId: string
    conversationId: string
}

/** One line of 「最近动静」 on 运行情况. Newest first. */
export interface RecentEvent {
    id: number
    at: number
    when: string
    /** Short label from the event type: 自愈、规则、状态、交付、暂停、恢复、没回执、分身、后台、收件箱… */
    kind: string
    /** One plain sentence built from the payload. */
    text: string
    lineId: string | null
}

export interface MemoryPatch {
    text?: string
    coordinates?: Record<string, string>
    facets?: Record<string, string[]>
    pinned?: boolean
}

/** 「3 件在做 · 1 件暂停」: short values joined by ·; a held line is not 在做. */
export function counted(tree: { paused?: boolean }[]): string {
    const held = tree.filter((t) => t.paused).length
    const run = tree.length - held
    return held ? `${run} 件在做 · ${held} 件暂停` : `${run} 件在做`
}

/** The state of a held line or employee, whatever the reason: always 「暂停」. */
export function pauseText(_reason?: string | null): string {
    return inTwo('暂停', 'Paused')
}

/**
 * Every hold the hub sets by a fixed name. A child sends the reason of the parent that holds it. Sessions and monitor
 * rules may write any text as a reason; that is a note for the system, so it is never shown.
 */
const PAUSE_WHY: Record<string, string> = {
    trial: '还在试用期，等你放开。',
    migrated: '从旧系统迁来，还没继续。',
    draft: '先记下了，还没交给员工开工。',
    user: '你暂停的。',
    snooze: '你挂起的，到点接着做。',
    manual: '维护的时候暂停的，还没放开。',
    spawn_failed: '连着几次没能开工，系统暂停了。',
}

/** One sentence that says why an item is held; null when there is nothing a person can read. */
export function pauseWhy(reason?: string | null): string | null {
    return (reason && Object.hasOwn(PAUSE_WHY, reason) && PAUSE_WHY[reason]) || null
}

/** Not handed over yet: written down (draft), or moved from v1 (migrated, which the migration will write instead of draft). */
export const isUnstarted = (reason?: string | null) => reason === 'draft' || reason === 'migrated'

/** The one status line of a held line, everywhere: 「暂停：<why>」, or only 「暂停」. */
export function pauseLine(reason?: string | null, migrated = false): string {
    // A line moved from v1 sits under a draft hold too: it is not 「先记下」. Only the page says so, the database stays.
    const why = pauseWhy(migrated && reason === 'draft' ? 'migrated' : reason)
    return why ? `暂停：${why.replace(/[。.]$/, '')}` : inTwo('暂停', 'Paused')
}

/** How the hub starts the title of a 遗留问题, and how many days it has waited. */
export const OPEN_ISSUE = /^(?:遗留问题 (\d+) 天没人再提：|Open for (\d+) days without a word: )/
/** 遗留问题 the system found by itself: a fault with no employee, or one whose title has the monitor's fixed start (it may name an employee now). */
export function isSystemIssue(e: Pick<InboxEntry, 'group' | 'employeeId' | 'say'>): boolean {
    return e.group === 'stuck' && (!e.employeeId || OPEN_ISSUE.test(e.say))
}
