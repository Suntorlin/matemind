import { READ_MS, answered } from '@/lib/silence'
import type { CompanionContext, CompanionDecision, CompanionReply } from '@matemind/protocol'
import type { ClaudeAccountSelection, ClaudeAccountPoolView } from '@matemind/protocol/schemas'
import type {
    AttachmentMetadata,
    MemoriesResponse,
    MemoryCaptureSettings,
    MemoryHit,
    MemoryMergePreview,
    MemoryRelatedHit,
    MemoryItem,
    MemoryMaintainResult,
    MemoryLevel,
    AuthResponse,
    CodexCredentialExportResponse,
    CodexCredentialStateResponse,
    QueueResponse,
    SessionUsageResponse,
    QueueStatusResponse,
    DeleteUploadResponse,
    ListDirectoryResponse,
    FileReadResponse,
    FileSearchResponse,
    GitCommandResponse,
    MachinePathsExistsResponse,
    MachinesResponse,
    ConversationTurnMessagesResponse,
    ConversationTurnsResponse,
    MessagesResponse,
    GroupMessagesResponse,
    GroupConversationTurnMessagesResponse,
    GroupConversationTurnsResponse,
    GroupNoteResponse,
    UpdateGroupNoteResponse,
    RefreshGroupNoteResponse,
    GroupsResponse,
    GroupResponse,
    MemoryResponse,
    ExperimentalSettingsResponse,
    ReportDomainResponse,
    ProjectOfflineSettingsResponse,
    TaskConfirmInput,
    TaskStatus,
    TaskView,
    TasksResponse,
    NewSessionDefaults,
    NewSessionDefaultsResponse,
    UpdateMemoryResponse,
    CreateGroupResponse,
    AddGroupMemberResponse,
    RemoveGroupMemberResponse,
    UpdateGroupResponse,
    PostGroupMessageResponse,
    ModelMode,
    PermissionMode,
    PreviewUrlHistoryResponse,
    PushSubscriptionPayload,
    PushUnsubscribePayload,
    PushVapidPublicKeyResponse,
    SlashCommandsResponse,
    McpServersResponse,
    SkillsResponse,
    SpawnResponse,
    UsageOverviewResponse,
    UploadFileResponse,
    VisibilityPayload,
    SessionPreviewUrlResponse,
    SessionResponse,
    SessionsResponse,
    TeamControlRequest,
    TeamControlResponse,
    BackupPatch,
    BackupView,
    CleanupView
} from '@/types/api'

type ApiClientOptions = {
    baseUrl?: string
    getToken?: () => string | null
    onUnauthorized?: () => Promise<string | null>
}

type ErrorPayload = {
    error?: unknown
}

export function parseErrorCode(bodyText: string): string | undefined {
    try {
        const parsed = JSON.parse(bodyText) as ErrorPayload
        return typeof parsed.error === 'string' ? parsed.error : undefined
    } catch {
        return undefined
    }
}

export class ApiError extends Error {
    status: number
    code?: string
    body?: string

    constructor(message: string, status: number, code?: string, body?: string) {
        super(message)
        this.name = 'ApiError'
        this.status = status
        this.code = code
        this.body = body
    }
}

export class ApiClient {
    private token: string
    private readonly baseUrl: string | null
    private readonly getToken: (() => string | null) | null
    private readonly onUnauthorized: (() => Promise<string | null>) | null

    constructor(token: string, options?: ApiClientOptions) {
        this.token = token
        this.baseUrl = options?.baseUrl ?? null
        this.getToken = options?.getToken ?? null
        this.onUnauthorized = options?.onUnauthorized ?? null
    }

    /**
     * A hub path as a full URL when the app talks to a hub on another origin (server URL setting).
     * A /share/ path also carries the login token (?token=): an instance with MATEMIND_PUBLIC_SHARES_DISABLED
     * serves shares only to a logged-in reader, and an iframe or a new tab cannot send the Bearer header.
     * The hub then sets a cookie on /share, so the report's own images load too.
     */
    hubUrl(path: string): string {
        const url = this.buildUrl(path)
        if (!path.startsWith('/share/') || path.startsWith('/share/r/_kit/')) return url
        const token = (this.getToken ? this.getToken() : null) ?? this.token
        if (!token) return url
        const hash = url.indexOf('#')
        const [base, frag] = hash >= 0 ? [url.slice(0, hash), url.slice(hash)] : [url, '']
        return `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}${frag}`
    }

    private buildUrl(path: string): string {
        if (!this.baseUrl) {
            return path
        }
        try {
            return new URL(path, this.baseUrl).toString()
        } catch {
            return path
        }
    }

    private async request<T>(path: string, init?: RequestInit): Promise<T> {
        const res = await this.fetchAuthorized(path, init)
        return await res.json() as T
    }

    private async fetchAuthorized(
        path: string,
        init?: RequestInit,
        attempt: number = 0,
        overrideToken?: string | null
    ): Promise<Response> {
        const headers = new Headers(init?.headers)
        const liveToken = this.getToken ? this.getToken() : null
        const authToken = overrideToken !== undefined
            ? (overrideToken ?? (liveToken ?? this.token))
            : (liveToken ?? this.token)
        if (authToken) {
            headers.set('authorization', `Bearer ${authToken}`)
        }
        if (init?.body !== undefined && !headers.has('content-type')) {
            headers.set('content-type', 'application/json')
        }

        const res = await fetch(this.buildUrl(path), {
            ...init,
            headers
        })

        if (res.status === 401) {
            if (attempt === 0 && this.onUnauthorized) {
                const refreshed = await this.onUnauthorized()
                if (refreshed) {
                    this.token = refreshed
                    return await this.fetchAuthorized(path, init, attempt + 1, refreshed)
                }
            }
            throw new ApiError('Session expired. Please sign in again.', 401, 'unauthorized')
        }

        if (!res.ok) {
            const body = await res.text().catch(() => '')
            throw new ApiError(
                `HTTP ${res.status} ${res.statusText}: ${body}`,
                res.status,
                parseErrorCode(body),
                body || undefined
            )
        }

        return res
    }

    async authenticate(auth: { initData: string } | { accessToken: string }): Promise<AuthResponse> {
        // Everything waits for this one: the page to open, and every 15 minutes each read, for a new token. Asked twice it gives two
        // tokens and both are good, so it is asked again like a read.
        const res = await answered((signal) => fetch(this.buildUrl('/api/auth'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(auth),
            signal
        }), READ_MS)

        if (!res.ok) {
            const body = await res.text().catch(() => '')
            const code = parseErrorCode(body)
            const detail = body ? `: ${body}` : ''
            throw new ApiError(`Auth failed: HTTP ${res.status} ${res.statusText}${detail}`, res.status, code, body || undefined)
        }

        return await res.json() as AuthResponse
    }

    async bind(auth: { initData: string; accessToken: string }): Promise<AuthResponse> {
        const res = await fetch(this.buildUrl('/api/bind'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(auth)
        })

        if (!res.ok) {
            const body = await res.text().catch(() => '')
            const code = parseErrorCode(body)
            const detail = body ? `: ${body}` : ''
            throw new ApiError(`Bind failed: HTTP ${res.status} ${res.statusText}${detail}`, res.status, code, body || undefined)
        }

        return await res.json() as AuthResponse
    }

    async getSessions(): Promise<SessionsResponse> {
        return await this.request<SessionsResponse>('/api/sessions')
    }

    async getGroups(): Promise<GroupsResponse> {
        return await this.request<GroupsResponse>('/api/groups')
    }

    async getGroup(groupId: string): Promise<GroupResponse> {
        return await this.request<GroupResponse>(`/api/groups/${encodeURIComponent(groupId)}`)
    }

    async createGroup(payload: {
        name: string
        description?: string
        noteSessionId?: string
        sessionMemberIds?: string[]
    }): Promise<CreateGroupResponse> {
        return await this.request<CreateGroupResponse>('/api/groups', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async addGroupMember(groupId: string, payload: { sessionId: string }): Promise<AddGroupMemberResponse> {
        return await this.request<AddGroupMemberResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/members`,
            {
                method: 'POST',
                body: JSON.stringify(payload)
            }
        )
    }

    async removeGroupMember(groupId: string, sessionId: string): Promise<RemoveGroupMemberResponse> {
        return await this.request<RemoveGroupMemberResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(sessionId)}`,
            { method: 'DELETE' }
        )
    }

    async updateGroup(groupId: string, payload: {
        name?: string
        description?: string | null
        noteSessionId?: string | null
        notePrompt?: string | null
        archived?: boolean
    }): Promise<UpdateGroupResponse> {
        return await this.request<UpdateGroupResponse>(
            `/api/groups/${encodeURIComponent(groupId)}`,
            {
                method: 'PATCH',
                body: JSON.stringify(payload)
            }
        )
    }

    async deleteGroup(groupId: string): Promise<void> {
        await this.request(`/api/groups/${encodeURIComponent(groupId)}`, {
            method: 'DELETE'
        })
    }

    async getGroupMessages(groupId: string, options?: { beforeSeq?: number | null; limit?: number }): Promise<GroupMessagesResponse> {
        const params = new URLSearchParams()
        if (options?.beforeSeq !== undefined && options.beforeSeq !== null) {
            params.set('beforeSeq', `${options.beforeSeq}`)
        }
        if (options?.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }
        const qs = params.toString()
        return await this.request<GroupMessagesResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/messages${qs ? `?${qs}` : ''}`
        )
    }

    async getGroupConversationTurns(
        groupId: string,
        options?: { beforeTurnIndex?: number | null; limit?: number }
    ): Promise<GroupConversationTurnsResponse> {
        const params = new URLSearchParams()
        if (options?.beforeTurnIndex !== undefined && options.beforeTurnIndex !== null) {
            params.set('beforeTurnIndex', `${options.beforeTurnIndex}`)
        }
        if (options?.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }
        const qs = params.toString()
        return await this.request<GroupConversationTurnsResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/turns${qs ? `?${qs}` : ''}`
        )
    }

    async getGroupConversationTurnMessages(
        groupId: string,
        turnId: string,
        options?: { beforeSeq?: number | null; limit?: number }
    ): Promise<GroupConversationTurnMessagesResponse> {
        const params = new URLSearchParams()
        if (options?.beforeSeq !== undefined && options.beforeSeq !== null) {
            params.set('beforeSeq', `${options.beforeSeq}`)
        }
        if (options?.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }
        const qs = params.toString()
        return await this.request<GroupConversationTurnMessagesResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/turns/${encodeURIComponent(turnId)}/messages${qs ? `?${qs}` : ''}`
        )
    }

    async postGroupMessage(groupId: string, payload: {
        type: 'chat' | 'command' | 'task_state' | 'note_state' | 'system'
        payload?: unknown
        text?: string
        attachments?: AttachmentMetadata[]
        traceId?: string
        taskId?: string
        source?: string
        actorSessionId?: string
        actorName?: string
        targetSessionIds?: string[]
        quotedMessageId?: string
    }): Promise<PostGroupMessageResponse> {
        return await this.request<PostGroupMessageResponse>(
            `/api/groups/${encodeURIComponent(groupId)}/messages`,
            {
                method: 'POST',
                body: JSON.stringify(payload)
            }
        )
    }

    async getGroupNote(groupId: string): Promise<GroupNoteResponse> {
        return await this.request<GroupNoteResponse>(`/api/groups/${encodeURIComponent(groupId)}/note`)
    }

    async updateGroupNote(groupId: string, payload: { content: string; updatedBy?: string }): Promise<UpdateGroupNoteResponse> {
        return await this.request<UpdateGroupNoteResponse>(`/api/groups/${encodeURIComponent(groupId)}/note`, {
            method: 'PATCH',
            body: JSON.stringify(payload)
        })
    }

    async refreshGroupNote(groupId: string, payload?: { source?: string; command?: string }): Promise<RefreshGroupNoteResponse> {
        return await this.request<RefreshGroupNoteResponse>(`/api/groups/${encodeURIComponent(groupId)}/note/refresh`, {
            method: 'POST',
            body: JSON.stringify(payload ?? {})
        })
    }

    async broadcastGroupNote(groupId: string): Promise<{ success: boolean }> {
        return await this.request<{ success: boolean }>(`/api/groups/${encodeURIComponent(groupId)}/broadcast-note`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async getMemory(): Promise<MemoryResponse> {
        return await this.request<MemoryResponse>('/api/memory')
    }

    async updateMemory(payload: {
        content?: string
        enabled?: boolean
        pureContextMode?: boolean
        updatedBy?: string
        baseVersion?: string
    }): Promise<UpdateMemoryResponse> {
        return await this.request<UpdateMemoryResponse>('/api/memory', {
            method: 'PATCH',
            body: JSON.stringify(payload)
        })
    }

    async getMemories(): Promise<MemoriesResponse> {
        return await this.request<MemoriesResponse>('/api/memories')
    }

    async editMemoryItem(id: string, patch: { text?: string; level?: MemoryLevel; scope?: string; pinned?: boolean }): Promise<{ memory: MemoryItem }> {
        return await this.request<{ memory: MemoryItem }>(`/api/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
    }

    async getEmployees(): Promise<import('../types/api').EmployeesResponse> {
        return await this.request<import('../types/api').EmployeesResponse>('/api/employees')
    }

    /** The workbench overview: one row per employee (inbox, issues, memories, last log) in one request. */
    async getEmployeesOverview(): Promise<import('../types/api').EmployeeOverview> {
        return await this.request<import('../types/api').EmployeeOverview>('/api/employees/overview')
    }

    async getEmployee(id: string): Promise<import('../types/api').EmployeeDetailResponse> {
        return await this.request<import('../types/api').EmployeeDetailResponse>(`/api/employees/${encodeURIComponent(id)}`)
    }

    async createEmployee(input: import('../types/api').EmployeeInput): Promise<{ employee: import('../types/api').Employee }> {
        return await this.request<{ employee: import('../types/api').Employee }>('/api/employees', { method: 'POST', body: JSON.stringify(input) })
    }

    async updateEmployee(id: string, patch: import('../types/api').EmployeePatch): Promise<{ employee: import('../types/api').Employee }> {
        return await this.request<{ employee: import('../types/api').Employee }>(`/api/employees/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
    }

    async updateEmployeeItem(id: string, patch: { title?: string; status?: 'open' | 'done' }): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/employee-items/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) })
    }

    async mergeEmployeeItem(id: string, into: string): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/employee-items/${encodeURIComponent(id)}/merge`, { method: 'POST', body: JSON.stringify({ into }) })
    }

    /** The user's order of the staff list, top to bottom; returns the list in the new order. */
    async reorderEmployees(ids: string[]): Promise<import('../types/api').EmployeesResponse> {
        return await this.request<import('../types/api').EmployeesResponse>('/api/employees/order', { method: 'POST', body: JSON.stringify({ ids }) })
    }

    async deleteEmployee(id: string): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/employees/${encodeURIComponent(id)}`, { method: 'DELETE' })
    }

    async wakeEmployee(id: string, text?: string): Promise<import('../types/api').EmployeeWakeResponse> {
        return await this.request<import('../types/api').EmployeeWakeResponse>(`/api/employees/${encodeURIComponent(id)}/wake`, {
            method: 'POST',
            body: JSON.stringify({ source: 'web', ...(text ? { text } : {}) })
        })
    }

    async spawnEmployeeClone(id: string, text: string, options: { model?: string; thinkEffort?: string; serviceTier?: string; yolo?: boolean; claudeAccountId?: string } = {}): Promise<import('../types/api').EmployeeCloneResponse> {
        return await this.request<import('../types/api').EmployeeCloneResponse>(`/api/employees/${encodeURIComponent(id)}/clones`, {
            method: 'POST',
            body: JSON.stringify({ text, ...options })
        })
    }

    async getEmployeeSessions(id: string): Promise<import('../types/api').EmployeeSessionsResponse> {
        return await this.request<import('../types/api').EmployeeSessionsResponse>(`/api/employees/${encodeURIComponent(id)}/sessions`)
    }

    async generateEmployeeMemory(id: string): Promise<{ content: string; changed: boolean }> {
        return await this.request<{ content: string; changed: boolean }>(`/api/employees/${encodeURIComponent(id)}/memory/generate`, { method: 'POST', body: JSON.stringify({}) })
    }

    async syncEmployeeMemory(id: string): Promise<{ state: string }> {
        return await this.request<{ state: string }>(`/api/employees/${encodeURIComponent(id)}/memory/sync`, { method: 'POST', body: JSON.stringify({}) })
    }

    async maintainEmployee(id: string): Promise<{ changed: boolean }> {
        return await this.request<{ changed: boolean }>(`/api/employees/${encodeURIComponent(id)}/maintain`, { method: 'POST', body: JSON.stringify({}) })
    }

    async getEmployeeIdentity(id: string): Promise<{ soul: string; agents: string; missing?: string[]; home?: string }> {
        return await this.request<{ soul: string; agents: string; missing?: string[]; home?: string }>(`/api/employees/${encodeURIComponent(id)}/identity`)
    }

    async saveEmployeeIdentity(id: string, file: 'soul' | 'agents', content: string): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/employees/${encodeURIComponent(id)}/identity`, { method: 'PUT', body: JSON.stringify({ file, content }) })
    }

    async getEmployeeMemory(id: string): Promise<import('../types/api').EmployeeMemoryResponse> {
        return await this.request<import('../types/api').EmployeeMemoryResponse>(`/api/employees/${encodeURIComponent(id)}/memory`)
    }

    async getEmployeeMetrics(id: string): Promise<{ metrics: import('../types/api').EmployeeMetrics }> {
        return await this.request<{ metrics: import('../types/api').EmployeeMetrics }>(`/api/employees/${encodeURIComponent(id)}/metrics`)
    }

    async getEmployeeReviews(id: string): Promise<{ reviews: import('../types/api').EmployeeReview[] }> {
        return await this.request<{ reviews: import('../types/api').EmployeeReview[] }>(`/api/employees/${encodeURIComponent(id)}/reviews`)
    }

    async generateEmployeeReview(id: string): Promise<{ review: import('../types/api').EmployeeReview }> {
        return await this.request<{ review: import('../types/api').EmployeeReview }>(`/api/employees/${encodeURIComponent(id)}/reviews`, { method: 'POST', body: JSON.stringify({}) })
    }

    async scoreEmployeeReview(id: string, reviewId: string, input: { score: number; comment?: string }): Promise<{ review: import('../types/api').EmployeeReview }> {
        return await this.request<{ review: import('../types/api').EmployeeReview }>(
            `/api/employees/${encodeURIComponent(id)}/reviews/${encodeURIComponent(reviewId)}/score`,
            { method: 'POST', body: JSON.stringify(input) }
        )
    }

    async confirmMemoryItem(id: string): Promise<{ memory: MemoryItem }> {
        return await this.request<{ memory: MemoryItem }>(`/api/memories/${encodeURIComponent(id)}/confirm`, { method: 'POST', body: JSON.stringify({}) })
    }

    async confirmAllMemoryItems(ids?: string[]): Promise<{ confirmed: number }> {
        return await this.request<{ confirmed: number }>('/api/memories/confirm-all', { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
    }

    async readUserMessagesForMemory(): Promise<{ read: number; passed: number; proposed: number; costUsd: number }> {
        return await this.request<{ read: number; passed: number; proposed: number; costUsd: number }>('/api/memories/read-messages', { method: 'POST', body: JSON.stringify({}) })
    }

    async dismissMemoryItem(id: string): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/memories/${encodeURIComponent(id)}/dismiss`, { method: 'POST', body: JSON.stringify({}) })
    }

    async searchMemories(query: string): Promise<{ hits: MemoryHit[] }> {
        return await this.request<{ hits: MemoryHit[] }>(`/api/memories/search?q=${encodeURIComponent(query)}&limit=20`)
    }

    async relatedMemories(id: string): Promise<{ hits: MemoryRelatedHit[] }> {
        return await this.request<{ hits: MemoryRelatedHit[] }>(`/api/memories/${encodeURIComponent(id)}/related`)
    }

    async previewMemoryMerge(ids: string[]): Promise<MemoryMergePreview> {
        return await this.request<MemoryMergePreview>('/api/memories/merge/preview', { method: 'POST', body: JSON.stringify({ ids }) })
    }

    async mergeMemories(ids: string[], text?: string): Promise<{ memory: MemoryItem; eventId: string }> {
        return await this.request<{ memory: MemoryItem; eventId: string }>('/api/memories/merge', { method: 'POST', body: JSON.stringify({ ids, ...(text ? { text } : {}) }) })
    }

    async undoMemoryMerge(eventId: string): Promise<{ memory: MemoryItem }> {
        return await this.request<{ memory: MemoryItem }>(`/api/memories/merge/${encodeURIComponent(eventId)}/undo`, { method: 'POST', body: JSON.stringify({}) })
    }

    async archiveMemories(ids: string[]): Promise<{ archived: number }> {
        return await this.request<{ archived: number }>('/api/memories/archive', { method: 'POST', body: JSON.stringify({ ids }) })
    }

    async maintainMemories(): Promise<MemoryMaintainResult> {
        return await this.request<MemoryMaintainResult>('/api/memories/maintain', { method: 'POST', body: JSON.stringify({}) })
    }

    async deleteMemoryItem(id: string): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' })
    }

    async updateMemoryCapture(patch: Partial<MemoryCaptureSettings>): Promise<{ settings: MemoryCaptureSettings }> {
        return await this.request<{ settings: MemoryCaptureSettings }>('/api/memories/settings', { method: 'PATCH', body: JSON.stringify(patch) })
    }

    async importMemoryMd(): Promise<{ found: number; proposed: number }> {
        return await this.request<{ found: number; proposed: number }>('/api/memories/import', { method: 'POST', body: JSON.stringify({}) })
    }

    async harvestClaudeMemories(): Promise<{ checked: number; proposed: number }> {
        return await this.request<{ checked: number; proposed: number }>('/api/memories/harvest', { method: 'POST', body: JSON.stringify({}) })
    }

    async getExperimentalSettings(): Promise<ExperimentalSettingsResponse> {
        return await this.request<ExperimentalSettingsResponse>('/api/settings/experimental')
    }

    async updateExperimentalSettings(payload: {
        claudeLoginShell?: boolean
        codexReportPromptEnabled?: boolean
        previewEnabled?: boolean
        alwaysYolo?: boolean
    }): Promise<ExperimentalSettingsResponse> {
        return await this.request<ExperimentalSettingsResponse>('/api/settings/experimental', {
            method: 'PATCH',
            body: JSON.stringify(payload)
        })
    }

    /** A report's share links; `active` says which ones still open (not revoked, not expired). */
    async getReportShares(reportId: string): Promise<{ shares: Array<{ token: string; active: boolean; expiresAt: number | null }> }> {
        return await this.request(`/api/reports/${encodeURIComponent(reportId)}/shares`)
    }

    async getReportDomainSettings(): Promise<ReportDomainResponse> {
        return await this.request<ReportDomainResponse>('/api/reports/domain')
    }

    async updateReportDomainSettings(payload: { domain: string | null }): Promise<ReportDomainResponse> {
        return await this.request<ReportDomainResponse>('/api/reports/domain', {
            method: 'PATCH',
            body: JSON.stringify(payload)
        })
    }

    async getBackup(): Promise<{ backup: BackupView }> {
        return await this.request<{ backup: BackupView }>('/api/settings/backup')
    }

    async updateBackup(patch: BackupPatch): Promise<{ backup: BackupView }> {
        return await this.request<{ backup: BackupView }>('/api/settings/backup', { method: 'PATCH', body: JSON.stringify(patch) })
    }

    /** Writes, reads and deletes one small file in the storage. */
    async testBackup(): Promise<{ ok: true }> {
        return await this.request<{ ok: true }>('/api/settings/backup/test', { method: 'POST', body: '{}' })
    }

    async runBackup(): Promise<{ backup: BackupView }> {
        return await this.request<{ backup: BackupView }>('/api/settings/backup/run', { method: 'POST', body: '{}' })
    }

    /** Pushes the text of the reports now, not waiting for the time of the day. */
    async pushReportTexts(): Promise<{ backup: BackupView }> {
        return await this.request<{ backup: BackupView }>('/api/settings/backup/github/run', { method: 'POST', body: '{}' })
    }

    /** The encryption key in full: made the first time, later only when the user confirmed. Do not keep the answer. */
    async getBackupKey(confirmed: boolean): Promise<{ key: string; created: boolean; backup: BackupView }> {
        return await this.request<{ key: string; created: boolean; backup: BackupView }>('/api/settings/backup/key', { method: 'POST', body: JSON.stringify({ confirmed }) })
    }

    async getCleanup(): Promise<{ cleanup: CleanupView }> {
        return await this.request<{ cleanup: CleanupView }>('/api/settings/cleanup')
    }

    async updateCleanup(patch: { on?: boolean; days?: number }): Promise<{ cleanup: CleanupView }> {
        return await this.request<{ cleanup: CleanupView }>('/api/settings/cleanup', { method: 'PATCH', body: JSON.stringify(patch) })
    }

    /** The list anew. Moves nothing. */
    async listCleanup(): Promise<{ cleanup: CleanupView }> {
        return await this.request<{ cleanup: CleanupView }>('/api/settings/cleanup/list', { method: 'POST', body: '{}' })
    }

    /** Files come back from the trash, and are not cleaned again. */
    async restoreCleaned(which: { all: true } | { reports: string[] }): Promise<{ files: number; cleanup: CleanupView }> {
        return await this.request<{ files: number; cleanup: CleanupView }>('/api/settings/cleanup/restore', { method: 'POST', body: JSON.stringify(which) })
    }

    async getProjectOfflineSettings(): Promise<ProjectOfflineSettingsResponse> {
        return await this.request<ProjectOfflineSettingsResponse>('/api/settings/project-offline')
    }

    async getNewSessionDefaults(): Promise<NewSessionDefaultsResponse> {
        return await this.request<NewSessionDefaultsResponse>('/api/settings/new-session-defaults')
    }

    async saveNewSessionDefaults(payload: Omit<NewSessionDefaults, 'updatedAt'>): Promise<NewSessionDefaultsResponse> {
        return await this.request<NewSessionDefaultsResponse>('/api/settings/new-session-defaults', {
            method: 'PUT',
            body: JSON.stringify(payload)
        })
    }

    async updateProjectOfflineSettings(payload: { directories: string[] }): Promise<ProjectOfflineSettingsResponse> {
        return await this.request<ProjectOfflineSettingsResponse>('/api/settings/project-offline', {
            method: 'PUT',
            body: JSON.stringify(payload)
        })
    }

    async getPushVapidPublicKey(): Promise<PushVapidPublicKeyResponse> {
        return await this.request<PushVapidPublicKeyResponse>('/api/push/vapid-public-key')
    }

    async subscribePushNotifications(payload: PushSubscriptionPayload): Promise<void> {
        await this.request('/api/push/subscribe', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async unsubscribePushNotifications(payload: PushUnsubscribePayload): Promise<void> {
        await this.request('/api/push/subscribe', {
            method: 'DELETE',
            body: JSON.stringify(payload)
        })
    }

    async setVisibility(payload: VisibilityPayload): Promise<void> {
        await this.request('/api/visibility', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async getSession(sessionId: string): Promise<SessionResponse> {
        return await this.request<SessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}`)
    }

    async getPreviewUrlHistory(limit?: number): Promise<PreviewUrlHistoryResponse> {
        const qs = typeof limit === 'number' ? `?limit=${encodeURIComponent(String(limit))}` : ''
        return await this.request<PreviewUrlHistoryResponse>(`/api/sessions/preview-url-history${qs}`)
    }

    async setSessionPreviewUrl(sessionId: string, url: string | null): Promise<SessionPreviewUrlResponse> {
        return await this.request<SessionPreviewUrlResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/preview-url`, {
            method: 'PATCH',
            body: JSON.stringify({ url })
        })
    }

    async getMessages(sessionId: string, options: { beforeSeq?: number | null; limit?: number }): Promise<MessagesResponse> {
        const params = new URLSearchParams()
        if (options.beforeSeq !== undefined && options.beforeSeq !== null) {
            params.set('beforeSeq', `${options.beforeSeq}`)
        }
        if (options.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }

        const qs = params.toString()
        const url = `/api/sessions/${encodeURIComponent(sessionId)}/messages${qs ? `?${qs}` : ''}`
        return await this.request<MessagesResponse>(url)
    }

    async getConversationTurns(
        sessionId: string,
        options?: { beforeTurnIndex?: number | null; limit?: number }
    ): Promise<ConversationTurnsResponse> {
        const params = new URLSearchParams()
        if (options?.beforeTurnIndex !== undefined && options.beforeTurnIndex !== null) {
            params.set('beforeTurnIndex', `${options.beforeTurnIndex}`)
        }
        if (options?.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }

        const qs = params.toString()
        const url = `/api/sessions/${encodeURIComponent(sessionId)}/turns${qs ? `?${qs}` : ''}`
        return await this.request<ConversationTurnsResponse>(url)
    }

    async getConversationTurnMessages(
        sessionId: string,
        turnId: string,
        options?: { beforeSeq?: number | null; limit?: number }
    ): Promise<ConversationTurnMessagesResponse> {
        const params = new URLSearchParams()
        if (options?.beforeSeq !== undefined && options.beforeSeq !== null) {
            params.set('beforeSeq', `${options.beforeSeq}`)
        }
        if (options?.limit !== undefined && options.limit !== null) {
            params.set('limit', `${options.limit}`)
        }

        const qs = params.toString()
        const url = `/api/sessions/${encodeURIComponent(sessionId)}/turns/${encodeURIComponent(turnId)}/messages${qs ? `?${qs}` : ''}`
        return await this.request<ConversationTurnMessagesResponse>(url)
    }

    async getGitStatus(sessionId: string): Promise<GitCommandResponse> {
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-status`)
    }

    async getGitDiffNumstat(sessionId: string, staged: boolean): Promise<GitCommandResponse> {
        const params = new URLSearchParams()
        params.set('staged', staged ? 'true' : 'false')
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-diff-numstat?${params.toString()}`)
    }

    async getGitDiffFile(sessionId: string, path: string, staged?: boolean): Promise<GitCommandResponse> {
        const params = new URLSearchParams()
        params.set('path', path)
        if (staged !== undefined) {
            params.set('staged', staged ? 'true' : 'false')
        }
        return await this.request<GitCommandResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-diff-file?${params.toString()}`)
    }

    async readGitSnapshot(sessionId: string, path: string, source: 'head' | 'index'): Promise<FileReadResponse> {
        const params = new URLSearchParams()
        params.set('path', path)
        params.set('source', source)
        return await this.request<FileReadResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/git-read-snapshot?${params.toString()}`)
    }

    async getQueueStatus(sessionId: string): Promise<QueueStatusResponse> {
        return await this.request<QueueStatusResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue-status`)
    }

    async getCodexStatus(sessionId: string): Promise<QueueStatusResponse> {
        return await this.getQueueStatus(sessionId)
    }

    async getQueue(sessionId: string): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue`)
    }

    async getCodexQueue(sessionId: string): Promise<QueueResponse> {
        return await this.getQueue(sessionId)
    }

    async enqueueQueueMessage(
        sessionId: string,
        payload: {
            text: string
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
        }
    ): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/enqueue`, {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async enqueueCodexMessage(
        sessionId: string,
        payload: {
            text: string
            attachments?: Array<{
                id: string
                filename: string
                mimeType: string
                size: number
                path: string
                previewUrl?: string
            }>
        }
    ): Promise<QueueResponse> {
        return await this.enqueueQueueMessage(sessionId, payload)
    }

    async removeQueueItem(sessionId: string, id: string): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/remove`, {
            method: 'POST',
            body: JSON.stringify({ id })
        })
    }

    async removeCodexQueueItem(sessionId: string, id: string): Promise<QueueResponse> {
        return await this.removeQueueItem(sessionId, id)
    }

    async moveQueueItem(sessionId: string, id: string, toIndex: number): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/move`, {
            method: 'POST',
            body: JSON.stringify({ id, toIndex })
        })
    }

    async moveCodexQueueItem(sessionId: string, id: string, toIndex: number): Promise<QueueResponse> {
        return await this.moveQueueItem(sessionId, id, toIndex)
    }

    async updateQueueItem(sessionId: string, id: string, text: string): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/update`, {
            method: 'POST',
            body: JSON.stringify({ id, text })
        })
    }

    async clearQueue(sessionId: string): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/queue/clear`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async clearCodexQueue(sessionId: string): Promise<QueueResponse> {
        return await this.clearQueue(sessionId)
    }

    async stopAndPreserveCodexQueue(sessionId: string): Promise<QueueResponse> {
        return await this.request<QueueResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/codex-queue/stop-and-preserve`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async getUsageOverview(options?: { refresh?: boolean }): Promise<UsageOverviewResponse> {
        const params = new URLSearchParams()
        if (options?.refresh) {
            params.set('refresh', '1')
        }
        const qs = params.toString()
        return await this.request<UsageOverviewResponse>(`/api/usage/overview${qs ? `?${qs}` : ''}`)
    }

    async getSessionUsage(sessionId: string): Promise<SessionUsageResponse> {
        return await this.request<SessionUsageResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/usage`)
    }

    async searchSessionFiles(sessionId: string, query: string, limit?: number): Promise<FileSearchResponse> {
        const params = new URLSearchParams()
        if (query) {
            params.set('query', query)
        }
        if (limit !== undefined) {
            params.set('limit', `${limit}`)
        }
        const qs = params.toString()
        return await this.request<FileSearchResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/files${qs ? `?${qs}` : ''}`)
    }

    async readSessionFile(
        sessionId: string,
        path: string,
        options?: { maxBytes?: number }
    ): Promise<FileReadResponse> {
        const params = new URLSearchParams()
        params.set('path', path)
        if (typeof options?.maxBytes === 'number' && Number.isFinite(options.maxBytes)) {
            params.set('maxBytes', `${Math.max(0, Math.floor(options.maxBytes))}`)
        }
        return await this.request<FileReadResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/file?${params.toString()}`)
    }

    /** Returns the encrypted envelope; see `@matemind/protocol/fileTransfer`. */
    async downloadSessionFile(sessionId: string, path: string, publicKey: string): Promise<Uint8Array<ArrayBuffer>> {
        const res = await this.fetchAuthorized(`/api/sessions/${encodeURIComponent(sessionId)}/file/download`, {
            method: 'POST',
            body: JSON.stringify({ path, publicKey })
        })
        return new Uint8Array(await res.arrayBuffer())
    }

    async listSessionDirectory(sessionId: string, path?: string): Promise<ListDirectoryResponse> {
        const params = new URLSearchParams()
        if (path) {
            params.set('path', path)
        }

        const qs = params.toString()
        return await this.request<ListDirectoryResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/directory${qs ? `?${qs}` : ''}`
        )
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<UploadFileResponse> {
        return await this.request<UploadFileResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/upload`, {
            method: 'POST',
            body: JSON.stringify({ filename, content, mimeType })
        })
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<DeleteUploadResponse> {
        return await this.request<DeleteUploadResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/upload/delete`, {
            method: 'POST',
            body: JSON.stringify({ path })
        })
    }

    async resumeSession(sessionId: string): Promise<string> {
        const response = await this.request<{ sessionId: string }>(
            `/api/sessions/${encodeURIComponent(sessionId)}/resume`,
            { method: 'POST' }
        )
        return response.sessionId
    }

    async spawnSessionFromExisting(sessionId: string, inheritHistory: boolean): Promise<SpawnResponse> {
        return await this.request<SpawnResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/spawn`,
            {
                method: 'POST',
                body: JSON.stringify({ inheritHistory })
            }
        )
    }

    async sendMessage(sessionId: string, text: string, localId?: string | null, attachments?: AttachmentMetadata[]): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/messages`, {
            method: 'POST',
            body: JSON.stringify({
                text,
                localId: localId ?? undefined,
                attachments: attachments ?? undefined
            })
        })
    }

    async controlTeam(sessionId: string, payload: TeamControlRequest): Promise<TeamControlResponse> {
        return await this.request<TeamControlResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/team/control`,
            {
                method: 'POST',
                body: JSON.stringify(payload)
            }
        )
    }

    async abortSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/abort`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async archiveSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/archive`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async switchSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/switch`, {
            method: 'POST',
            body: JSON.stringify({})
        })
    }

    async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permission-mode`, {
            method: 'POST',
            body: JSON.stringify({ mode })
        })
    }

    async setModel(sessionId: string, model: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/model`, {
            method: 'POST',
            body: JSON.stringify({ model })
        })
    }

    async setThinkEffort(
        sessionId: string,
        thinkEffort: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
    ): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/think-effort`, {
            method: 'POST',
            body: JSON.stringify({ thinkEffort })
        })
    }

    async setServiceTier(
        sessionId: string,
        serviceTier: 'auto' | 'fast' | 'flex'
    ): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/service-tier`, {
            method: 'POST',
            body: JSON.stringify({ serviceTier })
        })
    }

    async setCollaborationMode(sessionId: string, mode: 'default' | 'plan'): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/collaboration-mode`, {
            method: 'POST',
            body: JSON.stringify({ mode })
        })
    }

    async setModelMode(sessionId: string, model: ModelMode): Promise<void> {
        await this.setModel(sessionId, model)
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        modeOrOptions?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | {
            mode?: 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan'
            allowTools?: string[]
            decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
            reason?: string
            answers?: Record<string, string[]> | Record<string, { answers: string[] }>
        }
    ): Promise<void> {
        const body = typeof modeOrOptions === 'string' || modeOrOptions === undefined
            ? { mode: modeOrOptions }
            : modeOrOptions
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}/approve`, {
            method: 'POST',
            body: JSON.stringify(body)
        })
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        options?: {
            decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
            reason?: string
        }
    ): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}/deny`, {
            method: 'POST',
            body: JSON.stringify(options ?? {})
        })
    }

    async getMachines(options?: { includeOffline?: boolean }): Promise<MachinesResponse> {
        return await this.request<MachinesResponse>(options?.includeOffline ? '/api/machines?include=offline' : '/api/machines')
    }

    async updateMachine(
        machineId: string,
        patch: { displayName?: string | null; role?: import('@/types/api').MachineRole; env?: Record<string, string> }
    ): Promise<{ machine: import('@/types/api').Machine }> {
        return await this.request<{ machine: import('@/types/api').Machine }>(`/api/machines/${encodeURIComponent(machineId)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch)
        })
    }

    async checkMachinePathsExists(
        machineId: string,
        paths: string[]
    ): Promise<MachinePathsExistsResponse> {
        return await this.request<MachinePathsExistsResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/paths/exists`,
            {
                method: 'POST',
                body: JSON.stringify({ paths })
            }
        )
    }

    async getMachineCodexCredentials(machineId: string): Promise<CodexCredentialStateResponse> {
        return await this.request<CodexCredentialStateResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials`
        )
    }

    async exportMachineCodexCredentials(machineId: string): Promise<CodexCredentialExportResponse> {
        return await this.request<CodexCredentialExportResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials/export`
        )
    }

    async importMachineCodexCredentials(
        machineId: string,
        payload: { content: string; name?: string }
    ): Promise<CodexCredentialStateResponse> {
        return await this.request<CodexCredentialStateResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials/import`,
            {
                method: 'POST',
                body: JSON.stringify(payload)
            }
        )
    }

    async saveCurrentMachineCodexCredentials(
        machineId: string,
        payload?: { name?: string }
    ): Promise<CodexCredentialStateResponse> {
        return await this.request<CodexCredentialStateResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials/save-current`,
            {
                method: 'POST',
                body: JSON.stringify(payload ?? {})
            }
        )
    }

    async activateMachineCodexCredential(
        machineId: string,
        profileId: string
    ): Promise<CodexCredentialStateResponse> {
        return await this.request<CodexCredentialStateResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials/activate`,
            {
                method: 'POST',
                body: JSON.stringify({ profileId })
            }
        )
    }

    async deleteMachineCodexCredential(
        machineId: string,
        profileId: string
    ): Promise<CodexCredentialStateResponse> {
        return await this.request<CodexCredentialStateResponse>(
            `/api/machines/${encodeURIComponent(machineId)}/codex-credentials/${encodeURIComponent(profileId)}`,
            {
                method: 'DELETE'
            }
        )
    }

    async getClaudeAccounts(machineId: string): Promise<ClaudeAccountPoolView> {
        return this.request(`/api/machines/${encodeURIComponent(machineId)}/claude-accounts`)
    }
    async saveClaudeAccounts(machineId: string, data: Pick<ClaudeAccountPoolView, 'pool' | 'revision'>): Promise<ClaudeAccountPoolView> {
        return this.request(`/api/machines/${encodeURIComponent(machineId)}/claude-accounts/save`, { method: 'POST', body: JSON.stringify(data) })
    }
    async checkClaudeAccount(machineId: string, id: string): Promise<{ email: string; checkedAt: number }> {
        return this.request(`/api/machines/${encodeURIComponent(machineId)}/claude-accounts/check`, { method: 'POST', body: JSON.stringify({ id }) })
    }
    async switchClaudeAccount(sessionId: string, accountId: string, automatic: boolean): Promise<{ type: 'success'; sessionId: string }> {
        return this.request(`/api/sessions/${encodeURIComponent(sessionId)}/claude-account`, {
            method: 'POST', body: JSON.stringify({ accountId, automatic })
        })
    }
    async spawnSession(
        machineId: string,
        directory: string,
        agent?: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode',
        model?: string,
        thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent',
        serviceTier?: 'fast' | 'flex',
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        previewUrl?: string,
        claudeAccount?: ClaudeAccountSelection
    ): Promise<SpawnResponse> {
        return await this.request<SpawnResponse>(`/api/machines/${encodeURIComponent(machineId)}/spawn`, {
            method: 'POST',
            body: JSON.stringify({ directory, agent, model, thinkEffort, serviceTier, yolo, sessionType, worktreeName, previewUrl, claudeAccount })
        })
    }

    async getSlashCommands(sessionId: string): Promise<SlashCommandsResponse> {
        return await this.request<SlashCommandsResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/slash-commands`
        )
    }

    async getSkills(sessionId: string): Promise<SkillsResponse> {
        return await this.request<SkillsResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/skills`
        )
    }

    async getSessionMcpServers(sessionId: string): Promise<McpServersResponse> {
        return await this.request<McpServersResponse>(
            `/api/sessions/${encodeURIComponent(sessionId)}/mcp`
        )
    }

    async renameSession(sessionId: string, name: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ name })
        })
    }

    async getTasks(): Promise<TasksResponse> {
        return await this.request<TasksResponse>('/api/tasks?view=summary')
    }

    async updateEventSubscription(payload: {
        subscriptionId: string
        all?: boolean
        sessionId?: string | null
        machineId?: string | null
        groupId?: string | null
    }): Promise<{ ok: boolean }> {
        return await this.request<{ ok: boolean }>('/api/events/subscription', {
            method: 'POST',
            body: JSON.stringify(payload)
        })
    }

    async getTask(taskId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}`)
        return result.task
    }

    /** Creates a task in the guide step; the planner starts in the background. */
    async createTask(input: {
        text: string
        tag?: string
        draft?: boolean
        fromSessionId?: string
        machineId?: string
        directory?: string
        files?: Array<{ filename: string; mimeType: string; content: string }>
        /** Defaults for every session the task starts. */
        settings?: { model?: string; thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'; permissionMode?: PermissionMode }
    }): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>('/api/tasks', { method: 'POST', body: JSON.stringify(input) })
        return result.task
    }

    /** A file the user attached when creating the task, with its bytes in base64. */
    async getTaskFile(taskId: string, index: number): Promise<{ filename: string; mimeType: string; content: string }> {
        const result = await this.request<{ file: { filename: string; mimeType: string; content: string } }>(
            `/api/tasks/${encodeURIComponent(taskId)}/files/${index}`
        )
        return result.file
    }

    async updateTask(taskId: string, patch: { name?: string; tag?: string; status?: TaskStatus }): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch)
        })
        return result.task
    }

    async deleteTask(taskId: string): Promise<void> {
        await this.request(`/api/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' })
    }

    async reviseTaskDraft(taskId: string, text: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/revise`, {
            method: 'POST',
            body: JSON.stringify({ text })
        })
        return result.task
    }

    async askTaskDecision(taskId: string, decisionId: string, text: string): Promise<{ to: string; task: TaskView }> {
        return await this.request<{ to: string; task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/decisions/${encodeURIComponent(decisionId)}/ask`, {
            method: 'POST',
            body: JSON.stringify({ text })
        })
    }

    async answerTaskDecision(taskId: string, decisionId: string, label: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/decisions/${encodeURIComponent(decisionId)}`, {
            method: 'POST',
            body: JSON.stringify({ label })
        })
        return result.task
    }

    async restartTaskSubtask(taskId: string, subtaskId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/subtasks/${encodeURIComponent(subtaskId)}/restart`, { method: 'POST', body: '{}' })
        return result.task
    }

    async reopenTask(taskId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/reopen`, { method: 'POST' })
        return result.task
    }

    async taskVerdict(taskId: string, input: { approved: boolean; text?: string }): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/verdict`, {
            method: 'POST',
            body: JSON.stringify(input)
        })
        return result.task
    }

    async confirmTask(taskId: string, input: TaskConfirmInput): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/confirm`, {
            method: 'POST',
            body: JSON.stringify(input)
        })
        return result.task
    }

    async retryTaskGuide(taskId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: 'POST', body: '{}' })
        return result.task
    }

    async addTaskMember(taskId: string, sessionId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(`/api/tasks/${encodeURIComponent(taskId)}/members`, {
            method: 'POST',
            body: JSON.stringify({ sessionId })
        })
        return result.task
    }

    async removeTaskMember(taskId: string, sessionId: string): Promise<TaskView> {
        const result = await this.request<{ task: TaskView }>(
            `/api/tasks/${encodeURIComponent(taskId)}/members/${encodeURIComponent(sessionId)}`,
            { method: 'DELETE' }
        )
        return result.task
    }

    async updateSessionTags(sessionId: string, tags: string[]): Promise<string[]> {
        const result = await this.request<{ ok: true; tags: string[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/tags`, {
            method: 'PATCH',
            body: JSON.stringify({ tags })
        })
        return result.tags
    }

    async deleteSession(sessionId: string): Promise<void> {
        await this.request(`/api/sessions/${encodeURIComponent(sessionId)}`, {
            method: 'DELETE'
        })
    }

    // ---- ReviewLoop API ----

    async getReviewLoops(): Promise<import('../types/api').ReviewLoopsResponse> {
        return await this.request('/api/review-loops')
    }

    async getReviewLoop(loopId: string): Promise<import('../types/api').ReviewLoopDetailResponse> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}`)
    }

    async createReviewLoop(options: {
        workerSessionId: string
        reviewerSessionId: string
        requirement: string
        acceptanceCriteria: string
        maxRounds?: number
        userPreference?: 'auto' | 'verbose' | 'silent'
    }): Promise<import('../types/api').ReviewLoopDetailResponse> {
        return await this.request('/api/review-loops', {
            method: 'POST',
            body: JSON.stringify(options)
        })
    }

    async updateReviewLoop(loopId: string, options: {
        userPreference?: 'auto' | 'verbose' | 'silent'
        maxRounds?: number
    }): Promise<{ loop: import('../types/api').ReviewLoop }> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}`, {
            method: 'PATCH',
            body: JSON.stringify(options)
        })
    }

    async deleteReviewLoop(loopId: string): Promise<{ success: boolean }> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}`, {
            method: 'DELETE'
        })
    }

    async cancelReviewLoop(loopId: string): Promise<{ loop: import('../types/api').ReviewLoop }> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}/cancel`, {
            method: 'POST'
        })
    }

    async pauseReviewLoop(loopId: string): Promise<{ loop: import('../types/api').ReviewLoop }> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}/pause`, {
            method: 'POST'
        })
    }

    async startReviewRound(loopId: string, instruction: string): Promise<import('../types/api').ReviewLoopRoundResponse> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}/rounds`, {
            method: 'POST',
            body: JSON.stringify({ instruction })
        })
    }

    async submitReviewWorkerOutput(loopId: string, roundId: string, workerOutput: unknown): Promise<import('../types/api').ReviewLoopRoundResponse> {
        return await this.request(
            `/api/review-loops/${encodeURIComponent(loopId)}/rounds/${encodeURIComponent(roundId)}/worker-output`,
            {
                method: 'POST',
                body: JSON.stringify({ workerOutput })
            }
        )
    }

    async submitReviewVerdict(loopId: string, roundId: string, verdict: import('../types/api').ReviewVerdict): Promise<import('../types/api').ReviewLoopVerdictResponse> {
        return await this.request(
            `/api/review-loops/${encodeURIComponent(loopId)}/rounds/${encodeURIComponent(roundId)}/verdict`,
            {
                method: 'POST',
                body: JSON.stringify({ verdict })
            }
        )
    }

    async initiateReviewLoop(loopId: string): Promise<import('../types/api').ReviewLoopRoundResponse> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}/initiate`, {
            method: 'POST'
        })
    }

    async continueReviewLoop(loopId: string, options?: {
        userPreference?: 'auto' | 'verbose' | 'silent'
        additionalInstruction?: string
    }): Promise<{ loop: import('../types/api').ReviewLoop }> {
        return await this.request(`/api/review-loops/${encodeURIComponent(loopId)}/continue`, {
            method: 'POST',
            body: JSON.stringify(options ?? {})
        })
    }

    // ---- Scheduled task API ----

    async getGallery(): Promise<import('../types/api').GalleryResponse> {
        return await this.request('/api/gallery')
    }

    async getHandbooks(): Promise<{ handbooks: import('../types/api').Handbook[] }> {
        return await this.request('/api/gallery/handbooks')
    }

    async openHandbook(reportId: string): Promise<{ item: import('../types/api').GalleryItem | null }> {
        return await this.request(`/api/gallery/handbooks/${encodeURIComponent(reportId)}/open`, { method: 'POST' })
    }

    async getGalleryCandidates(
        query: string,
        range: { since?: number | null; until?: number | null; before?: { at: number; id: string } | null; limit?: number } = {}
    ): Promise<import('../types/api').GalleryCandidatesResponse> {
        const params = new URLSearchParams({ limit: String(range.limit ?? 40) })
        if (query.trim()) params.set('q', query.trim())
        if (range.since != null) params.set('since', String(range.since))
        if (range.until != null) params.set('until', String(range.until))
        if (range.before) {
            params.set('beforeAt', String(range.before.at))
            params.set('beforeId', range.before.id)
        }
        return await this.request(`/api/gallery/candidates?${params.toString()}`)
    }

    /** Reports not on the wall per quarter hour (bucket start in ms); the caller sums them into local days. */
    async getGalleryCandidateBuckets(
        query: string,
        range: { since?: number | null; until?: number | null }
    ): Promise<{ buckets: Array<{ at: number; count: number }> }> {
        const params = new URLSearchParams()
        if (query.trim()) params.set('q', query.trim())
        if (range.since != null) params.set('since', String(range.since))
        if (range.until != null) params.set('until', String(range.until))
        return await this.request(`/api/gallery/candidates/buckets?${params.toString()}`)
    }

    async getGalleryByToken(token: string): Promise<{ reportId: string; inGallery: boolean; starred: boolean }> {
        return await this.request(`/api/gallery/by-token/${encodeURIComponent(token)}`)
    }

    async putGalleryEntry(reportId: string, input: import('../types/api').GalleryEntryInput): Promise<{ item: import('../types/api').GalleryItem }> {
        return await this.request(`/api/gallery/${encodeURIComponent(reportId)}`, {
            method: 'PUT',
            body: JSON.stringify(input)
        })
    }

    async removeGalleryEntry(reportId: string): Promise<void> {
        await this.request(`/api/gallery/${encodeURIComponent(reportId)}`, { method: 'DELETE' })
    }

    async getSchedules(): Promise<import('../types/api').SchedulesResponse> {
        return await this.request('/api/schedules')
    }

    async getSchedule(scheduleId: string): Promise<import('../types/api').ScheduleDetailResponse> {
        return await this.request(`/api/schedules/${encodeURIComponent(scheduleId)}`)
    }

    async createSchedule(input: import('../types/api').ScheduledTaskInput): Promise<{ schedule: import('../types/api').ScheduledTask }> {
        return await this.request('/api/schedules', {
            method: 'POST',
            body: JSON.stringify(input)
        })
    }

    async updateSchedule(scheduleId: string, patch: import('../types/api').ScheduledTaskPatch): Promise<{ schedule: import('../types/api').ScheduledTask }> {
        return await this.request(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
            method: 'PATCH',
            body: JSON.stringify(patch)
        })
    }

    async deleteSchedule(scheduleId: string): Promise<{ ok: true }> {
        return await this.request(`/api/schedules/${encodeURIComponent(scheduleId)}`, {
            method: 'DELETE'
        })
    }

    /** 409 when the previous run is still open or the machine is offline. */
    async runScheduleNow(scheduleId: string): Promise<{ run: import('../types/api').ScheduledRun }> {
        return await this.request(`/api/schedules/${encodeURIComponent(scheduleId)}/run`, {
            method: 'POST'
        })
    }

    async askCompanion(
        question: string,
        history: { question: string; reply: string }[],
        signal: AbortSignal,
        audio: 'voice' | 'text' | 'muted',
        context?: CompanionContext
    ): Promise<CompanionReply> {
        return await this.request('/api/voice/companion', {
            method: 'POST', body: JSON.stringify({ question, history, audio, context }), signal
        })
    }

    async resolveCompanion(input: CompanionDecision, signal: AbortSignal): Promise<CompanionReply> {
        return await this.request('/api/voice/companion', {
            method: 'POST', body: JSON.stringify(input), signal
        })
    }

    /** 小哈的运行记录，存在本机 Hub（见 companion/journal.ts）。 */
    async getCompanionJournal<E>(from: number, to: number): Promise<{ entries: E[] }> {
        return await this.request(`/api/companion/journal?from=${from}&to=${to}`, { cache: 'no-store' })
    }

    async saveCompanionJournal<E>(entries: E[]): Promise<{ saved: number }> {
        return await this.request('/api/companion/journal', { method: 'POST', body: JSON.stringify({ entries }) })
    }

    async clearCompanionJournal(): Promise<{ deleted: number }> {
        return await this.request('/api/companion/journal', { method: 'DELETE' })
    }

    /**
     * The brain room (Gemini cerebellum + Matemind brain) on this Hub: /api/voice/room, live-token, brain*.
     * Same login and token refresh as every other call, but the caller reads the status itself (410 closed, 429 busy).
     */
    voiceRoomFetch = async (path: string, init: RequestInit): Promise<Response> => {
        try {
            return await this.fetchAuthorized(path, init)
        } catch (error) {
            if (error instanceof ApiError) return new Response(null, { status: error.status })
            throw error
        }
    }

    async getDictationStatus(): Promise<{ available: boolean; model?: string; segmentSeconds?: number }> {
        return await this.request('/api/voice/dictation')
    }

    /**
     * One recorder chunk of a segmented dictation. The service turns the audio into text about
     * every few seconds while recording; the final chunk returns the whole text.
     * `stream: true` in the reply confirms the service took it as a segment.
     */
    async sendDictationChunk(
        streamId: string,
        seq: number,
        chunk: Blob,
        options?: { final?: boolean; cancel?: boolean; hotwords?: string[] }
    ): Promise<{ stream?: boolean; text?: string }> {
        const params = new URLSearchParams({ stream: streamId, seq: String(seq) })
        if (options?.final) params.set('final', '1')
        if (options?.cancel) params.set('cancel', '1')
        const hotwords = options?.hotwords?.filter(Boolean) ?? []
        if (seq === 0 && hotwords.length > 0) params.set('hotwords', hotwords.join(','))
        return await this.request(`/api/voice/transcribe?${params.toString()}`, {
            method: 'POST',
            headers: { 'content-type': chunk.type || 'application/octet-stream' },
            body: chunk
        })
    }

    async transcribeAudio(audio: Blob, options?: { hotwords?: string[]; signal?: AbortSignal }): Promise<{ text: string; audioSeconds?: number }> {
        const hotwords = options?.hotwords?.filter(Boolean) ?? []
        const query = hotwords.length > 0 ? `?hotwords=${encodeURIComponent(hotwords.join(','))}` : ''
        return await this.request(`/api/voice/transcribe${query}`, {
            method: 'POST',
            headers: { 'content-type': audio.type || 'application/octet-stream' },
            signal: options?.signal,
            body: audio
        })
    }

    async fetchVoiceToken(options?: { customAgentId?: string; customApiKey?: string }): Promise<{
        allowed: boolean
        token?: string
        agentId?: string
        error?: string
    }> {
        return await this.request('/api/voice/token', {
            method: 'POST',
            body: JSON.stringify(options || {})
        })
    }
}
