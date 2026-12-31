import type { LinePluginsMeta } from '@matemind/protocol/v2'
import { randomUUID } from 'node:crypto'
import { RECORDER_DEFAULT_MODEL, RECORDER_DEFAULT_REASONING, recordAll } from './employeeRecorder'
import { chat } from '../memory/chat'
import { join } from 'node:path'
import type { AttachmentMetadata, ClaudeAccountSelection, ClaudeAccountPoolView, EmployeeSpawnRef, MachineLoad } from '@matemind/protocol/schemas'
import { ClaudeAccountPoolSchema } from '@matemind/protocol/schemas'
import { ACCOUNT_SWEEP_INTERVAL_MS, accountMovedNotice, ClaudeAccountRescue, QUOTA_HOLD_MS, readAccountCheck, type QuotaSession, type RescueSession } from './accountRescue'
/**
 * Sync Engine for Matemind Telegram Bot (Direct Connect)
 *
 * In the direct-connect architecture:
 * - matemind-hub is the hub (Socket.IO + REST)
 * - matemind CLI connects directly to the hub (no relay)
 * - No E2E encryption; data is stored as JSON in SQLite
 */

import { inferClaudeModelModeFromModel, isPermissionModeAllowedForFlavor } from '@matemind/protocol'
import type { DecryptedMessage, ModelMode, PermissionMode, Session, SyncEvent } from '@matemind/protocol/types'
import type { Server } from 'socket.io'
import type { PreviewUrlHistoryEntry, Store } from '../store'
import { untilFree } from '../store/locked'
import type { RpcRegistry } from '../socket/rpcRegistry'
import type { SSEManager } from '../sse/sseManager'
import { EventPublisher, type SyncEventListener } from './eventPublisher'
import { GroupService, type GroupMentionRoute, type GroupWithDetails } from './groupService'
import { MachineCache, type Machine, type MachineSettingsPatch, type RegisterRunnerResult } from './machineCache'
import type { SleepPort as V2SleepLayer } from '../v2/lines/sleep'
import { spawnOutcomeUnknown } from '../v2/lines/errors'
import { userWords } from '../v2/lines/released'
import { MachineOfflineMonitor } from './machineOfflineMonitor'
import type { FoundMedia } from '../blobs/messageMedia'
import { MessageService } from './messageService'
import {
    type RpcCodexCredentialExportRpcResponse,
    type RpcCodexCredentialStateResponse,
    type RpcCodexQueueState,
    type RpcCodexQueueResponse,
    type RpcCodexStatusResponse,
    type RpcMcpServersResponse,
    RpcGateway,
    type RpcCommandResponse,
    type RpcDeleteUploadResponse,
    type RpcListDirectoryResponse,
    type RpcPathExistsResponse,
    type RpcReadFileResponse,
    type RpcUploadFileResponse
} from './rpcGateway'
import { MachineProbeService } from './machineProbeService'
import { SessionCache } from './sessionCache'
import { extractToolBlocks } from './teams'
import { claudeAuthFailure, claudeQuotaRefusal, claudeQuotaResetsAt } from '@matemind/protocol'
import { unwrapRoleWrappedRecordEnvelope } from '@matemind/protocol/messages'
import { MemoryService, type MemoryNotice } from '../memory/service'
/** An alert to every channel (push, Telegram, webhook); the handoff service sends one when an export fails. */
export type ScheduleAlert = { runId: string; title: string; body: string; url: string; everywhere: boolean }
import { EMPLOYEE_SWEEP_INTERVAL_MS, EmployeeService } from './employeeService'
import { HandoffService } from '../handoff/handoffService'
import { loadNotesConfig } from '../handoff/notesConfig'
import { projectNameFor } from '../memory/harvest'
import { lastUserText, lastWorkAt, sessionActivity, sessionAsked } from '../tasks/sessionActivity'
import { resolveJevApiKey } from '../memory/jev'
import { configuration } from '../configuration'
import { readSettings } from '../config/settings'

export type { Session, SyncEvent } from '@matemind/protocol/types'
export type { Machine } from './machineCache'
export type { SyncEventListener } from './eventPublisher'
export type {
    RpcCodexCredentialExportRpcResponse,
    RpcCodexCredentialStateResponse,
    RpcCodexQueueResponse,
    RpcCodexStatusResponse,
    RpcCommandResponse,
    RpcDeleteUploadResponse,
    RpcMcpServersResponse,
    RpcListDirectoryResponse,
    RpcPathExistsResponse,
    RpcReadFileResponse,
    RpcUploadFileResponse
} from './rpcGateway'

export type ResumeSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'error'; message: string; code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'resume_unavailable' | 'resume_failed' | 'frozen' }

export type SpawnFromExistingSessionResult =
    | { type: 'success'; sessionId: string }
    | {
        type: 'error'
        message: string
        code: 'session_not_found' | 'access_denied' | 'no_machine_online' | 'spawn_unavailable' | 'spawn_failed' | 'history_copy_failed'
    }

type GroupRouteContext = {
    groupId: string
    taskId?: string
    traceId?: string
    source: string
    targetSessionIds?: string[]
    /** The group tasks of all messages that the session's queue merged into this one turn. */
    mergedTaskIds?: string[]
}

/**
 * The main session of an employee only talks and hands out work. The 小哈 brain is the exception: it answers
 * 小哈 itself and keeps its tools.
 */
/** How often the recorder looks for new turns of the employees' main sessions. */
const RECORDER_INTERVAL_MS = 2 * 60 * 1000

export function isDispatchOnlyMain(employeeId: string, role: string | undefined): boolean {
    return role === 'main' && employeeId !== (process.env.MATEMIND_VOICE_BRAIN_EMPLOYEE?.trim() || null)
}

/** Every group task a routed turn works on: the merged ones and its own. */
function routeTaskIds(route: GroupRouteContext): string[] {
    return [...new Set([...(route.mergedTaskIds ?? []), ...(route.taskId ? [route.taskId] : [])])]
}

type MessageEnvelope = {
    role: string
    contentType: string | null
    data: unknown
    meta: Record<string, unknown> | null
}

type MirroredPayload = {
    sessionId: string
    contentType: string
    text: string
    codexType?: string
    isCodexExecutionDetail?: boolean
    merged?: boolean
    chunkCount?: number
}

type BufferedCodexGroupMirror = {
    route: GroupRouteContext
    chunks: string[]
}

const NOTE_REFRESH_TASK_PREFIX = 'note-refresh:'
const MAX_NOTE_REFRESH_CONTENT_LENGTH = 20_000
const MAX_GROUP_MIRROR_TEXT_LENGTH = 8_000
const GROUP_NOTE_FILE_SYNC_INTERVAL_MS = 3 * 60 * 1000
const GROUP_TASK_SWEEP_INTERVAL_MS = 10 * 60 * 1000
/**
 * A session that ended keeps its queued messages held this long before Matemind looks for the session that takes over:
 * an account switch or a resume needs this time to start the new process and merge the old id into it.
 */
const HELD_GROUP_TASK_GRACE_MS = 3 * 60 * 1000
/**
 * A session that comes back online under its own id is looked at after this long: when it is idle and its queue is
 * empty, the messages it held before it went offline were lost with its process, and go in again.
 */
const RECONNECT_QUEUE_CHECK_MS = 15_000
/** How often the task observer looks at running tasks. */
/** A task file's first message shows an inline preview for images up to this size; larger ones show as a file. */
const PREVIEW_MAX_BYTES = 1024 * 1024
const CODEX_TOOL_PROCESS_EVENT_TYPES = new Set([
    'tool-call',
    'tool-call-result',
    'reasoning',
    'reasoning-delta',
    'token_count',
    'plan-update'
])

/**
 * The mode an employee session starts in. A clone's YOLO switch wins over the employee's own mode: on is
 * bypassPermissions, off turns a bypassPermissions employee back to asking.
 */
function employeePermissionMode(own: string | null, yolo: boolean | undefined): PermissionMode | undefined {
    if (yolo === true) return 'bypassPermissions'
    if (yolo === false && own === 'bypassPermissions') return 'default'
    return (own ?? undefined) as PermissionMode | undefined
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object') {
        return null
    }
    return value as Record<string, unknown>
}

function asString(value: unknown): string | null {
    return typeof value === 'string' ? value : null
}

function asStringArray(value: unknown): string[] | null {
    if (!Array.isArray(value)) {
        return null
    }
    const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    return items
}

function parseRouteContext(value: unknown): GroupRouteContext | null {
    const record = asRecord(value)
    if (!record) {
        return null
    }

    const groupId = asString(record.groupId)?.trim()
    const source = asString(record.source)?.trim()
    if (!groupId || !source) {
        return null
    }

    const taskId = asString(record.taskId)?.trim()
    const traceId = asString(record.traceId)?.trim()
    const targetSessionIds = asStringArray(record.targetSessionIds) ?? undefined
    const mergedTaskIds = asStringArray(record.mergedTaskIds) ?? undefined

    return {
        groupId,
        ...(taskId ? { taskId } : {}),
        ...(traceId ? { traceId } : {}),
        source,
        ...(targetSessionIds ? { targetSessionIds } : {}),
        ...(mergedTaskIds && mergedTaskIds.length > 0 ? { mergedTaskIds } : {})
    }
}

function parseMessageEnvelope(content: unknown): MessageEnvelope | null {
    const root = asRecord(content)
    if (!root) {
        return null
    }

    const role = asString(root.role)?.trim()
    if (!role) {
        return null
    }

    const messageContent = asRecord(root.content)
    const contentType = messageContent ? asString(messageContent.type) : null
    const data = messageContent ? messageContent.data : undefined
    const meta = asRecord(root.meta)

    return {
        role,
        contentType,
        data,
        meta
    }
}

function truncateText(text: string, maxLength: number): string {
    if (text.length <= maxLength) {
        return text
    }
    return `${text.slice(0, maxLength)}...`
}

function extractClaudeText(
    data: unknown,
    options: { allowSummary?: boolean } = {}
): string | null {
    const record = asRecord(data)
    if (!record) {
        return null
    }
    const type = asString(record.type)
    if (type === 'summary') {
        if (!options.allowSummary) {
            // Summary payloads are metadata updates (e.g. title sync), not timeline chat content.
            return null
        }
        const summary = asString(record.summary)?.trim()
        return summary && summary.length > 0 ? summary : null
    }
    if (type !== 'assistant') {
        return null
    }

    const message = asRecord(record.message)
    const content = message?.content
    if (typeof content === 'string') {
        const text = content.trim()
        return text.length > 0 ? text : null
    }
    if (!Array.isArray(content)) {
        return null
    }

    const texts: string[] = []
    for (const block of content) {
        const item = asRecord(block)
        if (!item || item.type !== 'text') {
            continue
        }
        const text = asString(item.text)?.trim()
        if (text) {
            texts.push(text)
        }
    }

    if (texts.length === 0) {
        return null
    }
    return texts.join('\n')
}

function extractCodexText(data: unknown): string | null {
    const record = asRecord(data)
    if (!record) {
        return null
    }
    const type = asString(record.type)
    if (!type) {
        return null
    }

    const message = asString(record.message)?.trim()
    if (message && message.length > 0) {
        return message
    }
    const error = asString(record.error)?.trim()
    if (error && error.length > 0) {
        return `${type}: ${error}`
    }
    return null
}

function isCodexExecutionDetailText(text: string): boolean {
    const normalized = text.trim().toLowerCase()
    if (!normalized) {
        return true
    }

    const isTitleToolProgress = /\b(changing|updating|setting|calling|initiating)\b.*\b(task title|chat title|session title|title change|change_title)\b/.test(normalized)
        || /\b(task title|chat title|session title|title change|change_title)\b.*\b(changing|updating|setting|calling|initiating)\b/.test(normalized)
        || normalized.includes('change_title')

    return normalized.startsWith('[model rerouted]')
        || normalized.startsWith('[context compacted]')
        || normalized === 'starting task...'
        || normalized === 'task completed'
        || normalized === 'turn aborted'
        || normalized.startsWith('task failed')
        || normalized.startsWith('title changed')
        || normalized.startsWith('title updated')
        || normalized.startsWith('chat title changed')
        || normalized.startsWith('session title changed')
        || isTitleToolProgress
}

function isTitleMutationNoiseText(text: string): boolean {
    const normalized = text.trim().toLowerCase()
    if (!normalized) {
        return false
    }

    return normalized.startsWith('title changed')
        || normalized.startsWith('title updated')
        || normalized.startsWith('chat title changed')
        || normalized.startsWith('session title changed')
        || normalized.startsWith('successfully changed chat title')
        || normalized.startsWith('failed to change chat title')
}

function isCodexToolProcessEventType(type: string): boolean {
    return CODEX_TOOL_PROCESS_EVENT_TYPES.has(type)
}

function extractCodexMirrorPayload(data: unknown): {
    text: string
    codexType: string
    isCodexExecutionDetail: boolean
} | null {
    const record = asRecord(data)
    if (!record) {
        return null
    }

    const codexType = asString(record.type)
    if (!codexType) {
        return null
    }
    if (isCodexToolProcessEventType(codexType)) {
        return null
    }

    const message = asString(record.message)?.trim()
    if (message && message.length > 0) {
        return {
            text: message,
            codexType,
            isCodexExecutionDetail: codexType !== 'message' || isCodexExecutionDetailText(message)
        }
    }

    const error = asString(record.error)?.trim()
    if (error && error.length > 0) {
        return {
            text: `${codexType}: ${error}`,
            codexType,
            isCodexExecutionDetail: true
        }
    }

    return null
}

/**
 * v2 round protocol sink (the lines runtime). The sync engine forwards session presence and the CLI's
 * roundAck / ready events; it holds no round state itself.
 */
export interface RoundProtocolSink {
    sessionAlive(sessionId: string, thinking: boolean): void
    sessionEnded(sessionId: string): void
    /**
     * The session stopped sending keep-alives (sessionCache timeout, 30 s). Presence only: a CLI killed with
     * kill -9 sends no session-end, and without this the lines kept it busy forever.
     */
    sessionOffline?(sessionId: string): void
    /** Words for a session that has ended: its line takes them, and goes on with its conversation. False: no line had it. */
    tellLine?(sessionId: string, text: string): Promise<boolean>
    /** The session is one a line had before. The line starts sessions itself; a start beside it would run the conversation twice. */
    leftByLine?(sessionId: string): boolean
    /** A session continues under a new id (resume, account switch): the line rebinds. */
    sessionReplaced(from: string, to: string, reason: 'account' | 'resume'): Promise<void>
    roundAck(sessionId: string, roundId: string, bindingVersion: number, state: 'received' | 'running' | 'done'): Promise<void>
    /** quota: it failed because no account has quota; when one has again (ms, null = not known). */
    roundReady(e: { sessionId: string; roundId: string | null; bindingVersion: number; outcome: 'success' | 'failed' | 'aborted'; turnMessageId: string; quota?: { resetsAt: number | null } }): Promise<void>
    /** The line of this session waits for quota and sends the refused words again by itself. */
    waitsForQuota?(sessionId: string): boolean
}

/** v2: facts the monitor's guard rules read (events account_state, machine_state, tool_call, approval_wait). */
export interface V2FactSink {
    /** command: the whole one; the sink cuts it to what an event holds. */
    toolCall(sessionId: string, tool: string, command: string, key: string): void
    approvalWait(sessionId: string, requestId: string, tool: string): void
    accountState(sessionId: string, accountId: string, state: 'quota' | 'auth_failed', key: string, resetsAt: number | null): void
    machineState(machineId: string, online: boolean, at: number): void
}

/** A round event from the CLI: ready (with or without a round) or round-ack. */
function roundEvent(envelope: MessageEnvelope): Record<string, unknown> | null {
    if (envelope.role !== 'agent' || envelope.contentType !== 'event') return null
    const data = asRecord(envelope.data)
    const type = asString(data?.type)
    return type === 'ready' || type === 'round-ack' ? (data as Record<string, unknown>) : null
}

function isReadyEvent(envelope: MessageEnvelope): boolean {
    if (envelope.contentType !== 'event') {
        return false
    }
    const eventData = asRecord(envelope.data)
    return asString(eventData?.type) === 'ready'
}

function buildMirroredPayload(
    sessionId: string,
    envelope: MessageEnvelope,
    route?: GroupRouteContext
): MirroredPayload | null {
    const contentType = envelope.contentType
    if (!contentType) {
        return null
    }

    let text: string | null = null
    let codexType: string | undefined
    let isCodexExecutionDetail: boolean | undefined
    if (contentType === 'output') {
        text = extractClaudeText(envelope.data, {
            allowSummary: isNoteRefreshTaskId(route?.taskId)
        })
    } else if (contentType === 'codex') {
        const codexPayload = extractCodexMirrorPayload(envelope.data)
        if (!codexPayload) {
            return null
        }
        text = codexPayload.text
        codexType = codexPayload.codexType
        isCodexExecutionDetail = codexPayload.isCodexExecutionDetail
    } else if (contentType === 'event') {
        const eventData = asRecord(envelope.data)
        if (asString(eventData?.type) !== 'message') {
            return null
        }
        text = asString(eventData?.message)?.trim() ?? null
    }

    if (!text || text.length === 0) {
        return null
    }

    return {
        sessionId,
        contentType,
        text: truncateText(text, MAX_GROUP_MIRROR_TEXT_LENGTH),
        ...(codexType ? { codexType } : {}),
        ...(isCodexExecutionDetail !== undefined ? { isCodexExecutionDetail } : {})
    }
}

function isNoteRefreshTaskId(taskId: string | undefined): boolean {
    return typeof taskId === 'string' && taskId.startsWith(NOTE_REFRESH_TASK_PREFIX)
}

function stripMarkdownCodeFence(content: string): string {
    const trimmed = content.trim()
    const fenced = trimmed.match(/^```(?:markdown|md)?\s*([\s\S]*?)\s*```$/i)
    if (!fenced) {
        return trimmed
    }
    const inner = fenced[1]?.trim()
    return inner && inner.length > 0 ? inner : trimmed
}

function normalizeNoteRefreshContent(content: string): string {
    const normalized = stripMarkdownCodeFence(content).trim()
    if (!normalized) {
        return ''
    }
    return truncateText(normalized, MAX_NOTE_REFRESH_CONTENT_LENGTH)
}

function shouldSkipAutoApproveForTool(toolName: unknown): boolean {
    if (typeof toolName !== 'string') {
        return false
    }

    const normalized = toolName.trim().toLowerCase()
    return normalized === 'exitplanmode'
        || normalized === 'exit_plan_mode'
        || normalized === 'request_user_input'
        || normalized === 'requestuserinput'
        || normalized === 'askuserquestion'
        || normalized === 'ask_user_question'
}

type PermissionApprovalSource = 'user' | 'auto';

function isManualApprovalRequiredTool(toolName: unknown): boolean {
    if (typeof toolName !== 'string') {
        return false;
    }

    const normalized = toolName.trim().toLowerCase();
    return normalized === 'exitplanmode' || normalized === 'exit_plan_mode';
}

const YOLO_PERMISSION_MODES: ReadonlySet<string> = new Set(['yolo', 'bypassPermissions', 'auto-approve'])

/** The permission mode the CLI ends up in when it is started with --yolo (Codex: --auto-approve). */
function yoloPermissionModeForFlavor(flavor: string): PermissionMode {
    if (flavor === 'claude') return 'bypassPermissions'
    if (flavor === 'codex') return 'auto-approve'
    return 'yolo'
}

export class SyncEngine {
    private readonly store: Store
    private readonly eventPublisher: EventPublisher
    private readonly sessionCache: SessionCache
    private readonly machineCache: MachineCache
    private readonly io: Server
    /** Always-on machines that stay offline: alert on every channel. MATEMIND_MACHINE_OFFLINE_ALERT_MINUTES=0 turns it off. */
    private readonly machineOfflineMonitor = new MachineOfflineMonitor(
        Number(process.env.MATEMIND_MACHINE_OFFLINE_ALERT_MINUTES ?? 5) * 60_000
    )
    private readonly messageService: MessageService
    private readonly groupService: GroupService
    private readonly rpcGateway: RpcGateway
    /** Repositories on the online machines, read from the folders sessions ran in. */
    readonly machineProbe: MachineProbeService
    private readonly autoApprovalInFlight: Set<string> = new Set()
    private readonly activeGroupRoutesBySession: Map<string, GroupRouteContext> = new Map()
    // Routes of group messages in a session's queue (claude/gemini), oldest first. A message queued while the session
    // is busy waits here and does not take over the running turn: claude echoes its route when the queue hands the
    // message over; gemini echoes no route, so its echo takes the oldest one.
    private readonly queuePendingRoutes: Map<string, GroupRouteContext[]> = new Map()
    // Sessions whose queue echoes the route of a group message (claude, and gemini from this CLI version on): for them
    // an echo without a route is a message of the user and takes no queued route.
    private readonly routeEchoingSessions: Set<string> = new Set()
    private readonly bufferedCodexMirrorsBySession: Map<string, BufferedCodexGroupMirror> = new Map()
    private readonly pendingNoteRefreshDraftByTaskKey: Map<string, string> = new Map()
    private readonly pendingNoteRefreshMirroredByTaskKey: Set<string> = new Set()
    private readonly localQueueTextBySession: Map<string, Map<string, string>> = new Map()
    private readonly localQueueTextBySessionPreview: Map<string, Map<string, string>> = new Map()
    private inactivityTimer: NodeJS.Timeout | null = null
    private groupNoteFileSyncTimer: NodeJS.Timeout | null = null
    private readonly memoryService: MemoryService
    private readonly handoffService: HandoffService
    private memoryNotifier: ((namespace: string, notice: MemoryNotice) => Promise<void>) | null = null
    private pushNotifier: ((namespace: string, notice: { title: string; body: string; url: string; tag: string }) => Promise<void>) | null = null
    private reportShareBase: string | null = null
    private alertNotifier: ((namespace: string, alert: ScheduleAlert) => Promise<void>) | null = null
    private readonly employeeService: EmployeeService
    private employeeSweepTimer: NodeJS.Timeout | null = null
    private recorderTimer: NodeJS.Timeout | null = null
    private recording = false
    /** Employee sessions this hub just started or resumed, by when: a queued message may beat their queue handler. */
    private readonly freshEmployeeSessions = new Map<string, number>()
    /** Sessions with queued group messages held after their session ended (see HELD_GROUP_TASK_MARKER). */
    private readonly heldTaskSessions = new Set<string>()
    private readonly heldTaskTimers = new Map<string, ReturnType<typeof setTimeout>>()
    private readonly heldTaskResolving = new Set<string>()
    private readonly heldTaskAliveTriedAt = new Map<string, number>()
    /** Sessions that came back online: when they came back, and the timer of the queue check. */
    private readonly reconnectQueueChecks = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>()
    private reconnectQueueCheckMs = RECONNECT_QUEUE_CHECK_MS
    /** Sessions in an account switch: their held messages wait for the merge into the new session. */
    private readonly switchingSessions = new Set<string>()
    /** Sessions the user or an employee archived (clone_end, stop): no resume for them. */
    private readonly archivedSessionIds = new Set<string>()
    private readonly engineStartedAt = Date.now()
    /** Moves a session off an expired Claude login on resume, and running idle sessions in a sweep. */
    private readonly accountRescue = new ClaudeAccountRescue({
        check: async (machineId, accountId) => readAccountCheck(await this.claudeAccounts(machineId, 'check', { id: accountId })),
        pool: async (machineId) => {
            const reply = await this.claudeAccounts(machineId, 'get') as { pool?: unknown } | null
            const parsed = ClaudeAccountPoolSchema.safeParse(reply?.pool)
            return parsed.success ? parsed.data : null
        }
    })
    private accountRescueTimer: NodeJS.Timeout | null = null

    constructor(
        store: Store,
        io: Server,
        rpcRegistry: RpcRegistry,
        sseManager: SSEManager
    ) {
        this.store = store
        this.io = io
        this.eventPublisher = new EventPublisher(sseManager, (event) => this.resolveNamespace(event))
        this.sessionCache = new SessionCache(store, this.eventPublisher)
        this.machineCache = new MachineCache(store, this.eventPublisher)
        this.messageService = new MessageService(store, io, this.eventPublisher)
        this.groupService = new GroupService(
            store,
            this.eventPublisher,
            async (route) => { await this.routeGroupMentions(route) },
            async (payload) => this.executeNoteRefresh(payload),
            (sessionId, namespace) => {
                const session = this.getSessionByNamespace(sessionId, namespace)
                if (!session) {
                    return null
                }
                return { active: session.active }
            }
        )
        this.rpcGateway = new RpcGateway(io, rpcRegistry)
        this.machineProbe = new MachineProbeService({
            machines: (namespace) => this.machineCache.getOnlineMachinesByNamespace(namespace)
                .map((machine) => ({ id: machine.id, repos: machine.metadata?.repos })),
            sessions: (namespace) => this.getSessionsByNamespace(namespace)
                .map((session) => ({ machineId: session.metadata?.machineId ?? null, path: session.metadata?.path ?? null, updatedAt: session.updatedAt })),
            probe: (machineId, request) => this.rpcGateway.probeMachine(machineId, request)
        })
        this.reloadAll()
        this.syncGroupNoteMarkdownFiles()
        this.inactivityTimer = setInterval(() => this.expireInactive(), 5_000)
        this.groupNoteFileSyncTimer = setInterval(
            () => this.syncGroupNoteMarkdownFiles(),
            GROUP_NOTE_FILE_SYNC_INTERVAL_MS
        )
        this.memoryService = new MemoryService(store, {
            paths: () => ({ dataDir: configuration.dataDir, settingsFile: configuration.settingsFile }),
            onChange: (namespace) => this.eventPublisher.emit({ type: 'memories-updated', namespace }),
            notify: async (namespace, notice) => { await this.memoryNotifier?.(namespace, notice) }
        })
        this.handoffService = new HandoffService(store, {
            config: () => loadNotesConfig(configuration.settingsFile),
            session: (sessionId) => {
                const session = this.getSession(sessionId)
                if (!session) return null
                const path = (session.metadata as { path?: unknown } | null)?.path
                return { namespace: session.namespace, active: session.active, thinking: session.thinking, path: typeof path === 'string' ? path : null }
            },
            lastActivity: (sessionId) => {
                const last = sessionActivity(this.store.messages.getMessages(sessionId, 20), 0).lastMessageAt
                return last > 0 ? last : null
            },
            send: async (sessionId, text) => {
                if (!this.getSession(sessionId)?.active) return false
                await this.sendMessage(sessionId, { text, sentFrom: 'webapp' })
                return true
            },
            shareUrl: (reportId) => {
                const report = this.store.reports.getReport(reportId)
                if (!report || !this.reportShareBase) return null
                const now = Date.now()
                const share = this.store.reports.listSharesByNamespace(reportId, report.namespace)
                    .filter((entry) => entry.revokedAt === null && (entry.expiresAt === null || entry.expiresAt > now))
                    .sort((a, b) => b.createdAt - a.createdAt)[0]
                return share ? `${this.reportShareBase}/share/r/${encodeURIComponent(share.token)}` : null
            },
            project: (path) => projectNameFor(path),
            alert: async (namespace, alert) => {
                const url = alert.sessionId ? `/sessions/${alert.sessionId}` : '/'
                if (this.alertNotifier) {
                    await this.alertNotifier(namespace, { runId: alert.reportId, title: alert.title, body: alert.body, url, everywhere: true })
                } else {
                    await this.pushNotifier?.(namespace, { title: alert.title, body: alert.body, url, tag: `handoff:${alert.reportId}` })
                }
            }
        })
        this.sessionCache.setBusyListener((sessionId, event, at) => {
            const session = this.sessionCache.getSession(sessionId)
            const employeeId = session?.metadata?.employeeId
            if (!session || !employeeId) return
            try {
                this.employeeService.noteBusy(session.namespace, employeeId, sessionId, event, at)
            } catch (error) {
                console.warn(`[SyncEngine] Failed to record a busy span of ${sessionId}:`, error)
            }
        })
        this.sessionCache.setThinkingEndListener((sessionId) => {
            this.handoffService.noteTurnEnd(sessionId)
        })
        this.employeeService = new EmployeeService(store, {
            brainEmployeeId: () => process.env.MATEMIND_VOICE_BRAIN_EMPLOYEE?.trim() || null,
            machineOnline: (namespace, machineId) => this.machineCache.getOnlineMachinesByNamespace(namespace).some((machine) => machine.id === machineId),
            frozen: (employeeId) => this.refusedByGuard(employeeId),
            machines: (namespace) => this.machineCache.getMachinesByNamespace(namespace)
                .map((machine) => ({ id: machine.id, name: machineTitle(machine), active: machine.active, homeDir: machine.metadata?.homeDir ?? null })),
            spawn: async ({ employee, text, meta, role, settings, target }) => {
                // On the machine's account pool, like task and scheduled sessions: a spent account
                // moves the wake to the next one instead of greeting the employee with a quota wall.
                // A clone sent to another machine (target) uses that machine's pool and gets a copy of the identity files.
                const result = await this.spawnOnAccountPool(target?.machineId ?? employee.machineId, target?.directory ?? employee.directory, {
                    agent: employee.agent as 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode',
                    model: settings?.model ?? employee.model ?? undefined,
                    thinkEffort: settings?.thinkEffort,
                    serviceTier: settings?.serviceTier,
                    yolo: settings?.yolo,
                    employee: {
                        id: employee.id, name: employee.name, home: employee.homePath, compactThreshold: employee.compactThreshold, role, dispatchOnly: isDispatchOnlyMain(employee.id, role),
                        ...(target?.identity ? { identity: target.identity } : {})
                    }
                }, {
                    text,
                    meta: { source: 'employee-wake', employeeId: employee.id, ...(meta ?? {}) },
                    permissionMode: employeePermissionMode(employee.permissionMode, settings?.yolo)
                }, settings?.claudeAccountId ?? null)
                if (result.type !== 'success') return { error: result.message }
                this.markFreshEmployeeSession(result.sessionId)
                return { sessionId: result.sessionId }
            },
            resume: async (namespace, sessionId) => {
                const result = await this.resumeSession(sessionId, namespace)
                if (result.type !== 'success') return null
                this.markFreshEmployeeSession(result.sessionId)
                return result.sessionId
            },
            send: async (sessionId, text, meta) => {
                if (!this.getSession(sessionId)?.active) return false
                await this.sendMessage(sessionId, { text, sentFrom: 'webapp', meta: { source: 'employee-wake', ...(meta ?? {}) } })
                return true
            },
            session: (namespace, sessionId) => {
                const session = this.getSessionByNamespace(sessionId, namespace)
                if (!session) return null
                return {
                    active: session.active,
                    busy: session.thinking || Object.keys(session.agentState?.requests ?? {}).length > 0,
                    summaryText: session.metadata?.summary?.text ?? null,
                    title: session.metadata?.name ?? session.metadata?.summary?.text ?? null,
                    tags: session.metadata?.tags ?? [],
                    createdAt: session.createdAt,
                    machineId: session.metadata?.machineId ?? null
                }
            },
            sessionEmployeeId: (namespace, sessionId) => this.getSessionByNamespace(sessionId, namespace)?.metadata?.employeeId ?? null,
            archive: async (sessionId) => { await this.archiveSession(sessionId) },
            lastActivity: (sessionId) => lastWorkAt(this.store.messages.getMessages(sessionId, 50)) || null,
            asked: (sessionId, since) => sessionAsked(this.store.messages.getMessages(sessionId, 200), since),
            rename: async (sessionId, name) => { await this.renameSession(sessionId, name) },
            tag: async (sessionId, tags) => { await this.setSessionTags(sessionId, tags) },
            fs: {
                init: async (machineId, params) => { await this.rpcGateway.employeeDirInit(machineId, params) },
                read: (machineId, params) => this.rpcGateway.employeeFsRead(machineId, params),
                write: (machineId, params) => this.rpcGateway.employeeFsWrite(machineId, params),
                stat: (machineId, params) => this.rpcGateway.employeeFsStat(machineId, params),
                list: async (machineId, params) => (await this.rpcGateway.employeeFsList(machineId, params)).entries
            },
            group: {
                ensure: (namespace, employee) => {
                    const existing = this.store.groups.getGroupsByNamespace(namespace)
                        .find((group) => group.kind === 'chat' && group.employeeId === employee.id)
                    if (existing) return existing.id
                    return this.groupService.createGroup({
                        namespace,
                        name: `${employee.emoji ? `${employee.emoji} ` : ''}${employee.name} 工作群`,
                        description: `员工「${employee.name}」的总管和分身在这里互相派活、回报结果。`,
                        employeeId: employee.id
                    }).group.id
                },
                join: (namespace, groupId, sessionIds) => {
                    const members = new Set(this.store.groups.getGroupMembersByNamespace(groupId, namespace).map((member) => member.sessionId))
                    for (const sessionId of sessionIds) {
                        if (!members.has(sessionId)) this.groupService.addMember({ groupId, namespace, sessionId })
                    }
                },
                post: async (namespace, groupId, line) => {
                    if (line.kind === 'system') {
                        await this.groupService.addTimelineMessage({ groupId, namespace, type: 'system', source: 'system:employee', payload: { text: line.text } })
                        return { delivered: [], failed: [] }
                    }
                    const from = this.getSessionByNamespace(line.fromSessionId, namespace)
                    const { routedTo } = await this.groupService.addTimelineMessage({
                        groupId,
                        namespace,
                        type: 'command',
                        source: `session:${line.fromSessionId}`,
                        actorSessionId: line.fromSessionId,
                        actorName: from?.metadata?.name ?? null,
                        targetSessionIds: line.targetSessionIds,
                        payload: { text: line.text }
                    })
                    const delivered: string[] = []
                    const failed: Array<{ sessionId: string; error: string }> = []
                    // v2: routed means queued on the target's line; the lines context delivers it when the line is free.
                    for (const sessionId of line.targetSessionIds) {
                        if (routedTo.includes(sessionId)) delivered.push(sessionId)
                        else failed.push({ sessionId, error: '会话不在这个群里' })
                    }
                    return { delivered, failed }
                }
            },
            maintain: (namespace) => this.memoryService.maintain(namespace),
            changed: (namespace, employeeId) => this.eventPublisher.emit({ type: 'employee-updated', namespace, employeeId }),
            alert: async (namespace, alert) => { await this.pushNotifier?.(namespace, { ...alert, tag: `employee:${alert.url}` }) },
            timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone
        })
        if (store.getDatabasePath() !== ':memory:') {
            this.employeeSweepTimer = setInterval(() => {
                void this.employeeService.sweep().catch((error: unknown) => console.warn('[Employees] sweep failed', error))
            }, EMPLOYEE_SWEEP_INTERVAL_MS)
            this.accountRescueTimer = setInterval(() => {
                void this.rescueDeadAccounts().catch((error: unknown) => console.warn('[Accounts] sweep failed', error))
            }, ACCOUNT_SWEEP_INTERVAL_MS)
            this.handoffService.start()
            this.recorderTimer = setInterval(() => this.runRecorder(), RECORDER_INTERVAL_MS)
        }
    }

    /**
     * The recorder files the employees' turns under their things (事项) with a small outside model. MATEMIND_RECORDER=off
     * turns it off; MATEMIND_RECORDER_MODEL picks the model (an OpenRouter id), MATEMIND_RECORDER_REASONING its thinking
     * effort. No OpenRouter key → it does not run.
     */
    private runRecorder(): void {
        if (this.recording || process.env.MATEMIND_RECORDER?.trim() === 'off') return
        this.recording = true
        void this.memoryService.getSettings().then((settings) => {
            // The same OpenRouter key as memory capture: settings first, then the environment and the keychain.
            const apiKey = resolveJevApiKey(settings.jevApiKey)
            if (!apiKey) return 0
            const model = process.env.MATEMIND_RECORDER_MODEL?.trim() || RECORDER_DEFAULT_MODEL
            return recordAll(this.store, async (system, user) => (await chat({ apiKey, system, user, model, maxTokens: 4_000, timeoutMs: 90_000, json: true,
                reasoningEffort: process.env.MATEMIND_RECORDER_REASONING?.trim() || RECORDER_DEFAULT_REASONING })).content,
            () => Date.now(), process.env.MATEMIND_VOICE_BRAIN_EMPLOYEE?.trim() || null,
            (namespace, sessionId) => {
                const session = this.getSessionByNamespace(sessionId, namespace)
                return Boolean(session?.thinking || Object.keys(session?.agentState?.requests ?? {}).length > 0)
            })
        })
            .catch((error: unknown) => console.warn('[Recorder] run failed', error))
            .finally(() => { this.recording = false })
    }

    getMemoryService(): MemoryService {
        return this.memoryService
    }

    getEmployeeService(): EmployeeService {
        return this.employeeService
    }

    getHandoffService(): HandoffService {
        return this.handoffService
    }

    /** The hub hands in push delivery once it exists; the engine is created first. */
    setMemoryNotifier(notifier: (namespace: string, notice: MemoryNotice) => Promise<void>): void {
        this.memoryNotifier = notifier
    }

    /** A push notification to the user of the namespace; the Matemind protocol uses it for send to=user. No-op without push. */
    async notifyUser(namespace: string, notice: { title: string; body: string; url: string; tag: string }): Promise<void> {
        await this.pushNotifier?.(namespace, notice)
    }

    /** Push to the user's devices; the task run uses it when the user has to step in. */
    setPushNotifier(notifier: (namespace: string, notice: { title: string; body: string; url: string; tag: string }) => Promise<void>): void {
        this.pushNotifier = notifier
    }

    /** Scheduled-run results: a failure goes to every channel (push, Telegram, webhook), a success to push only. */
    setAlertNotifier(notifier: (namespace: string, alert: ScheduleAlert) => Promise<void>): void {
        this.alertNotifier = notifier
    }

    /** Public base URL of report share links (task reports). */
    setReportShareBase(base: string): void {
        this.reportShareBase = base.replace(/\/$/, '')
    }

    stop(): void {
        for (const timer of this.heldTaskTimers.values()) clearTimeout(timer)
        this.heldTaskTimers.clear()
        for (const check of this.reconnectQueueChecks.values()) clearTimeout(check.timer)
        this.reconnectQueueChecks.clear()
        if (this.inactivityTimer) {
            clearInterval(this.inactivityTimer)
            this.inactivityTimer = null
        }
        if (this.groupNoteFileSyncTimer) {
            clearInterval(this.groupNoteFileSyncTimer)
            this.groupNoteFileSyncTimer = null
        }
        if (this.accountRescueTimer) {
            clearInterval(this.accountRescueTimer)
            this.accountRescueTimer = null
        }
        if (this.recorderTimer) {
            clearInterval(this.recorderTimer)
            this.recorderTimer = null
        }
        if (this.employeeSweepTimer) {
            clearInterval(this.employeeSweepTimer)
            this.employeeSweepTimer = null
        }
        this.handoffService.stop()
    }

    subscribe(listener: SyncEventListener): () => void {
        return this.eventPublisher.subscribe(listener)
    }

    private resolveNamespace(event: SyncEvent): string | undefined {
        if (event.namespace) {
            return event.namespace
        }
        if ('sessionId' in event) {
            return this.getSession(event.sessionId)?.namespace
        }
        if ('machineId' in event) {
            return this.machineCache.getMachine(event.machineId)?.namespace
        }
        if ('groupId' in event) {
            return this.store.groups.getGroup(event.groupId)?.namespace
        }
        return undefined
    }

    getSessions(): Session[] {
        return this.sessionCache.getSessions()
    }

    getSessionsByNamespace(namespace: string): Session[] {
        return this.sessionCache.getSessionsByNamespace(namespace)
    }

    getSession(sessionId: string): Session | undefined {
        return this.sessionCache.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId) ?? undefined
    }

    getSessionByNamespace(sessionId: string, namespace: string): Session | undefined {
        const session = this.sessionCache.getSessionByNamespace(sessionId, namespace)
            ?? this.sessionCache.refreshSession(sessionId)
        if (!session || session.namespace !== namespace) {
            return undefined
        }
        return session
    }

    resolveSessionAccess(
        sessionId: string,
        namespace: string
    ): { ok: true; sessionId: string; session: Session } | { ok: false; reason: 'not-found' | 'access-denied' } {
        return this.sessionCache.resolveSessionAccess(sessionId, namespace)
    }

    getActiveSessions(): Session[] {
        return this.sessionCache.getActiveSessions()
    }

    getMachines(): Machine[] {
        return this.machineCache.getMachines()
    }

    getMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getMachinesByNamespace(namespace)
    }

    getMachine(machineId: string): Machine | undefined {
        return this.machineCache.getMachine(machineId)
    }

    getMachineByNamespace(machineId: string, namespace: string): Machine | undefined {
        return this.machineCache.getMachineByNamespace(machineId, namespace)
    }

    getOnlineMachines(): Machine[] {
        return this.machineCache.getOnlineMachines()
    }

    getOnlineMachinesByNamespace(namespace: string): Machine[] {
        return this.machineCache.getOnlineMachinesByNamespace(namespace)
    }

    getGroupsByNamespace(namespace: string): GroupWithDetails[] {
        return this.groupService.getGroupsByNamespace(namespace)
    }

    getGroupByNamespace(groupId: string, namespace: string): GroupWithDetails | null {
        return this.groupService.getGroupByNamespace(groupId, namespace)
    }

    createGroup(options: {
        namespace: string
        name: string
        description?: string | null
        noteSessionId?: string | null
        sessionMemberIds?: string[]
    }): GroupWithDetails {
        return this.groupService.createGroup(options)
    }

    getGroupMessagesPage(
        groupId: string,
        namespace: string,
        options: { limit: number; beforeSeq: number | null }
    ) {
        return this.groupService.getMessagesPage(groupId, namespace, options)
    }

    getGroupConversationTurnsPage(
        groupId: string,
        namespace: string,
        options: { limit: number; beforeTurnIndex: number | null }
    ) {
        return this.groupService.getConversationTurnsPage(groupId, namespace, options)
    }

    getGroupConversationTurnMessagesPage(
        groupId: string,
        namespace: string,
        turnId: string,
        options: { limit: number; beforeSeq: number | null }
    ) {
        return this.groupService.getConversationTurnMessagesPage(groupId, namespace, turnId, options)
    }

    async addGroupMessage(options: {
        groupId: string
        namespace: string
        type: 'chat' | 'command' | 'task_state' | 'note_state' | 'system'
        payload: unknown
        source?: string
        actorSessionId?: string | null
        actorName?: string | null
        traceId?: string | null
        taskId?: string | null
        targetSessionIds?: string[] | null
        quotedMessageId?: string | null
    }) {
        return await this.groupService.addTimelineMessage(options)
    }

    /** A resumed session that came back under a new id takes over the old one's rows and task roles. */
    private async mergeSessions(oldSessionId: string, newSessionId: string, namespace: string): Promise<void> {
        if (oldSessionId !== newSessionId) {
            const reason = this.switchingSessions.has(oldSessionId) ? 'account' : 'resume'
            await this.roundSink?.sessionReplaced(oldSessionId, newSessionId, reason).catch((error) => console.warn('[SyncEngine] line rebind failed', error))
        }
        this.employeeService.sessionReplaced(namespace, oldSessionId, newSessionId)
        this.store.schedules.replaceSession(oldSessionId, newSessionId)
        // Before the old row goes: reports.session_id is ON DELETE SET NULL, so a report would lose its owner.
        if (oldSessionId !== newSessionId) this.store.reports.replaceSession(oldSessionId, newSessionId)
        await this.sessionCache.mergeSessions(oldSessionId, newSessionId, namespace)
    }

    getGroupNote(groupId: string, namespace: string) {
        return this.groupService.getGroupNote(groupId, namespace)
    }

    updateGroupNote(options: {
        groupId: string
        namespace: string
        content: string
        updatedBy?: string | null
    }) {
        return this.groupService.updateGroupNote(options)
    }

    refreshGroupNote(options: {
        groupId: string
        namespace: string
        source?: string
        command?: string
    }): Promise<{ triggered: boolean; reason?: string }> {
        return this.groupService.refreshGroupNote(options)
    }

    addGroupMember(groupId: string, namespace: string, sessionId: string): GroupWithDetails {
        return this.groupService.addMember({ groupId, namespace, sessionId })
    }

    removeGroupMember(groupId: string, namespace: string, sessionId: string): GroupWithDetails {
        return this.groupService.removeMember({ groupId, namespace, sessionId })
    }

    updateGroup(options: {
        groupId: string
        namespace: string
        name?: string
        description?: string | null
        noteSessionId?: string | null
        archived?: boolean
    }): GroupWithDetails {
        const updated = this.groupService.updateGroup(options)
        return updated
    }

    deleteGroup(namespace: string, groupId: string, actorMachineId?: string): void {
        this.groupService.deleteGroup(namespace, groupId, actorMachineId)
    }

    getMessageMedia(sessionId: string, messageId: string, n: number): FoundMedia | null {
        return this.store.messages.getMedia(sessionId, messageId, n)
    }

    getMessagesPage(sessionId: string, options: { limit: number; beforeSeq: number | null }): {
        messages: DecryptedMessage[]
        page: {
            limit: number
            beforeSeq: number | null
            nextBeforeSeq: number | null
            hasMore: boolean
        }
    } {
        return this.messageService.getMessagesPage(sessionId, options)
    }

    getMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number }): DecryptedMessage[] {
        return this.messageService.getMessagesAfter(sessionId, options)
    }

    getConversationTurnsPage(sessionId: string, options: { limit: number; beforeTurnIndex: number | null }): {
        turns: Array<{
            id: string
            sessionId: string
            turnIndex: number
            status: 'open' | 'closed'
            userMessageId: string | null
            userSeq: number | null
            agentStartSeq: number | null
            agentEndSeq: number | null
            messageCount: number
            userPreview: string | null
            assistantPreview: string | null
            createdAt: number
            updatedAt: number
            reportTokens: string[]
        }>
        page: {
            limit: number
            beforeTurnIndex: number | null
            nextBeforeTurnIndex: number | null
            hasMore: boolean
        }
    } {
        return this.messageService.getConversationTurnsPage(sessionId, options)
    }

    getConversationTurnMessagesPage(
        sessionId: string,
        turnId: string,
        options: { limit: number; beforeSeq: number | null }
    ): {
        turn: {
            id: string
            sessionId: string
            turnIndex: number
            status: 'open' | 'closed'
            userMessageId: string | null
            userSeq: number | null
            agentStartSeq: number | null
            agentEndSeq: number | null
            messageCount: number
            userPreview: string | null
            assistantPreview: string | null
            createdAt: number
            updatedAt: number
        }
        messages: DecryptedMessage[]
        page: {
            limit: number
            beforeSeq: number | null
            nextBeforeSeq: number | null
            hasMore: boolean
            startSeq: number | null
            endSeq: number | null
        }
    } | null {
        return this.messageService.getConversationTurnMessagesPage(sessionId, turnId, options)
    }

    handleRealtimeEvent(event: SyncEvent): void {
        if (event.type === 'session-updated' && event.sessionId) {
            const refreshed = this.sessionCache.refreshSession(event.sessionId)
            this.emitApprovalFacts(event.sessionId)
            if (refreshed?.permissionMode === 'auto-approve') {
                void this.maybeAutoApprovePendingRequests(event.sessionId)
            }
            return
        }

        if (event.type === 'machine-updated' && event.machineId) {
            this.machineCache.refreshMachine(event.machineId)
            return
        }

        if (event.type === 'message-received' && event.sessionId) {
            const session = this.getSession(event.sessionId) ?? this.sessionCache.refreshSession(event.sessionId)
            if (session) {
                this.handleGroupRoutedMessage(event.sessionId, session.namespace, event.message)
            }
        }

        this.eventPublisher.emit(event)
    }

    private roundSink: RoundProtocolSink | null = null
    private factSink: V2FactSink | null = null
    private readonly seenApprovals = new Map<string, Set<string>>()

    setV2FactSink(sink: V2FactSink | null): void {
        this.factSink = sink
    }

    /** Tool calls and quota / login refusals in an agent message. */
    private emitMessageFacts(sessionId: string, message: DecryptedMessage): void {
        const sink = this.factSink
        if (!sink) return
        const envelope = unwrapRoleWrappedRecordEnvelope(message.content as never)
        const content = envelope && typeof envelope.content === 'object' && envelope.content ? (envelope.content as Record<string, unknown>) : null
        if (!content) return
        extractToolBlocks(content).forEach((block, i) => {
            const input = block.input as { command?: unknown; file_path?: unknown }
            const command = typeof input.command === 'string' ? input.command : typeof input.file_path === 'string' ? input.file_path : ''
            // A fact for the monitor: when it cannot be written, the message still goes on and the hub stays up.
            try {
                sink.toolCall(sessionId, block.name, command, `${message.id}:${i}`)
            } catch (error) {
                console.error(`[SyncEngine] tool call fact not written (session ${sessionId}, message ${message.id}:${i})`, error)
            }
        })
        const data = content.type === 'output' && content.data && typeof content.data === 'object' ? (content.data as Record<string, unknown>) : null
        if (data?.type === 'assistant') {
            const account = this.getSession(sessionId)?.metadata?.claudeAccount?.id ?? 'unknown'
            const refusal = claudeQuotaRefusal(data.message)
            if (refusal) sink.accountState(sessionId, account, 'quota', message.id, claudeQuotaResetsAt(refusal, message.createdAt))
            else if (claudeAuthFailure(data.message)) sink.accountState(sessionId, account, 'auth_failed', message.id, null)
        }
    }

    /** New permission requests of a session (each one once). */
    private emitApprovalFacts(sessionId: string): void {
        const sink = this.factSink
        if (!sink) return
        const requests = this.getSession(sessionId)?.agentState?.requests ?? {}
        const seen = this.seenApprovals.get(sessionId) ?? new Set<string>()
        for (const [id, request] of Object.entries(requests)) {
            if (seen.has(id)) continue
            seen.add(id)
            sink.approvalWait(sessionId, id, String((request as { tool?: unknown }).tool ?? 'unknown'))
        }
        this.seenApprovals.set(sessionId, seen)
    }
    private mentionRouter: ((route: GroupMentionRoute) => Promise<void>) | null = null

    /** v2: an @ in a group goes to the lines context (hub glue sets it with connectLinesToV1). */
    setGroupMentionRouter(router: ((route: GroupMentionRoute) => Promise<void>) | null): void {
        this.mentionRouter = router
    }

    private async routeGroupMentions(route: GroupMentionRoute): Promise<void> {
        if (!this.mentionRouter) {
            console.warn('[SyncEngine] group @ dropped: no v2 lines runtime connected')
            return
        }
        await this.mentionRouter(route)
    }

    /** The v2 lines runtime subscribes here (hub glue). */
    setRoundSink(sink: RoundProtocolSink | null): void {
        this.roundSink = sink
    }

    /**
     * v2: the line a session works for, written into its metadata so the CLI can send its line identity
     * (x-matemind-line, x-matemind-binding-version) with every v2 MCP call. null clears it.
     */
    async setLineIdentity(sessionId: string, identity: { lineId: string; bindingVersion: number } | null): Promise<void> {
        await this.writeSessionMetadata(sessionId, { v2Line: identity ?? undefined })
    }

    /** Fields the hub knows better than the CLI of the session. The CLI gets them too, or its next write would drop them. */
    private async writeSessionMetadata(sessionId: string, fields: Record<string, unknown>): Promise<void> {
        if (!this.getSession(sessionId) && !this.sessionCache.refreshSession(sessionId)) return
        // The CLI writes its metadata at the same time (session start): on a version mismatch, read again and retry.
        let lastError: unknown = null
        for (let attempt = 0; attempt < 5; attempt++) {
            if (attempt > 0) this.sessionCache.refreshSession(sessionId)
            try {
                await this.sessionCache.updateSessionMetadata(sessionId, (metadata) => ({
                    ...(metadata ?? { path: '', host: '' }),
                    ...fields
                }) as typeof metadata)
                // The CLI learns its identity from update-session: a write by the hub reaches it only if pushed here
                // (the socket handler forwards only what another socket wrote).
                const s = this.sessionCache.getSession(sessionId)
                if (s) {
                    this.io?.of('/cli').to(`session:${sessionId}`).emit('update', {
                        id: randomUUID(),
                        seq: Date.now(),
                        createdAt: Date.now(),
                        body: { t: 'update-session', sid: sessionId, metadata: { version: s.metadataVersion, value: s.metadata }, agentState: null },
                    })
                }
                return
            } catch (error) {
                lastError = error
                if (!String(error).includes('modified concurrently')) break
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError))
    }

    /**
     * v2: who owns a session, for the lines glue to give it a line when it comes online: an employee's
     * main session gets the employee's main line, a plain user session a session line.
     */
    /**
     * v2 lines: true when the session is known to have ended — archived, or inactive with its last sign
     * of life older than staleMs (after a hub restart every session is inactive until its CLI reconnects).
     */
    v2SessionEnded(sessionId: string, staleMs = 5 * 60_000): boolean {
        const session = this.getSession(sessionId)
        if (!session) return false
        const meta = session.metadata
        if (Boolean(meta?.archivedBy) || meta?.lifecycleState === 'archived') return true
        // The sessions table does not keep presence (active/active_at live in memory): right after a hub
        // start every session looks inactive with no activeAt. Only judge after staleMs of uptime, and
        // only on a real last sign of life seen by this hub.
        if (Date.now() - this.v2StartedAt < staleMs) return false
        if (!session.activeAt || session.activeAt < this.v2StartedAt) return !session.active
        return !session.active && Date.now() - session.activeAt > staleMs
    }

    private readonly v2StartedAt = Date.now()

    v2SessionOwner(sessionId: string): { active: boolean; archived: boolean; employeeId: string | null; isMain: boolean; title: string | null } | null {
        const session = this.getSession(sessionId)
        if (!session) return null
        const meta = session.metadata
        const employeeId = meta?.employeeId ?? null
        const employee = employeeId ? this.store.employees.get(employeeId, session.namespace) : null
        return {
            active: session.active,
            archived: Boolean(meta?.archivedBy) || meta?.lifecycleState === 'archived',
            employeeId,
            isMain: !!employee && employee.mainSessionId === sessionId,
            title: employee?.name ?? meta?.name ?? meta?.summary?.text ?? null
        }
    }

    /** v2: how a session began, and whether it surely holds nothing: only events (such as the account it runs on), no words and no work. */
    v2SessionStart(sessionId: string): { machineId: string | null; pid: number | null; byRunner: boolean; createdAt: number; empty: boolean } | null {
        const session = this.getSession(sessionId)
        if (!session) return null
        const said = this.store.messages.getMessages(sessionId, 50)
        const isEvent = (content: unknown) => {
            const m = content as { role?: string; content?: { type?: string } } | null
            return m?.role === 'agent' && m.content?.type === 'event'
        }
        return {
            machineId: session.metadata?.machineId ?? null, pid: session.metadata?.hostPid ?? null, byRunner: session.metadata?.startedBy === 'runner',
            createdAt: session.createdAt, empty: !session.thinking && said.length < 50 && said.every((m) => isEvent(m.content))
        }
    }

    /** v2: the words the user typed into a session after this time, oldest first. */
    v2SaidSince(sessionId: string, since: number): { id: string; at: number; text: string }[] {
        const said: { id: string; at: number; text: string }[] = []
        for (let before: number | undefined; ;) {
            const page = this.store.messages.getMessages(sessionId, 200, before)
            const fresh = page.filter((m) => m.createdAt > since)
            said.unshift(...fresh.flatMap((m) => { const text = userWords(m.content); return text === null ? [] : [{ id: m.id, at: m.createdAt, text }] }))
            if (page.length < 200 || fresh.length < page.length) return said
            before = page[0]!.seq
        }
    }

    /** v2: active employees, so the lines context keeps one main line each. */
    v2Employees(): { id: string; createdAt: number }[] {
        return this.store.employees.listAll().filter((e) => e.status === 'active').map((e) => ({ id: e.id, createdAt: e.createdAt }))
    }

    /** v2: is this session a member of the group (any namespace it belongs to)? */
    isGroupMember(groupId: string, sessionId: string): boolean {
        const session = this.getSession(sessionId)
        if (!session) return false
        return this.store.groups.getGroupMembersByNamespace(groupId, session.namespace).some((m) => m.sessionId === sessionId)
    }

    /** v2 executor adapter: round RPCs to a session's CLI. */
    async roundRpc(sessionId: string, method: 'round-query' | 'round-abort' | 'abort', params: unknown): Promise<unknown> {
        return await this.rpcGateway.roundRpc(sessionId, method, params)
    }

    /** v2 executor adapter: does the CLI of this session listen (v2/lines/executors/v1Session.ts)? */
    cliConnection(sessionId: string): string | null {
        return this.rpcGateway.cliConnection(sessionId)
    }

    private forwardRoundEvent(sessionId: string, envelope: MessageEnvelope, messageId: string): void {
        const sink = this.roundSink
        const ev = sink ? roundEvent(envelope) : null
        if (!sink || !ev) return
        const roundId = typeof ev.roundId === 'string' ? ev.roundId : null
        const bindingVersion = typeof ev.bindingVersion === 'number' ? ev.bindingVersion : 0
        // The CLI says it once. A round whose end is lost would run on for the hub.
        const done = (tell: () => Promise<void>) => void untilFree(tell).catch((error) => console.warn('[SyncEngine] round event failed', error))
        if (ev.type === 'round-ack' && roundId) {
            const state = ev.state === 'done' || ev.state === 'running' ? ev.state : 'received'
            done(() => sink.roundAck(sessionId, roundId, bindingVersion, state))
            return
        }
        if (ev.type === 'ready') {
            const outcome = ev.outcome === 'failed' || ev.outcome === 'aborted' ? ev.outcome : 'success'
            const spent = outcome === 'failed' ? asRecord(ev.quota) : null
            const quota = spent ? { quota: { resetsAt: typeof spent.resetsAt === 'number' && Number.isFinite(spent.resetsAt) ? spent.resetsAt : null } } : {}
            done(() => sink.roundReady({ sessionId, roundId, bindingVersion, outcome, turnMessageId: messageId, ...quota }))
        }
    }

    handleSessionAlive(payload: {
        sid: string
        time: number
        thinking?: boolean
        mode?: 'local' | 'remote'
        permissionMode?: PermissionMode
        modelMode?: ModelMode
    }): void {
        this.sessionCache.handleSessionAlive(payload)
        this.roundSink?.sessionAlive(payload.sid, payload.thinking === true)
        const session = this.getSession(payload.sid)
        if (session?.permissionMode === 'auto-approve') {
            void this.maybeAutoApprovePendingRequests(payload.sid)
        }
    }

    handleSessionEnd(payload: { sid: string; time: number }, options: { archived?: boolean } = {}): void {
        this.sessionCache.handleSessionEnd(payload)
        this.roundSink?.sessionEnded(payload.sid)
        this.handoffService.noteSessionEnd(payload.sid)
        // v2: queued messages live in line_queue and follow the line, not the session (lines context).
        if (options.archived) this.archivedSessionIds.add(payload.sid)
    }

    private sessionLabel(sessionId: string, namespace: string): string {
        const name = this.getSessionByNamespace(sessionId, namespace)?.metadata?.name
        return typeof name === 'string' && name.trim() ? `「${name.trim()}」（session/${sessionId}）` : `session/${sessionId}`
    }

    /** connected: the first heartbeat of this machine on a new socket (the runner connected or reconnected). */
    handleMachineAlive(payload: { machineId: string; time: number; load?: MachineLoad; connected?: boolean }): void {
        const was = this.machineCache.getMachine(payload.machineId)?.active ?? false
        this.machineCache.handleMachineAlive(payload)
        const active = this.machineCache.getMachine(payload.machineId)?.active ?? false
        if (active && (!was || payload.connected)) this.machineFact(payload.machineId, true)
        if (active && (!was || payload.connected)) this.runnerBackSink?.(payload.machineId)
    }

    /** The newest machine_state said here. A runner registers before its first heartbeat, and that marks it active already: so
     *  what counts is what was last said, not what the cache held, or a machine that came back stayed 不在线. */
    private readonly machineSaid = new Map<string, boolean>()
    private machineFact(machineId: string, online: boolean): void {
        if (this.machineSaid.get(machineId) === online) return
        this.machineSaid.set(machineId, online)
        this.factSink?.machineState(machineId, online, Date.now())
    }

    private runnerBackSink: ((machineId: string) => void) | null = null

    /** v2 lines: told when a runner comes back (offline → online), to check its sessions against the lines. */
    setRunnerBackSink(sink: ((machineId: string) => void) | null): void {
        this.runnerBackSink = sink
    }

    /** v2: the sessions a runner tracks now; null when it cannot tell (an old runner, offline, an RPC error). */
    async v2RunnerSessions(machineId: string): Promise<string[] | null> {
        try {
            return await this.rpcGateway.listRunnerSessions(machineId)
        } catch {
            return null
        }
    }

    private expireInactive(): void {
        const sink = this.roundSink
        const wasActive = sink?.sessionOffline ? this.sessionCache.getSessions().filter((x) => x.active).map((x) => x.id) : []
        this.sessionCache.expireInactive()
        for (const id of wasActive) if (!this.sessionCache.getSession(id)?.active) sink!.sessionOffline!(id)
        const before = this.factSink ? new Set(this.machineCache.getMachines().filter((m) => m.active).map((m) => m.id)) : null
        this.machineCache.expireInactive()
        if (before) for (const id of before) if (!this.machineCache.getMachine(id)?.active) this.machineFact(id, false)
        this.alertOfflineMachines()
    }


    private alertOfflineMachines(): void {
        const now = Date.now()
        for (const alert of this.machineOfflineMonitor.check(this.machineCache.getMachines(), now)) {
            void this.alertNotifier?.(alert.namespace, {
                runId: `machine:${alert.machineId}:${now}`,
                title: alert.title,
                body: alert.body,
                url: '/me/settings?g=machines',
                everywhere: true
            }).catch((error: unknown) => console.warn('[machines] offline alert failed', error))
        }
    }

    private syncGroupNoteMarkdownFiles(): void {
        try {
            const result = this.groupService.syncGroupNoteMarkdownFiles()
            if (result.errors > 0) {
                console.warn(
                    `[SyncEngine] Group note markdown sync completed with ${result.errors} error(s)`
                )
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            console.warn(`[SyncEngine] Failed to run group note markdown sync: ${message}`)
        }
    }

    private reloadAll(): void {
        this.sessionCache.reloadAll()
        this.machineCache.reloadAll()
    }

    getOrCreateSession(tag: string, metadata: unknown, agentState: unknown, namespace: string): Session {
        return this.sessionCache.getOrCreateSession(tag, metadata, agentState, namespace)
    }

    getOrCreateMachine(id: string, metadata: unknown, runnerState: unknown, namespace: string): Machine {
        return this.machineCache.getOrCreateMachine(id, metadata, runnerState, namespace)
    }

    registerRunnerMachine(id: string, metadata: unknown, runnerState: unknown, namespace: string): RegisterRunnerResult {
        return this.machineCache.registerRunner(id, metadata, runnerState, namespace)
    }

    /** Name, role and env from the web. The runner gets the new metadata at once, so the next spawn uses the env. */
    updateMachineSettings(id: string, namespace: string, patch: MachineSettingsPatch): Machine | null {
        const machine = this.machineCache.updateSettings(id, namespace, patch)
        if (!machine) return null
        const stored = this.store.machines.getMachine(id)
        if (stored) {
            this.io.of('/cli').to(`machine:${id}`).emit('update', {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-machine' as const,
                    machineId: id,
                    metadata: { version: stored.metadataVersion, value: stored.metadata },
                    runnerState: null
                }
            })
        }
        return machine
    }

    async sendMessage(
        sessionId: string,
        payload: {
            text: string
            localId?: string | null
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
            sentFrom?: 'telegram-bot' | 'webapp'
            meta?: Record<string, unknown>
        },
        /** Hub code only: the system prompt the CLI takes from this message (v2 identity and rules). Never from a message. */
        trusted: { systemPrompt?: string; linePlugins?: LinePluginsMeta } = {}
    ): Promise<void> {
        // meta.appendSystemPrompt becomes the session's system prompt in the CLI. Whatever a message carries there is
        // dropped; only the hub's own start context sets it, through `trusted`.
        // meta.linePlugins takes tools away or gives them back: the same rule.
        if (payload.meta && ('appendSystemPrompt' in payload.meta || 'linePlugins' in payload.meta)) {
            const { appendSystemPrompt: _dropped, linePlugins: _plugins, ...rest } = payload.meta
            payload = { ...payload, meta: rest }
        }
        if (trusted.systemPrompt) payload = { ...payload, meta: { ...payload.meta, appendSystemPrompt: trusted.systemPrompt } }
        if (trusted.linePlugins) payload = { ...payload, meta: { ...payload.meta, linePlugins: trusted.linePlugins } }
        // The inbound taint lives in the hub, not only in the CLI process: the first inbound message writes it
        // into the session metadata, and every later message to that session carries it again, so a restarted
        // CLI re-taints before its first turn (design: 入站不可信、外发必须确认).
        const session = this.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId)
        if (payload.meta?.inbound === true) {
            if (session && session.metadata?.inboundTainted !== true) {
                await this.sessionCache.updateSessionMetadata(sessionId, (metadata) => ({
                    ...(metadata ?? { path: '', host: '' }),
                    inboundTainted: true
                })).catch((error) => console.warn('[Sessions] failed to persist the inbound taint', error))
            }
        } else if (session?.metadata?.inboundTainted === true) {
            payload = { ...payload, meta: { ...payload.meta, inbound: true } }
        }
        await this.messageService.sendMessage(sessionId, payload)
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        reason?: string,
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>,
        source: PermissionApprovalSource = 'user'
    ): Promise<void> {
        const session = this.getSession(sessionId) ?? this.sessionCache.refreshSession(sessionId);
        const request = session?.agentState?.requests?.[requestId];
        if (source !== 'user' && isManualApprovalRequiredTool(request?.tool)) {
            throw new Error(`Permission for ${String(request?.tool)} requires explicit user approval`);
        }
        await this.rpcGateway.approvePermission(sessionId, requestId, mode, allowTools, decision, reason, answers)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        reason?: string
    ): Promise<void> {
        await this.rpcGateway.denyPermission(sessionId, requestId, decision, reason)
    }

    async abortSession(sessionId: string): Promise<void> {
        await this.rpcGateway.abortSession(sessionId)
    }

    async stopAndPreserveCodexQueue(sessionId: string) {
        return await this.rpcGateway.stopAndPreserveCodexQueue(sessionId)
    }

    /** Archive for v2 lines: a process that hangs does not answer, so its runner ends it. */
    async archiveOrStop(sessionId: string): Promise<void> {
        const machineId = this.getSession(sessionId)?.metadata?.machineId
        try {
            await this.archiveSession(sessionId, 5_000)
        } catch (error) {
            // Not judged by `active`: one that hangs sends no sign of life either. Only its runner knows whether the process is there.
            const listed = machineId ? await this.v2RunnerSessions(machineId) : null
            if (!machineId || !listed) throw error
            if (listed.includes(sessionId)) await this.rpcGateway.stopRunnerSession(machineId, sessionId)
            this.handleSessionEnd({ sid: sessionId, time: Date.now() }, { archived: true })
        }
    }

    async archiveSession(sessionId: string, timeoutMs?: number): Promise<void> {
        this.archivedSessionIds.add(sessionId)
        await this.rpcGateway.killSession(sessionId, timeoutMs)
        this.handleSessionEnd({ sid: sessionId, time: Date.now() }, { archived: true })
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        await this.rpcGateway.switchSession(sessionId, to)
    }

    async renameSession(sessionId: string, name: string): Promise<void> {
        await this.sessionCache.renameSession(sessionId, name)
    }

    async setSessionTags(sessionId: string, tags: string[]): Promise<void> {
        await this.sessionCache.setSessionTags(sessionId, tags)
    }

    async setSessionPreviewUrl(sessionId: string, previewUrl: string | null): Promise<void> {
        await this.sessionCache.setPreviewUrl(sessionId, previewUrl)
    }

    getPreviewUrlHistory(namespace: string, limit?: number): PreviewUrlHistoryEntry[] {
        return this.sessionCache.getPreviewUrlHistory(namespace, limit)
    }

    async deleteSession(sessionId: string): Promise<void> {
        await this.sessionCache.deleteSession(sessionId)
    }

    async applySessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            modelMode?: ModelMode
            model?: string
            thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
            serviceTier?: 'fast' | 'flex'
            collaborationMode?: string | null
        }
    ): Promise<void> {
        let applied: {
            permissionMode?: Session['permissionMode']
            modelMode?: Session['modelMode']
            model?: string
            thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
            serviceTier?: 'fast' | 'flex'
            collaborationMode?: string
        } | undefined

        try {
            const result = await this.rpcGateway.requestSessionConfig(sessionId, config)
            if (!result || typeof result !== 'object') {
                throw new Error('Invalid response from session config RPC')
            }
            const obj = result as {
                applied?: {
                    permissionMode?: Session['permissionMode']
                    modelMode?: Session['modelMode']
                    model?: string
                    thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
                    serviceTier?: 'fast' | 'flex'
                    collaborationMode?: string
                }
            }
            const fromRpc = obj.applied
            if (!fromRpc || typeof fromRpc !== 'object') {
                throw new Error('Missing applied session config')
            }
            applied = fromRpc
        } catch (error) {
            if (!this.shouldFallbackSessionConfig(sessionId, config, error)) {
                throw error
            }
            applied = {
                permissionMode: config.permissionMode,
                modelMode: config.modelMode,
                model: config.model,
                thinkEffort: config.thinkEffort,
                serviceTier: config.serviceTier,
                collaborationMode: config.collaborationMode ?? undefined
            }
        }

        const session = this.getSession(sessionId)
        const flavor = session?.metadata?.flavor ?? null
        const resolvedModelMode = applied.modelMode
            ?? (flavor === 'claude' ? inferClaudeModelModeFromModel(applied.model) : undefined)

        this.sessionCache.applySessionConfig(sessionId, {
            permissionMode: applied.permissionMode,
            modelMode: resolvedModelMode
        })

        const shouldUpdateModelMetadata = flavor === 'claude' && (applied.model !== undefined || config.model !== undefined)
        const shouldUpdateThinkEffortMetadata = (flavor === 'claude' || flavor === 'codex')
            && (applied.thinkEffort !== undefined || config.thinkEffort !== undefined)
        const shouldUpdateServiceTierMetadata = flavor === 'codex'
            && (applied.serviceTier !== undefined || config.serviceTier !== undefined)
        const shouldUpdateCollaborationModeMetadata = flavor === 'codex'
            && (applied.collaborationMode !== undefined || config.collaborationMode !== undefined)

        if (shouldUpdateModelMetadata || shouldUpdateThinkEffortMetadata || shouldUpdateServiceTierMetadata || shouldUpdateCollaborationModeMetadata) {
            const rawModel = applied.model ?? config.model
            const model = (() => {
                if (typeof rawModel !== 'string') return undefined
                const trimmed = rawModel.trim()
                if (!trimmed) return undefined
                const lowered = trimmed.toLowerCase()
                return lowered === 'default' || lowered === 'auto' ? undefined : trimmed
            })()
            const thinkEffort = this.normalizeThinkEffortForFlavor(
                applied.thinkEffort ?? config.thinkEffort,
                flavor
            )
            const collaborationMode = this.normalizeCollaborationModeForFlavor(
                applied.collaborationMode ?? config.collaborationMode,
                flavor
            )
            const serviceTier = this.normalizeServiceTierForFlavor(
                applied.serviceTier ?? config.serviceTier,
                flavor
            )
            const fallbackMetadata = session?.metadata ?? { path: '', host: '' }
            await this.sessionCache.updateSessionMetadata(sessionId, (metadata) => {
                const source = metadata ?? fallbackMetadata
                const next: typeof source = { ...source }

                if (shouldUpdateModelMetadata) {
                    if (model) {
                        next.model = model
                    } else {
                        delete next.model
                    }
                }

                if (shouldUpdateThinkEffortMetadata) {
                    if (thinkEffort) {
                        next.thinkEffort = thinkEffort
                    } else {
                        delete next.thinkEffort
                    }
                }

                if (shouldUpdateServiceTierMetadata) {
                    if (serviceTier) {
                        next.serviceTier = serviceTier
                    } else {
                        delete next.serviceTier
                    }
                }

                if (shouldUpdateCollaborationModeMetadata) {
                    if (collaborationMode) {
                        next.collaborationMode = collaborationMode
                    } else {
                        delete next.collaborationMode
                    }
                }

                return next
            })
        }

        if (applied.permissionMode === 'auto-approve') {
            void this.maybeAutoApprovePendingRequests(sessionId)
        }
    }

    private shouldFallbackSessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            modelMode?: ModelMode
            model?: string
            thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
            serviceTier?: 'fast' | 'flex'
            collaborationMode?: string | null
        },
        error: unknown
    ): boolean {
        if (config.permissionMode !== 'auto-approve') {
            return false
        }

        const message = error instanceof Error ? error.message : ''
        if (message !== 'Missing applied session config' && message !== 'Invalid response from session config RPC') {
            return false
        }

        const session = this.getSession(sessionId)
        return session?.metadata?.flavor === 'codex'
    }

    private normalizeThinkEffortForFlavor(
        value: string | undefined,
        flavor: string | null
    ): 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent' | undefined {
        if (typeof value !== 'string') {
            return undefined
        }

        const normalized = value.trim().toLowerCase()
        if (!normalized || normalized === 'auto') {
            return undefined
        }
        if (normalized !== 'low' && normalized !== 'medium' && normalized !== 'high' && normalized !== 'max' && normalized !== 'xhigh'
            && normalized !== 'ultra' && normalized !== 'persistent') {
            return undefined
        }
        if (flavor === 'claude' && (normalized === 'xhigh' || normalized === 'ultra' || normalized === 'persistent')) {
            return undefined
        }
        if (flavor !== 'claude' && flavor !== 'codex') {
            return undefined
        }
        return normalized
    }

    private normalizeCollaborationModeForFlavor(
        value: string | null | undefined,
        flavor: string | null
    ): string | undefined {
        if (flavor !== 'codex') {
            return undefined
        }

        if (typeof value !== 'string') {
            return undefined
        }

        const normalized = value.trim().toLowerCase()
        if (!normalized || normalized === 'default' || normalized === 'code' || normalized === 'normal') {
            return undefined
        }

        return normalized
    }

    private normalizeServiceTierForFlavor(
        value: string | undefined,
        flavor: string | null
    ): 'fast' | 'flex' | undefined {
        if (flavor !== 'codex' || typeof value !== 'string') {
            return undefined
        }
        const normalized = value.trim().toLowerCase()
        if (normalized === 'fast' || normalized === 'flex') {
            return normalized
        }
        return undefined
    }

    private async maybeAutoApprovePendingRequests(sessionId: string): Promise<void> {
        const session = this.getSession(sessionId)
        if (!session || session.permissionMode !== 'auto-approve') {
            return
        }

        const requests = session.agentState?.requests
        if (!requests || typeof requests !== 'object') {
            return
        }
        const completedRequests = session.agentState?.completedRequests

        for (const requestId of Object.keys(requests)) {
            const request = requests[requestId]
            if (shouldSkipAutoApproveForTool(request?.tool)) {
                continue
            }

            if (completedRequests && requestId in completedRequests) {
                continue
            }

            const lockKey = `${sessionId}:${requestId}`
            if (this.autoApprovalInFlight.has(lockKey)) {
                continue
            }

            this.autoApprovalInFlight.add(lockKey)
            try {
                await this.approvePermission(
                    sessionId,
                    requestId,
                    undefined,
                    undefined,
                    'approved',
                    undefined,
                    undefined,
                    'auto'
                )
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                console.warn(`[SyncEngine] Failed to auto-approve request ${requestId} for ${sessionId}: ${message}`)
            } finally {
                this.autoApprovalInFlight.delete(lockKey)
            }
        }
    }

    /**
     * Every message a session writes passes here. v2 only forwards round events (ready, round-ack) to the lines
     * runtime; group replies are explicit (send to=group/<id>), nothing is mirrored from a turn into a group.
     */
    private handleGroupRoutedMessage(
        sessionId: string,
        _namespace: string,
        message: DecryptedMessage
    ): void {
        const envelope = parseMessageEnvelope(message.content)
        if (!envelope) return
        this.forwardRoundEvent(sessionId, envelope, message.id)
        this.emitMessageFacts(sessionId, message)
    }

    private markFreshEmployeeSession(sessionId: string): void {
        const now = Date.now()
        for (const [id, at] of this.freshEmployeeSessions) if (now - at > 60_000) this.freshEmployeeSessions.delete(id)
        this.freshEmployeeSessions.set(sessionId, now)
    }

    /** v2: a session no longer rewrites the group note through the group task queue; edit the note directly. */
    private async executeNoteRefresh(_payload: {
        groupId: string
        namespace: string
        traceId: string
        noteSessionId: string
        source: string
        command: string
    }): Promise<{ accepted: boolean; reason?: string }> {
        return { accepted: false, reason: 'note refresh by a session is not part of v2; edit the note' }
    }

    async broadcastGroupNote(
        groupId: string,
        namespace: string,
        options: { source: string; broadcastedBy?: string }
    ): Promise<void> {
        const detail = this.groupService.getGroupByNamespace(groupId, namespace)
        const note = detail?.note

        if (!detail || !note?.content) {
            throw new Error('No group note to broadcast')
        }

        const members = detail.members.filter((m: any) => m.sessionId)
        if (members.length === 0) {
            throw new Error('No active members to broadcast to')
        }

        // Every member gets the note as a plain message (no group route in v2).
        await Promise.all(members.map(async (member: any) => {
            const text = `📝 **Group Note Broadcast**

**Group**: ${detail.group.name}
**Broadcasted by**: ${options.broadcastedBy ?? options.source}

## Current Group Note (v${note.version}):

${note.content}

---
*This is a manual broadcast. You can reference this information for current group context.*`
            try {
                await this.sendMessage(member.sessionId!, { text, sentFrom: 'webapp' })
            } catch (error) {
                console.warn(`[SyncEngine] Failed to broadcast note to ${member.sessionId}:`, error)
            }
        }))

        // 在timeline中记录广播事件
        this.store.groups.addGroupMessage({
            groupId,
            namespace,
            type: 'system',
            source: options.source,
            payload: {
                action: 'note_broadcasted',
                noteVersion: note.version,
                targetCount: members.length,
                broadcastedBy: options.broadcastedBy
            }
        })
    }

    /** The auto-switch setting of a machine's account pool; false without a pool or when the machine does not answer. */
    async claudeAccountAutoSwitch(machineId: string | undefined): Promise<boolean> {
        if (!machineId) return false
        const reply = await this.claudeAccounts(machineId, 'get').catch(() => null) as { pool?: unknown } | null
        const parsed = ClaudeAccountPoolSchema.safeParse(reply?.pool)
        return parsed.success ? parsed.data.autoSwitch : false
    }

    async claudeAccounts(machineId: string, operation: 'get' | 'save' | 'check', payload: unknown = {}): Promise<unknown> {
        return this.rpcGateway.claudeAccounts(machineId, operation, payload)
    }

    /**
     * v2 trial freeze for the old (v1) ways to start a session: wake, the new-session form, resume, a task lead.
     * The v2 lines start theirs through spawnPooledSession, which the v2 scheduler already checked, so it skips
     * this guard. Null = allowed; a string = refused with that message.
     */
    private spawnGuard: ((who: { employeeId: string | null; sessionId?: string }) => string | null) | null = null

    setSpawnGuard(guard: ((who: { employeeId: string | null; sessionId?: string }) => string | null) | null): void {
        this.spawnGuard = guard
    }

    private refusedByGuard(employeeId: string | null, sessionId?: string): string | null {
        return this.spawnGuard ? this.spawnGuard({ employeeId, ...(sessionId ? { sessionId } : {}) }) : null
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode' = 'claude',
        model?: string,
        thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent',
        serviceTier?: 'fast' | 'flex',
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        previewUrl?: string | null,
        claudeAccount?: ClaudeAccountSelection,
        sourceClaudeAccountId?: string,
        employee?: EmployeeSpawnRef
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const refused = this.refusedByGuard(employee?.id ?? null)
        if (refused) return { type: 'error', message: refused }
        return this.spawnSessionInner(machineId, directory, agent, model, thinkEffort, serviceTier, yolo, sessionType, worktreeName, resumeSessionId, previewUrl, claudeAccount, sourceClaudeAccountId, employee)
    }

    private async spawnSessionInner(
        machineId: string,
        directory: string,
        agent: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode' = 'claude',
        model?: string,
        thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent',
        serviceTier?: 'fast' | 'flex',
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        previewUrl?: string | null,
        claudeAccount?: ClaudeAccountSelection,
        sourceClaudeAccountId?: string,
        employee?: EmployeeSpawnRef,
        resumeWhen?: 'message'
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const resolvedAgent = agent ?? this.inferSpawnFlavor(machineId, directory)
        // The system switch overrides each caller: the task lead, a resume, the new-session form.
        if (await this.alwaysYolo()) yolo = true
        const result = await this.rpcGateway.spawnSession(
            machineId,
            directory,
            resolvedAgent,
            model,
            thinkEffort,
            serviceTier,
            yolo,
            sessionType,
            worktreeName,
            resumeSessionId,
            claudeAccount,
            sourceClaudeAccountId,
            employee,
            resumeWhen
        )

        // The agent reports its permission mode only once it is running; remember the requested one now so a
        // session that exits at startup (or is woken later) still comes back in YOLO.
        if (result.type === 'success' && yolo === true) {
            const yoloMode = yoloPermissionModeForFlavor(resolvedAgent)
            if (isPermissionModeAllowedForFlavor(yoloMode, resolvedAgent)) {
                this.sessionCache.applySessionConfig(result.sessionId, { permissionMode: yoloMode })
            }
        }

        if (result.type === 'success' && previewUrl) {
            try {
                await this.persistSessionPreviewUrlWithRetry(result.sessionId, previewUrl)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                console.warn(`[SyncEngine] Failed to persist preview URL for ${result.sessionId}: ${message}`)
            }
        }

        return result
    }

    /**
     * The employee identity a restarted session needs: the owner from its metadata, else the employee whose main
     * session it is. The second covers a main session that already lost employeeId, so the next restart heals it.
     */
    private employeeSpawnRefForSession(namespace: string, sessionId: string, metadataEmployeeId: string | null | undefined): EmployeeSpawnRef | undefined {
        const ownerEmployee = (metadataEmployeeId ? this.store.employees.get(metadataEmployeeId, namespace) : null)
            ?? this.store.employees.byMainSession(sessionId, namespace)
        if (!ownerEmployee) return undefined
        const employeeRow = this.store.employees.session(sessionId, namespace)
        const role = employeeRow?.role ?? (ownerEmployee.mainSessionId === sessionId ? 'main' as const : undefined)
        return {
            id: ownerEmployee.id, name: ownerEmployee.name, home: ownerEmployee.homePath, compactThreshold: ownerEmployee.compactThreshold,
            role, dispatchOnly: isDispatchOnlyMain(ownerEmployee.id, role)
        }
    }

    /** Stop an active Claude process and resume the same native transcript under another account. */
    /**
     * Running, idle Claude sessions on an expired login move to a logged-in account of their machine's pool, before
     * their next message fails. Then sessions stopped by a quota refusal the CLI did not get past move to an account
     * that is not spent, and get the refused turn again. Busy sessions wait for the next pass.
     */
    async rescueDeadAccounts(): Promise<number> {
        const online = new Set<string>()
        const candidates: Array<RescueSession & { namespace: string }> = []
        for (const session of this.sessionCache.getActiveSessions()) {
            const metadata = session.metadata
            const account = metadata?.claudeAccount
            if (metadata?.flavor !== 'claude' || !account || !metadata.machineId) continue
            if (session.thinking || (session.agentState?.runningAgents?.length ?? 0) > 0) continue
            if (!online.has(session.namespace)) {
                for (const machine of this.machineCache.getOnlineMachinesByNamespace(session.namespace)) online.add(`${session.namespace}:${machine.id}`)
                online.add(session.namespace)
            }
            if (!online.has(`${session.namespace}:${metadata.machineId}`)) continue
            candidates.push({ id: session.id, namespace: session.namespace, machineId: metadata.machineId, accountId: account.id, accountEmail: account.email, automatic: account.automatic })
        }
        const moved = await this.accountRescue.sweep(candidates, async (session, to) => {
            const { namespace } = session as RescueSession & { namespace: string }
            const result = await this.switchClaudeAccount(session.id, namespace, { accountId: to.id, automatic: session.automatic })
            if (result.type !== 'success') return null
            this.messageService.addEventMessage(result.sessionId, accountMovedNotice(session.accountEmail ?? session.accountId, to.email))
            return result.sessionId
        }, (session) => {
            this.messageService.addEventMessage(session.id, `原账号 ${session.accountEmail ?? session.accountId} 已失效，账号池里没有能用的账号；需要有人重新登录`)
        })
        const movedIds = new Set(moved.map((m) => m.from))
        const spent: Array<QuotaSession & { namespace: string }> = []
        for (const candidate of candidates) {
            if (movedIds.has(candidate.id)) continue
            // The CLI is moving it right now.
            const status = this.sessionCache.getSession(candidate.id)?.metadata?.claudeAccount?.status
            if (status === 'switching' || status === 'handoff') continue
            // Its line sends the refused words again when the quota is back. A move here would have them done twice.
            if (this.roundSink?.waitsForQuota?.(candidate.id)) continue
            const quota = sessionActivity(this.store.messages.getMessages(candidate.id, 20), 0).quota
            if (quota) spent.push({ ...candidate, refusedAt: quota.at })
        }
        const movedOffQuota = await this.accountRescue.sweepQuota(spent, async (session, to) => {
            const { namespace } = session as QuotaSession & { namespace: string }
            const before = this.sessionCache.getSession(session.id)
            // No native transcript yet (refused on its first turn): the new process starts fresh and needs the task again.
            const fresh = typeof before?.metadata?.claudeSessionId !== 'string'
            const refusedText = lastUserText(this.store.messages.getMessages(session.id, 60))
            const result = await this.switchClaudeAccount(session.id, namespace, { accountId: to.id, automatic: session.automatic })
            if (result.type !== 'success') {
                console.warn(`[Accounts] quota move of ${session.id} to ${to.id} failed: ${result.message}`)
                return null
            }
            const from = session.accountEmail ?? session.accountId
            this.messageService.addEventMessage(result.sessionId, `原账号 ${from} 额度用完了，已换到 ${to.email}`)
            const text = fresh && refusedText
                ? refusedText
                : `上一轮因为账号 ${from} 额度用完被拒了，现在已换到 ${to.email}。继续做被拒的那一轮，不要重复已经完成的工作。`
            await this.sendMessage(result.sessionId, { text, sentFrom: 'webapp' })
            return result.sessionId
        }, (session) => {
            this.messageService.addEventMessage(session.id, `账号 ${session.accountEmail ?? session.accountId} 额度用完了，账号池里没有能接手的账号（${Math.round(QUOTA_HOLD_MS / 60_000)} 分钟内用完过的不算）；等额度恢复，或换一个账号后发“继续”`)
        })
        return moved.length + movedOffQuota.length
    }

    async switchClaudeAccount(
        sessionId: string,
        namespace: string,
        claudeAccount: ClaudeAccountSelection
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) return { type: 'error', message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found' }
        const session = access.session
        const metadata = session.metadata
        if (metadata?.flavor !== 'claude' || typeof metadata.path !== 'string') {
            return { type: 'error', message: '该会话不是可切换账号的 Claude 会话' }
        }
        // No native transcript (e.g. its account expired before the first turn): start fresh under the new account,
        // as a resume does; the session id, its task roles and hub history move to the new process all the same.
        const resumeToken = typeof metadata.claudeSessionId === 'string' ? metadata.claudeSessionId : undefined
        if (session.thinking || (session.agentState?.runningAgents?.length ?? 0) > 0) {
            return { type: 'error', message: '会话仍在执行，请等待当前回合完成后再切换账号' }
        }
        const machineId = metadata.machineId
        if (!machineId || !this.machineCache.getOnlineMachinesByNamespace(namespace).some(machine => machine.id === machineId)) {
            return { type: 'error', message: '原会话所在机器不在线' }
        }
        this.switchingSessions.add(session.id)
        try {
            return await this.switchClaudeAccountProcess(session, namespace, claudeAccount, resumeToken)
        } finally {
            this.switchingSessions.delete(session.id)
        }
    }

    private async switchClaudeAccountProcess(
        session: Session,
        namespace: string,
        claudeAccount: ClaudeAccountSelection,
        resumeToken: string | undefined
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const metadata = session.metadata!
        const machineId = metadata.machineId!
        // An employee session keeps its identity across the switch; without it the new process has no employeeId.
        const employee = this.employeeSpawnRefForSession(namespace, session.id, metadata.employeeId)
        // Asked before the old process is stopped: a refusal after that left the work with no session.
        const refused = this.refusedByGuard(employee?.id ?? null, session.id)
        if (refused) return { type: 'error', message: refused }
        if (session.active) await this.rpcGateway.killSession(session.id)
        const deadline = Date.now() + 15_000
        while (this.getSession(session.id)?.active && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250))
        if (this.getSession(session.id)?.active) return { type: 'error', message: '旧会话仍在运行，未执行切换' }
        const result = await this.spawnSessionInner(
            machineId,
            metadata.path,
            'claude',
            metadata.model,
            metadata.thinkEffort as 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent' | undefined,
            metadata.serviceTier as 'fast' | 'flex' | undefined,
            session.permissionMode === 'bypassPermissions',
            'simple',
            undefined,
            resumeToken,
            undefined,
            claudeAccount,
            resumeToken ? metadata.claudeAccount?.id : undefined,
            employee
        )
        if (result.type !== 'success') return result
        if (!await this.waitForSessionActive(result.sessionId)) return { type: 'error', message: '切换后的会话未能启动' }
        if (resumeToken) await this.noteAccount(result.sessionId, machineId, claudeAccount)
        if (result.sessionId !== session.id) await this.mergeSessions(session.id, result.sessionId, namespace)
        return result
    }

    /**
     * The CLI names its account only after it checked the login. The transcript is in the folder of that account already, and the
     * old session, which could say where it was, goes now: a session closed before the check could never be taken up again.
     */
    private async noteAccount(sessionId: string, machineId: string, account: ClaudeAccountSelection): Promise<void> {
        const known = () => !!this.getSession(sessionId)?.metadata?.claudeAccount
        if (known()) return
        const reply = await this.claudeAccounts(machineId, 'get').catch(() => null) as { pool?: unknown } | null
        const pool = ClaudeAccountPoolSchema.safeParse(reply?.pool)
        const email = pool.success ? pool.data.profiles.find((profile) => profile.id === account.accountId)?.email : undefined
        if (!email || known()) return
        await this.writeSessionMetadata(sessionId, { claudeAccount: { id: account.accountId, email, automatic: account.automatic, status: 'switching', updatedAt: Date.now() } })
            .catch((error) => console.warn(`[SyncEngine] the account of session ${sessionId} was not written`, error))
    }

    async spawnSessionFromExisting(
        sourceSessionId: string,
        namespace: string,
        options: { inheritHistory: boolean }
    ): Promise<SpawnFromExistingSessionResult> {
        const access = this.sessionCache.resolveSessionAccess(sourceSessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        const sourceSession = access.session
        const metadata = sourceSession.metadata
        if (!metadata || typeof metadata.path !== 'string' || !metadata.path.trim()) {
            return { type: 'error', message: 'Session metadata missing path', code: 'spawn_unavailable' }
        }

        const onlineMachines = this.machineCache.getOnlineMachinesByNamespace(namespace)
        if (onlineMachines.length === 0) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        const machine = (() => {
            if (metadata.machineId) {
                const exactMatch = onlineMachines.find((item) => item.id === metadata.machineId)
                if (exactMatch) return exactMatch
            }
            if (metadata.host) {
                const hostMatch = onlineMachines.find((item) => item.metadata?.host === metadata.host)
                if (hostMatch) return hostMatch
            }
            return onlineMachines[0] ?? null
        })()

        if (!machine) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        const flavor = this.normalizeSpawnFlavor(metadata.flavor)
        const { model, thinkEffort, serviceTier } = this.readSpawnPreferences(metadata, flavor)
        const sessionType: 'simple' | 'worktree' = metadata.worktree ? 'worktree' : 'simple'
        const directory = metadata.worktree?.basePath?.trim() || metadata.path.trim()
        if (!directory) {
            return { type: 'error', message: 'Session metadata missing path', code: 'spawn_unavailable' }
        }

        const previewUrl = sourceSession.previewUrl ?? undefined
        const resumeToken = options.inheritHistory
            ? this.resolveResumeToken(flavor, metadata)
            : undefined
        const sourcePermissionMode = sourceSession.permissionMode
            && isPermissionModeAllowedForFlavor(sourceSession.permissionMode, flavor)
            ? sourceSession.permissionMode
            : undefined
        const sourceCollaborationMode = flavor === 'codex' && typeof metadata.collaborationMode === 'string'
            ? (metadata.collaborationMode.trim().toLowerCase() === 'plan' ? 'plan' : undefined)
            : undefined
        const duplicatedName = this.buildDuplicateSessionName(sourceSession)

        // Claude transcripts live in the owning account's config dir. Pin the new session to
        // that account so the runner can resume it (and copy the transcript if needed).
        const sourceClaudeAccount = flavor === 'claude' ? metadata.claudeAccount : undefined

        const spawn = async (resumeSessionId?: string) => await this.spawnSession(
            machine.id,
            directory,
            flavor,
            model,
            thinkEffort,
            serviceTier,
            undefined,
            sessionType,
            undefined,
            resumeSessionId,
            previewUrl,
            resumeSessionId && sourceClaudeAccount
                ? { accountId: sourceClaudeAccount.id, automatic: sourceClaudeAccount.automatic }
                : undefined,
            resumeSessionId ? sourceClaudeAccount?.id : undefined
        )

        let spawnResult = await spawn(resumeToken)
        if (spawnResult.type !== 'success' && resumeToken) {
            spawnResult = await spawn(undefined)
        }

        if (spawnResult.type !== 'success') {
            return { type: 'error', message: spawnResult.message, code: 'spawn_failed' }
        }

        const becameAvailable = await this.waitForSessionAvailable(spawnResult.sessionId)
        if (!becameAvailable) {
            return { type: 'error', message: 'Session failed to initialize', code: 'spawn_failed' }
        }

        if (options.inheritHistory) {
            try {
                await this.sessionCache.copySessionHistory(access.sessionId, spawnResult.sessionId, namespace)
            } catch (error) {
                return {
                    type: 'error',
                    message: error instanceof Error ? error.message : 'Failed to copy history',
                    code: 'history_copy_failed'
                }
            }
        }

        if (duplicatedName) {
            try {
                await this.sessionCache.renameSession(spawnResult.sessionId, duplicatedName)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                console.warn(`[SyncEngine] Failed to rename duplicated session ${spawnResult.sessionId}: ${message}`)
            }
        }

        if (sourcePermissionMode !== undefined || sourceCollaborationMode !== undefined) {
            const becameActive = await this.waitForSessionActive(spawnResult.sessionId)
            if (!becameActive) {
                console.warn(`[SyncEngine] Skipped copying session config for ${spawnResult.sessionId}: session not active`)
            } else {
                try {
                    await this.applySessionConfig(spawnResult.sessionId, {
                        permissionMode: sourcePermissionMode,
                        collaborationMode: sourceCollaborationMode
                    })
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error)
                    console.warn(`[SyncEngine] Failed to copy session config to ${spawnResult.sessionId}: ${message}`)
                }
            }
        }

        return { type: 'success', sessionId: spawnResult.sessionId }
    }

    async waitForSessionAvailable(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (session) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    private inferSpawnFlavor(machineId: string, directory: string): 'claude' | 'codex' | 'gemini' | 'opencode' {
        const normalizedDirectory = directory.trim()
        const sessions = this.sessionCache.getSessions()

        const sameDirectoryFlavor = sessions
            .filter((session) => {
                if (session.metadata?.machineId !== machineId) {
                    return false
                }
                const sessionDirectory = this.resolveSpawnDirectory(session)
                return sessionDirectory.length > 0 && sessionDirectory === normalizedDirectory
            })
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((session) => this.readSessionFlavor(session))
            .find((value): value is 'claude' | 'codex' | 'gemini' | 'opencode' => value !== undefined)
        if (sameDirectoryFlavor) {
            return sameDirectoryFlavor
        }

        const sameMachineFlavor = sessions
            .filter((session) => session.metadata?.machineId === machineId)
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .map((session) => this.readSessionFlavor(session))
            .find((value): value is 'claude' | 'codex' | 'gemini' | 'opencode' => value !== undefined)
        if (sameMachineFlavor) {
            return sameMachineFlavor
        }

        return 'claude'
    }

    private resolveSpawnDirectory(session: Session): string {
        const worktreeBasePath = session.metadata?.worktree?.basePath?.trim()
        if (worktreeBasePath) {
            return worktreeBasePath
        }
        const path = session.metadata?.path?.trim()
        return path ?? ''
    }

    private readSessionFlavor(session: Session): 'claude' | 'codex' | 'gemini' | 'opencode' | undefined {
        const flavor = session.metadata?.flavor
        if (flavor === 'claude' || flavor === 'codex' || flavor === 'gemini' || flavor === 'opencode') {
            return flavor
        }
        return undefined
    }

    /** Model, effort and tier a session was started with, read back from its metadata for a respawn. */
    private readSpawnPreferences(
        metadata: NonNullable<Session['metadata']>,
        flavor: string
    ): {
        model: string | undefined
        thinkEffort: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | 'persistent' | undefined
        serviceTier: 'fast' | 'flex' | undefined
    } {
        const model = typeof metadata.model === 'string' && metadata.model.trim()
            ? metadata.model.trim()
            : undefined
        const effortValue = typeof metadata.thinkEffort === 'string'
            ? metadata.thinkEffort.trim().toLowerCase()
            : ''
        const codexOnlyEffort = effortValue === 'max' || effortValue === 'ultra' || effortValue === 'persistent'
        const thinkEffort = (effortValue === 'auto' || effortValue === 'low' || effortValue === 'medium'
            || effortValue === 'high' || effortValue === 'xhigh' || (flavor === 'codex' && codexOnlyEffort))
            && !(flavor === 'claude' && effortValue === 'xhigh')
            ? effortValue
            : undefined
        const tierValue = typeof metadata.serviceTier === 'string'
            ? metadata.serviceTier.trim().toLowerCase()
            : ''
        const serviceTier = tierValue === 'fast' || tierValue === 'flex' ? tierValue : undefined
        return { model, thinkEffort, serviceTier }
    }

    private normalizeSpawnFlavor(value: string | null | undefined): 'claude' | 'codex' | 'gemini' | 'opencode' {
        return value === 'codex' || value === 'gemini' || value === 'opencode'
            ? value
            : 'claude'
    }

    private resolveResumeToken(
        flavor: 'claude' | 'codex' | 'gemini' | 'opencode',
        metadata: Session['metadata']
    ): string | undefined {
        if (!metadata) {
            return undefined
        }
        return flavor === 'codex'
            ? metadata.codexSessionId
            : flavor === 'gemini'
                ? metadata.geminiSessionId
                : flavor === 'opencode'
                    ? metadata.opencodeSessionId
                    : metadata.claudeSessionId
    }

    private buildDuplicateSessionName(session: Session): string | undefined {
        const baseName = this.resolveSessionDisplayName(session)
        if (!baseName) {
            return undefined
        }
        return this.withIncrementedDuplicateSuffix(baseName)
    }

    private resolveSessionDisplayName(session: Session): string | undefined {
        const metadata = session.metadata
        if (!metadata) {
            return undefined
        }

        const name = metadata.name?.trim()
        if (name) {
            return name
        }

        const summary = metadata.summary?.text?.trim()
        if (summary) {
            return summary
        }

        const path = metadata.path?.trim()
        if (!path) {
            return undefined
        }
        const normalized = path.replace(/[\\/]+$/, '')
        const parts = normalized.split(/[\\/]+/).filter(Boolean)
        return parts.length > 0 ? parts[parts.length - 1] : normalized
    }

    private withIncrementedDuplicateSuffix(name: string): string {
        const trimmed = name.trim()
        if (!trimmed) {
            return 'Session (1)'
        }

        const asciiMatch = trimmed.match(/^(.*?)(?:\s*)\((\d+)\)\s*$/)
        if (asciiMatch) {
            const next = Number.parseInt(asciiMatch[2], 10)
            if (Number.isFinite(next)) {
                return `${asciiMatch[1].trimEnd()} (${next + 1})`
            }
        }

        const fullWidthMatch = trimmed.match(/^(.*?)(?:\s*)（(\d+)）\s*$/)
        if (fullWidthMatch) {
            const next = Number.parseInt(fullWidthMatch[2], 10)
            if (Number.isFinite(next)) {
                return `${fullWidthMatch[1].trimEnd()}（${next + 1}）`
            }
        }

        return `${trimmed} (1)`
    }

    async resumeSession(sessionId: string, namespace: string): Promise<ResumeSessionResult> {
        const guarded = this.refusedByGuard((this.getSession(sessionId)?.metadata as { employeeId?: string } | undefined)?.employeeId ?? null)
        if (guarded) return { type: 'error', message: guarded, code: 'frozen' }
        const access = this.sessionCache.resolveSessionAccess(sessionId, namespace)
        if (!access.ok) {
            return {
                type: 'error',
                message: access.reason === 'access-denied' ? 'Session access denied' : 'Session not found',
                code: access.reason === 'access-denied' ? 'access_denied' : 'session_not_found'
            }
        }

        const session = access.session
        if (session.active) {
            return { type: 'success', sessionId: access.sessionId }
        }
        // The merge below deletes the old session, and with it the way back to its conversation.
        if (this.roundSink?.leftByLine?.(access.sessionId)) {
            return { type: 'error', message: '这个会话属于一件事，不能单独打开；给这件事发消息，它会接着原来的对话', code: 'resume_unavailable' }
        }

        const metadata = session.metadata
        if (!metadata || typeof metadata.path !== 'string') {
            return { type: 'error', message: 'Session metadata missing path', code: 'resume_unavailable' }
        }

        const flavor = metadata.flavor === 'codex' || metadata.flavor === 'gemini' || metadata.flavor === 'opencode' || metadata.flavor === 'cursor'
            ? metadata.flavor
            : 'claude'
        const resumeToken = flavor === 'codex'
            ? metadata.codexSessionId
            : flavor === 'gemini'
                ? metadata.geminiSessionId
                : flavor === 'opencode'
                    ? metadata.opencodeSessionId
                    : flavor === 'cursor'
                        ? metadata.cursorSessionId
                        : metadata.claudeSessionId

        const onlineMachines = this.machineCache.getOnlineMachinesByNamespace(namespace)
        if (onlineMachines.length === 0) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        const targetMachine = (() => {
            if (metadata.machineId) {
                const exact = onlineMachines.find((machine) => machine.id === metadata.machineId)
                if (exact) return exact
            }
            if (metadata.host) {
                const hostMatch = onlineMachines.find((machine) => machine.metadata?.host === metadata.host)
                if (hostMatch) return hostMatch
            }
            return null
        })()

        if (!targetMachine) {
            return { type: 'error', message: 'No machine online', code: 'no_machine_online' }
        }

        // A woken session must come back with the settings it was started with, not the defaults.
        const { model, thinkEffort, serviceTier } = this.readSpawnPreferences(metadata, flavor)
        const yolo = await this.alwaysYolo() || (session.permissionMode !== undefined
            && YOLO_PERMISSION_MODES.has(session.permissionMode)
            && isPermissionModeAllowedForFlavor(session.permissionMode, flavor))
        // The native transcript lives in the account's config dir, so a pinned session wakes under its account.
        // Both attempts keep it: if the runner lacks the account, the wake fails with the reason instead of
        // silently starting on the default login without the transcript.
        const pinnedAccount = flavor === 'claude' ? metadata.claudeAccount : undefined
        // An employee session wakes as that employee: the new process needs the identity env again.
        const employeeRef = this.employeeSpawnRefForSession(namespace, sessionId, metadata.employeeId)
        // Its login expired: it wakes on a logged-in account of the pool, and the transcript is copied from the old one.
        // Its last turn was refused for quota: it wakes on an account that is not spent.
        const refusedForQuota = pinnedAccount ? sessionActivity(this.store.messages.getMessages(sessionId, 20), 0).quota : null
        if (pinnedAccount && refusedForQuota) this.accountRescue.markSpent(targetMachine.id, pinnedAccount.id, refusedForQuota.at)
        const movedTo = pinnedAccount
            ? await this.accountRescue.replacement(targetMachine.id, pinnedAccount.id).catch(() => null)
                ?? (refusedForQuota && this.accountRescue.isSpent(targetMachine.id, pinnedAccount.id)
                    ? await this.accountRescue.quotaReplacement(targetMachine.id, pinnedAccount.id).catch(() => null)
                    : null)
            : null
        const wakeAccount = pinnedAccount ? { accountId: movedTo?.id ?? pinnedAccount.id, automatic: pinnedAccount.automatic } : undefined

        const spawn = async (resumeSessionId?: string) => await this.rpcGateway.spawnSession(
            targetMachine.id,
            metadata.path,
            flavor,
            model,
            thinkEffort,
            serviceTier,
            yolo || undefined,
            undefined,
            undefined,
            resumeSessionId,
            wakeAccount,
            resumeSessionId ? pinnedAccount?.id : undefined,
            employeeRef
        )

        // Sessions that never produced a native transcript have no resume token, and
        // a stale token fails the native resume; fall back to a fresh agent process
        // that inherits the hub-side history via merge (same as copy history).
        let spawnResult = resumeToken ? await spawn(resumeToken) : await spawn(undefined)
        if (spawnResult.type !== 'success' && resumeToken) {
            spawnResult = await spawn(undefined)
        }

        if (spawnResult.type !== 'success') {
            return { type: 'error', message: spawnResult.message, code: 'resume_failed' }
        }

        const becameActive = await this.waitForSessionActive(spawnResult.sessionId)
        if (!becameActive) {
            return { type: 'error', message: 'Session failed to become active', code: 'resume_failed' }
        }

        if (spawnResult.sessionId !== access.sessionId) {
            try {
                await this.mergeSessions(access.sessionId, spawnResult.sessionId, namespace)
            } catch (error) {
                const message = error instanceof Error ? error.message : 'Failed to merge resumed session'
                return { type: 'error', message, code: 'resume_failed' }
            }
        }
        if (movedTo && pinnedAccount) this.messageService.addEventMessage(spawnResult.sessionId, accountMovedNotice(pinnedAccount.email, movedTo.email))

        return { type: 'success', sessionId: spawnResult.sessionId }
    }

    /**
     * Starts a session and sends it a first message once it runs. The message is stored like one from the web, with
     * `meta`, so memory can tell it is not the user's.
     */
    /** The system switch "every session in YOLO" (settings.json `alwaysYolo`); on unless the user turned it off. */
    async alwaysYolo(): Promise<boolean> {
        try {
            const settings = await readSettings(configuration.settingsFile)
            return settings !== null && settings.alwaysYolo !== false
        } catch {
            // No readable settings (e.g. not configured): each caller's own choice stands.
            return false
        }
    }

    /** The switch was turned on: sessions already running switch to YOLO too. Returns how many did. */
    async yoloRunningSessions(namespace: string): Promise<number> {
        let switched = 0
        for (const session of this.getSessionsByNamespace(namespace)) {
            if (!session.active) continue
            const flavor = session.metadata?.flavor ?? 'claude'
            const mode = yoloPermissionModeForFlavor(flavor)
            if (session.permissionMode === mode || !isPermissionModeAllowedForFlavor(mode, flavor)) continue
            try {
                await this.applySessionConfig(session.id, { permissionMode: mode })
                switched += 1
            } catch {
                // A session that does not answer keeps its mode; it starts in YOLO next time.
            }
        }
        return switched
    }

    async spawnAndPrompt(
        machineId: string,
        directory: string,
        options: {
            agent?: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode'
            model?: string
            thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
            serviceTier?: 'fast' | 'flex'
            yolo?: boolean
            claudeAccount?: ClaudeAccountSelection
            sessionType?: 'simple' | 'worktree'
            worktreeName?: string
            employee?: EmployeeSpawnRef
        },
        prompt: { text: string; meta?: Record<string, unknown>; files?: SpawnFileContent[]; permissionMode?: PermissionMode }
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        const spawned = await this.spawnSession(
            machineId,
            directory,
            options.agent ?? 'claude',
            options.model,
            options.thinkEffort,
            options.serviceTier,
            options.yolo,
            options.sessionType ?? 'simple',
            options.worktreeName,
            undefined,
            undefined,
            options.claudeAccount,
            undefined,
            options.employee
        )
        if (spawned.type === 'error') return spawned
        if (!await this.waitForSessionActive(spawned.sessionId)) {
            return { type: 'error', message: '会话没能在 15 秒内启动' }
        }
        // Before the first message, so the agent never acts under another mode.
        if (prompt.permissionMode) await this.applySessionConfig(spawned.sessionId, { permissionMode: prompt.permissionMode }).catch(() => {})
        const attachments = await this.uploadAll(spawned.sessionId, prompt.files ?? [])
        await this.sendMessage(spawned.sessionId, {
            text: prompt.text,
            sentFrom: 'webapp',
            meta: prompt.meta,
            ...(attachments.length > 0 ? { attachments } : {})
        })
        return spawned
    }

    /** Uploads files into a session for its first message. A file that fails is left out; the rest still go. */
    private async uploadAll(sessionId: string, files: SpawnFileContent[]): Promise<AttachmentMetadata[]> {
        const attachments: AttachmentMetadata[] = []
        for (const file of files) {
            try {
                const result = await this.rpcGateway.uploadFile(sessionId, file.filename, file.content, file.mimeType)
                if (!result.success || !result.path) continue
                const size = Buffer.byteLength(file.content, 'base64')
                attachments.push({
                    id: randomUUID(),
                    filename: file.filename,
                    mimeType: file.mimeType,
                    size,
                    path: result.path,
                    ...(file.mimeType.startsWith('image/') && size <= PREVIEW_MAX_BYTES ? { previewUrl: `data:${file.mimeType};base64,${file.content}` } : {})
                })
            } catch {
                // The session reads the rest; the user still sees every file on the task page.
            }
        }
        return attachments
    }

    /**
     * Starts a session and sends its first prompt. For Claude on a machine with an account pool it tries the preferred
     * account (or the pool's default), then the other enabled accounts of the same trust group, and moves on when an
     * account is logged out (checked before the start, or refused by the runner) or its session does not come up.
     * The session runs under the pool's auto-switch, so a quota refusal mid-run moves it to the next account.
     */
    private async spawnOnAccountPool(
        machineId: string,
        directory: string,
        options: Omit<Parameters<SyncEngine['spawnAndPrompt']>[2], 'claudeAccount'>,
        prompt: Parameters<SyncEngine['spawnAndPrompt']>[3],
        preferred: string | null
    ): Promise<{ type: 'success'; sessionId: string; accountId: string | null; attempts: number; notes: string[] } | { type: 'error'; message: string; attempts: number }> {
        const pool = (options.agent ?? 'claude') === 'claude' ? await this.accountPoolOrder(machineId, preferred) : null
        const candidates: Array<{ id: string; automatic: boolean } | null> = pool && pool.ids.length > 0
            ? pool.ids.map((id) => ({ id, automatic: pool.autoSwitch }))
            : [null]
        const notes: string[] = []
        let attempts = 0
        for (const candidate of candidates) {
            if (candidate) {
                const check = await this.claudeAccounts(machineId, 'check', { id: candidate.id }).catch((error: unknown) => ({ error: String(error) }))
                const checkError = (check as { error?: unknown } | null)?.error
                if (typeof checkError === 'string') {
                    notes.push(`${candidate.id}: ${checkError}`)
                    continue
                }
            }
            attempts += 1
            const result = await this.spawnAndPrompt(machineId, directory, {
                ...options,
                ...(candidate ? { claudeAccount: { accountId: candidate.id, automatic: candidate.automatic } } : {})
            }, prompt)
            if (result.type === 'success') {
                const accountId = this.getSession(result.sessionId)?.metadata?.claudeAccount?.id ?? candidate?.id ?? null
                return { type: 'success', sessionId: result.sessionId, accountId, attempts, notes }
            }
            notes.push(`${candidate?.id ?? '默认账号'}: ${result.message}`)
            if (!candidate || !isAccountStartFailure(result.message)) break
        }
        return { type: 'error', message: notes.join('；') || '没有可用的账号', attempts }
    }

    /** What each machine can run, as its runner says. agents null = an older runner that does not say. */
    v2MachineAgents(): { id: string; name: string; active: boolean; agents: string[] | null }[] {
        return this.machineCache.getMachinesByNamespace('default').map((m) => ({ id: m.id, name: machineTitle(m), active: m.active, agents: m.metadata?.agents?.split(',').filter(Boolean) ?? null }))
    }

    /**
     * v2 lines start their sessions here. A Claude session always runs on an account of the machine's pool
     * (the pool's initialAccount first, then its trust group), never on the machine's default login: that
     * login is outside the instance's account split (v2 uses only its own pool). No pool → no session.
     */
    async spawnPooledSession(
        machineId: string,
        directory: string,
        agent: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode',
        model?: string,
        preferredAccountId: string | null = null,
        thinkEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string }> {
        if (agent !== 'claude') return this.spawnSessionInner(machineId, directory, agent, model, thinkEffort)
        const pool = await this.accountPoolOrder(machineId, preferredAccountId)
        if (!pool || pool.ids.length === 0) return { type: 'error', message: `no enabled Claude account in the pool of machine ${machineId}` }
        const notes: string[] = []
        for (const id of pool.ids) {
            const check = await this.claudeAccounts(machineId, 'check', { id }).catch((error: unknown) => ({ error: String(error) }))
            const checkError = (check as { error?: unknown } | null)?.error
            if (typeof checkError === 'string') {
                notes.push(`${id}: ${checkError}`)
                continue
            }
            const result = await this.spawnSessionInner(machineId, directory, agent, model, thinkEffort, undefined, undefined, undefined, undefined, undefined, undefined, { accountId: id, automatic: pool.autoSwitch })
            if (result.type === 'success') return result
            notes.push(`${id}: ${result.message}`)
            if (!isAccountStartFailure(result.message)) break
        }
        return { type: 'error', message: notes.join('; ') || 'no usable account' }
    }

    /**
     * v2: a line that was let go takes its own conversation up again: the same Claude session id, on the machine and in
     * the folder it ran in, on its own account first (another one of the pool gets a copy of the transcript).
     * `from` is newest first; the first one that has a conversation counts (a session that died at its start has none).
     * An error says why it cannot; the caller then starts an empty session with the handoff. With `later` it only cannot
     * now (the old process, the runner or the accounts): an empty session would lose the conversation for good, so the
     * caller tries again instead.
     */
    async resumePooledSession(
        from: string[],
        machineId: string,
        directory: string,
        model?: string,
        thinkEffort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max',
        /** The account picked for this work goes first, else the one it ran on. */
        preferred: string | null = null
    ): Promise<{ type: 'success'; sessionId: string } | { type: 'error'; message: string; later?: true }> {
        const no = (message: string) => ({ type: 'error' as const, message })
        const later = (message: string) => ({ type: 'error' as const, message, later: true as const })
        // One that ended before Claude started has the id from the hub, but no account yet: the transcript is still where the
        // session before it left it.
        const known = from.flatMap((id) => { const session = this.getSession(id); return session?.metadata?.claudeSessionId ? [session] : [] })
        const prev = known.find((session) => session.metadata?.claudeAccount) ?? known[0]
        const meta = prev?.metadata
        if (!prev || !meta?.claudeSessionId) return no('原会话没有可以接上的对话')
        const why = this.cannotResume(prev.id, machineId, directory)
        if (why) return no(why)
        // Two processes on one transcript would mix two conversations: the old one has to be gone first.
        for (const session of known) {
            if (session.metadata?.claudeSessionId === meta.claudeSessionId && !await this.endOldProcess(session.id, machineId)) return later('原会话的进程还没退出')
        }
        const own = meta.claudeAccount!.id
        const pool = await this.accountPoolOrder(machineId, preferred ?? own)
        if (!pool || pool.ids.length === 0) return later('读不到账号池，或里面没有可用的账号')
        const notes: string[] = []
        for (const id of pool.ids) {
            const check = await this.claudeAccounts(machineId, 'check', { id }).catch((error: unknown) => ({ error: String(error) }))
            const checkError = (check as { error?: unknown } | null)?.error
            if (typeof checkError === 'string') {
                notes.push(`${id}: ${checkError}`)
                continue
            }
            const result = await this.spawnSessionInner(machineId, directory, 'claude', model, thinkEffort, undefined, undefined, undefined, undefined, meta.claudeSessionId, undefined, { accountId: id, automatic: pool.autoSwitch }, own, undefined, 'message')
            if (result.type === 'success') {
                // Claude names its conversation with its first message. A session that ends before that would have none, and
                // nobody could take it up again (old version, 12-25, ac847d9e). So it stands there from the start.
                await this.writeSessionMetadata(result.sessionId, { claudeSessionId: meta.claudeSessionId }).catch((error) => console.warn(`[SyncEngine] session ${result.sessionId} took up a conversation, but its id was not written`, error))
                return result
            }
            // Gone for good, or perhaps started all the same (the caller must not start another): no second try here.
            if (result.message.includes('原对话的记录不在')) return no('原对话的记录不在这台机器上')
            if (result.message.includes('原账号不存在') || spawnOutcomeUnknown(result.message)) return no(result.message)
            notes.push(`${id}: ${result.message}`)
            // Such as a process that ended while it started (crash, out of memory): the conversation is still there.
            if (!isAccountStartFailure(result.message)) break
        }
        return later(notes.join('; ') || 'no usable account')
    }

    /** The line let this session go. One that does not end by itself is ended by its runner. */
    private async endOldProcess(sessionId: string, machineId: string): Promise<boolean> {
        if (await this.sessionIsGone(sessionId, machineId)) return true
        console.warn(`[SyncEngine] session ${sessionId} does not end; its runner ends it`)
        try { await this.rpcGateway.stopRunnerSession(machineId, sessionId) } catch { return false }
        return await this.sessionIsGone(sessionId, machineId)
    }

    /** v2 休眠 (v2/lines/sleep.ts). An older CLI knows no 'sleep-check': the call fails, and its session stays awake. */
    v2Sleep(): V2SleepLayer {
        const meta = (id: string) => this.getSession(id)?.metadata
        return {
            cannotResume: (id, machineId, directory) => this.cannotResume(id, machineId, directory),
            machineOf: (id) => meta(id)?.machineId ?? null,
            lastWordsAt: (id) => this.store.messages.getMessages(id, 1).at(-1)?.createdAt ?? null,
            check: async (id) => await this.rpcGateway.sleepRpc(id, 'sleep-check') as never,
            settle: async (id) => await this.rpcGateway.sleepRpc(id, 'sleep-now') as never,
            machines: () => this.machineCache.getMachinesByNamespace('default').filter((m) => m.active).map((m) => m.id),
            memory: (id) => {
                const machine = this.machineCache.getMachine(id), load = machine?.active ? machine.load : null
                if (!machine || !load) return null
                const whole = load.memFreePct === undefined ? null : 100 - load.memFreePct
                // The room of the runner fills up long before the machine does (12-25: 7.5 of 8 GB, with 27 GB free outside).
                if (load.room) return { usedPct: Math.max((load.room.usedMb / load.room.limitMb) * 100, whole ?? 0), limitMb: load.room.limitMb, stallPct: load.room.stallPct ?? null, name: machineTitle(machine) }
                return whole === null ? null : { usedPct: whole, limitMb: load.memGb * 1024, stallPct: null, name: machineTitle(machine) }
            }
        }
    }

    /** Words for a session that has ended and belongs to a line. False: it belongs to none. */
    async tellLine(sessionId: string, text: string): Promise<boolean> {
        return await this.roundSink?.tellLine?.(sessionId, text) ?? false
    }

    /** Why this conversation cannot be taken up again there; null = it can. */
    private cannotResume(sessionId: string, machineId: string | null, directory: string | null): string | null {
        const meta = this.getSession(sessionId)?.metadata
        if (!meta?.claudeSessionId) return '原会话没有可以接上的对话'
        if ((meta.flavor ?? 'claude') !== 'claude') return '原会话不是 Claude'
        if (!meta.claudeAccount) return '原账号不在账号池里'
        if (machineId !== null && meta.machineId !== machineId) return '换了机器'
        if (directory !== null && meta.path !== directory) return '换了目录'
        return null
    }

    /** True once the runner no longer lists the session. A runner that cannot say counts as "still there". */
    private async sessionIsGone(sessionId: string, machineId: string, waitMs = 10_000): Promise<boolean> {
        for (const until = Date.now() + waitMs; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
            const listed = this.getSession(sessionId)?.active ? null : await this.v2RunnerSessions(machineId)
            if (listed && !listed.includes(sessionId)) return true
            if (Date.now() >= until) return false
        }
    }

    /**
     * The account pool's start order: the task's own account (or the pool's default), then the other enabled accounts
     * of its trust group. Null without a pool.
     */
    private async accountPoolOrder(machineId: string, preferred: string | null): Promise<{ ids: string[]; autoSwitch: boolean } | null> {
        const reply = await this.claudeAccounts(machineId, 'get').catch(() => null) as { pool?: unknown } | null
        const parsed = ClaudeAccountPoolSchema.safeParse(reply?.pool)
        if (!parsed.success || parsed.data.profiles.length === 0) return null
        const pool = parsed.data
        // By its id on this machine, or by its mail address: that one is the same on every machine.
        const wanted = preferred?.toLowerCase()
        const first = pool.profiles.find((profile) => !!wanted && (profile.id === preferred || profile.email.toLowerCase() === wanted) && profile.enabled)
            ?? pool.profiles.find((profile) => profile.id === pool.initialAccount && profile.enabled)
        if (!first) return null
        const rest = pool.profiles.filter((profile) => profile.enabled && profile.id !== first.id && profile.trustGroup === first.trustGroup)
        return { ids: [first.id, ...rest.map((profile) => profile.id)], autoSwitch: pool.autoSwitch }
    }

    async waitForSessionActive(sessionId: string, timeoutMs: number = 15_000): Promise<boolean> {
        const start = Date.now()
        while (Date.now() - start < timeoutMs) {
            const session = this.getSession(sessionId)
            if (session?.active) {
                return true
            }
            await new Promise((resolve) => setTimeout(resolve, 250))
        }
        return false
    }

    async checkPathsExist(machineId: string, paths: string[]): Promise<Record<string, boolean>> {
        return await this.rpcGateway.checkPathsExist(machineId, paths)
    }

    async getMachineCodexCredentials(machineId: string): Promise<RpcCodexCredentialStateResponse> {
        return await this.rpcGateway.getMachineCodexCredentials(machineId)
    }

    async exportMachineCodexCredentials(machineId: string): Promise<RpcCodexCredentialExportRpcResponse> {
        return await this.rpcGateway.exportMachineCodexCredentials(machineId)
    }

    async importMachineCodexCredentials(
        machineId: string,
        payload: { content: string; name?: string }
    ): Promise<RpcCodexCredentialStateResponse> {
        return await this.rpcGateway.importMachineCodexCredentials(machineId, payload)
    }

    async saveCurrentMachineCodexCredentials(
        machineId: string,
        payload: { name?: string }
    ): Promise<RpcCodexCredentialStateResponse> {
        return await this.rpcGateway.saveCurrentMachineCodexCredentials(machineId, payload)
    }

    async activateMachineCodexCredential(
        machineId: string,
        profileId: string
    ): Promise<RpcCodexCredentialStateResponse> {
        return await this.rpcGateway.activateMachineCodexCredential(machineId, profileId)
    }

    async deleteMachineCodexCredential(
        machineId: string,
        profileId: string
    ): Promise<RpcCodexCredentialStateResponse> {
        return await this.rpcGateway.deleteMachineCodexCredential(machineId, profileId)
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        return await this.rpcGateway.getGitStatus(sessionId, cwd)
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.rpcGateway.getGitDiffNumstat(sessionId, options)
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.rpcGateway.getGitDiffFile(sessionId, options)
    }

    async readGitSnapshot(
        sessionId: string,
        options: { cwd?: string; filePath: string; source: 'head' | 'index' }
    ): Promise<RpcReadFileResponse> {
        return await this.rpcGateway.readGitSnapshot(sessionId, options)
    }

    async getCodexStatus(sessionId: string): Promise<RpcCodexStatusResponse> {
        return await this.rpcGateway.getCodexStatus(sessionId)
    }

    private normalizeQueueText(value: string | undefined): string | undefined {
        if (typeof value !== 'string') {
            return undefined
        }
        const normalized = value.trim()
        return normalized.length > 0 ? normalized : undefined
    }

    private normalizeQueuePreview(value: string | undefined): string | undefined {
        if (typeof value !== 'string') {
            return undefined
        }
        const normalized = value.trim()
        return normalized.length > 0 ? normalized : undefined
    }

    private buildQueuePreviewFromText(text: string | undefined): string | undefined {
        const normalized = this.normalizeQueueText(text)
        if (!normalized) {
            return undefined
        }
        const compact = normalized.replace(/\s+/g, ' ')
        return compact.length <= 180 ? compact : `${compact.slice(0, 180)}...`
    }

    private attachLocalQueueText(
        sessionId: string,
        queue: RpcCodexQueueState | undefined,
        enqueuedText?: string
    ): RpcCodexQueueState | undefined {
        if (!queue) {
            this.localQueueTextBySession.delete(sessionId)
            this.localQueueTextBySessionPreview.delete(sessionId)
            return queue
        }

        const previousMap = this.localQueueTextBySession.get(sessionId) ?? new Map<string, string>()
        const previousPreviewMap = this.localQueueTextBySessionPreview.get(sessionId) ?? new Map<string, string>()
        const nextMap = new Map<string, string>()
        const nextPreviewMap = new Map<string, string>()
        const nextEntries = queue.entries.map((entry) => {
            const normalizedFromEntry = this.normalizeQueueText(entry.fullText)
            const normalizedFromLocal = previousMap.get(entry.id)
            const previewKey = this.normalizeQueuePreview(entry.preview)
            const normalizedFromPreview = previewKey ? previousPreviewMap.get(previewKey) : undefined
            const resolvedFullText = normalizedFromEntry ?? normalizedFromLocal ?? normalizedFromPreview
            if (resolvedFullText) {
                nextMap.set(entry.id, resolvedFullText)
                if (previewKey) {
                    nextPreviewMap.set(previewKey, resolvedFullText)
                }
            }
            return resolvedFullText
                ? { ...entry, fullText: resolvedFullText }
                : entry
        })

        const normalizedEnqueuedText = this.normalizeQueueText(enqueuedText)
        if (normalizedEnqueuedText) {
            const previewKeyFromEnqueue = this.buildQueuePreviewFromText(normalizedEnqueuedText)
            if (previewKeyFromEnqueue) {
                nextPreviewMap.set(previewKeyFromEnqueue, normalizedEnqueuedText)
            }
            const unseenCandidates = nextEntries
                .map((entry, index) => ({ entry, index }))
                .filter(({ entry }) => !previousMap.has(entry.id))
            const missingFullTextCandidates = nextEntries
                .map((entry, index) => ({ entry, index }))
                .filter(({ entry }) => !this.normalizeQueueText(entry.fullText))
            const candidates = unseenCandidates.length > 0 ? unseenCandidates : missingFullTextCandidates

            let candidate: { entry: RpcCodexQueueState['entries'][number]; index: number } | null = null
            for (const current of candidates) {
                if (!candidate) {
                    candidate = current
                    continue
                }
                if (current.entry.enqueuedAt > candidate.entry.enqueuedAt) {
                    candidate = current
                    continue
                }
                if (current.entry.enqueuedAt === candidate.entry.enqueuedAt && current.index > candidate.index) {
                    candidate = current
                }
            }

            if (candidate) {
                const target = nextEntries[candidate.index]
                if (target) {
                    nextEntries[candidate.index] = {
                        ...target,
                        fullText: normalizedEnqueuedText
                    }
                    nextMap.set(target.id, normalizedEnqueuedText)
                    const previewKey = this.normalizeQueuePreview(target.preview)
                    if (previewKey) {
                        nextPreviewMap.set(previewKey, normalizedEnqueuedText)
                    }
                }
            }
        }

        if (nextMap.size > 0) {
            this.localQueueTextBySession.set(sessionId, nextMap)
        } else {
            this.localQueueTextBySession.delete(sessionId)
        }
        if (nextPreviewMap.size > 0) {
            this.localQueueTextBySessionPreview.set(sessionId, nextPreviewMap)
        } else {
            this.localQueueTextBySessionPreview.delete(sessionId)
        }

        return {
            ...queue,
            entries: nextEntries
        }
    }

    private attachLocalQueueTextToResponse(
        sessionId: string,
        response: RpcCodexQueueResponse,
        enqueuedText?: string
    ): RpcCodexQueueResponse {
        return {
            ...response,
            queue: this.attachLocalQueueText(sessionId, response.queue, enqueuedText)
        }
    }

    async getCodexQueue(sessionId: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.getCodexQueue(sessionId)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async enqueueCodexMessage(
        sessionId: string,
        payload: {
            text: string
            meta?: {
                routeContext?: {
                    groupId: string
                    taskId?: string
                    traceId?: string
                    source: string
                    targetSessionIds?: string[]
                }
            }
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
        }
    ): Promise<RpcCodexQueueResponse> {
        // Only routeContext goes on: whatever else a caller put in meta (appendSystemPrompt above all) is dropped.
        const response = await this.rpcGateway.enqueueCodexMessage(sessionId, { ...payload, meta: payload.meta?.routeContext ? { routeContext: payload.meta.routeContext } : undefined })
        return this.attachLocalQueueTextToResponse(sessionId, response, payload.text)
    }

    async removeCodexQueueItem(sessionId: string, id: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.removeCodexQueueItem(sessionId, id)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async moveCodexQueueItem(sessionId: string, id: string, toIndex: number): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.moveCodexQueueItem(sessionId, id, toIndex)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async updateCodexQueueItem(sessionId: string, id: string, text: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.updateCodexQueueItem(sessionId, id, text)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async clearCodexQueue(sessionId: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.clearCodexQueue(sessionId)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async getClaudeQueue(sessionId: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.getClaudeQueue(sessionId)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async enqueueClaudeMessage(
        sessionId: string,
        payload: {
            text: string
            meta?: {
                routeContext?: {
                    groupId: string
                    taskId?: string
                    traceId?: string
                    source: string
                    targetSessionIds?: string[]
                }
            }
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
        }
    ): Promise<RpcCodexQueueResponse> {
        // Only routeContext goes on: whatever else a caller put in meta (appendSystemPrompt above all) is dropped.
        const response = await this.rpcGateway.enqueueClaudeMessage(sessionId, { ...payload, meta: payload.meta?.routeContext ? { routeContext: payload.meta.routeContext } : undefined })
        return this.attachLocalQueueTextToResponse(sessionId, response, payload.text)
    }

    async removeClaudeQueueItem(sessionId: string, id: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.removeClaudeQueueItem(sessionId, id)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async moveClaudeQueueItem(sessionId: string, id: string, toIndex: number): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.moveClaudeQueueItem(sessionId, id, toIndex)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async updateClaudeQueueItem(sessionId: string, id: string, text: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.updateClaudeQueueItem(sessionId, id, text)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async clearClaudeQueue(sessionId: string): Promise<RpcCodexQueueResponse> {
        const response = await this.rpcGateway.clearClaudeQueue(sessionId)
        return this.attachLocalQueueTextToResponse(sessionId, response)
    }

    async readSessionFile(
        sessionId: string,
        path: string,
        options?: { maxBytes?: number; allowOutsideWorkingDirectory?: boolean; timeoutMs?: number }
    ): Promise<RpcReadFileResponse> {
        return await this.rpcGateway.readSessionFile(sessionId, path, options)
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        return await this.rpcGateway.listDirectory(sessionId, path)
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.rpcGateway.uploadFile(sessionId, filename, content, mimeType)
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.rpcGateway.deleteUploadFile(sessionId, path)
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string): Promise<RpcCommandResponse> {
        return await this.rpcGateway.runRipgrep(sessionId, args, cwd)
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<{
        success: boolean
        commands?: Array<{ name: string; description?: string; source: 'builtin' | 'user' | 'plugin' | 'project' }>
        error?: string
    }> {
        return await this.rpcGateway.listSlashCommands(sessionId, agent)
    }

    async listSkills(sessionId: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.rpcGateway.listSkills(sessionId)
    }

    async listMcpServers(sessionId: string): Promise<RpcMcpServersResponse> {
        return await this.rpcGateway.listMcpServers(sessionId)
    }

    private async persistSessionPreviewUrlWithRetry(sessionId: string, previewUrl: string): Promise<void> {
        for (let attempt = 0; attempt < 10; attempt += 1) {
            try {
                await this.sessionCache.setPreviewUrl(sessionId, previewUrl)
                return
            } catch (error) {
                if (attempt >= 9) {
                    throw error
                }
                await new Promise((resolve) => setTimeout(resolve, 100))
            }
        }
    }

}

/** Repositories listed per machine for a task's planner, newest first. */
const TASK_MACHINE_REPOS = 15

/** A file handed to a new session with its first message (base64 content). */
type SpawnFileContent = { filename: string; mimeType: string; content: string }

function machineTitle(machine: Machine): string {
    return machine.metadata?.displayName || machine.metadata?.host || machine.id.slice(0, 8)
}

/** A start failure that another account may not have: a logged-out account, or a session that never came up. */
function isAccountStartFailure(message: string): boolean {
    return /尚未在隔离目录登录|claude auth login|账号身份检查失败|账号检查没跑完|会话没能在 15 秒内启动|所选账号不存在或已停用|session_stale_relogin|invalid_grant|OAuth/i.test(message)
}
