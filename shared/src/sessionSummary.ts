import type { ModelMode } from './modes'
import type { Session, SessionGuard, WorktreeMetadata } from './schemas'

export type SessionSummaryMetadata = {
    name?: string
    path: string
    machineId?: string
    tags?: string[]
    model?: string
    thinkEffort?: string
    serviceTier?: string
    collaborationMode?: string
    summary?: { text: string; short?: string }
    flavor?: string | null
    worktree?: WorktreeMetadata
    /** The digital employee this session belongs to; the web filters a session list per employee with it. */
    employeeId?: string
}

export type SessionSummary = {
    id: string
    createdAt: number
    active: boolean
    thinking: boolean
    activeAt: number
    updatedAt: number
    metadata: SessionSummaryMetadata | null
    todoProgress: { completed: number; total: number } | null
    pendingRequestsCount: number
    /** Of the pending requests, how many are questions to the user (AskUserQuestion / request_user_input). */
    pendingQuestionsCount?: number
    modelMode?: ModelMode
    guard?: SessionGuard
}

export function toSessionSummary(session: Session): SessionSummary {
    const pendingRequestsCount = session.agentState?.requests ? Object.keys(session.agentState.requests).length : 0
    const pendingQuestionsCount = session.agentState?.requests
        ? Object.values(session.agentState.requests).filter((request) => isQuestionRequestTool((request as { tool?: unknown }).tool)).length
        : 0

    const metadata: SessionSummaryMetadata | null = session.metadata ? {
        name: session.metadata.name,
        path: session.metadata.path,
        machineId: session.metadata.machineId ?? undefined,
        tags: session.metadata.tags,
        model: session.metadata.model,
        thinkEffort: session.metadata.thinkEffort,
        serviceTier: session.metadata.serviceTier,
        collaborationMode: session.metadata.collaborationMode,
        summary: session.metadata.summary
            ? { text: session.metadata.summary.text, ...(session.metadata.summary.short ? { short: session.metadata.summary.short } : {}) }
            : undefined,
        flavor: session.metadata.flavor ?? null,
        worktree: session.metadata.worktree,
        employeeId: session.metadata.employeeId
    } : null

    const todoProgress = session.todos?.length ? {
        completed: session.todos.filter(t => t.status === 'completed').length,
        total: session.todos.length
    } : null

    return {
        id: session.id,
        createdAt: session.createdAt,
        active: session.active,
        thinking: session.thinking,
        activeAt: session.activeAt,
        updatedAt: session.updatedAt,
        metadata,
        todoProgress,
        pendingRequestsCount,
        pendingQuestionsCount,
        modelMode: session.modelMode,
        guard: session.guard
    }
}

/** A pending request that asks the user a question, not for permission. */
export function isQuestionRequestTool(tool: unknown): boolean {
    if (typeof tool !== 'string') return false
    const normalized = tool.trim().toLowerCase()
    return normalized === 'askuserquestion' || normalized === 'ask_user_question'
        || normalized === 'request_user_input' || normalized === 'requestuserinput'
}
