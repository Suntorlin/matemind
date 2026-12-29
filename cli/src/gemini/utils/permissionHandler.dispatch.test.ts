import { describe, expect, it, vi } from 'vitest'
import type { AgentBackend, PermissionRequest } from '@/agent/types'
import { DISPATCH_ONLY_REJECT_REASON, GeminiPermissionHandler, isWorkRequest } from './permissionHandler'

function request(kind: string | undefined, title: string, id = `call-${Math.random()}`): PermissionRequest {
    return {
        id, sessionId: 's1', toolCallId: id, title, kind, rawInput: {},
        options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' }
        ]
    }
}

function setup(dispatchOnly: boolean) {
    let onRequest: ((request: PermissionRequest) => void) | null = null
    const responses: Array<{ id: string; outcome: unknown }> = []
    const backend = {
        onPermissionRequest: (handler: (request: PermissionRequest) => void) => { onRequest = handler },
        respondToPermission: vi.fn(async (_sessionId: string, req: PermissionRequest, outcome: unknown) => { responses.push({ id: req.id, outcome }) })
    } as unknown as AgentBackend
    let state: Record<string, unknown> = { requests: {}, completedRequests: {} }
    const client = {
        rpcHandlerManager: { registerHandler: () => {} },
        updateAgentState: (update: (current: Record<string, unknown>) => Record<string, unknown>) => { state = update(state) }
    }
    new GeminiPermissionHandler(client as never, backend, () => 'read-only', () => dispatchOnly)
    return { ask: (req: PermissionRequest) => onRequest!(req), responses, state: () => state }
}

describe('Gemini dispatch-only main session', () => {
    it('counts edits and commands as work, reads and Matemind tools not', () => {
        expect(isWorkRequest({ kind: 'edit' }, 'WriteFile')).toBe(true)
        expect(isWorkRequest({ kind: 'execute' }, 'Shell')).toBe(true)
        expect(isWorkRequest({ kind: 'delete' }, 'x')).toBe(true)
        expect(isWorkRequest({ kind: 'read' }, 'ReadFile')).toBe(false)
        expect(isWorkRequest({ kind: 'search' }, 'Grep')).toBe(false)
        expect(isWorkRequest({ kind: 'other' }, 'matemind report_create')).toBe(false)
        expect(isWorkRequest({}, 'run_shell_command')).toBe(true)
        expect(isWorkRequest({}, 'mcp__matemind__report_create')).toBe(false)
        expect(isWorkRequest({}, 'read_file')).toBe(false)
    })

    it('refuses a work request at once and lets a read through', async () => {
        const h = setup(true)
        h.ask(request('execute', 'Shell', 'cmd-1'))
        h.ask(request('read', 'ReadFile', 'read-1'))
        await vi.waitFor(() => expect(h.responses).toHaveLength(2))
        expect(h.responses).toContainEqual({ id: 'cmd-1', outcome: { outcome: 'selected', optionId: 'no' } })
        expect(h.responses).toContainEqual({ id: 'read-1', outcome: { outcome: 'selected', optionId: 'yes' } })
        const completed = h.state().completedRequests as Record<string, { status: string; reason?: string }>
        expect(completed['cmd-1']).toMatchObject({ status: 'denied', reason: DISPATCH_ONLY_REJECT_REASON })
    })

    it('leaves other sessions as before: a work request waits for the user in read-only mode', async () => {
        const h = setup(false)
        h.ask(request('edit', 'WriteFile', 'edit-1'))
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(h.responses).toHaveLength(0)
        expect(Object.keys(h.state().requests as object)).toContain('edit-1')
    })
})
