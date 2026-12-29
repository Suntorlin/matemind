import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { MATEMIND_TOOL_NAMES } from '@matemind/protocol/matemindProtocol'

const hub = vi.hoisted(() => ({
    calls: [] as Array<{ path: string; body?: unknown }>,
    whoami: null as null | { tools: string[] } | Error,
    guard: null as null | Error,
}))

const { HubProtocolErrorMock } = vi.hoisted(() => ({
    HubProtocolErrorMock: class extends Error {
        constructor(message: string, readonly code: string, readonly next: string, readonly status: number) { super(message) }
    }
}))
const HubProtocolError = HubProtocolErrorMock

vi.mock('@/api/hubHttp', async () => {
    return {
        HubProtocolError: HubProtocolErrorMock,
        requestHubJson: async (path: string, init?: RequestInit) => {
            const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
            hub.calls.push({ path, body })
            if (path.startsWith('/api/protocol/whoami?brief=1')) {
                if (hub.whoami instanceof Error) throw hub.whoami
                return hub.whoami ?? {}
            }
            if (path === '/api/protocol/guard') {
                if (hub.guard) throw hub.guard
                return { ok: true }
            }
            if (path === '/api/schedules') return { schedule: { id: 's1', name: 'n', spec: { kind: 'manual' }, timezone: 'UTC', enabled: true } }
            if (path.startsWith('/api/reports')) return { report: { id: 'R1', publicShareUrl: `https://r.example.com/share/r/${'a'.repeat(24)}` } }
            return {}
        }
    }
})

import { startHappyServer } from './startHappyServer'
import { V2_LINE_TOOLS } from '@/mcp/v2LineTools'

const GONE = new Set(['log', 'find', 'get', 'stats', 'spawn', 'clone_end', 'task_escalate', 'scheduled_run_done', 'schedule_create', 'schedule_update', 'task_draft_submit', 'review_loop_worker_submit', 'review_loop_reviewer_submit', 'task_plan_submit', 'subtask_done', 'task_decision_answer', 'task_integrated', 'task_review_submit'])
const EXPECTED = [...new Set([...MATEMIND_TOOL_NAMES.filter((n) => !GONE.has(n)), ...V2_LINE_TOOLS])].sort()

const v2Calls: Array<{ tool: string; body: any }> = []
const fakeClient = {
    sessionId: 'sess-1',
    lineIdentity: () => ({ sessionId: 'sess-1', lineId: 'L1', bindingVersion: 2, roundId: 'r1' }),
    callV2Tool: async (tool: string, body: any) => {
        v2Calls.push({ tool, body })
        if (tool === 'send') return { status: 200, body: { thread: 't1', queue_ids: ['q1'], line_id: 'L1' } }
        if (tool === 'log') return { status: 200, body: { ok: true, issue_id: 'is_1' } }
        if (tool === 'find') return { status: 200, body: { items: [{ ref: 'report/r1', title: 'weekly', state: null }] } }
        if (tool === 'get') return { status: 200, body: { ref: 'report/r1', detail: { title: 'weekly' } } }
        if (tool === 'line_update') return { status: 403, body: { ok: false, code: 'forbidden', message: 'You cannot pause this line.' } }
        return { status: 200, body: {} }
    },
    getCurrentSummaryText: () => null,
    sendClaudeSessionMessage: () => {}
}

async function connect(on = {}) {
    const server = await startHappyServer(fakeClient as any, on)
    const client = new Client({ name: 'test', version: '1.0.0' }, { capabilities: {} })
    await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
    return { server, client }
}

describe('Matemind MCP server', () => {
    const open: Array<{ stop: () => void }> = []
    afterEach(() => {
        for (const server of open.splice(0)) server.stop()
        hub.calls.length = 0
        v2Calls.length = 0
        hub.whoami = null
        hub.guard = null
    })

    it('registers the v2 line tools and the kept registry tools, and sends the instructions on connect', async () => {
        hub.whoami = new Error('hub down')
        const { server, client } = await connect()
        open.push(server)
        expect(client.getInstructions()).toContain('Do not read the Matemind source code')
        const { tools } = await client.listTools()
        expect(tools.map((tool) => tool.name).sort()).toEqual(EXPECTED)
        expect(server.toolNames.sort()).toEqual(EXPECTED)
        for (const gone of ['spawn', 'task_escalate', 'subtask_done', 'clone_end', 'scheduled_run_done']) expect(server.toolNames).not.toContain(gone)
        const lineUpdate = tools.find((t) => t.name === 'line_update')!
        expect(lineUpdate.inputSchema.type).toBe('object')
    })

    it('lists only the tools the hub gives this role', async () => {
        hub.whoami = { tools: ['whoami', 'line_open', 'send', 'report_create'] }
        const { server, client } = await connect()
        open.push(server)
        const { tools } = await client.listTools()
        // The v2 line tools stay whatever the v1 role list says: the hub checks them by line.
        expect(tools.map((tool) => tool.name).sort()).toEqual([...new Set(['report_create', ...V2_LINE_TOOLS])].sort())
    })

    it('says that a report was made or changed, with its link', async () => {
        const made: Array<string | null> = []
        const { server, client } = await connect({ onReport: (url: string | null) => made.push(url) })
        open.push(server)
        for (const [name, args] of [['report_create', { title: 't', markdown: 'x' }], ['report_update', { report_id: 'R1', markdown: 'y' }]] as const) {
            await client.callTool({ name, arguments: args })
        }
        await client.callTool({ name: 'report_create_share', arguments: { report_id: 'R1' } })
        expect(made).toEqual([1, 2].map(() => `https://r.example.com/share/r/${'a'.repeat(24)}`))
    })

    it('passes a v2 refusal on with its code', async () => {
        const { server, client } = await connect()
        open.push(server)
        const result = await client.callTool({ name: 'line_update', arguments: { op: 'pause', line_id: 'L9' } }) as { isError: boolean; content: Array<{ text: string }> }
        expect(result.isError).toBe(true)
        expect(result.content[0]!.text).toContain('line_update refused (forbidden)')
        const body = v2Calls.find((call) => call.tool === 'line_update')!.body as Record<string, unknown>
        expect(body).toMatchObject({ op: 'pause', line_id: 'L9', reason: 'paused by the agent' })
        expect(String(body.request_id)).toMatch(/^auto-/)
    })

    it('sends with the session id of this session', async () => {
        const { server, client } = await connect()
        open.push(server)
        const result = await client.callTool({ name: 'send', arguments: { to: 'xiaoha', text: 'hi' } }) as { content: Array<{ text: string }> }
        expect(result.content[0]!.text).toContain('thread=t1')
        const sent = v2Calls.filter((call) => call.tool === 'send')
        expect(sent[0]?.body).toMatchObject({ to: 'xiaoha', kind: 'tell', text: 'hi' })
        // The same call in the same round reuses its request id (a retry runs once on the hub).
        await client.callTool({ name: 'send', arguments: { to: 'xiaoha', text: 'hi' } })
        const again = v2Calls.filter((call) => call.tool === 'send')
        expect((again[1]!.body as any).request_id).toBe((sent[0]!.body as any).request_id)
    })

    it('log, find and get go to the v2 hub tools (they are v1-gone, the v2 session needs them)', async () => {
        const { server, client } = await connect()
        open.push(server)
        const text = async (name: string, args: Record<string, unknown>) =>
            ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text
        expect(await text('log', { kind: 'issue_open', text: 'x' })).toBe('Logged. issue is_1')
        expect(await text('find', { kind: 'report' })).toBe('- report/r1 weekly')
        expect(await text('get', { ref: 'report/r1' })).toContain('"title": "weekly"')
        expect(v2Calls.find((c) => c.tool === 'log')!.body).toMatchObject({ kind: 'issue_open', text: 'x' })
        expect(String((v2Calls.find((c) => c.tool === 'log')!.body as any).request_id)).toMatch(/^auto-/)
        expect(v2Calls.some((c) => c.tool === 'find') && v2Calls.some((c) => c.tool === 'get')).toBe(true)
    })
})
