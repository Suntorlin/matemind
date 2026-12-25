/**
 * v2 HTTP router built from the V2_ROUTES table. Each context registers handlers for the
 * route names it owns; the router validates query/body with the contract
 * schemas and maps Refusal codes to HTTP statuses. A route with no handler answers 501.
 */
import { Hono } from 'hono'
import type { z } from 'zod'
import { API_V2_BASE, V2_ROUTES, type Refusal, type RefusalCode, type V2RouteName } from '@matemind/protocol/v2'

type Def<N extends V2RouteName> = (typeof V2_ROUTES)[N]
type In<N extends V2RouteName, K extends 'query' | 'body'> = Def<N> extends { [P in K]: infer S extends z.ZodTypeAny } ? z.output<S> : undefined

export interface HandlerInput<N extends V2RouteName> {
    params: Record<string, string>
    query: In<N, 'query'>
    body: In<N, 'body'>
    raw: Request
}

export type V2Handler<N extends V2RouteName> = (input: HandlerInput<N>) => Promise<z.input<Def<N>['response']> | Refusal>

export const REFUSAL_HTTP: { readonly [C in RefusalCode]: number } = {
    not_found: 404,
    forbidden: 403,
    stale_binding: 409,
    invalid_transition: 409,
    paused: 409,
    conflict: 409,
    depth_exceeded: 422,
    invalid_input: 400,
    rate_limited: 429,
    unavailable: 503,
    no_supervisor: 409,
    idempotency_conflict: 409,
}

export class V2Router {
    private readonly handlers = new Map<V2RouteName, V2Handler<V2RouteName>>()

    handle<N extends V2RouteName>(name: N, handler: V2Handler<N>): this {
        if (this.handlers.has(name)) throw new Error(`v2 route already handled: ${name}`)
        this.handlers.set(name, handler as unknown as V2Handler<V2RouteName>)
        return this
    }

    private readonly raws: { method: string; path: string; handler: (req: Request) => Response | Promise<Response> }[] = []

    /** Non-JSON routes (SSE, downloads) under API_V2_BASE. Path is relative, e.g. SSE_V2_PATH. */
    raw(method: 'GET' | 'POST', path: string, handler: (req: Request) => Response | Promise<Response>): this {
        this.raws.push({ method, path, handler })
        return this
    }

    unhandled(): V2RouteName[] {
        return (Object.keys(V2_ROUTES) as V2RouteName[]).filter((n) => !this.handlers.has(n))
    }

    /**
     * Call a route from inside the hub, as the page would: same handler, no HTTP. For a context that
     * builds on another one's route (plan → compose) without importing its internals. `input` is
     * already in the parsed shape. Answers `unavailable` when no module handles the route.
     */
    async invoke<N extends V2RouteName>(name: N, input: Partial<Pick<HandlerInput<N>, 'params' | 'query' | 'body'>> = {}): Promise<z.input<Def<N>['response']> | Refusal> {
        const handler = this.handlers.get(name) as V2Handler<N> | undefined
        if (!handler) return { ok: false, code: 'unavailable', message: `not implemented: ${name}` }
        return handler({ params: {}, query: undefined, body: undefined, raw: new Request('http://hub.internal/'), ...input } as HandlerInput<N>)
    }

    /** Mount on a Hono app under API_V2_BASE. Auth middleware is applied by the caller. */
    mount(app: Hono): void {
        for (const r of this.raws) app.on(r.method, API_V2_BASE + r.path, (c) => r.handler(c.req.raw))
        // Static paths before parameterised ones, so /memory/book is not taken by /memory/:id.
        const params = (n: V2RouteName) => (V2_ROUTES[n].path.match(/:/g) ?? []).length
        const ordered = (Object.keys(V2_ROUTES) as V2RouteName[]).sort((a, b) => params(a) - params(b))
        for (const name of ordered) {
            const def = V2_ROUTES[name] as { method: string; path: string; query?: z.ZodTypeAny; body?: z.ZodTypeAny }
            app.on(def.method, API_V2_BASE + def.path, async (c) => {
                const handler = this.handlers.get(name)
                if (!handler) return c.json({ ok: false, code: 'unavailable', message: `not implemented: ${name}` }, 501)
                let query: unknown = undefined
                let body: unknown = undefined
                if (def.query) {
                    const q = def.query.safeParse(c.req.query())
                    if (!q.success) return c.json({ ok: false, code: 'invalid_input', message: q.error.message }, 400)
                    query = q.data
                }
                if (def.body) {
                    const b = def.body.safeParse(await c.req.json().catch(() => undefined))
                    if (!b.success) return c.json({ ok: false, code: 'invalid_input', message: b.error.message }, 400)
                    body = b.data
                }
                const out = await handler({ params: c.req.param() as Record<string, string>, query, body, raw: c.req.raw } as HandlerInput<V2RouteName>)
                if (out && typeof out === 'object' && 'ok' in out && out.ok === false) {
                    const r = out as Refusal
                    return c.json(r, REFUSAL_HTTP[r.code] as 400)
                }
                return c.json(out as object)
            })
        }
    }
}
