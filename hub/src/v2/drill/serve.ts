/**
 * Drill hub entry: the real v2 composition root (bootV2 with every v2 module + drill module)
 * on a test database and a persistent virtual clock, served on 127.0.0.1 with:
 *   /api/v2/*            V2Router (no auth: drill only)
 *   /cli/v2/mcp/:tool    McpRouter (caller from x-matemind-* headers, as the CLI sends them)
 *   /__drill/*           clock, tick, killpoints, snapshot, executor callbacks, write helpers
 * v1 parts (Telegram, socket.io, web assets, auth) are not started: v2 is what the drill tests.
 *
 * Env: MATEMIND_DRILL_DIR, MATEMIND_DRILL_PORT, MATEMIND_DRILL_RUNNER_URL. Run: bun hub/src/v2/drill/serve.ts
 */
import { Database } from 'bun:sqlite'
import { appendFileSync, mkdirSync } from 'node:fs'
import { Hono } from 'hono'
import type { Actor, RoundAck, RoundReady } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { drillRuntime, killpoints, firedHooks } from './module'
import { createDrillClock } from './clock'
import { resolveLines, snapshot, fingerprint, type DrillLines } from './target'

const DIR = process.env.MATEMIND_DRILL_DIR
const PORT = Number(process.env.MATEMIND_DRILL_PORT)
if (!DIR || !PORT || !process.env.MATEMIND_DRILL_RUNNER_URL) throw new Error('serve.ts needs MATEMIND_DRILL_DIR, MATEMIND_DRILL_PORT, MATEMIND_DRILL_RUNNER_URL')

const clock = createDrillClock()

/* ------------------------------------------------------- no external calls */
// Drills must not reach paid APIs or any outside host. Memory boots offline (its own switch);
// on top of that every fetch to a non-local host is refused and written to ledgers/external.jsonl,
// which the chaos runner turns into a failed check.
// MATEMIND_DRILL_MEMORY_ONLINE=1 is only for proving the guard: memory then tries its paid API and the guard must log it.
if (process.env.MATEMIND_DRILL_MEMORY_ONLINE !== '1') process.env.MATEMIND_V2_MEMORY_OFFLINE = '1'
const realFetch = globalThis.fetch
const LOCAL = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (!LOCAL.has(url.hostname)) {
        mkdirSync(`${DIR}/ledgers`, { recursive: true })
        appendFileSync(`${DIR}/ledgers/external.jsonl`, JSON.stringify({ at: clock.now(), host: url.hostname, path: url.pathname }) + '\n')
        throw new Error(`drill: external call blocked (${url.hostname})`)
    }
    return realFetch(input, init)
}) as typeof fetch

/* ------------------------------------------------------------------- boot */
const db = new Database(`${DIR}/v2-drill.db`, { create: true })
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
const app = await bootV2({ db, clock, drill: true })

if (!drillRuntime) throw new Error('drill module did not install')
const rt = drillRuntime
let linesCache: DrillLines | null = null
const usages = () => {
    const u = linesCache?.usages
    if (!u) throw new Error('drill: groups need the lines runtime (usages)')
    return u
}
const lines = () => {
    if (!linesCache) throw new Error('drill: scheduler not resolved')
    return linesCache
}

const web = new Hono()
app.router.mount(web)
app.mcp.mount(web.basePath('/cli') as unknown as Hono)

let ready = false
const SYSTEM: Actor = { kind: 'system', component: 'drill' }
const USER: Actor = { kind: 'user' }

/** Mirror the fake runner's session states into the scheduler's presence (what the socket layer does live). */
async function syncPresence() {
    await rt.liveness.refresh()
}
async function settleEffects() {
    await syncPresence()
    await lines().drain()
}
/**
 * CLI callbacks (ack, ready, replaced, reconnect) answer after their own effects, but do not wait without end for
 * unrelated sends in flight: the socket layer does not either. Scenario 21c holds an inject answer back while the
 * CLI's ack and ready arrive; a plain drain() would make that ack wait for the held inject. In a normal run the
 * drain finishes in milliseconds, so the cap never matters.
 */
const CALLBACK_DRAIN_CAP_MS = 500
async function callback(fn: () => unknown): Promise<unknown> {
    await syncPresence()
    return call(fn, CALLBACK_DRAIN_CAP_MS)
}
/** Wrap a scheduler call: refusals come back as { ok:false, code } with HTTP 200 so the harness can assert them. */
async function call(fn: () => unknown, drainCapMs?: number): Promise<unknown> {
    try {
        const out = await fn()
        if (drainCapMs === undefined) await settleEffects()
        else {
            await syncPresence()
            await Promise.race([lines().drain(), new Promise((r) => setTimeout(r, drainCapMs))])
        }
        return out ?? { ok: true }
    } catch (e) {
        const r = e as { code?: string; message?: string; next?: string }
        if (r && typeof r.code === 'string') return { ok: false, code: r.code, message: r.message, next: r.next }
        throw e
    }
}
async function mcp(tool: string, actor: Actor, input: unknown) {
    await syncPresence()
    const res = await app.mcp.call(tool, actor, input)
    await settleEffects()
    return res.body as Record<string, unknown>
}
/** User writes go through the real V2 routes (no auth in the drill hub). */
async function api(method: string, path: string, body: unknown): Promise<Record<string, any>> {
    await syncPresence()
    const res = await web.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const j = (await res.json().catch(() => ({ ok: false, code: 'unavailable', message: `HTTP ${res.status}` }))) as Record<string, any>
    await settleEffects()
    if (res.status >= 400 && j.ok !== false) return { ok: false, code: 'unavailable', message: `HTTP ${res.status}` }
    return j
}
const asActor = (a: { kind: string; lineId?: string; sessionId?: string; bindingVersion?: number }): Actor =>
    a.kind === 'line' ? ({ kind: 'line', lineId: a.lineId, sessionId: a.sessionId, bindingVersion: a.bindingVersion } as Actor) : a.kind === 'user' ? USER : SYSTEM

type Body = Record<string, any>
const routes: Record<string, (b: Body) => Promise<unknown>> = {
    '/__drill/health': async () => ({ ok: ready, pid: process.pid, impl: 'v2', scheduler: linesCache ? 'kernel.scheduler' : null, hooks: [...firedHooks] }),
    '/__drill/clock': async () => ({ now: clock.now() }),
    '/__drill/clock/advance': async (b) => ({ now: clock.advance(Number(b.ms)) }),
    '/__drill/tick': async () => {
        const before = fingerprint(db)
        await syncPresence()
        await app.tick(clock.now())
        await settleEffects()
        const after = fingerprint(db)
        return { moved: before === after ? 0 : 1 }
    },
    '/__drill/recover': async () => call(() => lines().recover()),
    '/__drill/killpoint': async (b) => {
        killpoints.set(`${b.name}:${b.when}`, { once: b.once !== false })
        return { ok: true }
    },
    '/__drill/state': async () => snapshot(db, app.kernel, linesCache),
    // ---- executor callbacks (the fake runner plays the CLI)
    '/__drill/executor/ack': async (b) => callback(() => lines().onRoundAck({ sessionId: b.sessionId, roundId: b.roundId, bindingVersion: b.bindingVersion, state: b.state } as RoundAck)),
    // executedTools passes through as sent: missing means "don't know" (contract .26.13), never false.
    '/__drill/executor/ready': async (b) =>
        callback(() => lines().onReady({ sessionId: b.sessionId, roundId: b.roundId, bindingVersion: b.bindingVersion, outcome: b.outcome, turnMessageId: b.turnMessageId, executedTools: b.executedTools } as RoundReady)),
    // No meta: "don't know" counts as tools run (meta.executedTools is a required boolean; same as connectV1).
    '/__drill/executor/replaced': async (b) => callback(() => lines().onSessionReplaced(b.from, b.to, b.reason, b.meta ?? { executedTools: true })),
    '/__drill/executor/reconnect': async (b) => callback(() => lines().onRunnerReconnect(b.machineId, b.alive, typeof b.snapshotAt === 'number' ? b.snapshotAt : undefined)),
    // ---- writes. Line callers go through the real MCP router (the CLI path); user/system go to the scheduler.
    '/__drill/api/bootstrap_main': async (b) => {
        const open = lines().open.bind(lines())
        const r = (await call(() =>
            open(SYSTEM, { kind: 'main', requestId: b.requestId, parentId: null, upstream: 'system', employeeId: b.employeeId ?? `drill-${b.requestId}`, slotKey: 'main', title: 'drill main', placement: { agent: 'drill', machineId: b.machineId ?? 'm1' } }),
        )) as Body
        return r.ok === false ? r : { ok: true, lineId: r.lineId }
    },
    '/__drill/api/open': async (b) => {
        const r = await mcp('line_open', asActor(b.actor), {
            kind: b.kind,
            title: 'drill line',
            brief: b.brief,
            parent: b.parentId,
            placement: { agent: 'drill', machineId: b.machineId ?? 'm1' },
            request_id: b.requestId,
        })
        return r.ok === false ? r : { ok: true, lineId: r.line_id }
    },
    '/__drill/api/post': async (b) => {
        const actor = asActor(b.actor)
        const kind = b.kind === 'message' ? 'tell' : b.kind
        if (actor.kind !== 'line') {
            const r = await api('POST', '/api/v2/compose', { text: b.text, attachmentIds: [], to: { kind: 'line', lineId: b.to }, requestId: b.requestId })
            return r.ok === false ? r : { ok: true, queueIds: r.queueIds }
        }
        const deadline_minutes = b.deadlineAt ? Math.max(1, Math.ceil((b.deadlineAt - clock.now()) / 60_000)) : undefined
        const r = await mcp('send', actor, { to: `line/${b.to}`, kind, text: b.text, deadline_minutes, request_id: b.requestId })
        return r.ok === false ? r : { ok: true, queueIds: r.queue_ids, lineId: r.line_id }
    },
    '/__drill/api/answer': async (b) => {
        const r = await mcp('send', asActor(b.actor), { to: `line/${b.thread}`, kind: 'result', thread: b.thread, text: b.text, request_id: b.requestId })
        return r.ok === false ? r : { ok: true }
    },
    '/__drill/api/deliver': async (b) => {
        const r = await mcp('line_deliver', asActor(b.actor), { line_id: b.lineId, kind: b.kind ?? 'result', text: b.text, request_id: b.requestId })
        return r.ok === false ? r : { ok: true, deliveryId: r.delivery_id }
    },
    '/__drill/api/pause': async (b) => {
        const r = await api('POST', `/api/v2/lines/${b.lineId}/update`, { op: 'pause', reason: 'drill', force: !!b.force, ...(b.untilAt ? { until: b.untilAt } : {}), requestId: b.requestId })
        if (r.ok === false) return r
        const hold = db.query('SELECT id FROM line_pause_holds WHERE line_id=? AND released_at IS NULL ORDER BY started_at DESC LIMIT 1').get(b.lineId) as { id: string } | null
        return { ok: true, holdId: hold?.id ?? null }
    },
    '/__drill/api/resume': async (b) => {
        const lineId = (db.query('SELECT line_id FROM line_pause_holds WHERE id=?').get(b.holdId) as { line_id: string } | null)?.line_id
        const r = await api('POST', `/api/v2/lines/${lineId}/update`, { op: 'resume', holdId: b.holdId, requestId: b.requestId })
        return r.ok === false ? r : { ok: true }
    },
    '/__drill/api/raw': async (b) => {
        await syncPresence()
        const init: RequestInit = { method: b.method ?? 'GET', headers: { 'content-type': 'application/json' } }
        if (b.body !== undefined && init.method !== 'GET') init.body = JSON.stringify(b.body)
        const res = await web.request(b.path, init)
        const body = await res.json().catch(() => null)
        await settleEffects()
        return { status: res.status, body }
    },
    // ---- groups (lines usages). The mirror log records where each group write landed.
    '/__drill/api/group/ensure': async (b) => ({ ok: true, chatLineId: await usages().ensureChat(b.groupId, b.title) }),
    '/__drill/api/group/join': async (b) => {
        const chatLineId = await usages().ensureChat(b.groupId)
        usages().joinChat(chatLineId, b.lineId)
        return { ok: true, chatLineId }
    },
    '/__drill/api/group/post': async (b) =>
        call(async () => ({ ok: true, ...(await usages().chatPost({ groupId: b.groupId, messageId: b.messageId, text: b.text, mentions: b.mentions, senderLabel: 'drill user' })) })),
    '/__drill/api/group/say': async (b) => {
        const r = await mcp('send', asActor(b.actor), { to: `group/${b.groupId}`, kind: 'tell', text: b.text, request_id: b.requestId })
        return r.ok === false ? r : { ok: true, queueIds: r.queue_ids }
    },
    // The runner connection reports machine state in production (syncEngine / connectV1); the drill does it here.
    '/__drill/machine': async (b) => {
        app.kernel.events.append({ type: 'machine_state', lineId: null, data: { machineId: String(b.machineId), online: !!b.online }, actor: 'system:drill', dedupeKey: null, at: clock.now() } as never)
        await settleEffects()
        return { ok: true }
    },
    '/__drill/api/line': async (b) => ({
        line: db.query('SELECT * FROM work_lines WHERE id=?').get(b.lineId),
        binding: db.query('SELECT session_id, version FROM line_bindings WHERE line_id=? AND unbound_at IS NULL').get(b.lineId),
    }),
}

Bun.serve({
    port: PORT,
    hostname: '127.0.0.1',
    async fetch(req) {
        const p = new URL(req.url).pathname
        const route = routes[p]
        if (!route) return web.fetch(req)
        if (!ready && p !== '/__drill/health') return Response.json({ error: 'starting' }, { status: 503 })
        try {
            const body = req.method === 'POST' ? ((await req.json().catch(() => ({}))) as Body) : {}
            return Response.json((await route(body)) ?? { ok: true })
        } catch (e) {
            console.error('[drill] route failed', p, e)
            return Response.json({ error: String(e) }, { status: 500 })
        }
    },
})

// Startup recovery (plan §3 recovery table), then accept traffic.
linesCache = await resolveLines(app.kernel)
linesCache.usages?.onGroupSay((e) => {
    mkdirSync(`${DIR}/ledgers`, { recursive: true })
    appendFileSync(`${DIR}/ledgers/mirror.jsonl`, JSON.stringify({ t: clock.now(), groupId: e.groupId, fromLineId: e.fromLineId, text: e.text, requestId: e.requestId }) + '\n')
})
await syncPresence()
try {
    await lines().recover()
    await lines().drain()
} catch (e) {
    console.error('[drill] recover failed', e)
}
ready = true
console.log(`v2 drill hub ready ${PORT} pid ${process.pid}`)
