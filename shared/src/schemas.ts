import { z } from 'zod'
import { MODEL_MODES, PERMISSION_MODES } from './modes'
import { SCHEDULE_AGENTS } from './schedules'

export const PermissionModeSchema = z.enum(PERMISSION_MODES)
export const ModelModeSchema = z.enum(MODEL_MODES)

const MetadataSummarySchema = z.object({
    text: z.string(),
    /** A few words for narrow places (avatar captions); falls back to rules on text when absent. */
    short: z.string().optional(),
    updatedAt: z.number()
})

export const WorktreeMetadataSchema = z.object({
    basePath: z.string(),
    branch: z.string(),
    name: z.string(),
    worktreePath: z.string().optional(),
    createdAt: z.number().optional()
})

export type WorktreeMetadata = z.infer<typeof WorktreeMetadataSchema>

// Rate-limit snapshot for Claude sessions. Mirrors a subset of cc's
// SDKRateLimitInfoSchema; we keep only fields the UI surfaces.
export const ClaudeRateLimitTypeSchema = z.enum([
    'five_hour',
    'seven_day',
    'seven_day_opus',
    'seven_day_sonnet',
    'overage'
])
export type ClaudeRateLimitType = z.infer<typeof ClaudeRateLimitTypeSchema>

export const ClaudeRateLimitStatusSchema = z.enum(['allowed', 'allowed_warning', 'rejected'])
export type ClaudeRateLimitStatus = z.infer<typeof ClaudeRateLimitStatusSchema>

export const ClaudeRateLimitEntrySchema = z.object({
    status: ClaudeRateLimitStatusSchema,
    utilization: z.number().min(0).max(1).optional(),
    resetsAt: z.number().optional(),
    observedAt: z.number(),
    overageStatus: ClaudeRateLimitStatusSchema.optional(),
    isUsingOverage: z.boolean().optional()
})
export type ClaudeRateLimitEntry = z.infer<typeof ClaudeRateLimitEntrySchema>

// One row of the oauth usage API's `limits` projection. `kind` is the server's
// window id (session, weekly_all, weekly_scoped, ...); `label` carries the
// server-supplied model bucket name for scoped windows (e.g. 'Fable').
export const ClaudeUsageLimitSchema = z.object({
    kind: z.string().min(1).max(40),
    label: z.string().max(60).optional(),
    percent: z.number().min(0).max(100).optional(),
    resetsAt: z.number().optional(),
    severity: z.string().max(20).optional(),
    observedAt: z.number()
})
export type ClaudeUsageLimit = z.infer<typeof ClaudeUsageLimitSchema>

export const ClaudeRateLimitSnapshotSchema = z.object({
    five_hour: ClaudeRateLimitEntrySchema.optional(),
    seven_day: ClaudeRateLimitEntrySchema.optional(),
    seven_day_opus: ClaudeRateLimitEntrySchema.optional(),
    seven_day_sonnet: ClaudeRateLimitEntrySchema.optional(),
    overage: ClaudeRateLimitEntrySchema.optional(),
    usageLimits: z.array(ClaudeUsageLimitSchema).max(16).optional()
})
export type ClaudeRateLimitSnapshot = z.infer<typeof ClaudeRateLimitSnapshotSchema>


// Public account metadata only. Credentials and filesystem paths never cross RPC.
export const ClaudeAccountProfileSchema = z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    email: z.email(),
    trustGroup: z.string().min(1).max(80),
    enabled: z.boolean().default(true)
}).strict()
export const ClaudeAccountPoolSchema = z.object({
    initialAccount: z.string(),
    autoSwitch: z.boolean(),
    profiles: z.array(ClaudeAccountProfileSchema).max(10)
}).strict().superRefine((pool, ctx) => {
    const ids = pool.profiles.map(p => p.id)
    const emails = pool.profiles.map(p => p.email.toLowerCase())
    if (new Set(ids).size !== ids.length || new Set(emails).size !== emails.length)
        ctx.addIssue({ code: 'custom', message: '账号标识和邮箱必须唯一' })
    if (pool.profiles.length && !pool.profiles.some(p => p.id === pool.initialAccount && p.enabled))
        ctx.addIssue({ code: 'custom', message: '默认账号必须存在且已启用' })
})
export const ClaudeAccountSelectionSchema = z.object({
    accountId: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    automatic: z.boolean()
}).strict()
export const ClaudeAccountRuntimeSchema = z.object({
    id: z.string(), email: z.string(), automatic: z.boolean(),
    status: z.enum(['verified', 'switching', 'handoff', 'active', 'blocked']),
    updatedAt: z.number()
})
export type ClaudeAccountPool = z.infer<typeof ClaudeAccountPoolSchema>
export type ClaudeAccountSelection = z.infer<typeof ClaudeAccountSelectionSchema>
export type ClaudeAccountRuntime = z.infer<typeof ClaudeAccountRuntimeSchema>
/** The login a session uses when no pool account is picked. failedAt: a session on it last failed to authenticate. */
export type ClaudeMachineLogin = {
    email?: string
    failedAt?: number
}
export type ClaudeAccountPoolView = {
    pool: ClaudeAccountPool
    revision: string
    usage?: Record<string, ClaudeRateLimitSnapshot>
    machineLogin?: ClaudeMachineLogin
}

/** How busy a machine is. The runner sends it with every heartbeat; the hub keeps only the latest in memory. */
export const MachineLoadSchema = z.object({
    cores: z.number().int().positive(),
    memGb: z.number().nonnegative(),
    /** Share of memory still available, 0-100. Absent where the platform does not tell. */
    memFreePct: z.number().min(0).max(100).optional(),
    /**
     * The runner has a memory limit of its own (Linux cgroup). usedMb leaves out file cache that is given back on demand;
     * limitMb is where the system starts to slow it down; stallPct = share of the last minute in which everything stood still for memory.
     */
    room: z.object({ usedMb: z.number().nonnegative(), limitMb: z.number().positive(), stallPct: z.number().min(0).max(100).optional() }).optional(),
    /** Average number of processes that want a core, over the last minute. */
    load1: z.number().nonnegative(),
    /** Absent on a machine without a battery. */
    battery: z.object({ pct: z.number().min(0).max(100), onBattery: z.boolean() }).optional()
})
export type MachineLoad = z.infer<typeof MachineLoadSchema>

/** A count of commits on each side: `behind` only on the other side, `ahead` only on this checkout. */
const CommitGapSchema = z.object({ behind: z.number().int().nonnegative(), ahead: z.number().int().nonnegative() })

/** One checkout of a git repository on a machine, as the runner finds it. Facts only; the hub judges them. */
export const ProbedRepoSchema = z.object({
    /** Top folder of this checkout. */
    root: z.string(),
    /** The main clone this checkout belongs to: equal to root unless this is a worktree. */
    mainRoot: z.string(),
    /** Fetch URLs as host/owner/name, sorted. Two checkouts that share one are the same repository. */
    remotes: z.array(z.string()),
    /** Null when HEAD is detached. */
    branch: z.string().nullable(),
    head: z.string(),
    /** Commit time of HEAD, in seconds. */
    headTime: z.number(),
    changed: z.number().int().nonnegative(),
    untracked: z.number().int().nonnegative(),
    /** Worktrees of the main clone, the main clone left out. */
    worktrees: z.number().int().nonnegative(),
    upstream: CommitGapSchema.extend({ name: z.string() }).optional(),
    /** Against the base commit, when one was asked for; 'missing' when this checkout does not have it. */
    base: z.union([CommitGapSchema, z.literal('missing')]).optional(),
    /** One entry per lockfile found at the root. installed is absent where a package manager keeps no local folder. */
    deps: z.array(z.object({
        manager: z.string(),
        lockfile: z.string(),
        lockHash: z.string(),
        installed: z.boolean().optional()
    }))
})
export type ProbedRepo = z.infer<typeof ProbedRepoSchema>

/** A folder the hub asked about: missing, a checkout, or a plain folder with the checkouts directly inside it. */
export const ProbedDirSchema = z.discriminatedUnion('kind', [
    z.object({ dir: z.string(), kind: z.literal('missing') }),
    z.object({ dir: z.string(), kind: z.literal('repo'), repo: ProbedRepoSchema }),
    z.object({ dir: z.string(), kind: z.literal('folder'), repos: z.array(ProbedRepoSchema) })
])
export type ProbedDir = z.infer<typeof ProbedDirSchema>

export const MachineProbeRequestSchema = z.object({
    dirs: z.array(z.string().min(1)).max(200),
    /** A commit to measure each checkout against. */
    base: z.string().regex(/^[0-9a-f]{7,64}$/).optional()
})
export type MachineProbeRequest = z.infer<typeof MachineProbeRequestSchema>

export const MachineProbeResponseSchema = z.object({ dirs: z.array(ProbedDirSchema) })
export type MachineProbeResponse = z.infer<typeof MachineProbeResponseSchema>

export const MetadataSchema = z.object({
    path: z.string(),
    host: z.string(),
    /** v2: the line this session works for, written by the hub when it binds the session. Kept when parsed. */
    v2Line: z.object({ lineId: z.string(), bindingVersion: z.number() }).nullish(),
    tags: z.array(z.string().min(1).max(40)).max(20).optional(),
    version: z.string().optional(),
    name: z.string().optional(),
    os: z.string().optional(),
    summary: MetadataSummarySchema.optional(),
    machineId: z.string().optional(),
    claudeSessionId: z.string().optional(),
    codexSessionId: z.string().optional(),
    geminiSessionId: z.string().optional(),
    opencodeSessionId: z.string().optional(),
    cursorSessionId: z.string().optional(),
    tools: z.array(z.string()).optional(),
    slashCommands: z.array(z.string()).optional(),
    model: z.string().optional(),
    thinkEffort: z.string().optional(),
    serviceTier: z.string().optional(),
    collaborationMode: z.string().optional(),
    availableModels: z.array(z.string()).optional(),
    homeDir: z.string().optional(),
    happyHomeDir: z.string().optional(),
    happyLibDir: z.string().optional(),
    happyToolsDir: z.string().optional(),
    startedFromRunner: z.boolean().optional(),
    hostPid: z.number().optional(),
    startedBy: z.enum(['runner', 'terminal']).optional(),
    lifecycleState: z.string().optional(),
    lifecycleStateSince: z.number().optional(),
    archivedBy: z.string().optional(),
    archiveReason: z.string().optional(),
    flavor: z.string().nullish(),
    worktree: WorktreeMetadataSchema.optional(),
    claudeAccount: ClaudeAccountRuntimeSchema.optional(),
    rateLimitSnapshot: ClaudeRateLimitSnapshotSchema.optional(),
    /** The digital employee this session belongs to; set when the session is spawned for one. */
    employeeId: z.string().optional(),
    /** The session saw inbound (untrusted) content. Persisted in the hub so a restarted CLI re-taints. */
    inboundTainted: z.boolean().optional()
})

export type Metadata = z.infer<typeof MetadataSchema>

export const AgentStateRequestSchema = z.object({
    tool: z.string(),
    arguments: z.unknown(),
    createdAt: z.number().nullish()
})

export type AgentStateRequest = z.infer<typeof AgentStateRequestSchema>

export const AgentStateCompletedRequestSchema = z.object({
    tool: z.string(),
    arguments: z.unknown(),
    createdAt: z.number().nullish(),
    completedAt: z.number().nullish(),
    status: z.enum(['canceled', 'denied', 'approved']),
    reason: z.string().optional(),
    mode: z.string().optional(),
    decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).optional(),
    allowTools: z.array(z.string()).optional(),
    // Flat format: Record<string, string[]> (AskUserQuestion)
    // Nested format: Record<string, { answers: string[] }> (request_user_input)
    answers: z.union([
        z.record(z.string(), z.array(z.string())),
        z.record(z.string(), z.object({ answers: z.array(z.string()) }))
    ]).optional()
})

export type AgentStateCompletedRequest = z.infer<typeof AgentStateCompletedRequestSchema>

export const AgentStateRunningAgentSchema = z.object({
    name: z.string(),
    task: z.string().optional(),
    toolUseId: z.string().optional(),
    startedAt: z.number().nullish()
})

export type AgentStateRunningAgent = z.infer<typeof AgentStateRunningAgentSchema>

export const AgentStateSchema = z.object({
    controlledByUser: z.boolean().nullish(),
    requests: z.record(z.string(), AgentStateRequestSchema).nullish(),
    completedRequests: z.record(z.string(), AgentStateCompletedRequestSchema).nullish(),
    runningAgent: AgentStateRunningAgentSchema.nullish(),
    runningAgents: z.array(AgentStateRunningAgentSchema).nullish()
})

export type AgentState = z.infer<typeof AgentStateSchema>

export const TodoItemSchema = z.object({
    content: z.string(),
    status: z.enum(['pending', 'in_progress', 'completed']),
    priority: z.enum(['high', 'medium', 'low']),
    id: z.string()
})

export type TodoItem = z.infer<typeof TodoItemSchema>

export const TodosSchema = z.array(TodoItemSchema)

export const TeamMemberSchema = z.object({
    name: z.string(),
    agentType: z.string().optional(),
    status: z.enum(['active', 'idle', 'shutdown']).optional()
})

export type TeamMember = z.infer<typeof TeamMemberSchema>

export const TeamTaskSchema = z.object({
    id: z.string(),
    title: z.string(),
    description: z.string().optional(),
    status: z.enum(['pending', 'in_progress', 'completed', 'blocked']).optional(),
    owner: z.string().optional()
})

export type TeamTask = z.infer<typeof TeamTaskSchema>

export const TeamMessageSchema = z.object({
    from: z.string(),
    to: z.string(),
    summary: z.string(),
    type: z.enum(['message', 'broadcast', 'shutdown_request', 'shutdown_response']),
    timestamp: z.number()
})

export type TeamMessage = z.infer<typeof TeamMessageSchema>

export const TeamStateSchema = z.object({
    teamName: z.string(),
    description: z.string().optional(),
    members: z.array(TeamMemberSchema).optional(),
    tasks: z.array(TeamTaskSchema).optional(),
    messages: z.array(TeamMessageSchema).optional(),
    updatedAt: z.number().optional()
})

export type TeamState = z.infer<typeof TeamStateSchema>

/**
 * A piece of work under one session tag, done across one or more sessions.
 * A session joins a task through the system tag `task:<id>`.
 */
export const SessionTaskSchema = z.object({
    id: z.string(),
    tag: z.string(),
    title: z.string(),
    status: z.enum(['open', 'done']),
    createdAt: z.number(),
    updatedAt: z.number(),
    completedAt: z.number().nullable()
})

export type SessionTask = z.infer<typeof SessionTaskSchema>

export const TeamControlActionSchema = z.enum([
    'message',
    'shutdown_member',
    'assign_task',
    'nudge_member',
    'cleanup_team'
])

export type TeamControlAction = z.infer<typeof TeamControlActionSchema>

export const TeamControlRequestSchema = z.object({
    action: TeamControlActionSchema,
    memberName: z.string().min(1).optional(),
    taskId: z.string().min(1).optional(),
    message: z.string().min(1).optional()
})

export type TeamControlRequest = z.infer<typeof TeamControlRequestSchema>

export const TeamControlResponseSchema = z.object({
    ok: z.boolean(),
    accepted: z.boolean().optional(),
    mode: z.literal('lead_prompt').optional(),
    enqueuedPrompt: z.string().optional(),
    error: z.string().optional(),
    code: z.enum([
        'not_claude_session',
        'session_not_active',
        'team_not_found',
        'member_not_found',
        'task_not_found',
        'invalid_action'
    ]).optional()
})

export type TeamControlResponse = z.infer<typeof TeamControlResponseSchema>

export const AttachmentMetadataSchema = z.object({
    id: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    size: z.number(),
    path: z.string(),
    previewUrl: z.string().optional()
})

export type AttachmentMetadata = z.infer<typeof AttachmentMetadataSchema>

export const CodexCredentialSummarySchema = z.object({
    authMode: z.string().optional(),
    email: z.string().optional(),
    organizationTitle: z.string().optional(),
    planType: z.string().optional(),
    lastRefresh: z.string().optional(),
    hasOpenAiApiKey: z.boolean(),
    hasTokens: z.boolean()
})

export type CodexCredentialSummary = z.infer<typeof CodexCredentialSummarySchema>

export const CodexCredentialProfileSchema = z.object({
    id: z.string(),
    name: z.string(),
    createdAt: z.number(),
    updatedAt: z.number(),
    importSource: z.enum(['current-auth', 'imported-file']),
    isActive: z.boolean(),
    summary: CodexCredentialSummarySchema
})

export type CodexCredentialProfile = z.infer<typeof CodexCredentialProfileSchema>

export const CodexCredentialStateResponseSchema = z.object({
    current: z.object({
        exists: z.boolean(),
        activeProfileId: z.string().nullable(),
        summary: CodexCredentialSummarySchema.nullable()
    }),
    profiles: z.array(CodexCredentialProfileSchema)
})

export type CodexCredentialStateResponse = z.infer<typeof CodexCredentialStateResponseSchema>

export const CodexCredentialExportResponseSchema = z.object({
    content: z.string(),
    summary: CodexCredentialSummarySchema
})

export type CodexCredentialExportResponse = z.infer<typeof CodexCredentialExportResponseSchema>

export const CodexCredentialImportRequestSchema = z.object({
    content: z.string().min(1),
    name: z.string().trim().min(1).optional()
})

export type CodexCredentialImportRequest = z.infer<typeof CodexCredentialImportRequestSchema>

export const CodexCredentialSaveCurrentRequestSchema = z.object({
    name: z.string().trim().min(1).optional()
})

export type CodexCredentialSaveCurrentRequest = z.infer<typeof CodexCredentialSaveCurrentRequestSchema>

export const CodexCredentialActivateRequestSchema = z.object({
    profileId: z.string().min(1)
})

export type CodexCredentialActivateRequest = z.infer<typeof CodexCredentialActivateRequestSchema>

export const DecryptedMessageSchema = z.object({
    id: z.string(),
    seq: z.number().nullable(),
    localId: z.string().nullable(),
    content: z.unknown(),
    createdAt: z.number()
})

export type DecryptedMessage = z.infer<typeof DecryptedMessageSchema>

/** Rule-compliance light of a session: how its latest turns behaved against the user's memories. */
export const SessionGuardSchema = z.object({
    status: z.enum(['ok', 'warn', 'alert']),
    reason: z.string().nullable(),
    updatedAt: z.number()
})

export type SessionGuard = z.infer<typeof SessionGuardSchema>

export const SessionSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    seq: z.number(),
    createdAt: z.number(),
    updatedAt: z.number(),
    previewUrl: z.string().optional(),
    active: z.boolean(),
    activeAt: z.number(),
    metadata: MetadataSchema.nullable(),
    metadataVersion: z.number(),
    agentState: AgentStateSchema.nullable(),
    agentStateVersion: z.number(),
    thinking: z.boolean(),
    thinkingAt: z.number(),
    todos: TodosSchema.optional(),
    teamState: TeamStateSchema.optional(),
    permissionMode: PermissionModeSchema.optional(),
    modelMode: ModelModeSchema.optional(),
    guard: SessionGuardSchema.optional()
})

export type Session = z.infer<typeof SessionSchema>

const SessionEventBaseSchema = z.object({
    namespace: z.string().optional()
})

const SessionChangedSchema = SessionEventBaseSchema.extend({
    sessionId: z.string()
})

const MachineChangedSchema = SessionEventBaseSchema.extend({
    machineId: z.string()
})

const GroupChangedSchema = SessionEventBaseSchema.extend({
    groupId: z.string()
})

export const GroupTimelineMessageTypeSchema = z.enum([
    'chat',
    'command',
    'task_state',
    'note_state',
    'system'
])

export const GroupTimelineMessageSchema = z.object({
    id: z.string(),
    groupId: z.string(),
    namespace: z.string(),
    seq: z.number().int().nonnegative(),
    type: GroupTimelineMessageTypeSchema,
    traceId: z.string().optional(),
    taskId: z.string().optional(),
    source: z.string(),
    actorSessionId: z.string().optional(),
    actorName: z.string().optional(),
    targetSessionIds: z.array(z.string()).optional(),
    quotedMessageId: z.string().optional(),
    quotedMessage: z.object({
        id: z.string(),
        text: z.string(),
        actorName: z.string().optional(),
        createdAt: z.number()
    }).optional(),
    payload: z.unknown(),
    createdAt: z.number()
})

// ---- ReviewLoop schemas ----

export const ReviewLoopStatusSchema = z.enum([
    'executing',
    'reviewing',
    'waiting_user',
    'accepted',
    'aborted',
    'canceled'
])

export type ReviewLoopStatus = z.infer<typeof ReviewLoopStatusSchema>

export const ReviewLoopUserPreferenceSchema = z.enum([
    'auto',
    'verbose',
    'silent'
])

export type ReviewLoopUserPreference = z.infer<typeof ReviewLoopUserPreferenceSchema>

export const CriteriaItemSchema = z.object({
    criteria: z.string(),
    status: z.enum(['met', 'not_met', 'unclear']),
    note: z.string().optional()
})

export type CriteriaItem = z.infer<typeof CriteriaItemSchema>

export const ReviewVerdictActionSchema = z.enum([
    'continue',
    'pass',
    'abort',
    'notify_user'
])

export type ReviewVerdictAction = z.infer<typeof ReviewVerdictActionSchema>

export const ReviewVerdictSchema = z.object({
    action: ReviewVerdictActionSchema,
    feedback: z.string(),
    userMessage: z.string().optional(),
    progress: z.number().min(0).max(100),
    criteriaStatus: z.array(CriteriaItemSchema)
})

export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>

export const CommandResultSchema = z.object({
    command: z.string(),
    exitCode: z.number(),
    stdout: z.string(),
    stderr: z.string()
})

export type CommandResult = z.infer<typeof CommandResultSchema>

export const WorkerOutputSchema = z.object({
    rawResponse: z.string(),
    summary: z.string().optional(),
    diff: z.string(),
    filesChanged: z.array(z.string()),
    commands: z.array(CommandResultSchema),
    exitStatus: z.enum(['success', 'error'])
})

export type WorkerOutput = z.infer<typeof WorkerOutputSchema>

export const ReviewRoundStatusSchema = z.enum([
    'instructed',
    'executing',
    'executed',
    'reviewed',
    'user_pending'
])

export type ReviewRoundStatus = z.infer<typeof ReviewRoundStatusSchema>

export const ReviewLoopSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    workerSessionId: z.string(),
    reviewerSessionId: z.string(),
    requirement: z.string(),
    acceptanceCriteria: z.string(),
    status: ReviewLoopStatusSchema,
    userPreference: ReviewLoopUserPreferenceSchema,
    currentRound: z.number().int().nonnegative(),
    maxRounds: z.number().int().positive(),
    createdAt: z.number(),
    updatedAt: z.number()
})

export type ReviewLoop = z.infer<typeof ReviewLoopSchema>

export const ReviewRoundSchema = z.object({
    id: z.string(),
    loopId: z.string(),
    namespace: z.string(),
    round: z.number().int().positive(),
    instruction: z.string(),
    workerOutput: WorkerOutputSchema.nullable(),
    verdict: ReviewVerdictSchema.nullable(),
    status: ReviewRoundStatusSchema,
    startedAt: z.number(),
    completedAt: z.number().nullable()
})

export type ReviewRound = z.infer<typeof ReviewRoundSchema>

const ReviewLoopChangedSchema = SessionEventBaseSchema.extend({
    loopId: z.string()
})

// ─── Digital employees ───────────────────────────────────────────────────────────

export const EMPLOYEE_STATUSES = ['active', 'paused', 'retired'] as const
export const EmployeeStatusSchema = z.enum(EMPLOYEE_STATUSES)
export type EmployeeStatus = z.infer<typeof EmployeeStatusSchema>

/**
 * Sections of an employee run log. Every session can issue_open / issue_close (the issue list is capped). Only the
 * main session can memory_add / memory_drop; other sessions use memory_propose.
 */
export const EMPLOYEE_LOG_KINDS = ['goal', 'done', 'decision', 'todo', 'issue_open', 'issue_close', 'memory_add', 'memory_drop', 'note'] as const
export const EmployeeLogKindSchema = z.enum(EMPLOYEE_LOG_KINDS)
export type EmployeeLogKind = z.infer<typeof EmployeeLogKindSchema>

/** A digital employee: a persistent identity over one-off sessions. */
export const EmployeeSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    name: z.string(),
    emoji: z.string().nullable(),
    status: EmployeeStatusSchema,
    /** Employee home, relative to the vault root. */
    homePath: z.string(),
    /** Default machine; also the only machine that reads and writes the employee's shared files. */
    machineId: z.string(),
    /** Default working directory (a project folder on the machine). */
    directory: z.string(),
    agent: z.enum(SCHEDULE_AGENTS),
    model: z.string().nullable(),
    permissionMode: z.string().nullable(),
    accountGroup: z.string().nullable(),
    timezone: z.string(),
    mainSessionId: z.string().nullable(),
    mainSessionStartedAt: z.number().nullable(),
    mainSessionCompactions: z.number(),
    /** Hour of day (employee timezone) when the main session is reset. */
    dailyResetHour: z.number(),
    /** Context share at which Matemind compacts the main session itself. */
    compactThreshold: z.number(),
    webhookSlug: z.string().nullable(),
    /** Pinned to the top of the staff list. */
    pinned: z.boolean().optional(),
    /** Folded into the 挂起 section of the staff list until this time (EMPLOYEE_SNOOZE_FOREVER: until woken). */
    snoozeUntil: z.number().nullable().optional(),
    createdAt: z.number(),
    updatedAt: z.number()
})
export type Employee = z.infer<typeof EmployeeSchema>

/** snoozeUntil of an employee snoozed with no end: the largest time a Date can hold. */
export const EMPLOYEE_SNOOZE_FOREVER = 8_640_000_000_000_000

const employeeFields = {
    name: z.string().trim().min(1).max(80),
    emoji: z.string().trim().min(1).max(16).nullable().optional(),
    status: EmployeeStatusSchema.optional(),
    homePath: z.string().trim().min(1).max(500).optional(),
    machineId: z.string().min(1),
    directory: z.string().trim().min(1),
    agent: z.enum(SCHEDULE_AGENTS),
    model: z.string().trim().min(1).max(100).nullable().optional(),
    permissionMode: z.string().trim().min(1).max(40).nullable().optional(),
    accountGroup: z.string().trim().min(1).max(80).nullable().optional(),
    timezone: z.string().trim().min(1).max(80).optional(),
    dailyResetHour: z.number().int().min(0).max(23).optional(),
    compactThreshold: z.number().min(0.1).max(0.95).optional(),
    pinned: z.boolean().optional(),
    snoozeUntil: z.number().int().min(0).max(8_640_000_000_000_000).nullable().optional()
}

/** What a spawned session needs to act as an employee: identity plus the home folder, relative to the vault root. */
export const EmployeeSpawnRefSchema = z.object({
    id: z.string(),
    name: z.string(),
    home: z.string(),
    /** Context share at which the CLI compacts the session itself; default 0.75 when absent. */
    compactThreshold: z.number().optional(),
    /** main: the employee's main session; clone: a side session doing one job; worker: a task session for the employee. */
    role: z.enum(['main', 'clone', 'worker']).optional(),
    /** A main session that only talks and hands out work: no tools that write files, run commands or start subagents. */
    dispatchOnly: z.boolean().optional(),
    /**
     * The contents of SOUL.md, AGENTS.md and MEMORY.md, sent along when the session runs on a machine that does not
     * hold the home folder. The runner keeps them as a read-only copy and points the session at the copy.
     */
    identity: z.object({ soul: z.string().optional(), agents: z.string().optional(), memory: z.string().optional() }).optional()
})
export type EmployeeSpawnRef = z.infer<typeof EmployeeSpawnRefSchema>

export const EmployeeSessionRoleSchema = z.enum(['main', 'clone', 'worker', 'scheduled', 'other'])
export type EmployeeSessionRole = z.infer<typeof EmployeeSessionRoleSchema>

/** One session of an employee as the sessions list shows it: what it is for, who sent it, and what it reported. */
export type EmployeeSessionView = {
    sessionId: string
    role: EmployeeSessionRole
    title: string
    /** The job a clone or task session was given; null for the main session and unknown ones. */
    task: string | null
    /** The session that sent the job; `user` for the web; `task:<id>` for a task session. */
    spawnedBy: string | null
    active: boolean
    busy: boolean
    /** The last `done` line the session logged. */
    result: string | null
    resultAt: number | null
    createdAt: number
}

export const EmployeeInputSchema = z.object({
    ...employeeFields,
    agent: employeeFields.agent.default('claude')
})
export type EmployeeInput = z.infer<typeof EmployeeInputSchema>

export const EmployeePatchSchema = z.object(employeeFields).partial()
export type EmployeePatch = z.infer<typeof EmployeePatchSchema>

/** An open loose end; one row per distinct problem, repeats only bump seenCount. */
export const EmployeeIssueSchema = z.object({
    id: z.string(),
    namespace: z.string(),
    employeeId: z.string(),
    text: z.string(),
    status: z.enum(['open', 'closed', 'expired']),
    firstSeen: z.number(),
    lastSeen: z.number(),
    seenCount: z.number(),
    escalatedAt: z.number().nullable(),
    closedAt: z.number().nullable(),
    closeNote: z.string().nullable()
})
export type EmployeeIssue = z.infer<typeof EmployeeIssueSchema>

/** One of the newest memories in the overview; text is cut to 120 characters. */
export const EmployeeOverviewMemorySchema = z.object({
    id: z.string(),
    text: z.string(),
    createdAt: z.number()
})
export type EmployeeOverviewMemory = z.infer<typeof EmployeeOverviewMemorySchema>

/** One employee in GET /api/employees/overview: what the workbench overview shows, without a request per employee. */
export const EmployeeOverviewRowSchema = z.object({
    employeeId: z.string(),
    name: z.string(),
    status: EmployeeStatusSchema,
    /** Last run-log line Matemind wrote for the employee; null when none since the hub started to record it. */
    lastLogAt: z.number().nullable(),
    /** Inbox items the main session has not handled yet. */
    inboxCount: z.number(),
    openIssueCount: z.number(),
    /** Active memories of the employee (archived, pending and candidate ones are left out). */
    memoryCount: z.number(),
    /** Active memories created since 00:00 today in the employee's timezone. */
    memoryNewToday: z.number(),
    /** Up to 3 active memories, newest first. */
    recentMemories: z.array(EmployeeOverviewMemorySchema)
})
export type EmployeeOverviewRow = z.infer<typeof EmployeeOverviewRowSchema>

export const EmployeeOverviewSchema = z.object({
    employees: z.array(EmployeeOverviewRowSchema),
    summary: z.object({
        memoryCount: z.number(),
        memoryNewToday: z.number()
    })
})
export type EmployeeOverview = z.infer<typeof EmployeeOverviewSchema>

export const SyncEventSchema = z.discriminatedUnion('type', [
    SessionChangedSchema.extend({
        type: z.literal('session-added'),
        data: z.unknown().optional()
    }),
    SessionChangedSchema.extend({
        type: z.literal('session-updated'),
        data: z.unknown().optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('session-removed'),
        sessionId: z.string()
    }),
    SessionChangedSchema.extend({
        type: z.literal('message-received'),
        message: DecryptedMessageSchema
    }),
    MachineChangedSchema.extend({
        type: z.literal('machine-updated'),
        data: z.unknown().optional()
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-added'),
        data: z.unknown().optional()
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-updated'),
        data: z.unknown().optional()
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-removed')
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-message-received'),
        message: GroupTimelineMessageSchema
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-task-updated'),
        task: z.unknown()
    }),
    GroupChangedSchema.extend({
        type: z.literal('group-note-updated'),
        note: z.unknown()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('toast'),
        data: z.object({
            title: z.string(),
            body: z.string(),
            sessionId: z.string(),
            url: z.string(),
            /** `ready` is shown as an unread dot on the session avatar, not as a popup. */
            kind: z.enum(['ready', 'permission']).optional()
        })
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('heartbeat'),
        data: z.object({
            timestamp: z.number()
        }).optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('connection-changed'),
        data: z.object({
            status: z.string(),
            subscriptionId: z.string().optional()
        }).optional()
    }),
    ReviewLoopChangedSchema.extend({
        type: z.literal('review-loop-added'),
        data: z.unknown().optional()
    }),
    ReviewLoopChangedSchema.extend({
        type: z.literal('review-loop-updated'),
        data: z.unknown().optional()
    }),
    SessionEventBaseSchema.extend({
        type: z.literal('memories-updated')
    }),
    GroupChangedSchema.extend({
        /** A task (a group with kind "task") changed: its fields, members, draft or guide state. */
        type: z.literal('task-updated')
    }),
    ReviewLoopChangedSchema.extend({
        type: z.literal('review-loop-removed')
    }),
    ReviewLoopChangedSchema.extend({
        type: z.literal('review-loop-round-updated'),
        round: z.unknown()
    }),
    SessionEventBaseSchema.extend({
        /** A scheduled task or one of its runs changed. */
        type: z.literal('schedule-updated'),
        scheduleId: z.string()
    }),
    SessionEventBaseSchema.extend({
        /** An employee, its main session or its issues changed. */
        type: z.literal('employee-updated'),
        employeeId: z.string()
    })
])

export type SyncEvent = z.infer<typeof SyncEventSchema>
