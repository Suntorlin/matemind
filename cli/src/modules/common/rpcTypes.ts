import type { ClaudeAccountSelection } from '@matemind/protocol/schemas'

export interface SpawnSessionOptions {
    claudeAccount?: ClaudeAccountSelection
    machineId?: string
    directory: string
    sessionId?: string
    resumeSessionId?: string
    /** Existing Claude account whose transcript is being resumed; runner copies the transcript before launch. */
    sourceClaudeAccountId?: string
    /** With resumeSessionId. 'message': Claude starts with the first message (and its system prompt), not before; nothing is said in the user's name. */
    resumeWhen?: 'message'
    approvedNewDirectoryCreation?: boolean
    agent?: 'claude' | 'codex' | 'cursor' | 'gemini' | 'opencode'
    model?: string
    thinkEffort?: 'auto' | 'low' | 'medium' | 'high' | 'max' | 'xhigh' | 'ultra' | 'persistent'
    serviceTier?: 'fast' | 'flex'
    yolo?: boolean
    token?: string
    sessionType?: 'simple' | 'worktree'
    worktreeName?: string
    /** Spawn as this digital employee: the child gets MATEMIND_EMPLOYEE_* env and injects the identity files. */
    employee?: {
        id: string; name: string; home: string; compactThreshold?: number; role?: 'main' | 'clone' | 'worker'; dispatchOnly?: boolean
        /** SOUL, AGENTS and MEMORY from the home machine, when this machine does not hold the home folder. */
        identity?: { soul?: string; agents?: string; memory?: string }
    }
}

export type SpawnSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | { type: 'error'; errorMessage: string }
