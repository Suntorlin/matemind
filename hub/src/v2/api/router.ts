/**
 * v2 HTTP router built from the V2_ROUTES table. Each context registers handlers for the
 * route names it owns; the router validates query/body with the contract
 * schemas and maps Refusal codes to HTTP statuses. A route with no handler answers 501.
 */
import { Hono } from 'hono'
import type { z } from 'zod'
import { API_V2_BASE, V2_ROUTES, type Refusal, type RefusalCode, type V2RouteName } from '@matemind/protocol/v2'
import { MIN_COMPRESS_BYTES, etagMatches, negotiateEncoding, weakEtag } from '../../web/compression'
import type { Changes } from '../kernel/changes'

type Def<N extends V2RouteName> = (typeof V2_ROUTES)[N]
type In<N extends V2RouteName, K extends 'query' | 'body'> = Def<N> extends { [P in K]: infer S extends z.ZodTypeAny } ? z.output<S> : undefined

export interface HandlerInput<N extends V2RouteName> {
    params: Record<string, string>
    query: In<N, 'query'>
    body: In<N, 'body'>
    raw: Request
}

export type V2Handler<N extends V2RouteName> = (input: HandlerInput<N>) => Promise<z.input<Def<N>['response']> | Refusal>

/** Answers at once, from the database: no promise, so that every table it reads is seen (kernel/changes.ts). */
export type V2Reader<N extends V2RouteName> = (input: Omit<HandlerInput<N>, 'raw' | 'body'>) => z.input<Def<N>['response']> | Refusal

/** bytes: null when the answer is too large to be kept. */
interface Prepared { bytes: Uint8Array<ArrayBuffer> | null; etag: string; gzip?: Uint8Array<ArrayBuffer> | null }

/**
 * Of a larger answer only the etag is kept: 304 is still said at once, the text is made again. Only the page of a report with its
 * pictures is that large (9 MB). 64 MB of such pages took 360 MB from the system: the blocks of the ones that went out were too
 * small or too large for the next ones.
 */
const KEEP_BYTES = 1024 * 1024

const isRefusal = (out: unknown): out is Refusal => !!out && typeof out === 'object' && 'ok' in out && out.ok === false

const answerHeaders = (etag: string) => new Headers({ 'Content-Type': 'application/json', ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Accept-Encoding' })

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
    private readonly readers = new Map<V2RouteName, V2Reader<V2RouteName>>()

    /** kept: where the answers of `read` routes are kept, and the clock their times are told in. Without it they are made anew each time. */
    constructor(private readonly kept: { changes: Changes; now: () => number } | null = null) {}

    /**
     * A GET route whose answer depends only on its input and the database. The finished answer is kept until a table it was
     * read from changes, and 304 is said without making it again. What else it depends on (time, a file) it tells with
     * `changes.until`.
     */
    read<N extends V2RouteName>(name: N, reader: V2Reader<N>): this {
        this.readers.set(name, reader as unknown as V2Reader<V2RouteName>)
        return this.handle(name, async (input) => reader(input))
    }

    private answerRead(name: V2RouteName, reader: V2Reader<V2RouteName>, input: { params: Record<string, string>; query: unknown }, req: Request): Response {
        // The text of a large answer goes only to who asked for it.
        const once: { bytes?: Uint8Array<ArrayBuffer> } = {}
        const make = (): Prepared | Refusal => {
            const out = reader(input as never)
            if (isRefusal(out)) return out
            const bytes = new TextEncoder().encode(JSON.stringify(out)), etag = weakEtag(bytes)
            if (bytes.byteLength <= KEEP_BYTES) return { bytes, etag }
            once.bytes = bytes
            return { bytes: null, etag }
        }
        const { kept } = this
        // The text, and the packed one, which is kept only when it is smaller.
        let made = kept ? kept.changes.cached(`route ${name} ${JSON.stringify([input.params, input.query])}`, kept.now(), make, (m) => ('bytes' in m && m.bytes ? m.bytes.byteLength * 2 : 0)) : make()
        if ('bytes' in made && etagMatches(req.headers.get('if-none-match'), made.etag)) return new Response(null, { status: 304, headers: answerHeaders(made.etag) })
        // Kept without its text, and this client has another one or none.
        if ('bytes' in made && !made.bytes && !once.bytes) made = make()
        if (!('bytes' in made)) return Response.json(made, { status: REFUSAL_HTTP[made.code] })
        const bytes = (made.bytes ?? once.bytes)!, headers = answerHeaders(made.etag)
        if (bytes.byteLength >= MIN_COMPRESS_BYTES && negotiateEncoding(req.headers.get('accept-encoding'), false) === 'gzip') {
            let gzip = made.gzip
            if (gzip === undefined) {
                const packed = Bun.gzipSync(bytes, { level: 5 })
                gzip = packed.byteLength < bytes.byteLength ? packed : null
                if (made.bytes) made.gzip = gzip
            }
            if (gzip) {
                headers.set('Content-Encoding', 'gzip')
                headers.set('Content-Length', String(gzip.byteLength))
                return new Response(gzip, { headers })
            }
        }
        return new Response(bytes, { headers })
    }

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
                const reader = this.readers.get(name)
                if (reader) return this.answerRead(name, reader, { params: c.req.param() as Record<string, string>, query }, c.req.raw)
                const out = await handler({ params: c.req.param() as Record<string, string>, query, body, raw: c.req.raw } as HandlerInput<V2RouteName>)
                if (isRefusal(out)) return c.json(out, REFUSAL_HTTP[out.code] as 400)
                return c.json(out as object)
            })
        }
    }
}
