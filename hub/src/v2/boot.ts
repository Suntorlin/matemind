/**
 * v2 composition root. The only place where contexts are wired together.
 * Module owners edit only their own `<ctx>/module.ts`.
 */
import type { Database } from 'bun:sqlite'
import { DEFAULT_NAMESPACE, SSE_V2_PATH, type ClockPort } from '@matemind/protocol/v2'
import { changesOf } from './kernel/changes'
import { v2StreamResponse } from './events/stream'
import { applyV2Migrations } from './db/migrate'
import { V2Router } from './api/router'
import { McpRouter } from './api/mcp'
import { Registry } from './kernel/registry'
import { systemClock } from './kernel/clock'
import { readInstanceFlags, type InstanceFlags } from './kernel/flags'
import { SqlEventLog, SqlInbox, SqlOutbox } from './kernel/sqlPorts'
import type { V2Kernel, V2Module, V2Wiring } from './kernel/ports'
import { eventsModule } from './events/module'
import { inboxModule } from './inbox/module'
import { identityModule } from './identity/module'
import { memoryModule } from './memory/module'
import { linesModule } from './lines/module'
import { getLinesRuntime } from './lines/runtime'
import { monitorModule } from './monitor/module'
import { groupsModule } from './groups/module'
import { createPlanModule } from './plan/module'
import { AttachmentStore } from './lines/attachments'
import { pluginsModule } from './plugins/module'
import { drillModule } from './drill/module'
import { createDeskModule } from './desk/module'
import { deskPorts } from './desk/wiring'
import { tableExists } from './desk/util'

/** Install order matters only for `provide`: providers before consumers. The drill module goes last. */
export const V2_MODULES: readonly V2Module[] = [eventsModule, inboxModule, identityModule, pluginsModule, memoryModule, linesModule, monitorModule, createDeskModule(deskPorts(() => memoryModule.service)), groupsModule, createPlanModule({ describeFiles: (ids) => new AttachmentStore().describe(ids) })]

export interface V2App {
    kernel: V2Kernel
    router: V2Router
    mcp: McpRouter
    ticks: Map<string, (now: number) => Promise<void> | void>
    tick(now?: number): Promise<void>
}

const notProvided = (port: string) =>
    new Proxy({}, { get: () => () => { throw new Error(`v2 port not provided: ${port}`) } })

export async function bootV2(opts: { db: Database; clock?: ClockPort; namespace?: string; drill?: boolean; modules?: readonly V2Module[]; flags?: InstanceFlags }): Promise<V2App> {
    applyV2Migrations(opts.db)
    const clock = opts.clock ?? systemClock
    const namespace = opts.namespace ?? DEFAULT_NAMESPACE
    const events = new SqlEventLog(opts.db, clock, namespace)
    const kernel: V2Kernel = {
        db: opts.db,
        clock,
        namespace,
        flags: opts.flags ?? readInstanceFlags(),
        events,
        outbox: new SqlOutbox(opts.db, clock, namespace),
        inbox: new SqlInbox(opts.db, clock, namespace, events),
        executors: new Registry('executor'),
        outboxHandlers: new Registry('outbox handler'),
        predicates: new Registry('predicate'),
        heals: new Registry('heal action'),
        judge: notProvided('judge') as V2Kernel['judge'],
        embeddings: notProvided('embeddings') as V2Kernel['embeddings'],
        statusPack: notProvided('statusPack') as V2Kernel['statusPack'],
        scheduler: notProvided('scheduler') as V2Kernel['scheduler'],
        liveness: notProvided('liveness') as V2Kernel['liveness'],
        drillHook: () => {},
    }
    const router = new V2Router({ changes: changesOf(opts.db), now: () => clock.now() })
    const mcp = new McpRouter()
    const ticks = new Map<string, (now: number) => Promise<void> | void>()
    const wiring: V2Wiring = {
        router,
        mcp,
        onTick(name, fn) {
            if (ticks.has(name)) throw new Error(`tick already registered: ${name}`)
            ticks.set(name, fn)
        },
        provide(port, impl) {
            ;(kernel as unknown as Record<string, unknown>)[port] = impl
        },
    }
    const modules = opts.modules ?? (opts.drill ? [...V2_MODULES, drillModule] : V2_MODULES)
    for (const m of modules) await m.install(kernel, wiring)
    // MCP callers that send only x-matemind-session: the lines context knows which line the session holds.
    if (kernel.executors && modules.includes(linesModule)) {
        mcp.resolveSessionsWith((sessionId) => getLinesRuntime(kernel).scheduler.actorForSession(sessionId))
    }
    // SSE (contract SSE_V2_PATH): the events context owns the stream; wired here because it is a raw route.
    router.raw('GET', SSE_V2_PATH, (req) =>
        v2StreamResponse(kernel.events, () => (opts.db.query('SELECT COALESCE(MAX(id), 0) AS id FROM line_events').get() as { id: number }).id, { signal: req.signal, version: () => changesOf(opts.db).version('line_events', 'reports'), reports: (since) => (tableExists(kernel, 'reports') ? opts.db.query('SELECT id, updated_at AS at FROM reports WHERE namespace = ? AND updated_at > ? ORDER BY updated_at LIMIT 50').all(kernel.namespace, since) as { id: string; at: number }[] : []) }),
    )
    return {
        kernel,
        router,
        mcp,
        ticks,
        async tick(now = clock.now()) {
            for (const fn of ticks.values()) await fn(now)
        },
    }
}

/** Real-time ticker for production. Drills call app.tick(now) instead. Interval: MATEMIND_V2_TICK_MS (default 1000). */
export function startV2Ticker(app: V2App, everyMs = Number(process.env.MATEMIND_V2_TICK_MS ?? 1000)): () => void {
    let running = false
    const timer = setInterval(() => {
        if (running) return
        running = true
        app.tick().catch((err: unknown) => console.error('[v2] tick failed:', err)).finally(() => { running = false })
    }, everyMs)
    return () => clearInterval(timer)
}
