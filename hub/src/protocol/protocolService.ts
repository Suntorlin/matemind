import { randomUUID } from 'node:crypto'

import {
    canUse,
    formatMatemindAddress,
    MATEMIND_ASK_DEADLINE,
    MATEMIND_FIND_KINDS,
    MATEMIND_PAIR_LIMIT_PER_HOUR,
    MATEMIND_SEND_LIMIT_PER_MINUTE,
    MATEMIND_XIAOHA_DIGEST_MAX_WAIT_MS,
    MATEMIND_XIAOHA_MAX_CHARS,
    matemindCapability,
    matemindError,
    parseMatemindAddress,
    toolsForRole,
    type MatemindAddress,
    type MatemindBaseRole,
    type MatemindContext,
    type MatemindErrorBody,
    type MatemindFindKind,
    type MatemindMessageKind,
    type MatemindRole,
    type MatemindStatsView
} from '@matemind/protocol/matemindProtocol'

/**
 * The hub side of the Matemind protocol v1 (shared/src/matemindProtocol.ts): who a session is, what it may see, and how a
 * message from one session reaches another. The routes in web/routes/protocol.ts call it; tests give it a fake host.
 */

// ─── What the service reads from the hub ─────────────────────────────────────

export type ProtocolSession = {
    id: string
    active: boolean
    thinking: boolean
    pendingRequests: number
    title: string
    path: string | null
    machineId: string | null
    employeeId: string | null
    tags: string[]
    archived: boolean
    createdAt: number
    updatedAt: number
    /** The session took in external (untrusted) content: it may not message another employee. */
    inboundTainted?: boolean
}

/** A status report that waits for 小哈. */

export type ProtocolGroup = {
    id: string
    name: string
    kind: 'chat' | 'task'
    employeeId: string | null
    archived: boolean
    status: string | null
    goal: string | null
    leadSessionId: string | null
    members: Array<{ sessionId: string; role: string }>
    note: string | null
    updatedAt: number
}

export type ProtocolEmployee = { id: string; name: string; status: string; mainSessionId: string | null; machineId: string }
export type ProtocolEmployeeSession = { employeeId: string; role: 'clone' | 'worker'; spawnedBy: string | null; title: string }
export type ProtocolSchedule = { id: string; name: string; enabled: boolean; nextRunAt: number | null; timezone: string; employeeId: string | null; spec: unknown }
export type ProtocolRun = { status: string; startedAt: number; summary: string | null }
export type ProtocolReport = { id: string; title: string; status: string; sessionId: string | null; markdown: string; updatedAt: number }
export type ProtocolTurn = { userPreview: string | null; assistantPreview: string | null; status: 'open' | 'closed'; updatedAt: number }
export type ProtocolNeed = { kind: string; label: string; detail: string; at: number }
export type DeliveryResult = { delivered: string[]; failed: Array<{ sessionId: string; error: string }> }

export interface ProtocolHost {
    now(): number
    /** The employee whose sessions are 小哈; null when the hub has no 小哈. */
    brainEmployeeId(): string | null
    sessions(namespace: string): ProtocolSession[]
    session(namespace: string, sessionId: string): ProtocolSession | null
    machines(namespace: string): Array<{ id: string; name: string; active: boolean }>
    groups(namespace: string): ProtocolGroup[]
    employees(namespace: string): ProtocolEmployee[]
    employeeSession(namespace: string, sessionId: string): ProtocolEmployeeSession | null
    /** The employee's state package and open issues, for whoami. */
    employeeBrief(namespace: string, employeeId: string): Promise<string>
    /** Starts or reaches the employee's main session; returns its id. */
    wakeEmployee(namespace: string, employeeId: string): Promise<string>
    reviewSessionIds(namespace: string): Set<string>
    inScheduledRun(sessionId: string): boolean
    schedules(namespace: string): ProtocolSchedule[]
    scheduleRuns(namespace: string, scheduleId: string, limit: number): ProtocolRun[]
    reports(namespace: string, limit: number): ProtocolReport[]
    report(namespace: string, reportId: string): ProtocolReport | null
    turns(sessionId: string, limit: number): ProtocolTurn[]
    /** The text of the newest user messages of a session, oldest first. */
    recentUserTexts(sessionId: string, limit: number): string[]
    /** What waits for the user, as the 小哈 workbench counts it; read with the caller's own login. */
    attention(namespace: string, authorization: string): Promise<ProtocolNeed[]>
    createGroup(namespace: string, name: string, description: string): string
    addMember(namespace: string, groupId: string, sessionId: string): void
    /** A command line into a group: it goes on the timeline and reaches the target sessions. */
    post(namespace: string, groupId: string, line: { actorSessionId: string; actorName: string; targetSessionIds: string[]; text: string }): Promise<DeliveryResult>
    /** A chat line into a group: it goes on the timeline and reaches no session. */
    say(namespace: string, groupId: string, line: { actorSessionId: string; actorName: string; text: string }): Promise<void>
    /** Starts an offline session again; returns its id (which may be new), or null. */
    resume(namespace: string, sessionId: string): Promise<string | null>
    /** Puts text straight into a live session; false when it is offline. */
    sendDirect(sessionId: string, text: string): Promise<boolean>
    push(namespace: string, notice: { title: string; body: string; url: string }): Promise<void>
}

export class ProtocolError extends Error {
    constructor(readonly body: MatemindErrorBody, readonly status: number) {
        super(body.error)
    }
}

const STATUS: Record<MatemindErrorBody['code'], number> = {
    forbidden: 403, not_found: 404, offline: 503, timeout: 504, needs_confirmation: 409, invalid: 400, rate_limited: 429
}

function fail(code: MatemindErrorBody['code'], error: string, next: string): never {
    throw new ProtocolError(matemindError(code, error, next), STATUS[code])
}

/** Never show a credential-looking excerpt to another session. Same rule as the 小哈 text path. */
export function safeText(raw: string | null | undefined, max = 120): string {
    const text = (raw ?? '').replace(/\s+/g, ' ').trim()
    if (!text) return ''
    if (/bearer |(?:password|api.?key|token|secret|口令|令牌|密钥|密码|验证码|私钥)|[a-zA-Z0-9_+-]{40,}/i.test(text)) return '(hidden: it may hold a credential)'
    return text.length > max ? text.slice(0, max) + '…' : text
}

const VOICE_MARK = '[小哈语音'
const ENVELOPE_MARK = '[Matemind 消息'
const PROTOCOL_GROUP_NAME = 'Matemind 会话互通'

type Thread = {
    namespace: string
    from: string
    to: string[]
    deadlineAt: number
    answered: boolean
    timer: ReturnType<typeof setTimeout> | null
}

export type ResolvedRole = MatemindRole & { sessionId: string; employeeId: string | null }

export class ProtocolService {
    constructor(private readonly host: ProtocolHost) {}

    // ─── Self ────────────────────────────────────────────────────────────────

    role(namespace: string, sessionId: string): ResolvedRole {
        const session = this.host.session(namespace, sessionId)
        const row = this.host.employeeSession(namespace, sessionId)
        const employeeId = session?.employeeId ?? row?.employeeId ?? null
        let base: MatemindBaseRole = 'session'
        if (employeeId && employeeId === this.host.brainEmployeeId()) {
            base = 'xiaoha'
        } else if (employeeId) {
            const employee = this.host.employees(namespace).find((item) => item.id === employeeId)
            base = employee?.mainSessionId === sessionId ? 'employee_main' : row?.role === 'clone' ? 'employee_clone' : 'employee_worker'
        }
        const contexts: MatemindContext[] = []
        const inTask = this.host.groups(namespace).some((group) => group.kind === 'task' && !group.archived
            && (group.leadSessionId === sessionId || group.members.some((member) => member.sessionId === sessionId)))
        if (inTask) contexts.push('task')
        if (this.host.reviewSessionIds(namespace).has(sessionId)) contexts.push('review')
        if (this.host.inScheduledRun(sessionId) || (session?.tags ?? []).includes('scheduled')) contexts.push('scheduled')
        return { base, contexts, sessionId, employeeId }
    }

    async whoami(namespace: string, sessionId: string, brief = false): Promise<{ role: ResolvedRole; tools: string[]; text: string }> {
        const role = this.role(namespace, sessionId)
        const tools = toolsForRole(role)
        if (brief) return { role, tools, text: '' }
        const session = this.host.session(namespace, sessionId)
        const lines = [
            `Address: session/${sessionId}`,
            `Role: ${role.base}${role.contexts.length ? ` (also in: ${role.contexts.join(', ')})` : ''}`,
            `Title: ${safeText(session?.title) || '(none)'}`,
            `Machine: ${session?.machineId ? `machine/${session.machineId}` : 'unknown'}`
        ]
        const groups = this.host.groups(namespace).filter((group) => !group.archived && group.members.some((member) => member.sessionId === sessionId))
        for (const group of groups) {
            lines.push(`Group: group/${group.id} · ${safeText(group.name, 60)} (${group.kind})`)
            if (group.note) lines.push(`  Latest note: ${safeText(group.note, 600)}`)
        }
        const brain = this.host.brainEmployeeId()
        lines.push(`小哈: ${brain ? `employee/${brain} (send to "xiaoha")` : 'not set on this hub'}`)
        lines.push(`Tools you can use: ${tools.join(', ')}`)
        if (role.employeeId) {
            lines.push('', await this.host.employeeBrief(namespace, role.employeeId))
        }
        return { role, tools, text: lines.join('\n') }
    }

    /**
     * Writes 小哈 may not do on a voice request. The voice text can be misheard, so a write waits until the user
     * types in the 小哈 session. Every other session and every read passes.
     */
    guard(namespace: string, sessionId: string, tool: string): void {
        const capability = matemindCapability(tool)
        if (!capability) fail('invalid', `Unknown tool ${tool}`, 'Call whoami to see the tools you can use.')
        const role = this.role(namespace, sessionId)
        if (!canUse(capability, role)) {
            fail('forbidden', `Your role (${role.base}) cannot use ${tool}.`, 'Call whoami to see your tools, or give the job to the main session of your employee.')
        }
        if (role.base !== 'xiaoha' || capability.risk !== 'confirm') return
        // The newest message a person sent: typed, or spoken (the voice marker). Matemind's own injected lines do not count.
        const human = this.host.recentUserTexts(sessionId, 20)
            .filter((text) => text.includes(VOICE_MARK) || !(/^\s*\[Matemind/.test(text) || text.includes('[MATEMIND_GROUP_TASK_CONTEXT]')))
            .at(-1) ?? ''
        if (human.includes(VOICE_MARK)) {
            fail('needs_confirmation', `${tool} changes Matemind data, and this request came by voice.`,
                'Do not do it now. In the 小哈说 line, say what you want to do. Ask the user to confirm by typing in the 小哈 session in Matemind. When the user confirms by typing, call the tool again.')
        }
    }

    // ─── Look ────────────────────────────────────────────────────────────────

    // v2: find, get, stats and send (send through groups, protocol threads, pair notices) are gone.
    // Lines replace them: see hub/src/v2/lines (send, line_open, line_deliver).

}
