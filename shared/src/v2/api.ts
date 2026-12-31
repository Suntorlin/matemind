/**
 * Hub v2 HTTP + SSE contract for the web app. Base path: /api/v2.
 * Every route is one entry in V2_ROUTES (route table = registry; web client and hub
 * router are both generated from it). Errors use RefusalSchema with an HTTP status.
 * See docs/v2/ARCHITECTURE.md §5.
 */
import { z } from 'zod'
import { RefusalSchema } from './core'
import { EmployeePluginSchema } from './plugins'
import { DeliverySchema } from './delivery'
import { InboxItemSchema } from './inbox'
import { LineSchema, LineSpecSchema, LineKindSchema, LineStatusSchema } from './line'
import { MemoryEntrySchema, MemoryHitSchema } from './memory'
import { AddressLayerSchema, CoordinateSetSchema, FacetSchema } from './coordinates'
import { RuleSchema } from './rule'
import { EVENT_TYPES } from './event'
import { RunWithSchema, THINK_EFFORTS } from './line'
import { DESK_ROUTES, ITEM_TITLE_MAX } from './desk'

export const API_V2_BASE = '/api/v2'

const Page = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() })
const PageQuery = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) })
const Ok = z.object({ ok: z.literal(true) })
/** The longest 职责 of an employee. The page says it when a text is longer. Real ones reach 220 characters. */
export const ROLE_MAX = 2000

/* ---------------------------------------------------------- view models */

export const AttachmentSchema = z.object({ id: z.string(), name: z.string(), mime: z.string(), size: z.number().int(), url: z.string() })

/** Why a paused line is paused: the reason of the hold that applies (its own first, else the nearest ancestor's), e.g. 'trial', 'draft', 'user', 'manual', 'spawn_failed'. Null when not paused. Optional until the lines context sends it. */
export const PauseReasonSchema = z.string().nullable().optional()

/**
 * Where an item stands: the one place it has on every page and in every count. The hub works it out (hub lines/standing.ts,
 * from the top, the first that fits); a page only shows it.
 *   none   in none of the four: `out` says why
 *   ask    要你定: a question is open and not put aside
 *   stuck  卡住了: no progress, no session, or handed out and nobody began
 *   doing  在做: a round runs on it or under it, words that can be delivered wait, or it waits for somebody else (waits)
 *   given  交给你看的: handed in or answered to the user, and nothing runs
 */
export const ITEM_PLACES = ['none', 'ask', 'stuck', 'doing', 'given'] as const
export type ItemPlace = (typeof ITEM_PLACES)[number]
export const ItemStandingSchema = z.object({
    place: z.enum(ITEM_PLACES),
    /** With none. over: closed or failed. noted: only written down. snoozed: 挂起. held: it stands still for another reason (pauseReason). seen: the user pressed 知道了 on what it gave, and it gave nothing since. passed: its result went to the employee who sent it out or to the main dialogue (a scheduled run), not to the user. */
    out: z.enum(['over', 'noted', 'snoozed', 'held', 'seen', 'passed']).optional(),
    /** With given: when the newest thing to look at came. 知道了 sends it back (itemMark seen), so a result that came meanwhile is not taken for read. */
    resultAt: z.number().int().optional(),
    /** It hangs. Also with ask: the question comes first, and its row says this too. quiet: a round without progress. start: words wait and no session takes them. unopened: handed out, nobody began. lineId: the line to let go, the item or one under it. */
    stuck: z.object({ why: z.enum(['quiet', 'start', 'unopened']), since: z.number().int(), lineId: z.string() }).optional(),
    /** Its employee said that it waits for somebody else (waiting_on). With doing: until then. With given: the time is over and nothing came. */
    waits: z.object({ who: z.string(), what: z.string(), since: z.number().int(), until: z.number().int() }).optional(),
})
export type ItemStanding = z.infer<typeof ItemStandingSchema>

/** 事项 (item): a root work line the user can see, with its tree summary. */
export const ItemSummarySchema = z.object({
    line: LineSchema,
    title: z.string(),
    employeeId: z.string().nullable(), // owner; see AD-35
    employeeName: z.string().nullable(),
    paused: z.boolean(),
    pauseReason: PauseReasonSchema,
    childCount: z.number().int(),
    activeChildCount: z.number().int(),
    lastDelivery: DeliverySchema.nullable(),
    lastActivityAt: z.number().int(),
    /** Absent from an older hub. */
    standing: ItemStandingSchema.optional(),
    /** A round runs on it or under it, or words that can be delivered wait for one. The status alone does not say it: a line stays running after its answer, and delivered while it works on what the user said next. */
    busy: z.boolean().optional(),
    /** 休眠: its idle process was ended. The next words wake it, with the same conversation. */
    asleep: z.boolean().optional(),
    /** Where it stands, in one sentence (at most 80 characters, no links). */
    conclusion: z.string().nullable().optional(),
    legacyRef: z.string().nullable().optional(), // set when the item came from v1 (line_specs.legacy_ref)
    /**
     * An employee sent it out by itself, and the user never touched it (hub lines/helpers.ts): 事项 has no row for it, the page of the employee has.
     * of: the row its work counts in. null = there is none, so when it is stuck or gave the user something 收件箱 shows it itself.
     */
    helper: z.object({ of: z.string().nullable() }).optional(),
    /** It is one run of this schedule. at: when it started. Its runs stand as one row on the pages. */
    schedule: z.object({ id: z.string(), name: z.string(), reports: z.boolean(), quiet: z.boolean(), at: z.number().int() }).optional(),
})
export type ItemSummary = z.infer<typeof ItemSummarySchema>

export const LineNodeSchema: z.ZodType<LineNode> = z.lazy(() =>
    z.object({ line: LineSchema, spec: LineSpecSchema, paused: z.boolean(), pauseReason: PauseReasonSchema, children: z.array(LineNodeSchema) }),
)
export interface LineNode {
    line: z.infer<typeof LineSchema>
    spec: z.infer<typeof LineSpecSchema>
    paused: boolean
    pauseReason?: string | null
    children: LineNode[]
}

export const ItemDetailSchema = z.object({
    item: ItemSummarySchema,
    /** what its next session starts with. own = set on this item; else it comes from its employee. null = the default. */
    runs: z.object({ model: z.string().nullable(), effort: z.enum(THINK_EFFORTS).nullable(), own: RunWithSchema }).optional(),
    tree: LineNodeSchema,
    deliveries: z.array(DeliverySchema),
    injectedMemories: z.array(z.object({ memoryId: z.string(), text: z.string(), used: z.boolean().nullable() })),
})

/**
 * Where an employee sits in the business hierarchy (AD-35). Items are first-class, employees second, clones below.
 * staff: does items it owns. supervisor (主管): owns every item nobody picked an employee for.
 * overseer (小哈): asks every employee for summaries and talks to the user; owns no items, gets no chores.
 * Stored in the v2 table employee_roles; an employee without a row is staff.
 */
export const EMPLOYEE_POSITIONS = ['staff', 'supervisor', 'overseer'] as const
export type EmployeePosition = (typeof EMPLOYEE_POSITIONS)[number]

export const EmployeeCardSchema = z.object({
    id: z.string(),
    name: z.string(),
    avatar: z.string().nullable(),
    role: z.string().nullable(), // one line from SOUL.md
    machineId: z.string().nullable(),
    mainLineId: z.string().nullable(),
    state: z.enum(['idle', 'working', 'waiting_user', 'offline', 'paused']),
    pauseReason: PauseReasonSchema, // when state=paused: the main line's hold reason
    domains: z.array(z.string()),
    residentUsed: z.number().int(),
    residentLimit: z.number().int(),
    latestMemory: z.string().nullable(),
    openItems: z.number().int(),
    position: z.enum(EMPLOYEE_POSITIONS).optional(), // absent = staff
    // the employee's own session settings; null = use the global default
    settings: z.object({ model: z.string().nullable(), directory: z.string().nullable(), timezone: z.string().nullable(), effort: z.enum(THINK_EFFORTS).nullable() }).optional(),
    // The user's own arrangement of the staff. employeeList returns pinned first, then by sortOrder. sortOrder null = never dragged.
    pinned: z.boolean().optional(),
    sortOrder: z.number().int().nullable().optional(),
    createdAt: z.number().int().optional(), // the order of the ones never dragged
    asleep: z.boolean().optional(), // its main line sleeps (休眠): the next words wake it
    gone: z.boolean().optional(), // the user removed this employee; only the history is left (employeeGet)
})

export const EmployeeDetailSchema = z.object({
    card: EmployeeCardSchema,
    identity: z.object({ soul: z.string(), agents: z.string() }),
    items: z.array(ItemSummarySchema),
    recentMemories: z.array(MemoryEntrySchema),
    issues: z.array(z.object({ id: z.string(), text: z.string(), count: z.number().int(), updatedAt: z.number().int() })),
})

export const ConversationMessageSchema = z.object({
    id: z.string(),
    lineId: z.string(),
    sessionId: z.string().nullable(),
    roundId: z.string().nullable(),
    role: z.enum(['user', 'agent', 'system', 'line']), // line = a message from another line (from = its line id); a user's follow-up is 'user' even when it arrives as a round
    from: z.string().nullable(),
    text: z.string(),
    attachments: z.array(AttachmentSchema),
    createdAt: z.number().int(),
    job: z.boolean().optional(), // with waiting: the words the line was opened with. They cannot be taken back alone, only with the line
    waiting: z.boolean().optional(), // said by the user, and no session has it yet (the line is paused or starts). id = the queue id
    failed: z.boolean().optional(), // the model did not answer: the text is the raw error of the session (login, limit, overload), not its words
    fromEmployeeId: z.string().nullable().optional(), // role line: whose line `from` is
    /** a round another employee started, and what this one said in it. */
    colleague: z.boolean().optional(),
    /** a round the user did not start. rounds: the rounds of this line with the user's words that it goes back to (a helper
     *  sent out there handed in); none = a schedule, a notice, a colleague. toUser: it asked the user something or handed something in to them. */
    about: z.object({ rounds: z.array(z.string()), toUser: z.boolean() }).optional(),
})

/** one thing an employee did in a round. tool: the name of the tool, 'think', or 'say' (words before the answer).
 *  about: what it was about, short and without secrets (a search, a host, a file name). done false = it runs now. */
export const WorkStepSchema = z.object({ at: z.number().int(), tool: z.string(), about: z.string().nullable(), done: z.boolean() })
export type WorkStep = z.infer<typeof WorkStepSchema>

/** One node of the memory tree (memoryTree). Counts follow the view's layer order. */
export interface MemoryTreeNode {
    coordinate: string // e.g. '@user:default,@employee:e1,@domain:acme', in the view's layer order
    layer: string
    value: string
    label: string // 你 / employee name / 'Acme 领域' / item title
    own: number // entries whose deepest coordinate is exactly this node
    total: number // entries in the whole subtree, each counted once
    shared: number // entries that sit on another branch but also apply here (not in total)
    children: MemoryTreeNode[]
}
export const MemoryTreeNodeSchema: z.ZodType<MemoryTreeNode> = z.lazy(() =>
    z.object({
        coordinate: z.string(),
        layer: z.string(),
        value: z.string(),
        label: z.string(),
        own: z.number().int(),
        total: z.number().int(),
        shared: z.number().int(),
        children: z.array(MemoryTreeNodeSchema),
    }),
)

export const ReportSummarySchema = z.object({
    id: z.string(),
    title: z.string(),
    /** delivery = produced by a line; material = what the user gave (attachments turned into a report). */
    kind: z.enum(['delivery', 'material']).default('delivery'),
    lineId: z.string().nullable(), // the line that delivered it: deliveries.report_id first, else the session's latest binding
    employeeId: z.string().nullable(),
    shareToken: z.string().nullable(),
    status: z.string().nullable(),
    updatedAt: z.number().int(),
    /** Set when a session of the line wrote it here (not moved from the old system): then the dialogue shows it where it was written. */
    writtenAt: z.number().int().optional(),
    refs: z.array(z.string()).optional(), // reportList?refs=: the asked ones that mean this report
})

export const OpsOverviewSchema = z.object({
    lines: z.object({ active: z.number().int(), paused: z.number().int(), blocked: z.number().int(), stuck: z.number().int() }),
    queue: z.object({ pending: z.number().int(), oldestPendingMs: z.number().int().nullable(), uncertain: z.number().int() }),
    accounts: z.array(z.object({ id: z.string(), label: z.string(), state: z.enum(['ok', 'quota', 'auth_failed', 'unknown']), resetsAt: z.number().int().nullable() })),
    machines: z.array(z.object({ id: z.string(), name: z.string(), online: z.boolean(), sessions: z.number().int() })),
    heals24h: z.number().int(),
    ruleHits24h: z.array(z.object({ ruleKey: z.string(), hits: z.number().int() })),
})

export const HealthDailySchema = z.object({
    day: z.string(), // YYYY-MM-DD
    interruptions: z.number().int(), // inbox items created
    reworks: z.number().int(),
    queueWaitP95Ms: z.number().int().nullable(),
    stuck: z.number().int(),
    heals: z.number().int(),
})

export const ScheduleSchema = z.object({
    id: z.string(),
    name: z.string(),
    cron: z.string(),
    timezone: z.string(),
    enabled: z.boolean(),
    mode: z.enum(['isolated', 'main']), // isolated → run line; main → run_light on target line
    ownerLineId: z.string().nullable(),
    targetLineId: z.string().nullable(),
    employeeId: z.string().nullable(),
    prompt: z.string(),
    nextRunAt: z.number().int().nullable(), // planned, also while held
    held: z.boolean().optional(), // this instance runs it at no time now, on or off (MATEMIND_SCHEDULES_PAUSED, or the trial freeze without an exception for its employee)
    /** Its results go to the inbox of the user. Absent = a hub that cannot say it. */
    reports: z.boolean().optional(),
    reportsBy: z.enum(['user', 'employee']).nullable().optional(), // who chose that; null = nobody yet
    lastRun: z.object({ id: z.string(), status: z.string(), at: z.number().int(), lineId: z.string().nullable(), note: z.string().nullable().optional() }).nullable(), // note: schedule_runs.note, why a run failed or was skipped
})
/** One run of a schedule, newest first in scheduleRuns. */
export const ScheduleRunSchema = z.object({
    id: z.string(),
    // The result as it is now: read from the run's line too, because schedule_runs only knows that a run started.
    status: z.enum(['running', 'done', 'failed', 'skipped']),
    byHand: z.boolean(), // scheduleRunNow, not the clock
    plannedAt: z.number().int().nullable(), // the time on the clock; null for a run by hand
    at: z.number().int(), // when it started
    endedAt: z.number().int().nullable(),
    lineId: z.string().nullable(),
    reportId: z.string().nullable(), // the report it handed in
    note: z.string().nullable(), // why it failed or was skipped ('paused', 'closed', or the error)
    summary: z.string().nullable(), // the first line of what it handed in
    late: z.boolean().optional(), // done, but after its time was over
})

/* ------------------------------------------------------------- route table */

export interface RouteDef {
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    path: string // relative to API_V2_BASE, ":param" segments
    query?: z.ZodTypeAny
    body?: z.ZodTypeAny
    response: z.ZodTypeAny
}

export const V2_ROUTES = {
    // 要你定的、拆单分派、交班、记忆的阶段
    ...DESK_ROUTES,

    // 收件箱（首页）
    inboxList: {
        method: 'GET',
        path: '/inbox',
        query: PageQuery.extend({ status: z.enum(['open', 'all']).default('open'), kind: z.enum(['decision', 'delivery', 'violation', 'fault', 'digest']).optional(),
            // kind: the limit counts for each kind alone, and for the leftovers of the check-up (issue:…) and the 操作记录 (record:…) alone, so that many of one never push out another. No cursor then.
            // RECORD_RULES are left out then, unless `rule` names one.
            per: z.literal('kind').optional(),
            /** Alerts of this rule only. */
            rule: z.string().min(1).max(80).optional(),
            /** Of this line and the lines under it. */
            under: z.string().min(1).max(128).optional() }),
        // itemOf, with per=kind: the item that a card of a line under it belongs to, by the id of that line.
        // unsaid, with rule=DANGER_RULE: how many times of a push or a release have no 操作记录 that fits, by the id of the card.
        response: Page(InboxItemSchema).extend({ itemOf: z.record(z.string(), z.string()).optional(), unsaid: z.record(z.string(), z.number().int()).optional() }),
    },
    inboxAct: {
        method: 'POST',
        path: '/inbox/:id/act',
        body: z.discriminatedUnion('action', [
            z.object({ action: z.literal('answer'), choice: z.string().max(4000), note: z.string().max(4000).optional() }), // the user's own words go to the employee whole: 4000 characters at most
            z.object({ action: z.literal('done') }),
            z.object({ action: z.literal('dismiss') }),
            z.object({ action: z.literal('replay') }), // only for an outbox dead-letter fault; replays the outbox row by its id
            z.object({ action: z.literal('reopen') }),
            z.object({ action: z.literal('seen') }),
        ]),
        response: z.object({ ok: z.literal(true), item: InboxItemSchema }),
    },
    // 输入框：一句话 + 附件 → 交给员工或开事项。to=auto 和不带员工的 new_item 交给主管（position=supervisor），不再开没有员工的线（AD-35）
    compose: {
        method: 'POST',
        path: '/compose',
        body: z.object({
            text: z.string().min(1),
            attachmentIds: z.array(z.string()).default([]),
            to: z.discriminatedUnion('kind', [
                z.object({ kind: z.literal('auto') }),
                z.object({ kind: z.literal('employee'), employeeId: z.string() }),
                z.object({ kind: z.literal('line'), lineId: z.string() }),
                z.object({ kind: z.literal('new_item'), employeeId: z.string().nullable(), title: z.string().optional(), with: RunWithSchema.optional() }),
            ]),
            requestId: z.string().min(1),
        }),
        response: z.object({ ok: z.literal(true), lineId: z.string(), queueIds: z.array(z.string()) }),
    },
    uploadAttachment: { method: 'POST', path: '/attachments', response: AttachmentSchema }, // multipart/form-data, field "file"

    // 事项
    itemList: {
        method: 'GET',
        path: '/items',
        query: PageQuery.extend({ status: z.enum(['active', 'done', 'all']).default('active'), employeeId: z.string().optional(), kind: LineKindSchema.optional() }),
        response: Page(ItemSummarySchema),
    },
    itemGet: { method: 'GET', path: '/items/:lineId', response: ItemDetailSchema },
    // 记一件事：开一条 task 线并立刻加一条 reason='draft' 的暂停，不起会话（AD-17）。employeeId 为空时 owner 是主管（AD-35）
    itemCreate: {
        method: 'POST',
        path: '/items',
        body: z.object({
            title: z.string().min(1).max(200),
            text: z.string().default(''),
            attachmentIds: z.array(z.string()).default([]),
            employeeId: z.string().nullable().default(null),
            start: z.boolean().default(false),
            requestId: z.string().min(1),
        }),
        response: z.object({ ok: z.literal(true), item: ItemSummarySchema }),
    },
    // 交给员工：换 owner（事项和它的整棵线树都归新员工），释放 draft 暂停，线开始干活
    itemAssign: {
        method: 'POST',
        path: '/items/:lineId/assign',
        body: z.object({ employeeId: z.string().min(1), note: z.string().optional(), requestId: z.string().min(1) }),
        response: z.object({ ok: z.literal(true), item: ItemSummarySchema }),
    },
    lineUpdate: {
        method: 'POST',
        path: '/lines/:lineId/update',
        body: z.discriminatedUnion('op', [
            z.object({ op: z.literal('pause'), reason: z.string().default('user'), force: z.boolean().default(false), until: z.number().int().optional() }),
            // reason = let go of this line's own holds of that reason only (取消挂起 sends 'snooze').
            // Without holdId and reason every hold on the line is let go, as before. reason 'trial' is refused: the
            // trial freeze is lifted by the cutover, not by a page.
            z.object({ op: z.literal('resume'), holdId: z.string().optional(), reason: z.string().min(1).max(40).optional() }),
            z.object({ op: z.literal('close'), cascade: z.boolean().default(false) }),
            // closed → running, only this line, only clone, task and run. It starts nothing: the next words of
            // the user do. invalid_transition: failed, another kind, or its employee is gone. A run is an item of the user from then on.
            z.object({ op: z.literal('reopen') }),
            // what this item runs with. A session it has now goes on until the next words of the user.
            RunWithSchema.extend({ op: z.literal('settings') }),
            // 撤回「记一件」: a thing that was only written down is gone, as if it was never there. Refused for anything else.
            z.object({ op: z.literal('discard') }),
            // 停下: what runs on this line and under it now is broken off and not done again. No hold stays: the next words start it.
            z.object({ op: z.literal('stop') }),
            // 放开它: its session hangs and a stop does not reach it. The session ends and a new one takes the conversation up.
            z.object({ op: z.literal('release') }),
            z.object({ op: z.literal('rename'), title: z.string().trim().min(1).max(ITEM_TITLE_MAX) }), // 
            z.object({ op: z.literal('accept'), deliveryId: z.string() }),
            z.object({ op: z.literal('rework'), deliveryId: z.string(), note: z.string() }),
            // settle one uncertain queue item by hand. done → completed,
            // retry → pending (same message, new round), drop → canceled. Only for status = uncertain.
            z.object({ op: z.literal('resolve'), queueId: z.string(), decision: z.enum(['done', 'retry', 'drop']) }),
        ]).and(z.object({ requestId: z.string().min(1) })),
        response: z.object({ ok: z.literal(true), line: LineSchema }),
    },

    // 对话
    conversation: {
        method: 'GET',
        path: '/lines/:lineId/messages',
        // before: a createdAt, or the `before` of the last answer. That one loses no message of the same moment, and it is
        // there also when every message of the page had no text and was left out.
        query: z.object({ before: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }),
        // busy: a round of this line is on its way or runs now. A line that handed in its work keeps its status, so the status does not say it.
        response: z.object({ items: z.array(ConversationMessageSchema), hasMore: z.boolean(), before: z.string().nullable().optional(), busy: z.boolean().optional(), /** The user broke off the last round. */ stopped: z.boolean().optional(),
            /** The user said stop and it still runs. stuck: too long ago to be on its way. */ stopping: z.object({ since: z.number().int(), stuck: z.boolean() }).optional(),
            /** what was done in the rounds of this page. until null = it works on it now. */
            work: z.array(z.object({ roundId: z.string(), since: z.number().int(), until: z.number().int().nullable(), steps: z.array(WorkStepSchema), model: z.string().optional() })).optional() }),
    },

    // 员工
    // gone: removed employees, so that old work and reports still show whose they were
    employeeList: { method: 'GET', path: '/employees', response: z.object({ items: z.array(EmployeeCardSchema), gone: z.array(z.object({ id: z.string(), name: z.string() })).optional() }) },
    /** the models to pick from. More than CLAUDE_MODELS when a session ran on one that is not in it. default: what
     *  work without a choice runs on (DEFAULT_MODEL). Codex and Gemini models too when a machine
     *  has them; machines: the names of those machines, by codex and gemini. The id says who runs it (agentOfModel). */
    modelList: { method: 'GET', path: '/models', response: z.object({ items: z.array(z.object({ id: z.string(), old: z.boolean().optional() })), default: z.string().nullable(), machines: z.record(z.string(), z.array(z.string())).optional() }) },
    // 新建员工。machine and folder are a pair: the folder is an allowed root on that machine + the name.
    // folder null = no allowed root there, so nobody can be created on it. isDefault: at most one, and only when online.
    employeeMachines: {
        method: 'GET',
        path: '/employees/machines',
        response: z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), online: z.boolean(), isDefault: z.boolean(), folder: z.string().nullable() })) }),
    },
    // Writes the identity files on the machine, the employee, its settings and its main line. Starts no session; on a
    // frozen instance the main line gets the trial hold like all the others. Refusals: conflict (name taken),
    // unavailable (machine offline, or its files could not be written: nothing is created), invalid_input.
    employeeCreate: {
        method: 'POST',
        path: '/employees',
        body: z.object({
            name: z.string().trim().min(1).max(40),
            role: z.string().trim().min(1).max(ROLE_MAX),
            machineId: z.string().min(1),
            model: z.string().min(1).max(80).nullable().default(null),
            effort: z.enum(THINK_EFFORTS).nullable().default(null),
            requestId: z.string().min(1).max(200),
        }),
        response: z.object({ ok: z.literal(true), card: EmployeeCardSchema }),
    },
    // What removing this employee would touch. asks.withItems go where their item goes; asks.other are not asked any more.
    employeeLeaving: {
        method: 'GET',
        path: '/employees/:id/leaving',
        response: z.object({
            removable: z.boolean(), // false: 主管 and 小哈
            items: z.array(z.object({ id: z.string(), title: z.string() })),
            schedules: z.number().int(),
            asks: z.object({ withItems: z.number().int(), other: z.number().int() }),
            reports: z.number().int(),
            memories: z.number().int(),
        }),
    },
    // Remove an employee. name: typed by the user, must match. work: what happens to open items and schedules; required
    // when there are any. hand: they go to that employee (held ones stay held). close: items close, schedules stop and
    // stand under the supervisor. Reports, memories and files stay. The same call again finishes a removal that broke off.
    employeeRemove: {
        method: 'POST',
        path: '/employees/:id/remove',
        body: z.object({
            name: z.string().trim().min(1),
            work: z.union([z.object({ to: z.literal('close') }), z.object({ to: z.literal('hand'), employeeId: z.string().min(1) })]).nullable().default(null),
            requestId: z.string().min(1).max(200),
        }),
        response: z.object({ ok: z.literal(true), handed: z.number().int(), closed: z.number().int(), schedules: z.number().int() }),
    },
    employeeGet: { method: 'GET', path: '/employees/:id', response: EmployeeDetailSchema },
    // 写一句职责：写回 SOUL.md 的「我是谁」那一行
    employeePatch: {
        method: 'PATCH',
        path: '/employees/:id',
        // also the session settings. null clears a setting (back to the global default).
        // directory must be under MATEMIND_ALLOWED_WORKDIRS, else refused with invalid_input.
        body: z.object({
            role: z.string().min(1).max(ROLE_MAX).optional(),
            model: z.string().min(1).max(80).nullable().optional(),
            directory: z.string().min(1).max(500).nullable().optional(),
            timezone: z.string().min(1).max(60).nullable().optional(),
            effort: z.enum(THINK_EFFORTS).nullable().optional(),
        }).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'nothing to change' }),
        response: z.object({ ok: z.literal(true), card: EmployeeCardSchema }),
    },

    // Plugins of the work line: what there is and what this employee has on. A change counts from the next words on.
    employeePlugins: { method: 'GET', path: '/employees/:id/plugins', response: z.object({ items: z.array(EmployeePluginSchema) }) },
    employeePluginSet: {
        method: 'PATCH',
        path: '/employees/:id/plugins/:plugin',
        body: z.object({ on: z.boolean().optional(), level: z.string().min(1).max(40).optional() }).refine((b) => b.on !== undefined || b.level !== undefined, { message: 'nothing to change' }),
        response: z.object({ items: z.array(EmployeePluginSchema) }),
    },

    // 报告
    reportList: {
        method: 'GET',
        path: '/reports',
        // lineId: reports delivered on this line or anywhere in its subtree (via deliveries.report_id, then the session binding)
        // refs: report ids or share tokens, comma separated, 200 at most: only those that are here (like reportGet, a revoked token still finds its report). No paging then.
        query: PageQuery.extend({ q: z.string().optional(), employeeId: z.string().optional(), lineId: z.string().optional(), kind: z.enum(['delivery', 'material', 'all']).default('all'), refs: z.string().optional() }),
        response: Page(ReportSummarySchema),
    },
    // :id is the report id or one of its share tokens (a revoked token still finds the report here: this route needs a login)
    reportGet: { method: 'GET', path: '/reports/:id', response: z.object({ summary: ReportSummarySchema, markdown: z.string(), html: z.string().nullable() }) },

    // 记忆
    memorySearch: {
        method: 'GET',
        path: '/memory/search',
        query: z.object({ q: z.string().optional(), scope: z.string().optional(), facet: z.string().optional(), status: z.string().optional(), limit: z.coerce.number().int().default(30),
            // 0 = the user only looks: the hits are not booked as recalls (「带进工作」). Default: booked
            track: z.enum(['0', '1']).optional() }),
        response: z.object({ hits: z.array(MemoryHitSchema), total: z.number().int() }),
    },
    memoryGet: {
        method: 'GET',
        path: '/memory/:id',
        response: z.object({ entry: MemoryEntrySchema, versions: z.array(MemoryEntrySchema), sources: z.array(z.string()), recalls: z.object({ recalled: z.number().int(), used: z.number().int() }) }),
    },
    memoryEdit: {
        method: 'PATCH',
        path: '/memory/:id',
        body: z.object({
            text: z.string().optional(),
            coordinates: CoordinateSetSchema.optional(),
            facets: z.record(z.string(), z.array(z.string())).optional(),
            pinned: z.boolean().optional(),
            status: z.enum(['active', 'archived']).optional(),
        }),
        response: z.object({ ok: z.literal(true), entry: MemoryEntrySchema }),
    },
    memoryUndo: { method: 'POST', path: '/memory/:id/undo', response: z.object({ ok: z.literal(true), entry: MemoryEntrySchema }) },
    // 记忆树：view 是一个地址层的 key，表示根下面先按哪一层分（employee = 你→员工→领域→事项；domain = 你→领域→员工→事项）。新加的层直接当 view 用
    memoryTree: {
        method: 'GET',
        path: '/memory/tree',
        query: z.object({ view: z.string().default('employee'), facet: z.string().optional(), status: z.string().optional() }),
        response: z.object({ view: z.string(), layers: z.array(z.object({ key: z.string(), label: z.string() })), total: z.number().int(), root: MemoryTreeNodeSchema }),
    },
    // 一个节点：挂在这里的、从上层继承的，以及开工注入预览（走真实的注入代码，预览模式不记召回）
    memoryNode: {
        method: 'GET',
        path: '/memory/node',
        query: z.object({ coords: z.string(), view: z.string().default('employee'), facet: z.string().optional(), status: z.string().optional() }),
        response: z.object({
            coordinate: z.string(),
            label: z.string(),
            here: z.array(z.object({ entry: MemoryEntrySchema, alsoIn: z.array(z.string()) })),
            inherited: z.array(z.object({ entry: MemoryEntrySchema, from: z.string() })),
            // Where every considered entry went, so a short injection never reads as lost memory.
            injection: z.object({
                considered: z.number().int(), // active entries matching this node's coordinates
                candidates: z.number().int(), // entries that reached the trimming steps
                summary: z.string(), // one sentence, e.g. "93 条里注入 25 条：层上限截掉 40，…"
                breakdown: z.object({
                    injected: z.number().int(),
                    byLayerLimit: z.number().int(),
                    notActive: z.number().int(),
                    byCount: z.number().int(),
                    byChars: z.number().int(),
                    outsideBlocks: z.number().int(),
                    lookedUp: z.number().int().optional(), // experience and facts: not carried, looked up when needed
                }),
                injected: z.number().int(),
                chars: z.number().int(),
                cutByCount: z.number().int(),
                cutByChars: z.number().int(),
                budget: z.object({ total: z.number().int(), maxChars: z.number().int() }),
                blocks: z.array(z.object({ layer: z.string(), label: z.string(), value: z.string(), count: z.number().int(), matched: z.number().int(), limit: z.number().int() })),
            }),
        }),
    },
    memoryBook: {
        method: 'GET',
        path: '/memory/book',
        response: z.object({
            chapters: z.array(z.object({ coordinate: z.string(), label: z.string(), resident: z.number().int(), total: z.number().int(), summary: z.string().nullable() })),
            pendingDecisions: z.number().int(),
        }),
    },
    // domains: display names for @domain:<key> (and its aliases) anywhere on the page; label falls back to the key when the instance has none. Optional until the memory module sends it
    memoryRegistry: {
        method: 'GET',
        path: '/memory/registry',
        response: z.object({
            layers: z.array(AddressLayerSchema),
            facets: z.array(FacetSchema),
            domains: z.array(z.object({ key: z.string(), label: z.string(), aliases: z.array(z.string()) })).optional(),
        }),
    },

    // 改领域显示名（就地编辑）。:key 可以是领域标识或别名；改动记进 memory_changes，可以撤销
    memoryDomainPatch: {
        method: 'PATCH',
        path: '/memory/domains/:key',
        body: z.object({ label: z.string().trim().min(1).max(40) }),
        response: z.object({ ok: z.literal(true), domain: z.object({ key: z.string(), label: z.string(), aliases: z.array(z.string()) }) }),
    },

    // 运行情况
    opsOverview: { method: 'GET', path: '/ops', response: OpsOverviewSchema },
    opsEvents: {
        method: 'GET',
        path: '/ops/events',
        // order=asc (default): ids > after, oldest first (cursor reads). order=desc: newest first, ids < before (or the latest when before is absent).
        query: z.object({
            after: z.coerce.number().int().default(0),
            before: z.coerce.number().int().optional(),
            order: z.enum(['asc', 'desc']).default('asc'),
            lineId: z.string().optional(),
            type: z.enum(EVENT_TYPES).optional(),
            limit: z.coerce.number().int().max(500).default(100),
        }),
        response: z.object({ items: z.array(z.object({ id: z.number().int(), type: z.string(), lineId: z.string().nullable(), at: z.number().int(), actor: z.string(), data: z.record(z.string(), z.unknown()) })), cursor: z.number().int() }),
    },
    // 运行情况的线树：所有活动的根线及其子线
    opsLines: {
        method: 'GET',
        path: '/ops/lines',
        query: z.object({ include: z.enum(['active', 'all']).default('active'), employeeId: z.string().optional() }),
        response: z.object({ roots: z.array(LineNodeSchema) }),
    },
    opsRules: { method: 'GET', path: '/ops/rules', response: z.object({ items: z.array(RuleSchema.and(z.object({ hits7d: z.number().int() }))) }) },
    opsRulePatch: { method: 'PATCH', path: '/ops/rules/:key', body: z.object({ params: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional() }), response: Ok },
    healthDaily: { method: 'GET', path: '/ops/health', query: z.object({ days: z.coerce.number().int().max(90).default(14) }), response: z.object({ items: z.array(HealthDailySchema) }) },

    // 定时
    scheduleList: { method: 'GET', path: '/schedules', response: z.object({ items: z.array(ScheduleSchema), held: z.boolean().optional() }) }, // held: also a new one would not run now
    // 新建定时：cron 由网页从一句话解析；新建的定时默认 enabled=false（安全闸）
    scheduleCreate: {
        method: 'POST',
        path: '/schedules',
        body: z.object({
            employeeId: z.string().min(1),
            name: z.string().min(1).max(120).optional(),
            cron: z.string().min(1),
            timezone: z.string().optional(), // absent = the employee's timezone, else Asia/Shanghai
            prompt: z.string().min(1),
            attachmentIds: z.array(z.string()).max(20).optional(), // listed after the prompt, as compose does
            mode: z.enum(['isolated', 'main']).default('isolated'),
            enabled: z.boolean().default(false),
            reports: z.boolean().optional(), // absent = true, and nobody chose it
            requestId: z.string().min(1),
        }),
        response: z.object({ ok: z.literal(true), item: ScheduleSchema }),
    },
    // Each field alone or together. enabled: true needs an employee (26.24), else invalid_input. cron: five fields, '@once <time>' (ISO, or 2026-12-25T18:00 in the timezone) or '@manual'.
    schedulePatch: {
        method: 'PATCH',
        path: '/schedules/:id',
        body: z.object({
            enabled: z.boolean().optional(),
            cron: z.string().trim().min(1).max(120).optional(),
            prompt: z.string().trim().min(1).optional(),
            name: z.string().trim().min(1).max(120).optional(),
            timezone: z.string().trim().min(1).max(80).optional(),
            employeeId: z.string().min(1).nullable().optional(), // null = nobody (only when it runs on its own)
            targetLineId: z.string().min(1).optional(), // only with mode 'main': which line of that employee; absent = the main line
            reports: z.boolean().nullable().optional(), // null = nobody chose it, as it was before
            // what these were when the edit began. One of them is something else now = refused with
            // conflict, nothing is written. Absent = written as before.
            was: z.object({ name: z.string(), prompt: z.string(), cron: z.string(), timezone: z.string(), employeeId: z.string().nullable() }).partial().optional(),
        }),
        response: z.object({ ok: z.literal(true), item: ScheduleSchema }),
    },
    // Out of every list, and it fires no more. Its runs and what they made stay. scheduleRestore takes it back.
    scheduleDelete: { method: 'DELETE', path: '/schedules/:id', response: Ok },
    scheduleRestore: { method: 'POST', path: '/schedules/:id/restore', response: z.object({ ok: z.literal(true), item: ScheduleSchema }) },
    scheduleRuns: { method: 'GET', path: '/schedules/:id/runs', query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }), response: z.object({ items: z.array(ScheduleRunSchema) }) },
    scheduleRunNow: { method: 'POST', path: '/schedules/:id/run', body: z.object({ requestId: z.string().min(1) }), response: z.object({ ok: z.literal(true), lineId: z.string() }) },

    // 我
    me: { method: 'GET', path: '/me', response: z.object({ name: z.string(), namespace: z.string(), instance: z.string(), version: z.string() }) },
} as const satisfies Record<string, RouteDef>

export type V2RouteName = keyof typeof V2_ROUTES
export type V2Response<N extends V2RouteName> = z.infer<(typeof V2_ROUTES)[N]['response']>
export type V2Body<N extends V2RouteName> = (typeof V2_ROUTES)[N] extends { body: infer B extends z.ZodTypeAny } ? z.input<B> : never
export type V2Query<N extends V2RouteName> = (typeof V2_ROUTES)[N] extends { query: infer Q extends z.ZodTypeAny } ? z.input<Q> : never

export const ApiErrorSchema = RefusalSchema

/* ------------------------------------------------------------------- SSE */

/** GET /api/v2/stream. Server-sent events; `event:` field = `type`. Clients refetch on hint. */
export const SSE_V2_PATH = '/stream'
export const SseV2EventSchema = z.discriminatedUnion('type', [
    z.object({ type: z.literal('hello'), cursor: z.number().int() }),
    z.object({ type: z.literal('inbox'), itemId: z.string(), change: z.enum(['created', 'updated']) }),
    z.object({ type: z.literal('line'), lineId: z.string(), rootId: z.string().optional(), status: LineStatusSchema.optional(), paused: z.boolean().optional() }),
    z.object({ type: z.literal('message'), lineId: z.string(), messageId: z.string() }),
    z.object({ type: z.literal('delivery'), lineId: z.string(), deliveryId: z.string() }),
    z.object({ type: z.literal('memory'), memoryId: z.string(), action: z.string() }),
    z.object({ type: z.literal('report'), reportId: z.string() }), // written or changed: a page may show it, and its questions
    z.object({ type: z.literal('employee'), employeeId: z.string() }),
    // A page that does not know them passes over them: named events nobody listens to.
    z.object({ type: z.literal('marks'), lineIds: z.array(z.string()) }), // GET /item-marks, and where these items stand
    z.object({ type: z.literal('group'), groupId: z.string() }), // GET /item-groups
    z.object({ type: z.literal('ask'), askId: z.string() }), // GET /asks, /items/:id/asks
    z.object({ type: z.literal('schedule'), scheduleId: z.string() }), // GET /schedules, /schedules/:id/runs
    z.object({ type: z.literal('ops'), eventId: z.number().int() }),
    z.object({ type: z.literal('ping'), at: z.number().int() }),
])
export type SseV2Event = z.infer<typeof SseV2EventSchema>
