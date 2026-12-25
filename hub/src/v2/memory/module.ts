/**
 * memory context module: write pipeline, registries, injection, hybrid search, recall booking,
 * nightly tidy, morning report, generated MEMORY.md.
 */
import { join } from 'node:path'
import { BACKGROUND_MARK, type CoordinateSet, type EmbeddingPort, type JudgePort, type MemoryEntry, type MemoryStatus, type OutboxPayload, type StoredEvent } from '@matemind/protocol/v2'

import type { V2Kernel, V2Module, V2Wiring } from '../kernel/ports'
import { resolveJevApiKey } from './adapters/jev'
import { carryOver } from './carry'
import { askFrozen, DRILL_REFUSAL, DrillPaidCallError, FROZEN_REFUSAL, FrozenPaidCallError, isDrill } from './adapters/paidGuard'
import { paidCallsFrozen } from '../kernel/flags'
import { ChatExtractor } from './extractor'
import { JevJudge, OpenRouterEmbedder, SpendLedger, JUDGE } from './judge'
import { runNightly } from './nightly'
import { SentenceSplitter } from './ports'
import { listLayers, normalizeCoordinates } from './registry'
import { writeEmployeeMemory } from './render'
import { readRulesFile, type RulesFile } from './rules'
import { publicEntry } from './search'
import { MemoryService, parseScope } from './service'
import { listDomains, memoryNode, memoryTree } from './tree'
import { MemoryV2Store } from './store'
import { lastingSentences, lineContext, memorySearchTool, memoryWriteTool, offlineJudge, withRoot } from './tools'

/** The budget of the paid memory calls. Override: MATEMIND_V2_MEMORY_BUDGET_USD. */
export const MEMORY_BUDGET_USD = Number(process.env.MATEMIND_V2_MEMORY_BUDGET_USD ?? 8)
/** Local hour of the nightly tidy. */
export const NIGHTLY_HOUR = Number(process.env.MATEMIND_V2_MEMORY_NIGHTLY_HOUR ?? 3)
const RENDER_EVERY_MS = 2 * 60_000
const EVENT_CONSUMER = 'memory'

export type MemoryModuleOptions = {
    /** OpenRouter key. undefined = resolve (env, keychain); null = offline (no paid calls). */
    apiKey?: string | null
    /** Directory with one folder per employee name; MEMORY.md is generated there. */
    renderDir?: string | null
    /** The user's rules of the old system. undefined = MEMORY.md of this instance. */
    rulesFile?: RulesFile | null
}

export function createMemoryModule(options: MemoryModuleOptions = {}): V2Module & { service?: MemoryService } {
    const module: V2Module & { service?: MemoryService } = {
        name: 'memory',
        install(kernel: V2Kernel, wiring: V2Wiring) {
            const now = () => kernel.clock.now()
            // Drill mode: fakes only. An explicit key is a wiring mistake, so refuse to start rather than spend.
            if (isDrill() && options.apiKey) throw new DrillPaidCallError(`${DRILL_REFUSAL}：记忆模块拒绝真 key`)
            // Frozen: no key is read. The judge refuses instead of guessing, so nothing is decided on a made-up answer.
            const frozen = !isDrill() && (paidCallsFrozen(kernel.flags) || paidCallsFrozen())
            askFrozen(() => kernel.scheduler?.instanceFrozen() ?? false)
            const apiKey = isDrill() || frozen ? null
                : options.apiKey === undefined ? (process.env.MATEMIND_V2_MEMORY_OFFLINE === '1' ? null : resolveJevApiKey()) : options.apiKey
            const ledgerStore = new MemoryV2Store(kernel.db, kernel.namespace, now)
            const ledger = new SpendLedger(ledgerStore, MEMORY_BUDGET_USD)
            const judge = apiKey ? new JevJudge(apiKey, ledger) : frozen ? frozenJudge : offlineJudge()
            const embedder = apiKey ? new OpenRouterEmbedder(apiKey, ledger) : null
            wiring.provide('judge', judge)
            wiring.provide('embeddings', embedder ?? NULL_EMBEDDER)
            // The service reads the kernel ports on every call, so a module installed later (the drill)
            // that provides its own judge or embeddings really replaces ours.
            const service = new MemoryService({
                db: kernel.db, namespace: kernel.namespace, now,
                judge: { ask: (questions) => kernel.judge.ask(questions) },
                embedder: { embed: (texts) => kernel.embeddings.embed(texts) },
                extractor: apiKey ? new ChatExtractor(apiKey, ledger) : new SentenceSplitter(),
                inbox: kernel.inbox
            })
            module.service = service
            try {
                const carried = carryOver(service)
                if (Object.keys(carried).length) console.log(`[v2 memory] brought over from the first version: ${JSON.stringify(carried)}`)
            } catch (error) {
                console.error('[v2 memory] the notes of the first version stay where they are:', error instanceof Error ? error.message : error)
            }

            const rulesFile = () => (options.rulesFile === undefined ? (process.env.MATEMIND_HOME ? readRulesFile(join(process.env.MATEMIND_HOME, 'MEMORY.md')) : null) : options.rulesFile)
            wiring.provide('statusPack', {
                // The rules themselves go into the system prompt (rules). This line says how many there are and that more can be
                // looked up; the page reads the number from it.
                async render(lineId: string) {
                    const line = lineContext(kernel.db, kernel.namespace, lineId)
                    if (!line) return ''
                    const { count, more } = await service.startRules({ lineId, coordinates: line.coordinates, preview: true }, rulesFile())
                    return `## 记忆（带上了 ${count} 条${more > 0 ? `，还有 ${more} 条可查：用 memory_search` : ''}）`
                },
                async rules(lineId: string) {
                    const line = lineContext(kernel.db, kernel.namespace, lineId)
                    if (!line) return ''
                    const { markdown, count } = await service.startRules({ lineId, coordinates: line.coordinates }, rulesFile())
                    if (count > 0) kernel.events.append({ type: 'memory_recalled', lineId: lineId as never, data: { mode: 'inject', count }, actor: 'system:memory' })
                    return markdown
                }
            })

            installRoutes(service, wiring)
            installTools(service, kernel, wiring)
            kernel.outboxHandlers.register('memory.ingest', async (payload, meta) => {
                await ingest(service, kernel, payload as OutboxPayload<'memory.ingest'>, meta.id)
            })

            wiring.onTick('memory.events', async () => {
                await consumeEvents(service, kernel)
            })
            // Decisions the data shows go into the inbox (the only gate) within a few minutes.
            let lastDecisions = 0
            wiring.onTick('memory.decisions', (at) => {
                if (at - lastDecisions < 5 * 60_000) return
                lastDecisions = at
                service.postDecisions()
            })
            let lastBackfill = 0
            wiring.onTick('memory.embed', async (at) => {
                if (at - lastBackfill < 60_000) return
                lastBackfill = at
                await safely(async () => { await service.backfillEmbeddings() })
            })
            wiring.onTick('memory.nightly', async (at) => {
                const local = new Date(at)
                if (local.getHours() < NIGHTLY_HOUR) return
                const day = localDay(at)
                const claimed = kernel.db.query("INSERT OR IGNORE INTO memory_jobs (job, day, status, started_at) VALUES ('nightly', ?, 'running', ?)").run(day, at)
                if (claimed.changes === 0) return
                const started = Date.now()
                try {
                    const { steps } = await runNightly(service, { since: at - 24 * 3600_000 })
                    const ok = steps.every((step) => step.ok)
                    kernel.db.query("UPDATE memory_jobs SET status = ?, stats = ?, finished_at = ? WHERE job = 'nightly' AND day = ?")
                        .run(ok ? 'done' : 'failed', JSON.stringify(steps), kernel.clock.now(), day)
                    kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'memory.nightly', ok, ms: Date.now() - started }, actor: 'system:memory' })
                } catch (error) {
                    kernel.db.query("UPDATE memory_jobs SET status = 'failed', stats = ?, finished_at = ? WHERE job = 'nightly' AND day = ?")
                        .run(JSON.stringify({ error: String(error) }), kernel.clock.now(), day)
                    kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'memory.nightly', ok: false, ms: Date.now() - started }, actor: 'system:memory' })
                }
            })
            const renderDir = options.renderDir ?? process.env.MATEMIND_V2_MEMORY_RENDER_DIR ?? null
            if (renderDir) {
                let lastRender = 0
                wiring.onTick('memory.render', async (at) => {
                    if (at - lastRender < RENDER_EVERY_MS) return
                    lastRender = at
                    await renderEmployees(service, renderDir)
                })
            }
        }
    }
    return module
}

const frozenJudge: JudgePort = { async ask() { throw new FrozenPaidCallError(FROZEN_REFUSAL) } }

/** Offline: no vectors. Callers treat an empty answer as "no vector route". */
export const NULL_EMBEDDER: EmbeddingPort = { async embed() { return [] } }

export const memoryModule = createMemoryModule()

function installRoutes(service: MemoryService, wiring: V2Wiring): void {
    const { router } = wiring
    router.handle('memorySearch', async ({ query }) => {
        const statuses = parseStatuses(query.status)
        if (query.q?.trim()) {
            const hits = await service.search({ query: query.q, scope: query.scope ?? 'all', facet: query.facet, limit: Math.min(50, query.limit), statuses, book: query.track !== '0' }, { id: null, coordinates: null })
            return { hits, total: hits.length }
        }
        const { entries, total } = service.list({ scope: query.scope, facet: query.facet, statuses, limit: query.limit })
        return { hits: entries.map((entry) => ({ entry: publicEntry(entry), score: 0, via: [] })), total }
    })
    router.handle('memoryGet', async ({ params }) => {
        const entry = service.get(params.id!)
        if (!entry) return { ok: false, code: 'not_found', message: 'no such memory' }
        return {
            entry: publicEntry(entry) as MemoryEntry,
            versions: service.versions(entry.id) as MemoryEntry[],
            sources: entry.sourceRefs,
            recalls: service.store.recallStats(entry.id)
        }
    })
    router.handle('memoryEdit', async ({ params, body }) => {
        let id = params.id!
        if (!service.get(id)) return { ok: false, code: 'not_found', message: 'no such memory' }
        if (body.text?.trim()) {
            const next = service.editText(id, body.text)
            if (!next) return { ok: false, code: 'invalid_transition', message: 'a superseded version cannot be edited', next: 'edit the newest version' }
            id = next.id
        }
        if (body.coordinates || body.facets) {
            const facets = body.facets ? Object.fromEntries(Object.entries(body.facets).map(([facet, values]) => [facet, values.map((value) => ({ value, confidence: 1 }))])) : undefined
            service.retag(id, { coordinates: body.coordinates, facets })
        }
        if (body.pinned !== undefined) service.setPinned(id, body.pinned)
        if (body.status) service.setStatus(id, body.status)
        return { ok: true, entry: publicEntry(service.get(id)!) as MemoryEntry }
    })
    router.handle('memoryUndo', async ({ params }) => {
        if (!service.get(params.id!)) return { ok: false, code: 'not_found', message: 'no such memory' }
        const show = service.undoLastShowing(params.id!)
        if (!show) return { ok: false, code: 'invalid_transition', message: 'nothing to undo for this memory' }
        return { ok: true, entry: publicEntry(service.get(show)!) as MemoryEntry }
    })
    router.handle('memoryBook', async () => service.book())
    router.handle('memoryDomainPatch', async ({ params, body }) => {
        const domain = service.setDomainLabel(params.key!, body.label)
        return domain ? { ok: true as const, domain } : { ok: false as const, code: 'not_found' as const, message: `no domain ${params.key}` }
    })
    router.handle('memoryTree', async ({ query }) => memoryTree(service, { view: query.view, facet: query.facet ?? null, statuses: parseStatuses(query.status) }))
    router.handle('memoryNode', async ({ query }) => {
        const coords = parseScope(query.coords)
        if (Object.keys(coords).length === 0) return { ok: false, code: 'invalid_input', message: 'coords must look like @layer:value[,@layer:value]' }
        return memoryNode(service, { view: query.view, coords, facet: query.facet ?? null, statuses: parseStatuses(query.status) })
    })
    router.handle('memoryRegistry', async () => registryView(service))
}

/** "active,candidate" → statuses; default active. */
function parseStatuses(raw: string | undefined): MemoryStatus[] {
    const statuses = (raw ?? 'active').split(',').filter((s): s is MemoryStatus => ['candidate', 'active', 'superseded', 'archived'].includes(s))
    return statuses.length ? statuses : ['active']
}

function registryView(service: MemoryService) {
    const { layers, facets } = service.registries()
    return {
        domains: listDomains(service),
        layers: layers.map(({ sort: _sort, ...layer }) => layer),
        facets: facets.map(({ question: _q, fallback: _f, ...facet }) => ({
            ...facet, values: facet.values.map((value) => ({ value: value.value, covers: value.covers, example: value.example, counterExample: value.counterExample, status: value.status }))
        }))
    }
}

function installTools(service: MemoryService, kernel: V2Kernel, wiring: V2Wiring): void {
    wiring.mcp.handle('memory_search', async (caller, input) => {
        // A line that is not known sees what is shared, not everything.
        const line = caller.kind === 'line' ? lineContext(kernel.db, kernel.namespace, caller.lineId) ?? { id: caller.lineId, coordinates: withRoot({}, kernel.db, kernel.namespace), title: null, brief: null, employeeId: null } : null
        return memorySearchTool(service, line, input)
    })
    wiring.mcp.handle('memory_write', async (caller, input) => {
        const line = caller.kind === 'line' ? lineContext(kernel.db, kernel.namespace, caller.lineId) : null
        const key = caller.kind === 'line' ? `line:${caller.lineId}` : caller.kind
        const result = await memoryWriteTool(service, { key, line, fence: writeFence(kernel, caller, line, input.scope) }, input)
        if ('ok' in result) return result
        if (result.id) kernel.events.append({ type: 'memory_written', lineId: (line?.id ?? null) as never, data: { memoryId: result.id, action: result.action }, actor: key })
        return result
    })
}

/**
 * The fence of an agent's write. A line: its own coordinates (shared root, its employee, its domain); a line the hub does
 * not know: only the shared root. A session without a line comes through the first-version address, which names the
 * scope itself from the session's own employee (routes/memories.ts agentMemory): that scope is the fence. The user and
 * the hub's own components are not fenced.
 */
function writeFence(kernel: V2Kernel, caller: Parameters<Parameters<V2Wiring['mcp']['handle']>[1]>[0], line: ReturnType<typeof lineContext>, scope: string | undefined): CoordinateSet | null {
    if (caller.kind === 'line') return line?.coordinates ?? withRoot({}, kernel.db, kernel.namespace)
    if (caller.kind === 'system' && caller.component.startsWith('session:')) return withRoot(scope ? normalizeCoordinates(parseScope(scope), listLayers(kernel.db)) : {}, kernel.db, kernel.namespace)
    return null
}

/**
 * Event consumer (cursor "memory"): a delivery feeds the pipeline and marks which recalled memories
 * were used; a user decision on a memory card is applied. Failures leave the cursor where it was.
 */
export async function consumeEvents(service: MemoryService, kernel: V2Kernel, batch = 50): Promise<number> {
    const row = kernel.db.query('SELECT cursor FROM event_cursors WHERE consumer = ?').get(EVENT_CONSUMER) as { cursor: number } | null
    let cursor = row?.cursor ?? 0
    const events = kernel.events.readAfter(cursor, batch)
    for (const event of events) {
        await handleEvent(service, kernel, event)
        cursor = event.id
        kernel.db.query('INSERT INTO event_cursors (consumer, cursor, updated_at) VALUES (?, ?, ?) ON CONFLICT(consumer) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at')
            .run(EVENT_CONSUMER, cursor, kernel.clock.now())
    }
    return events.length
}

/** memory_changes.actor of what one answered card changed; undoDecision finds it by this. */
export const decisionActor = (inboxItemId: string): string => `user:inbox:${inboxItemId}`

async function handleEvent(service: MemoryService, kernel: V2Kernel, event: StoredEvent): Promise<void> {
    if (event.type === 'user_decision') {
        const item = kernel.db.query('SELECT payload, title, line_id, status FROM inbox_items WHERE id = ?').get(event.data.inboxItemId) as { payload: string; title: string; line_id: string | null; status: string } | null
        const source = item ? (JSON.parse(item.payload) as { source?: string }).source : undefined
        if (!item) return
        // The user may take an answer back before this runs: only the answer that stands now counts.
        const { choice } = event.data
        const answer = (JSON.parse(item.payload) as { answer?: string }).answer ?? ''
        if (item.status !== 'done' || !answer.startsWith(choice) || (choice.length < 200 && !['', '：'].includes(answer.slice(choice.length, choice.length + 1)))) return
        if (source?.startsWith('memory:')) {
            service.applyDecision(source, choice, decisionActor(event.data.inboxItemId))
            return
        }
        // Any other decision the user made is raw material; the pipeline asks whether it holds from now on.
        const payload = JSON.parse(item.payload) as { question?: string; options?: Array<{ id: string; label: string }> }
        const chosen = payload.options?.find((option) => option.id === event.data.choice)?.label ?? event.data.choice
        const line = item.line_id ? lineContext(kernel.db, kernel.namespace, item.line_id) : null
        await safely(async () => {
            await service.recordDecision({
                question: payload.question ?? item.title, options: (payload.options ?? []).map((option) => option.label), choice: chosen,
                decidedBy: 'user', coordinates: line?.coordinates ?? withRoot({}, kernel.db, kernel.namespace), sourceRef: `inbox:${event.data.inboxItemId}`, actor: 'user'
            })
        })
        return
    }
    if (event.type === 'user_message') {
        await safely(async () => { await ingestUserMessage(service, kernel, event.data.messageId) })
    }
}

/**
 * Outbox topic memory.ingest: a delivery (sourceRef "delivery:<id>") marks which recalled memories were
 * used and goes through the write pipeline. Idempotent on the outbox id (memory_changes actor "outbox:<id>").
 * A failing judge or budget does not throw (the pipeline falls back), so the outbox does not loop.
 */
export async function ingest(service: MemoryService, kernel: V2Kernel, payload: OutboxPayload<'memory.ingest'>, outboxId: string): Promise<'done' | 'already' | 'skipped'> {
    const actor = `outbox:${outboxId}`
    if (kernel.db.query("SELECT 1 FROM memory_changes WHERE actor = ? AND action = 'ingest' LIMIT 1").get(actor)) return 'already'
    const [kind, id] = [payload.sourceRef.slice(0, payload.sourceRef.indexOf(':')), payload.sourceRef.slice(payload.sourceRef.indexOf(':') + 1)]
    if (kind === 'message') {
        const result = await ingestUserMessage(service, kernel, id)
        service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, result })
        return result === 'already' ? 'already' : result
    }
    if (kind !== 'delivery') {
        service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, skipped: 'unsupported source' })
        return 'skipped'
    }
    const delivery = kernel.db.query('SELECT id, line_id, text FROM deliveries WHERE id = ?').get(id) as { id: string; line_id: string; text: string } | null
    if (!delivery) {
        service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, skipped: 'no such delivery' })
        return 'skipped'
    }
    const lineId = payload.lineId ?? delivery.line_id
    const used = await service.markUsed(lineId, { resultText: delivery.text }).catch(() => [] as string[])
    const line = lineContext(kernel.db, kernel.namespace, lineId)
    const outcomes = line && delivery.text.trim().length >= 20
        ? await service.write({ text: delivery.text.slice(0, 6000), origin: 'agent', coordinates: line.coordinates, sourceRefs: [payload.sourceRef, `line:${lineId}`], actor: `line:${lineId}` })
        : []
    service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, used: used.length, outcomes: outcomes.map((outcome) => outcome.action) })
    for (const outcome of outcomes) {
        if ('id' in outcome) kernel.events.append({ type: 'memory_written', lineId: lineId as never, data: { memoryId: outcome.id, action: outcome.action }, actor: `line:${lineId}` })
    }
    return 'done'
}

/**
 * A message the user wrote into a line (sourceRef "message:<line_queue.id>", AD-21: line_queue read-only).
 * Only the user's own rows count (line_commands.actor_id = 'user', kind <> 'notice'). A cheap gate first:
 * only a lasting rule or preference goes on, as the user's words (active, undoable in the morning report).
 */
export async function ingestUserMessage(service: MemoryService, kernel: V2Kernel, messageId: string): Promise<'done' | 'skipped' | 'already'> {
    // One message is ingested once, whichever way it arrives (user_message event or memory.ingest).
    const actor = `message:${messageId}`
    if (kernel.db.query("SELECT 1 FROM memory_changes WHERE actor = ? AND action = 'ingest_message' LIMIT 1").get(actor)) return 'already'
    const message = kernel.db.query(`SELECT q.text, q.work_line_id FROM line_queue q JOIN line_commands c ON c.id = q.command_id
        WHERE q.id = ? AND c.actor_id = 'user' AND q.kind <> 'notice'`).get(messageId) as { text: string; work_line_id: string } | null
    // What Matemind added under the words is not what the user said.
    if (message) message.text = message.text.split(BACKGROUND_MARK)[0]!
    if (!message || message.text.trim().length < 8) {
        service.store.change(null, 'ingest_message', actor, { skipped: message ? 'too short' : 'not a user message' })
        return 'skipped'
    }
    let lasting = 0
    try {
        const [gate] = await kernel.judge.ask([{ id: 'lasting', type: 'yes_no', candidate: message.text.slice(0, 1500), instructions: 'Does `candidate`, a message the user typed to an agent, state a preference, rule or correction that should still guide agents in future, unrelated tasks? Task instructions, status checks and approvals do not count.' }])
        lasting = gate?.probabilities.yes ?? 0
    } catch {
        lasting = 0 // judge down or budget used up: do not guess that a message is a rule
    }
    let outcomes: string[] = []
    if (lasting >= JUDGE.lasting + 0.1) {
        const line = lineContext(kernel.db, kernel.namespace, message.work_line_id)
        const words = service.reads ? message.text : lastingSentences(message.text)
        const written = !words ? [] : await service.write({ text: words.slice(0, 1500), origin: 'user_said', coordinates: line?.coordinates ?? withRoot({}, kernel.db, kernel.namespace), sourceRefs: [`message:${messageId}`, `line:${message.work_line_id}`], actor: 'user' })
        outcomes = written.map((outcome) => outcome.action)
        for (const outcome of written) {
            if ('id' in outcome) kernel.events.append({ type: 'memory_written', lineId: message.work_line_id as never, data: { memoryId: outcome.id, action: outcome.action }, actor: 'user' })
        }
    }
    service.store.change(null, 'ingest_message', actor, { lasting: Number(lasting.toFixed(2)), outcomes })
    return 'done'
}

async function safely(fn: () => Promise<void>): Promise<void> {
    try {
        await fn()
    } catch (error) {
        // Budget used up or the API failed: the event is skipped, the line is not blocked.
        console.error('[v2 memory]', error instanceof Error ? error.message : error)
    }
}

/** Generate MEMORY.md for every employee coordinate that has memories; folder = the employee's name when known. */
export async function renderEmployees(service: MemoryService, dir: string): Promise<number> {
    const layer = listLayers(service.store.db).find((item) => item.key === 'employee')
    if (!layer) return 0
    const ids = (service.store.db.query("SELECT DISTINCT value FROM memory_entry_tags WHERE kind = 'coord' AND key = 'employee'").all() as Array<{ value: string }>).map((row) => row.value)
    let changed = 0
    for (const id of ids) {
        const name = employeeName(service, id)
        const result = await writeEmployeeMemory(service, { id, name }, `${dir}/${name}`)
        if (result.changed) changed += 1
    }
    return changed
}

function employeeName(service: MemoryService, id: string): string {
    try {
        const row = service.store.db.query('SELECT name FROM employees WHERE id = ?').get(id) as { name: string } | null
        return row?.name ?? id
    } catch {
        return id
    }
}

function localDay(at: number): string {
    const date = new Date(at)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
