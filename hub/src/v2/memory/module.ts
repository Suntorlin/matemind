/**
 * memory context module: write pipeline, registries, injection, hybrid search, recall booking,
 * nightly tidy, generated MEMORY.md.
 */
import { join } from 'node:path'
import { BACKGROUND_MARK, type CoordinateSet, type EmbeddingPort, type JudgePort, type MemoryEntry, type MemoryStatus, type OutboxPayload, type Refusal, type StoredEvent } from '@matemind/protocol/v2'

import type { V2Kernel, V2Module, V2Wiring } from '../kernel/ports'
import { getLinesRuntime } from '../lines/runtime'
import type { LineScheduler } from '../lines/scheduler'
import { resolveJevApiKey } from './adapters/jev'
import { lastingSentences, onlyAsks, readAnswer, withoutCard, worthKeeping } from './answer'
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
import { HINTS } from './permission'
import { atHand, labelOf, mainProjects, projectsIn, projectText, type ReportSign } from './projects'
import { HOW_TO_NOTE } from './quoted'
import { publicEntry } from './search'
import { NO_CONFIG, readStartConfig, type StartConfig } from './start'
import { MemoryService, parseScope } from './service'
import { isUnjudged } from './unjudged'
import { listDomains, memoryNode, memoryTree } from './tree'
import { MemoryV2Store } from './store'
import { lineContext, memorySearchTool, memoryWriteTool, noteOnCard, offlineJudge, withRoot } from './tools'

/** What the memory may spend on paid APIs in one day, from midnight to midnight on this machine. Override: MATEMIND_V2_MEMORY_BUDGET_USD. */
export const MEMORY_BUDGET_USD = Number(process.env.MATEMIND_V2_MEMORY_BUDGET_USD ?? 0.5)
/** The main line that hears when the day's budget is used up: the one of the supervisor (主管). Override: MATEMIND_V2_MEMORY_BUDGET_LINE. */
export const budgetLine = (scheduler: Pick<LineScheduler, 'supervisorId' | 'store'>, ns: string): string | null => {
    const set = process.env.MATEMIND_V2_MEMORY_BUDGET_LINE, boss = set ? null : scheduler.supervisorId()
    return set || (boss ? scheduler.store.slotLine(ns, boss, 'main') : null)
}
/** The same words all day: the request id lets them through once a day, also after a restart. */
export const BUDGET_USED_UP = '记忆模块今天的付费额度用完了，明天零点恢复。在那之前：用户的话不判断要不要记（记录写「unjudged」），他在卡上的选择只留记录、不记成规矩，交付用上了哪些记忆不统计，员工记的长笔记不留，新记忆不查重，搜索只按字面，重复的提问也认不出来。用户的话零点后用 hub/scripts/v2-memory-unjudged.ts 补判断。额度由 MATEMIND_V2_MEMORY_BUDGET_USD 定。'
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
    /** undefined = start-memory.json of this instance. */
    startConfig?: () => StartConfig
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
            const ledger = new SpendLedger(ledgerStore, MEMORY_BUDGET_USD, () => new Date(now()).setHours(0, 0, 0, 0))
            const judge = apiKey ? new JevJudge(apiKey, ledger) : frozen ? frozenJudge : offlineJudge()
            const embedder = apiKey ? new OpenRouterEmbedder(apiKey, ledger) : null
            wiring.provide('judge', judge)
            wiring.provide('embeddings', embedder ?? NULL_EMBEDDER)
            // The service reads the kernel ports on every call, so a module installed later (the drill)
            // that provides its own judge or embeddings really replaces ours.
            const service: MemoryService = new MemoryService({
                db: kernel.db, namespace: kernel.namespace, now,
                judge: { ask: (questions) => kernel.judge.ask(questions) },
                embedder: { embed: (texts) => kernel.embeddings.embed(texts) },
                extractor: apiKey ? new ChatExtractor(apiKey, ledger) : new SentenceSplitter(),
                inbox: kernel.inbox,
                startConfig: options.startConfig ?? (() => (process.env.MATEMIND_HOME ? readStartConfig(join(process.env.MATEMIND_HOME, 'start-memory.json')) : NO_CONFIG)),
                projects: (employee, about) => {
                    const { people, keys, all } = who()
                    if (!people.length) return null
                    const { carry, rest } = atHand(employee, about ?? '', keys, all, people), { within } = service.settings(), named = about ? projectsIn(about, keys, all, people) : []
                    // A part brings the whole it belongs to. The whole alone brings all its parts: a task seldom says which part it is about, and
                    // then a rule too many costs less than one that is missing.
                    const here = new Set([...carry, ...carry.flatMap((key) => within.get(key) ?? [])])
                    for (const [part, whole] of within) if (here.has(whole) && !named.some((key) => within.get(key) === whole)) here.add(part)
                    return { carry: keys.filter((key) => here.has(key)), rest: rest.filter((key) => !here.has(key)) }
                },
                projectsIn: (text) => { const { people, keys, all } = who(); return projectsIn(projectText(null, text, sign, () => true), keys, all, people, 3) },
                projectsNamed: (text, from) => {
                    const { people, all } = who(), listed = service.projectList().map((one) => one.key), { within } = service.settings()
                    const named = projectsIn(projectText(null, text.replace(/(?:~|\.{0,2})\/[\w.@/-]+/g, ' '), sign, () => true), listed, all, people, 3)
                    // A name alone does not make it a rule of that project: words about an example on another site.
                    // It has to be what the thing is about, or what the employee answers for.
                    if (named.length !== 1) return named
                    const line = from.lineId ? lineContext(kernel.db, kernel.namespace, from.lineId) : null, here = atHand(from.employee, line ? projectWords(line) : '', listed, all, people).carry
                    return named.filter((key) => here.some((one) => one === key || within.get(key) === one || within.get(one) === key))
                },
                projectName: (key) => labelOf(key, listDomains(service))
            })
            module.service = service
            const who = () => ({
                people: kernel.duties?.people() ?? [], all: listDomains(service),
                keys: (kernel.db.query("SELECT DISTINCT t.value FROM memory_entry_tags t JOIN memory_entries e ON e.id = t.memory_id WHERE t.kind = 'coord' AND t.key = 'domain' AND e.namespace = ? AND e.status = 'active' ORDER BY t.value").all(kernel.namespace) as { value: string }[]).map((row) => row.value)
            })
            const sign: ReportSign = ({ token, id }) => {
                try {
                    const report = kernel.db.query(`SELECT r.title, (SELECT s.employee_id FROM line_bindings b JOIN line_specs s ON s.line_id = b.line_id WHERE b.session_id = r.session_id AND s.employee_id IS NOT NULL LIMIT 1) AS writer
                        FROM reports r WHERE r.namespace = ?1 AND r.id = coalesce(?2, (SELECT report_id FROM report_shares WHERE token = ?3))`).get(kernel.namespace, id ?? null, token ?? null) as { title: string; writer: string | null } | null
                    if (!report) return null
                    const { people, keys, all } = who(), main = report.writer ? mainProjects(report.writer, keys, all, people) : []
                    return [report.title, main.length === 1 ? labelOf(main[0]!, all) : ''].filter(Boolean).join(' ')
                } catch { return null } // no reports in this database
            }
            const tells = (text: string) => { const { people, keys, all } = who(); return projectsIn(text, keys, all, people).length > 0 }
            // Somebody sent out is told what to do and seldom for which project: then it is that of the thing it was sent out from.
            const projectWords = (line: { id: string; title: string | null; brief: string | null }): string => {
                const own = projectText(line.title, line.brief, sign, tells)
                if (tells(own)) return own
                const above = kernel.db.query("SELECT s.line_id AS id, s.title, s.brief FROM work_lines w JOIN work_lines p ON p.id = w.parent_id JOIN line_specs s ON s.line_id = p.id WHERE w.id = ? AND p.kind NOT IN ('main','key')").get(line.id) as { id: string; title: string | null; brief: string | null } | null
                return above ? `${own}\n${projectWords(above)}` : own
            }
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
                    const { count, more } = await service.startRules({ lineId, coordinates: line.coordinates, preview: true, about: projectWords(line) }, rulesFile())
                    const related = await service.startRelated({ lineId, coordinates: line.coordinates, title: line.title, brief: line.brief, projects: projectWords(line) }).catch((error) => { console.error('[v2 memory] no related notes:', error instanceof Error ? error.message : error); return [] })
                    return [
                        `## 记忆（带上了 ${count + related.length} 条${more > related.length ? `，还有 ${more - related.length} 条可查：用 memory_search` : ''}）`,
                        ...(related.length ? [HINTS, ...related.map((entry) => `- ${entry.text}`)] : [])
                    ].join('\n')
                },
                async rules(lineId: string, opts: { preview?: boolean } = {}) {
                    const line = lineContext(kernel.db, kernel.namespace, lineId)
                    if (!line) return ''
                    const { markdown: carried, count, leftOut } = await service.startRules({ lineId, coordinates: line.coordinates, about: projectWords(line), ...(opts.preview ? { preview: true } : {}) }, rulesFile())
                    const markdown = line.employeeId && service.settings().ownNotes.has(line.employeeId) ? `${carried}\n\n${HOW_TO_NOTE}` : carried
                    if (opts.preview) return markdown
                    // Never without a word: the session reads it under its rules, and 运行情况 has it once a day for each employee. No card.
                    if (leftOut > 0) {
                        const who = line.employeeId ? employeeName(service, line.employeeId) : '没有员工的对话'
                        kernel.events.append({ type: 'job_run', lineId: null, data: { job: `memory.left_out:${leftOut}:${who}`, ok: false, ms: 0 }, actor: 'system:memory', dedupeKey: `job_run:memory.left_out:${line.employeeId ?? '-'}:${localDay(now())}` })
                    }
                    if (count > 0) kernel.events.append({ type: 'memory_recalled', lineId: lineId as never, data: { mode: 'inject', count }, actor: 'system:memory' })
                    return markdown
                },
                async news(lineId: string, had: string, since: number) {
                    const line = lineContext(kernel.db, kernel.namespace, lineId)
                    return line ? await service.startNews({ lineId, coordinates: line.coordinates, about: projectWords(line), had, since }, rulesFile()) : { added: [], gone: [] }
                },
                roundNote(lineId: string, roundId: string) {
                    const line = lineContext(kernel.db, kernel.namespace, lineId)
                    if (!line?.employeeId) return ''
                    const words = (kernel.db.query("SELECT q.text FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.round_id = ? AND c.actor_id = 'user' AND q.kind <> 'notice' ORDER BY q.created_at, q.rowid").all(roundId) as { text: string }[]).map((row) => row.text.split(BACKGROUND_MARK)[0]!).join('\n')
                    const rules = service.roundRules(line, roundId, words)
                    return rules.length ? ['这句话说到的项目，用户以前定过这些规矩，照做：', ...rules.map((entry) => `- ${entry.text}`)].join('\n') : ''
                }
            })

            installRoutes(service, wiring)
            installTools(service, kernel, wiring, projectWords)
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
                // Not waited for: a slow judge must not hold up the tick of everybody else. It runs once at a time and fails quietly.
                void service.checkConflicts()
            })
            // Used up means that nothing is judged for the rest of the day. A notice waits for a line that sleeps.
            let lastBudget = 0, told = ''
            wiring.onTick('memory.budget', async (at) => {
                const day = localDay(at)
                if (at - lastBudget < 60_000 || told === day) return
                lastBudget = at
                if (ledger.spent() < ledger.capUsd) return
                await safely(async () => {
                    const { scheduler } = getLinesRuntime(kernel), line = budgetLine(scheduler, kernel.namespace)
                    if (line) await scheduler.post({ kind: 'system', component: 'memory' }, { requestId: `memory_budget:${day}`, to: [line], kind: 'notice', workLineId: line, senderLabel: 'Matemind', text: BUDGET_USED_UP })
                    told = day
                })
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
                    const { steps } = await runNightly(service)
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
    router.handle('memoryEdit', async ({ params, body, raw }) => {
        let id = params.id!
        if (!service.get(id)) return { ok: false, code: 'not_found', message: 'no such memory' }
        const by = editedBy(service, raw)
        if ('ok' in by) return by
        if (body.text?.trim()) {
            const next = service.editText(id, body.text, by.actor)
            if (!next) return { ok: false, code: 'invalid_transition', message: 'a superseded version cannot be edited', next: 'edit the newest version' }
            id = next.id
        }
        if (body.coordinates || body.facets) {
            const facets = body.facets ? Object.fromEntries(Object.entries(body.facets).map(([facet, values]) => [facet, values.map((value) => ({ value, confidence: 1 }))])) : undefined
            service.retag(id, { coordinates: body.coordinates, facets }, by.actor)
        }
        if (body.pinned !== undefined) service.setPinned(id, body.pinned, by.actor)
        if (body.status) service.setStatus(id, body.status, by.actor, by.reason)
        return { ok: true, entry: publicEntry(service.get(id)!) as MemoryEntry }
    })
    router.handle('memoryUndo', async ({ params, raw }) => {
        if (!service.get(params.id!)) return { ok: false, code: 'not_found', message: 'no such memory' }
        const by = editedBy(service, raw)
        if ('ok' in by) return by
        const show = service.undoLastShowing(params.id!, by.actor)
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

/**
 * Who changes a memory over the API, and why. An agent names its line (x-matemind-line, as the CLI does) and gives the reason in
 * x-matemind-reason, percent-encoded; both stand in memory_changes. The page sends
 * neither, and it is a browser: the user. Anything else without a name is 'api'.
 */
function editedBy(service: MemoryService, raw: Request): { actor: string; reason: string | null } | Refusal {
    const lineId = raw.headers.get('x-matemind-line'), given = raw.headers.get('x-matemind-reason')
    if (lineId && !service.store.db.query('SELECT 1 FROM line_specs WHERE line_id = ? AND namespace = ?').get(lineId, service.store.namespace)) return { ok: false, code: 'invalid_input', message: `x-matemind-line: no line ${lineId}` }
    let reason = given
    try { reason = given && decodeURIComponent(given) } catch { /* not encoded: as it came */ }
    const browser = raw.headers.has('sec-fetch-mode') || /^Mozilla\//.test(raw.headers.get('user-agent') ?? '')
    return { actor: lineId ? `line:${lineId}` : browser ? 'user' : 'api', reason: reason?.trim().slice(0, 500) || null }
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

function installTools(service: MemoryService, kernel: V2Kernel, wiring: V2Wiring, aboutOf: (line: { id: string; title: string | null; brief: string | null }) => string): void {
    wiring.mcp.handle('memory_search', async (caller, input) => {
        // A line that is not known sees what is shared, not everything.
        const line = caller.kind === 'line' ? lineContext(kernel.db, kernel.namespace, caller.lineId) ?? { id: caller.lineId, coordinates: withRoot({}, kernel.db, kernel.namespace), title: null, brief: null, employeeId: null } : null
        return memorySearchTool(service, line, input)
    })
    wiring.mcp.handle('memory_write', async (caller, input) => {
        const line = caller.kind === 'line' ? lineContext(kernel.db, kernel.namespace, caller.lineId) : null
        const key = caller.kind === 'line' ? `line:${caller.lineId}` : caller.kind
        const result = await memoryWriteTool(service, { key, line, fence: writeFence(kernel, caller, line, input.scope), ...(line ? { about: aboutOf(line) } : {}) }, input)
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

/** An event holds this much of an answer (inbox/store.ts). A longer one is compared by its start. */
const CHOICE_IN_EVENT = 100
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
        if (item.status !== 'done' || !answer.startsWith(choice) || (choice.length < CHOICE_IN_EVENT && !['', '：'].includes(answer.slice(choice.length, choice.length + 1)))) return
        if (source?.startsWith('memory:')) {
            service.applyDecision(source, choice, decisionActor(event.data.inboxItemId))
            return
        }
        // Any other decision the user made is raw material; the pipeline asks whether it holds from now on.
        const payload = JSON.parse(item.payload) as { question?: string; options?: Array<{ id: string; label: string }> }
        // The event holds 100 characters of what they wrote; the card has all of it.
        const chosen = payload.options?.find((option) => option.id === choice)?.label ?? answer
        const line = item.line_id ? lineContext(kernel.db, kernel.namespace, item.line_id) : null
        await safely(async () => {
            await service.recordDecision({
                question: payload.question ?? item.title, options: (payload.options ?? []).map((option) => option.label), choice: chosen, note: noteOnCard(item.payload),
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
 * Outbox topic memory.ingest: a delivery (sourceRef "delivery:<id>") marks which recalled memories were used (one
 * question to the judge, about $0.0001). It goes through the write pipeline only when start-memory.json says so
 * (deliveryLessons); else its record says why not. Idempotent on the outbox id (memory_changes actor "outbox:<id>").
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
    const delivery = kernel.db.query('SELECT id, line_id, text, created_at FROM deliveries WHERE id = ?').get(id) as { id: string; line_id: string; text: string; created_at: number } | null
    if (!delivery) {
        service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, skipped: 'no such delivery' })
        return 'skipped'
    }
    const lineId = payload.lineId ?? delivery.line_id
    const used = await service.markUsed(lineId, { resultText: delivery.text }).catch(() => [] as string[])
    const line = lineContext(kernel.db, kernel.namespace, lineId)
    const { deliveryLessons, ownNotes } = service.settings()
    const skipped = !deliveryLessons ? 'lessons from deliveries are switched off' : !line ? 'no such line' : delivery.text.trim().length < 20 ? 'too short' : line.employeeId && ownNotes.has(line.employeeId) ? 'its employee takes notes itself' : null
    const outcomes = line && !skipped
        ? await service.write({ text: delivery.text.slice(0, 6000), origin: 'agent', coordinates: line.coordinates, sourceRefs: [payload.sourceRef, `line:${lineId}`], actor: `line:${lineId}`, at: delivery.created_at })
        : []
    service.store.change(null, 'ingest', actor, { sourceRef: payload.sourceRef, used: used.length, outcomes: outcomes.map((outcome) => outcome.action), ...(skipped ? { skipped } : {}) })
    for (const outcome of outcomes) {
        if ('id' in outcome) kernel.events.append({ type: 'memory_written', lineId: lineId as never, data: { memoryId: outcome.id, action: outcome.action }, actor: `line:${lineId}` })
    }
    return 'done'
}

/**
 * A message the user wrote into a line (sourceRef "message:<line_queue.id>", AD-21: line_queue read-only).
 * Only the user's own rows count (line_commands.actor_id = 'user', kind <> 'notice'). A cheap gate first:
 * only a lasting rule or preference goes on, as the user's words (active, undoable).
 */
export async function ingestUserMessage(service: MemoryService, kernel: V2Kernel, messageId: string): Promise<'done' | 'skipped' | 'already'> {
    // One message is ingested once, whichever way it arrives (user_message event or memory.ingest). One that no judge read may come again.
    const actor = `message:${messageId}`
    const before = kernel.db.query("SELECT detail FROM memory_changes WHERE actor = ? AND action = 'ingest_message' ORDER BY rowid DESC LIMIT 1").get(actor) as { detail: string } | null
    if (before && !isUnjudged(before.detail)) return 'already'
    const message = kernel.db.query(`SELECT q.text, q.work_line_id, q.created_at, c.request_id FROM line_queue q JOIN line_commands c ON c.id = q.command_id
        WHERE q.id = ? AND c.actor_id = 'user' AND q.kind <> 'notice'`).get(messageId) as { text: string; work_line_id: string; created_at: number; request_id: string } | null
    // What Matemind added under the words is not what the user said, and neither is the card they wrote on.
    if (message) message.text = withoutCard(message.text.split(BACKGROUND_MARK)[0]!)
    if (!message || message.text.trim().length < 8) {
        service.store.change(null, 'ingest_message', actor, { skipped: message ? 'too short' : 'not a user message' })
        return 'skipped'
    }
    // An answer on a report (asks.ts send): an agent wrote the question and the options in it, so it is read as an answer.
    const onReport = message.request_id.startsWith('ask:')
    const asked = onReport ? kernel.db.query('SELECT question, choice, note FROM report_ask_answers WHERE id = ? AND withdrawn_at IS NULL').get(message.request_id.slice(4)) as { question: string; choice: string | null; note: string | null } | null : null
    const answer = asked && readAnswer({ question: asked.question, options: asked.choice === null ? [] : [asked.choice], choice: asked.choice ?? asked.note ?? '', note: asked.choice === null ? null : asked.note })
    const skipped = onReport ? (!answer ? 'taken back' : worthKeeping(answer) ? null : 'no option, no plain yes or no') : onlyAsks(message.text) ? 'only a question' : null
    if (skipped) {
        service.store.change(null, 'ingest_message', actor, { skipped })
        return 'skipped'
    }
    let lasting = 0, unjudged: string | null = null
    try {
        const [gate] = await kernel.judge.ask([{ id: 'lasting', type: 'yes_no', candidate: message.text.slice(0, 1500), instructions: 'Does `candidate`, a message the user typed to an agent, state a preference, rule or correction that should still guide agents in future, unrelated tasks? Task instructions, status checks and approvals do not count.' }])
        lasting = gate?.probabilities.yes ?? 0
    } catch (error) {
        // Judge down or budget used up: do not guess that a message is a rule, and do not write down that it is none.
        unjudged = error instanceof Error ? error.message.slice(0, 200) : String(error)
    }
    let outcomes: string[] = []
    const line = lineContext(kernel.db, kernel.namespace, message.work_line_id)
    // His employee writes it down itself (quoted.ts); the number stays on record, to see what it missed. What he picked on a report comes this way as before.
    const own = !answer && !!line?.employeeId && service.settings().ownNotes.has(line.employeeId)
    if (!own && lasting >= JUDGE.lasting + 0.1) {
        const words = service.reads ? message.text : lastingSentences(message.text)
        const coordinates = line?.coordinates ?? withRoot({}, kernel.db, kernel.namespace)
        const written = answer ? [await service.writeAnswer(answer, { coordinates, sourceRefs: [`message:${messageId}`, `report_answer:${message.request_id.slice(4)}`, `line:${message.work_line_id}`], actor: 'user', at: message.created_at })].flatMap((outcome) => outcome ?? [])
            : !words ? [] : await service.write({ text: words.slice(0, 1500), origin: 'user_said', coordinates, sourceRefs: [`message:${messageId}`, `line:${message.work_line_id}`], actor: 'user', at: message.created_at })
        outcomes = written.map((outcome) => outcome.action)
        for (const outcome of written) {
            if ('id' in outcome) kernel.events.append({ type: 'memory_written', lineId: message.work_line_id as never, data: { memoryId: outcome.id, action: outcome.action }, actor: 'user' })
        }
    }
    service.store.change(null, 'ingest_message', actor, { ...(unjudged === null ? { lasting: Number(lasting.toFixed(2)), judged: true } : { unjudged }), outcomes, ...(own ? { own } : {}) })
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
