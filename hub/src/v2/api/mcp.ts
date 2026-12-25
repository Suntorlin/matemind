/**
 * Hub-side MCP tool router: POST /cli/v2/mcp/:tool (mounted by web/routes/cli.ts after CLI auth). Each context registers the tools it owns.
 * The caller identity comes from x-matemind-line / x-matemind-session / x-matemind-binding-version.
 */
import type { Hono } from 'hono'
import type { z } from 'zod'
import { MCP_V2_TOOLS, type Actor, type McpV2ToolName, type Refusal } from '@matemind/protocol/v2'
import { REFUSAL_HTTP } from './router'

type ToolIn<N extends McpV2ToolName> = z.output<(typeof MCP_V2_TOOLS)[N]['input']>
type ToolOut<N extends McpV2ToolName> = z.input<(typeof MCP_V2_TOOLS)[N]['output']>
export type McpHandler<N extends McpV2ToolName> = (caller: Actor, input: ToolIn<N>) => Promise<ToolOut<N> | Refusal>

export class McpRouter {
    private readonly handlers = new Map<McpV2ToolName, McpHandler<McpV2ToolName>>()
    private sessionResolver: ((sessionId: string) => Actor | null) | null = null

    /**
     * The lines context registers how a session id maps to its line actor. Used when the CLI
     * sends only x-matemind-session (it does not know its line id). A binding-version header that
     * differs from the current binding is passed through, so the scheduler answers stale_binding.
     */
    resolveSessionsWith(fn: (sessionId: string) => Actor | null): void {
        this.sessionResolver = fn
    }

    /** The line a session holds, or null. */
    callerOfSession(sessionId: string): Actor | null {
        return this.sessionResolver?.(sessionId) ?? null
    }

    callerFor(req: Request): Actor | null {
        const direct = callerFromHeaders(req)
        if (direct) return direct
        const sessionId = req.headers.get('x-matemind-session')
        if (!sessionId || !this.sessionResolver) return null
        const actor = this.sessionResolver(sessionId)
        if (!actor || actor.kind !== 'line') return actor
        const v = req.headers.get('x-matemind-binding-version')
        return v !== null && Number.isInteger(Number(v)) ? { ...actor, bindingVersion: Number(v) } : actor
    }

    handle<N extends McpV2ToolName>(tool: N, handler: McpHandler<N>): this {
        if (this.handlers.has(tool)) throw new Error(`v2 tool already handled: ${tool}`)
        this.handlers.set(tool, handler as unknown as McpHandler<McpV2ToolName>)
        return this
    }

    unhandled(): McpV2ToolName[] {
        return (Object.keys(MCP_V2_TOOLS) as McpV2ToolName[]).filter((t) => !this.handlers.has(t))
    }

    async call(tool: string, caller: Actor, rawInput: unknown): Promise<{ status: number; body: unknown }> {
        if (!(tool in MCP_V2_TOOLS)) return { status: 404, body: { ok: false, code: 'not_found', message: `unknown tool ${tool}` } }
        const name = tool as McpV2ToolName
        const handler = this.handlers.get(name)
        if (!handler) return { status: 501, body: { ok: false, code: 'unavailable', message: `not implemented: ${name}` } }
        const parsed = MCP_V2_TOOLS[name].input.safeParse(rawInput)
        if (!parsed.success) return { status: 400, body: { ok: false, code: 'invalid_input', message: parsed.error.message } }
        const out = await handler(caller, parsed.data as never)
        if (out && typeof out === 'object' && 'ok' in out && (out as Refusal).ok === false) {
            const r = out as Refusal
            return { status: REFUSAL_HTTP[r.code], body: r }
        }
        return { status: 200, body: out }
    }

    /**
     * Mount at `${prefix}/v2/mcp/:tool`. Called twice: on the /cli sub-app (prefix '', CLI bearer)
     * and on the web app (prefix '/api', after the web auth middleware), because the CLI's
     * requestHubJson talks to /api.
     */
    mount(app: Hono<any>, resolveCaller: (req: Request) => Actor | null = (req) => this.callerFor(req), prefix = ''): void {
        app.post(`${prefix}/v2/mcp/:tool`, async (c) => {
            const caller = resolveCaller(c.req.raw)
            if (!caller) return c.json({ ok: false, code: 'forbidden', message: 'missing line identity' }, 403)
            const res = await this.call(c.req.param('tool'), caller, await c.req.json().catch(() => ({})))
            return c.json(res.body as object, res.status as 200)
        })
    }
}

/** Line identity headers set by the CLI (see cli/src/v2/mcp/registry.ts LineIdentityHeaders). */
export function callerFromHeaders(req: Request): Actor | null {
    const lineId = req.headers.get('x-matemind-line')
    const sessionId = req.headers.get('x-matemind-session')
    const version = Number(req.headers.get('x-matemind-binding-version'))
    if (!lineId || !sessionId || !Number.isInteger(version) || version < 0) return null
    return { kind: 'line', lineId: lineId as never, sessionId: sessionId as never, bindingVersion: version }
}
