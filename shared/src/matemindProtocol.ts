/**
 * The Matemind protocol, v1: one registry of what an agent session can do in Matemind.
 *
 * The CLI builds the MCP tool list and the server instructions from it. The hub decides from it which tools a
 * session sees and which calls it accepts. The 小哈 text path takes its directory titles from it. Change a
 * capability here, and every place that shows or checks it changes with it.
 */

/** What a session is in the workspace. The hub resolves it from the session record; the agent cannot set it. */
export const MATEMIND_BASE_ROLES = ['xiaoha', 'employee_main', 'employee_clone', 'employee_worker', 'session'] as const
export type MatemindBaseRole = typeof MATEMIND_BASE_ROLES[number]

/** Work a session is part of, on top of its base role. One session can have more than one. */
export const MATEMIND_CONTEXTS = ['task', 'review', 'scheduled'] as const
export type MatemindContext = typeof MATEMIND_CONTEXTS[number]

export type MatemindRole = { base: MatemindBaseRole; contexts: MatemindContext[] }

export const MATEMIND_DOMAINS = {
    self: { title: '自身', summary: 'Who you are and what you can do' },
    look: { title: '查看', summary: 'Find sessions, employees, machines, groups, tasks, schedules and reports' },
    talk: { title: '通信', summary: 'Message another session, an employee, a group, 小哈 or the user' },
    task: { title: '任务', summary: 'Large code changes as tasks with acceptance criteria' },
    schedule: { title: '定时', summary: 'Scheduled runs' },
    deliver: { title: '交付', summary: 'Reports and share links' },
    memory: { title: '记忆', summary: 'Long-term memory' },
    user: { title: '找用户', summary: 'Ask the user to decide' },
    review: { title: '复核', summary: 'Review loop rounds' }
} as const
export type MatemindDomain = keyof typeof MATEMIND_DOMAINS

/** read: no change. write: changes Matemind data. confirm: a write that 小哈 may not do on a voice request without a typed confirmation. */
export type MatemindRisk = 'read' | 'write' | 'confirm'

/** Who sees the tool: every session, some base roles, or the sessions in one context. */
export type MatemindAudience = 'all' | { roles?: MatemindBaseRole[]; contexts?: MatemindContext[] }

export type MatemindCapability = {
    name: string
    domain: MatemindDomain
    title: string
    audience: MatemindAudience
    risk: MatemindRisk
    /** Old tool names this one replaces. The protocol no longer serves them. */
    replaces?: string[]
}

const ALL: MatemindAudience = 'all'
const LEADS: MatemindBaseRole[] = ['xiaoha', 'employee_main']
const EMPLOYEES: MatemindBaseRole[] = ['xiaoha', 'employee_main', 'employee_clone', 'employee_worker']

export const MATEMIND_CAPABILITIES: readonly MatemindCapability[] = [
    { name: 'whoami', domain: 'self', title: 'Who Am I', audience: ALL, risk: 'read', replaces: ['employee_whoami'] },
    { name: 'change_title', domain: 'self', title: 'Change Chat Title', audience: ALL, risk: 'write' },
    { name: 'log', domain: 'self', title: 'Write Work Log', audience: { roles: EMPLOYEES }, risk: 'write', replaces: ['employee_log'] },

    { name: 'find', domain: 'look', title: 'Find', audience: ALL, risk: 'read', replaces: ['employee_sessions', 'report_list', 'schedule_list'] },
    { name: 'get', domain: 'look', title: 'Get Details', audience: ALL, risk: 'read', replaces: ['report_get'] },
    { name: 'stats', domain: 'look', title: 'Workspace Stats', audience: { roles: LEADS }, risk: 'read' },

    { name: 'send', domain: 'talk', title: 'Send a Message', audience: ALL, risk: 'write', replaces: ['employee_send'] },
    { name: 'spawn', domain: 'talk', title: 'Start a Clone', audience: { roles: LEADS }, risk: 'confirm', replaces: ['employee_spawn'] },
    { name: 'clone_end', domain: 'talk', title: 'End a Clone', audience: { roles: LEADS }, risk: 'write' },

    { name: 'task_escalate', domain: 'task', title: 'Escalate Into a Task', audience: ALL, risk: 'confirm' },
    { name: 'task_draft_submit', domain: 'task', title: 'Submit Task Draft', audience: ALL, risk: 'confirm' },
    { name: 'task_plan_submit', domain: 'task', title: 'Submit Task Plan', audience: { contexts: ['task'] }, risk: 'write' },
    { name: 'subtask_done', domain: 'task', title: 'Subtask Done', audience: { contexts: ['task'] }, risk: 'write' },
    { name: 'task_integrated', domain: 'task', title: 'Branches Merged', audience: { contexts: ['task'] }, risk: 'write' },
    { name: 'task_review_submit', domain: 'task', title: 'Submit Task Review', audience: { contexts: ['task'] }, risk: 'write' },
    { name: 'task_decision_answer', domain: 'task', title: 'Decide for the Employee', audience: { roles: LEADS }, risk: 'confirm' },

    { name: 'schedule_create', domain: 'schedule', title: 'Create Scheduled Task', audience: ALL, risk: 'confirm' },
    { name: 'schedule_update', domain: 'schedule', title: 'Update Scheduled Task', audience: ALL, risk: 'confirm' },
    { name: 'scheduled_run_done', domain: 'schedule', title: 'Scheduled Run Done', audience: { contexts: ['scheduled'] }, risk: 'write' },

    { name: 'report_create', domain: 'deliver', title: 'Create Report', audience: ALL, risk: 'write' },
    { name: 'report_update', domain: 'deliver', title: 'Update Report', audience: ALL, risk: 'write' },
    { name: 'report_add_asset', domain: 'deliver', title: 'Add Report Asset', audience: ALL, risk: 'write' },
    { name: 'report_create_share', domain: 'deliver', title: 'Create Report Share', audience: ALL, risk: 'write' },
    { name: 'handoff_folders', domain: 'deliver', title: 'Handoff Folders', audience: ALL, risk: 'read' },

    { name: 'memory_propose', domain: 'memory', title: 'Propose Memory', audience: ALL, risk: 'write' },
    { name: 'memory_search', domain: 'memory', title: 'Search Memory', audience: ALL, risk: 'read' },

    { name: 'ask_user', domain: 'user', title: 'Ask the User to Decide', audience: ALL, risk: 'write', replaces: ['task_decision_ask'] },

    { name: 'review_loop_worker_submit', domain: 'review', title: 'Submit Review Loop Work', audience: { contexts: ['review'] }, risk: 'write' },
    { name: 'review_loop_reviewer_submit', domain: 'review', title: 'Submit Review Loop Verdict', audience: { contexts: ['review'] }, risk: 'write' }
]

export const MATEMIND_TOOL_NAMES: readonly string[] = MATEMIND_CAPABILITIES.map((capability) => capability.name)

export function matemindCapability(name: string): MatemindCapability | undefined {
    return MATEMIND_CAPABILITIES.find((capability) => capability.name === name)
}

export function canUse(capability: MatemindCapability, role: MatemindRole): boolean {
    const audience = capability.audience
    if (audience === 'all') return true
    if (audience.roles?.includes(role.base)) return true
    return Boolean(audience.contexts?.some((context) => role.contexts.includes(context)))
}

/** The tool names a session with this role sees, in registry order. */
export function toolsForRole(role: MatemindRole): string[] {
    return MATEMIND_CAPABILITIES.filter((capability) => canUse(capability, role)).map((capability) => capability.name)
}

/** The old tool name → the protocol tool that replaces it. */
export const MATEMIND_RENAMED: Readonly<Record<string, string>> = Object.fromEntries(
    MATEMIND_CAPABILITIES.flatMap((capability) => (capability.replaces ?? []).map((old) => [old, capability.name]))
)

// ─── Look ────────────────────────────────────────────────────────────────────

/** What find lists and get reads. The title is the word the user sees, also on the 小哈 text path. */
export const MATEMIND_FIND_KINDS = {
    session: { title: '会话' },
    employee: { title: '数字员工' },
    machine: { title: '在线机器' },
    group: { title: '群聊' },
    task: { title: '任务' },
    schedule: { title: '定时任务' },
    report: { title: '作品与报告' }
} as const
export type MatemindFindKind = keyof typeof MATEMIND_FIND_KINDS
export const MATEMIND_FIND_KIND_NAMES = Object.keys(MATEMIND_FIND_KINDS) as MatemindFindKind[]

export const MATEMIND_STATS_VIEWS = ['attention', 'load', 'health'] as const
export type MatemindStatsView = typeof MATEMIND_STATS_VIEWS[number]

// ─── Talk ────────────────────────────────────────────────────────────────────

/**
 * ask: needs an answer before the deadline. tell: no answer needed. result: the answer to an ask, with its thread.
 * notify: a reminder for the user; only to `user`.
 */
export const MATEMIND_MESSAGE_KINDS = ['ask', 'tell', 'result', 'notify'] as const
export type MatemindMessageKind = typeof MATEMIND_MESSAGE_KINDS[number]

export type MatemindAddress =
    | { kind: 'xiaoha' }
    | { kind: 'user' }
    | { kind: 'parent' }
    | { kind: 'session'; id: string }
    | { kind: 'employee'; id: string; all: boolean }
    | { kind: 'group'; id: string }
    | { kind: 'task'; id: string }

const ID = '[A-Za-z0-9_-]{1,128}'
const ADDRESS_PATTERNS: Array<[RegExp, (match: RegExpMatchArray) => MatemindAddress]> = [
    [/^xiaoha$/, () => ({ kind: 'xiaoha' })],
    [/^user$/, () => ({ kind: 'user' })],
    [/^parent$/, () => ({ kind: 'parent' })],
    [new RegExp(`^session/(${ID})$`), (m) => ({ kind: 'session', id: m[1]! })],
    [new RegExp(`^employee/(${ID})(/all)?$`), (m) => ({ kind: 'employee', id: m[1]!, all: Boolean(m[2]) })],
    [new RegExp(`^group/(${ID})$`), (m) => ({ kind: 'group', id: m[1]! })],
    [new RegExp(`^task/(${ID})$`), (m) => ({ kind: 'task', id: m[1]! })]
]

/** Parses a send address. A bare session id also works, so a reply to an envelope's from= reaches its sender. */
export function parseMatemindAddress(raw: string): MatemindAddress | null {
    const text = raw.trim()
    for (const [pattern, build] of ADDRESS_PATTERNS) {
        const match = text.match(pattern)
        if (match) return build(match)
    }
    return new RegExp(`^${ID}$`).test(text) && text.length >= 8 ? { kind: 'session', id: text } : null
}

export function formatMatemindAddress(address: MatemindAddress): string {
    switch (address.kind) {
        case 'xiaoha':
        case 'user':
        case 'parent':
            return address.kind
        case 'employee':
            return `employee/${address.id}${address.all ? '/all' : ''}`
        default:
            return `${address.kind}/${address.id}`
    }
}

/** An ask without a deadline gets this many seconds; no ask waits longer than the maximum. */
export const MATEMIND_ASK_DEADLINE = { defaultSeconds: 30 * 60, maxSeconds: 24 * 60 * 60 } as const
/** Sends per session per minute. More is refused, so two sessions cannot loop messages at each other. */
export const MATEMIND_SEND_LIMIT_PER_MINUTE = 20
/** Messages from one employee (or plain session) to another employee per hour. More is refused and 小哈 is told. */
export const MATEMIND_PAIR_LIMIT_PER_HOUR = 20
/** The longest message to 小哈. 小哈 watches everything for the user; details go into a report and the link is sent. */
export const MATEMIND_XIAOHA_MAX_CHARS = 400
/** A status report to 小哈 waits at most this long before 小哈 gets the digest of the waiting reports. */
export const MATEMIND_XIAOHA_DIGEST_MAX_WAIT_MS = 30 * 60 * 1000

// ─── Errors ──────────────────────────────────────────────────────────────────

/** Every refused call has one of these codes and a next step the agent can do. */
export const MATEMIND_ERROR_CODES = ['forbidden', 'not_found', 'offline', 'timeout', 'needs_confirmation', 'invalid', 'rate_limited'] as const
export type MatemindErrorCode = typeof MATEMIND_ERROR_CODES[number]
export type MatemindErrorBody = { error: string; code: MatemindErrorCode; next: string; token?: string }

export function matemindError(code: MatemindErrorCode, error: string, next: string, token?: string): MatemindErrorBody {
    return token ? { error, code, next, token } : { error, code, next }
}

export function isMatemindErrorBody(value: unknown): value is MatemindErrorBody {
    if (!value || typeof value !== 'object') return false
    const body = value as Record<string, unknown>
    return typeof body.code === 'string' && (MATEMIND_ERROR_CODES as readonly string[]).includes(body.code)
        && typeof body.error === 'string' && typeof body.next === 'string'
}

// ─── Instructions ────────────────────────────────────────────────────────────

/**
 * The MCP server instructions. The client puts them in the system prompt when it connects, also when it loads the
 * tool schemas later. They tell the agent what Matemind can do, so it does not read the Matemind source code to find out.
 */
export function matemindServerInstructions(): string {
    const domains = Object.entries(MATEMIND_DOMAINS).map(([key, domain]) => {
        const names = MATEMIND_CAPABILITIES.filter((capability) => capability.domain === key)
            .map((capability) => capability.audience === 'all' ? capability.name : `${capability.name}*`)
        return `- ${domain.title} (${key}): ${names.join(', ')}. ${domain.summary}.`
    })
    return [
        'Matemind tools. Each tool is in one of these groups:',
        ...domains,
        'A tool with * is only for some roles or some work. For example, stats is only for 小哈 and the main session of an employee.',
        'You see only the tools of your role. whoami lists them.',
        '',
        'Common steps:',
        '1. To know your role, your employee, your group and the tools you can use, call whoami.',
        '2. To find a session, an employee, a machine, a group, a task, a schedule or a report, call find. For the details of one item, call get.',
        '3. To message another session, call send. Write the address in "to": xiaoha, user, parent, session/<id>, employee/<id>, employee/<id>/all, group/<id> or task/<id>.',
        '   If you need an answer, set kind=ask. To answer an ask, set kind=result and give the same thread.',
        '   To work with another employee, send to employee/<id>. The message goes to the main session of that employee. Do not ask 小哈 to pass a message on.',
        '',
        '小哈 (xiaoha) is the overseer of the user: it watches what every employee and session does, and sums it up for the user.',
        'Send 小哈 only what the user must know: a status change (started, done, blocked), a decision the user must make, or a risk.',
        `One message to 小哈 has at most ${MATEMIND_XIAOHA_MAX_CHARS} characters. Put details in a report (report_create) and send the link.`,
        'A status report (kind=tell) does not wake 小哈: 小哈 reads the waiting reports together. If the user must decide now, use kind=ask.',
        '4. To give results to the user, call report_create. To change one part of a report, call report_update with section.',
        '5. If the user must decide, call ask_user.',
        '',
        'A refused call gives a code and a "next" step. Do the next step.',
        'Do not read the Matemind source code to find out what Matemind can do. These tools and whoami tell you.'
    ].join('\n')
}
