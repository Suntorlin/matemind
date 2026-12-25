import type { Database } from 'bun:sqlite'

import type { CoordinateSet, EmbeddingPort, FacetTags, JudgePort, MemoryHit, MemorySearchInput, MemoryStatus, MemoryWriteOutcome } from '@matemind/protocol/v2'

import { buildMemoryPack, type StatePackMemory } from './inject'
import { mergeRules, type RulesFile } from './rules'
import { JUDGE } from './judge'
import { usedDomainKeys } from './tree'
import { conflictDecision, mergeTags, MemoryPipeline, type WriteRequest } from './pipeline'
import { SentenceSplitter, type ExtractorPort, type InboxPut, type MemoryInboxPort, type ReportPort } from './ports'
import { listFacets, listLayers, normalizeCoordinates, type FacetRow } from './registry'
import { publicEntry, searchMemories } from './search'
import { newId } from '../kernel/ids'
import { addressKey, MemoryV2Store, type MemoryChange, type StoredEntry, type UndoOp } from './store'

export type MemoryServiceDeps = {
    db: Database
    namespace: string
    now: () => number
    judge: JudgePort
    embedder?: EmbeddingPort | null
    extractor?: ExtractorPort
    inbox: MemoryInboxPort
    reports?: ReportPort | null
}

/** Experience with this much support or use is offered to the user as a principle. */
export const PRINCIPLE_AT = 5

/** The memory context's one entry point for the line scheduler, the MCP tools and the memory page API. */
export class MemoryService {
    readonly store: MemoryV2Store
    readonly pipeline: MemoryPipeline
    readonly inbox: MemoryInboxPort
    readonly reports: ReportPort | null
    private judge: JudgePort
    private readonly model: boolean
    private embedder: EmbeddingPort | null

    constructor(deps: MemoryServiceDeps) {
        this.store = new MemoryV2Store(deps.db, deps.namespace, deps.now)
        this.judge = deps.judge
        this.model = deps.extractor?.model === true
        this.embedder = deps.embedder ?? null
        this.inbox = deps.inbox
        this.reports = deps.reports ?? null
        this.pipeline = new MemoryPipeline({
            store: this.store, judge: deps.judge, embedder: this.embedder,
            extractor: deps.extractor ?? new SentenceSplitter(), inbox: deps.inbox
        })
    }

    /** A model reads what goes in. Without one the text is only cut into sentences. */
    get reads(): boolean {
        return this.model
    }

    /** A question to the judge that decides nothing by itself (did the user say this?). */
    ask: JudgePort['ask'] = (questions) => this.judge.ask(questions)

    // ---- write ----

    write(request: WriteRequest): Promise<MemoryWriteOutcome[]> {
        return this.pipeline.write(request)
    }

    /** The user's material: published as a "资料" report first, then every sentence goes through the pipeline. */
    async ingestMaterial(input: { title: string; text: string; coordinates: CoordinateSet; actor?: string }): Promise<{ reportId: string | null; outcomes: MemoryWriteOutcome[] }> {
        let reportId: string | null = null
        if (this.reports) {
            const report = await this.reports.create({
                title: `资料：${input.title}`,
                markdown: `> 你给的资料原文。记忆从这里提炼，每条记忆都链回这份资料。\n\n${input.text}`,
                metadata: { kind: 'material', coordinates: input.coordinates }
            })
            reportId = report.id
        }
        const outcomes = await this.pipeline.write({
            text: input.text, origin: 'material', coordinates: input.coordinates,
            sourceRefs: reportId ? [`report:${reportId}`] : [], actor: input.actor ?? 'user'
        })
        return { reportId, outcomes }
    }

    /**
     * A decision is raw material (decision_records). It becomes a memory only when the judge says it holds
     * from now on (lasting >= 0.6, asked by the pipeline for origin=decision); that memory gets a source
     * edge to decision:<id>. A one-time choice stays a record only.
     */
    async recordDecision(input: { question: string; options: string[]; choice: string; decidedBy: 'user' | 'employee' | 'rule'; coordinates: CoordinateSet; sourceRef?: string | null; actor?: string }): Promise<{ decisionId: string; outcome: MemoryWriteOutcome }> {
        const at = this.store.now()
        const decisionId = newId('dec', at)
        this.store.db.query('INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(decisionId, this.store.namespace, input.question, JSON.stringify(input.options), input.choice, input.decidedBy, JSON.stringify(input.coordinates), input.sourceRef ?? null, at)
        const outcome = await this.pipeline.writeOne({
            text: `${input.question.trim()} —— 选了：${input.choice.trim()}`, origin: 'decision', coordinates: input.coordinates,
            sourceRefs: [`decision:${decisionId}`, ...(input.sourceRef ? [input.sourceRef] : [])], actor: input.actor ?? input.decidedBy
        })
        return { decisionId, outcome }
    }

    /** A user-made, undirected link between two memories: one edge, from the smaller id. */
    relate(a: string, b: string, actor = 'user'): boolean {
        if (a === b || !this.store.get(a) || !this.store.get(b)) return false
        const [from, to] = [a, b].sort() as [string, string]
        this.store.addEdge(from, to, 'related')
        this.store.change(from, 'relate', actor, { with: to })
        return true
    }

    // ---- read ----

    /** `statuses`: default active. `book: false`: the user only looks, so no recall is written. */
    search(input: MemorySearchInput & { statuses?: MemoryStatus[]; book?: boolean; anyDomain?: boolean }, line: { id: string | null; coordinates: CoordinateSet | null }): Promise<MemoryHit[]> {
        return searchMemories({ store: this.store, embedder: this.embedder }, { ...input, lineCoordinates: line.coordinates, lineId: line.id })
    }

    /** Browse without a query: entries at exactly the `scope` address (every address when empty), newest first. */
    list(input: { scope?: string; facet?: string; statuses?: MemoryStatus[]; limit: number }): { entries: StoredEntry[]; total: number } {
        const layers = listLayers(this.store.db)
        const coords = input.scope && input.scope !== 'all' ? normalizeCoordinates(parseScope(input.scope), layers) : null
        const all = this.store.listMatching({ line: coords, statuses: input.statuses ?? ['active', 'candidate'], facet: input.facet ?? null })
        const exact = coords && Object.keys(coords).length ? all.filter((entry) => addressKey(entry.coordinates) === addressKey(coords)) : all
        return { entries: exact.slice(0, input.limit), total: exact.length }
    }

    /** For the line scheduler: the memory part of the state pack. */
    statePack(input: { lineId: string | null; coordinates: CoordinateSet; query?: string | null; budget?: number; maxChars?: number; preview?: boolean; rulesOnly?: boolean; relatedLimit?: number }): Promise<StatePackMemory> {
        return buildMemoryPack({ store: this.store, embedder: this.embedder }, input)
    }

    /** What a session of this line starts with: its standing rules, each said once, and how many memories it can look up. */
    async startRules(input: { lineId: string | null; coordinates: CoordinateSet; preview?: boolean }, file: RulesFile | null): Promise<{ markdown: string; count: number; more: number }> {
        const pack = await this.statePack({ ...input, rulesOnly: true, relatedLimit: 0 })
        const carried = this.store.getMany(pack.blocks.flatMap((block) => block.entries.map((entry) => entry.id)))
        const known = this.store.listMatching({ line: input.coordinates, statuses: ['active', 'archived'] })
        return { ...mergeRules(file, carried, known), more: pack.more }
    }

    get(id: string): StoredEntry | null {
        return this.store.get(id)
    }

    versions(id: string) {
        return this.store.versionChain(id).map(publicEntry)
    }

    /**
     * The memory book: one chapter per address (coordinate set) with resident / total counts,
     * ordered by the registry (root first), plus the number of open decisions.
     */
    book() {
        const layers = listLayers(this.store.db)
        const order = new Map(layers.map((layer, index) => [layer.key, index]))
        const chapters = new Map<string, { coordinates: CoordinateSet; resident: number; total: number }>()
        for (const entry of this.store.listMatching({ line: null, statuses: ['active'] })) {
            const key = addressKey(entry.coordinates)
            const chapter = chapters.get(key) ?? { coordinates: entry.coordinates, resident: 0, total: 0 }
            chapter.total += 1
            if (entry.tier === 'resident' || entry.pinned) chapter.resident += 1
            chapters.set(key, chapter)
        }
        const labelOf = new Map(layers.map((layer) => [layer.key, layer.label]))
        const sorted = [...chapters.values()].sort((a, b) => depth(a.coordinates, order) - depth(b.coordinates, order) || b.total - a.total)
        this.postDecisions()
        return {
            chapters: sorted.map((chapter) => {
                const ordered = Object.entries(chapter.coordinates).sort(([a], [b]) => (order.get(a) ?? 99) - (order.get(b) ?? 99))
                return {
                    coordinate: ordered.map(([layer, value]) => `@${layer}:${value}`).join(','),
                    label: ordered.map(([layer, value]) => layer === layers[0]?.key ? labelOf.get(layer)! : `${labelOf.get(layer) ?? layer}:${value}`).join(' / '),
                    resident: chapter.resident,
                    total: chapter.total,
                    summary: null
                }
            }),
            pendingDecisions: this.pendingInboxDecisions()
        }
    }

    registries() {
        return { layers: listLayers(this.store.db, true), facets: listFacets(this.store.db, true) }
    }

    /** The 5 kinds of decisions waiting for the user, computed from the data (domain changes come with the weekly clustering). */
    decisions() {
        const conflicts = this.store.openConflicts()
        const promote = this.store.listMatching({ line: null, statuses: ['active'] })
            .filter((entry) => entry.maturity === 'experience' && (entry.support >= PRINCIPLE_AT || entry.usedCount >= PRINCIPLE_AT))
        const { layers, facets } = this.registries()
        const facetValues = facets.flatMap((facet) => facet.values.filter((value) => value.status === 'trial').map((value) => ({ facet: facet.key, value })))
        const newLayers = layers.filter((layer) => layer.status === 'trial')
        return { conflicts, promote, facetValues, domainChanges: [] as unknown[], newLayers }
    }

    /**
     * Put every decision the data shows into the inbox (the only gate, ARCHITECTURE §3.6). dedupeKey =
     * source, so an open card is counted, not repeated. A card the user answered or dismissed in the last
     * 7 days is not asked again (for example "later" on a trial facet value). Returns how many were put.
     */
    postDecisions(): number {
        const decisions = this.decisions()
        const cards: InboxPut[] = [
            ...decisions.conflicts.flatMap((conflict) => {
                const a = this.store.get(conflict.fromId)
                const b = this.store.get(conflict.toRef)
                return a && b ? [conflictDecision(a, b)] : []
            }),
            ...decisions.promote.map((entry) => promoteDecision(entry)),
            ...decisions.facetValues.map((item) => facetValueDecision(item.facet, item.value)),
            ...decisions.newLayers.map((layer) => newLayerDecision(layer))
        ]
        let put = 0
        for (const card of cards) {
            // Already open: leave it alone (a put would raise its count on every pass, with no new evidence).
            if (card.dedupeKey && (this.openCard(card.dedupeKey) || this.recentlyClosed(card.dedupeKey))) continue
            this.inbox.put(card)
            put += 1
        }
        return put
    }

    /** Open memory decision cards in the inbox (read-only on inbox_items, AD-21). This is what the page shows. */
    pendingInboxDecisions(): number {
        try {
            const row = this.store.db.query(`SELECT COUNT(*) AS n FROM inbox_items WHERE namespace = ? AND kind = 'decision' AND status IN ('open', 'seen')
                AND json_extract(payload, '$.source') LIKE 'memory:%'`).get(this.store.namespace) as { n: number }
            return row.n
        } catch {
            return 0
        }
    }

    private openCard(dedupeKey: string): boolean {
        try {
            return Boolean(this.store.db.query("SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open', 'seen') LIMIT 1").get(this.store.namespace, dedupeKey))
        } catch {
            return false
        }
    }

    private recentlyClosed(dedupeKey: string): boolean {
        try {
            return Boolean(this.store.db.query("SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('done', 'dismissed') AND updated_at >= ? LIMIT 1")
                .get(this.store.namespace, dedupeKey, this.store.now() - 7 * 24 * 3600_000))
        } catch {
            return false
        }
    }

    // ---- change (every change is a memory_changes row with an undo) ----

    /** Editing the text makes a new version in the same chain, from the user; the old one is superseded. */
    editText(id: string, text: string, actor = 'user'): StoredEntry | null {
        const old = this.store.get(id)
        if (!old || old.status === 'superseded') return null
        const next = this.store.insert({
            text: text.trim(), coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity, origin: 'user_edit',
            sourceRefs: old.sourceRefs, status: old.status === 'archived' ? 'active' : old.status, tier: old.tier, pinned: old.pinned,
            chainId: old.chainId, support: old.support
        }, actor)
        this.store.update(old.id, { status: 'superseded', validTo: this.store.now() })
        this.store.addEdge(next.id, old.id, 'supersedes')
        this.store.change(next.id, 'edit', actor, { from: old.text, to: next.text }, { op: 'unsupersede', newId: next.id, oldId: old.id, oldStatus: old.status })
        return this.store.get(next.id)
    }

    retag(id: string, patch: { coordinates?: CoordinateSet; facets?: FacetTags }, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        const coordinates = patch.coordinates ? normalizeCoordinates(patch.coordinates, listLayers(this.store.db)) : old.coordinates
        const facets = { ...mergeTags(old.facets, old.shadowFacets), ...(patch.facets ?? {}) }
        this.store.retag(id, coordinates, facets)
        const maturity = facets.maturity?.[0]?.value
        if (maturity && maturity !== old.maturity) this.store.update(id, { maturity: maturity as StoredEntry['maturity'] })
        this.store.change(id, 'retag', actor, { coordinates, facets }, { op: 'retag', id, coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity })
        return true
    }

    setPinned(id: string, pinned: boolean, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        this.store.update(id, { pinned, ...(pinned ? { tier: 'resident' as const } : {}) })
        this.store.change(id, pinned ? 'pin' : 'unpin', actor, null, { op: 'restore', id, status: old.status, pinned: old.pinned, tier: old.tier })
        return true
    }

    setStatus(id: string, status: 'active' | 'archived', actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old || old.status === status || old.status === 'superseded') return false
        this.store.update(id, { status, ...(status === 'active' ? { lastSeenAt: this.store.now() } : {}) })
        this.store.change(id, status === 'archived' ? 'archive' : 'activate', actor, { text: old.text }, { op: 'restore', id, status: old.status, tier: old.tier })
        return true
    }

    /** The user upgrades an experience to a principle (one of the 5 decisions). */
    promoteToPrinciple(id: string, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        const facets = { ...mergeTags(old.facets, old.shadowFacets), maturity: [{ value: 'principle', confidence: 1 }] }
        this.store.retag(id, old.coordinates, facets)
        this.store.update(id, { maturity: 'principle', status: 'active' })
        this.store.change(id, 'promote_principle', actor, { text: old.text }, { op: 'retag', id, coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity })
        return true
    }

    /** The user settles a conflict: `keepId` stays active and supersedes the other; or both stay. */
    resolveConflict(keepId: string, a: string, b: string, actor = 'user'): boolean {
        const first = this.store.get(a)
        const second = this.store.get(b)
        if (!first || !second) return false
        this.store.removeEdge(a, b, 'conflicts')
        this.store.removeEdge(b, a, 'conflicts')
        const undo: UndoOp = { op: 'reconflict', a, b, aStatus: first.status, bStatus: second.status }
        if (keepId === 'both') {
            this.store.update(a, { status: 'active' })
            this.store.update(b, { status: 'active' })
            this.store.change(a, 'resolve_conflict', actor, { kept: 'both', other: b }, undo)
            return true
        }
        const dropId = keepId === a ? b : a
        this.store.update(keepId, { status: 'active' })
        this.store.update(dropId, { status: 'superseded', validTo: this.store.now() })
        this.store.addEdge(keepId, dropId, 'supersedes')
        this.store.change(keepId, 'resolve_conflict', actor, { kept: keepId, dropped: dropId }, undo)
        return true
    }

    /**
     * Rename a domain for display (the memory page edits it in place). `key` is the domain key or an alias.
     * Logged with an undo. Returns null when no such domain exists.
     */
    setDomainLabel(key: string, label: string, actor = 'user'): { key: string; label: string; aliases: string[] } | null {
        const rows = this.store.db.query("SELECT name, label, aliases FROM domains WHERE namespace = ? AND status != 'retired'").all(this.store.namespace) as Array<{ name: string; label: string | null; aliases: string }>
        let row = rows.find((item) => item.name === key) ?? rows.find((item) => (JSON.parse(item.aliases || '[]') as string[]).includes(key))
        if (!row) {
            // A key used in coordinates but never registered (e.g. a line opened with @domain:agent): register it now.
            if (!usedDomainKeys(this).includes(key)) return null
            const at = this.store.now()
            this.store.db.query("INSERT INTO domains (id, namespace, name, aliases, status, created_at, updated_at) VALUES (?, ?, ?, '[]', 'active', ?, ?)").run(`dom-${key}`, this.store.namespace, key, at, at)
            row = { name: key, label: null, aliases: '[]' }
        }
        const next = label.trim()
        this.store.db.query('UPDATE domains SET label = ?, updated_at = ? WHERE namespace = ? AND name = ?').run(next, this.store.now(), this.store.namespace, row.name)
        this.store.change(null, 'domain_label', actor, { name: row.name, from: row.label, to: next }, { op: 'domain_label', name: row.name, label: row.label })
        return { key: row.name, label: next, aliases: JSON.parse(row.aliases || '[]') as string[] }
    }

    /** Undo the newest undoable change of a memory (memoryUndo route). */
    undoLast(memoryId: string, actor = 'user'): boolean {
        return this.undoLastShowing(memoryId, actor) !== null
    }

    /**
     * Undo the newest change and return the id the page should show next: undoing an edit brings back
     * the previous version, so that id is returned; otherwise the same id. null = nothing to undo.
     */
    undoLastShowing(memoryId: string, actor = 'user'): string | null {
        const change = this.store.lastUndoable(memoryId)
        if (!change || !this.undo(change.id, actor)) return null
        return change.undo?.op === 'unsupersede' && change.undo.newId === memoryId ? change.undo.oldId : memoryId
    }

    /** Undo one change (from the morning report or the page). */
    undo(changeId: string, actor = 'user'): boolean {
        const change = this.store.getChange(changeId)
        if (!change || change.undoneAt || !change.undo) return false
        applyUndo(this.store, change.undo)
        this.store.markUndone(changeId)
        this.store.change(change.memoryId, 'undo', actor, { changeId, action: change.action })
        return true
    }

    changesSince(since: number): MemoryChange[] {
        return this.store.changesSince(since)
    }

    /** Embed active and candidate entries that have no vector yet (migrated rows, offline writes). Returns how many. */
    async backfillEmbeddings(batch = 64): Promise<number> {
        if (!this.embedder) return 0
        const rows = this.store.db.query("SELECT id, text FROM memory_entries WHERE namespace = ? AND embedding IS NULL AND status IN ('active','candidate') ORDER BY updated_at DESC LIMIT ?")
            .all(this.store.namespace, batch) as Array<{ id: string; text: string }>
        if (rows.length === 0) return 0
        const vectors = await this.embedder.embed(rows.map((row) => row.text))
        if (vectors.length === 0) return 0 // offline embedder: nothing to do
        rows.forEach((row, index) => { if (vectors[index]) this.store.setVector(row.id, vectors[index]!) })
        return rows.length
    }

    // ---- feedback ----

    /**
     * At delivery: which injected or found memories shaped the result. With `usedIds` the caller says it;
     * otherwise the judge is asked one yes/no per recalled memory (one request). A candidate used once is promoted.
     */
    async markUsed(lineId: string, input: { usedIds?: string[]; resultText?: string }): Promise<string[]> {
        const recalledIds = [...new Set(this.store.recallsOfLine(lineId).map((recall) => recall.memoryId))]
        let used: string[] = input.usedIds?.filter((id) => recalledIds.includes(id)) ?? []
        if (!input.usedIds && input.resultText && recalledIds.length > 0) {
            const entries = this.store.getMany(recalledIds).slice(0, 30)
            const answers = await this.judge.ask(entries.map((entry) => ({
                id: entry.id, type: 'yes_no' as const, candidate: input.resultText!.slice(0, 4000),
                instructions: `\`candidate\` is the result an agent delivered. Did this memory visibly shape the result: «${entry.text}»?`
            })))
            used = answers.filter((answer) => (answer.probabilities.yes ?? 0) >= JUDGE.sure).map((answer) => answer.id)
        }
        const now = this.store.now()
        for (const id of recalledIds) this.store.markRecallUsed(lineId, id, used.includes(id))
        for (const id of used) {
            const entry = this.store.get(id)
            if (!entry) continue
            // Two memories that contradict each other wait for the user, also when one of them was used.
            const promote = entry.status === 'candidate' && !this.store.edges(id).some((edge) => edge.kind === 'conflicts')
            this.store.update(id, { usedCount: entry.usedCount + 1, lastUsedAt: now, ...(promote ? { status: 'active' as const } : {}) })
            if (promote) this.store.change(id, 'promote_used', 'system:memory', { lineId, text: entry.text }, { op: 'restore', id, status: 'candidate' })
        }
        return used
    }

    /**
     * Apply the user's answer to one of the memory decision cards. Returns false when the card is not ours or the
     * choice is none of its options. Every change carries `actor` and an undo, so undoDecision can take it back.
     */
    applyDecision(source: string, choice: string, actor = 'user'): boolean {
        const [scope, kind, ...rest] = source.split(':')
        if (scope !== 'memory') return false
        if (kind === 'conflict' && rest.length === 2) {
            const [a, b] = rest as [string, string]
            if (choice === 'both') return this.resolveConflict('both', a, b, actor)
            const keep = choice.startsWith('keep:') ? choice.slice(5) : null
            return keep === a || keep === b ? this.resolveConflict(keep, a, b, actor) : false
        }
        if (kind === 'promote' && rest.length === 1) {
            if (choice === 'promote') return this.promoteToPrinciple(rest[0]!, actor)
            const entry = choice === 'keep' ? this.store.get(rest[0]!) : null
            if (!entry) return false
            this.store.update(entry.id, { support: 1 })
            this.store.change(entry.id, 'keep_experience', actor, { text: entry.text }, { op: 'restore', id: entry.id, status: entry.status, support: entry.support })
            return true
        }
        const status = choice === 'accept' ? 'active' : choice === 'drop' ? 'retired' : null
        if (kind === 'layer' && rest.length === 1) return status ? this.setRegistry('layer', rest[0]!, null, status, actor) : choice === 'later'
        if (kind === 'facet_value' && rest.length >= 2) return status ? this.setRegistry('facet_value', rest[0]!, rest.slice(1).join(':'), status, actor) : choice === 'later'
        return false
    }

    private setRegistry(table: 'layer' | 'facet_value', key: string, value: string | null, status: string, actor: string): boolean {
        const before = registryStatus(this.store, table, key, value)
        if (before === null) return false
        const undo: UndoOp = { op: 'registry', table, key, value, status: before }
        applyUndo(this.store, { ...undo, status })
        this.store.change(null, 'registry', actor, { table, key, value, status }, undo)
        return true
    }

    /**
     * Take back everything one decision changed, newest first. 'changed' = something was edited, merged or replaced
     * since, so putting the old state back would lose that; nothing is touched then.
     */
    undoDecision(actor: string): 'done' | 'changed' {
        const rows = this.store.db.query('SELECT id FROM memory_changes WHERE namespace = ? AND actor = ? AND undo IS NOT NULL AND undone_at IS NULL ORDER BY rowid DESC').all(this.store.namespace, actor) as Array<{ id: string }>
        const changes = rows.map((row) => this.store.getChange(row.id)!)
        if (!changes.every((change) => this.stillStands(change))) return 'changed'
        for (const change of changes) this.undo(change.id)
        return 'done'
    }

    private stillStands(change: MemoryChange): boolean {
        const status = (id: string) => this.store.get(id)?.status
        const op = change.undo!
        switch (op.op) {
            case 'reconflict': {
                const { kept, dropped } = change.detail as { kept: string; dropped?: string }
                return kept === 'both' ? status(op.a) === 'active' && status(op.b) === 'active' : status(kept) === 'active' && status(dropped!) === 'superseded'
            }
            case 'registry': return registryStatus(this.store, op.table, op.key, op.value) === (change.detail as { status: string }).status
            case 'retag': return status(op.id) === 'active' && this.store.get(op.id)!.maturity === 'principle'
            default: return !change.memoryId || status(change.memoryId) === 'active'
        }
    }
}

function registryStatus(store: MemoryV2Store, table: 'layer' | 'facet_value', key: string, value: string | null): string | null {
    const row = table === 'layer'
        ? store.db.query('SELECT status FROM address_layers WHERE key = ?').get(key)
        : store.db.query('SELECT status FROM facet_values WHERE facet_key = ? AND value = ?').get(key, value)
    return (row as { status: string } | null)?.status ?? null
}

export function applyUndo(store: MemoryV2Store, op: UndoOp): void {
    switch (op.op) {
        case 'archive':
            store.update(op.id, { status: 'archived' })
            return
        case 'restore':
            store.update(op.id, {
                status: op.status,
                ...(op.tier ? { tier: op.tier } : {}),
                ...(op.pinned !== undefined ? { pinned: op.pinned } : {}),
                ...(op.support !== undefined ? { support: op.support } : {}),
                ...(op.validTo !== undefined ? { validTo: op.validTo } : {}),
                ...(op.sourceRefs ? { sourceRefs: op.sourceRefs } : {})
            })
            return
        case 'unsupersede':
            store.update(op.newId, { status: 'archived' })
            store.update(op.oldId, { status: op.oldStatus === 'superseded' ? 'active' : op.oldStatus, validTo: null })
            store.removeEdge(op.newId, op.oldId, 'supersedes')
            return
        case 'retag':
            store.retag(op.id, op.coordinates, op.facets)
            store.update(op.id, { maturity: op.maturity })
            return
        case 'unmerge':
            store.update(op.id, { support: op.support, sourceRefs: op.sourceRefs })
            store.update(op.mergedId, { status: 'active', validTo: null })
            store.removeEdge(op.id, op.mergedId, 'supersedes')
            return
        case 'domain_label':
            store.db.query('UPDATE domains SET label = ?, updated_at = ? WHERE namespace = ? AND name = ?').run(op.label, store.now(), store.namespace, op.name)
            return
        case 'registry':
            if (op.table === 'layer') store.db.query('UPDATE address_layers SET status = ? WHERE key = ?').run(op.status, op.key)
            else store.db.query('UPDATE facet_values SET status = ? WHERE facet_key = ? AND value = ?').run(op.status, op.key, op.value)
            return
        case 'reconflict':
            store.update(op.a, { status: op.aStatus, validTo: null })
            store.update(op.b, { status: op.bStatus, validTo: null })
            store.removeEdge(op.a, op.b, 'supersedes')
            store.removeEdge(op.b, op.a, 'supersedes')
            store.addEdge(op.a, op.b, 'conflicts')
            return
    }
}

export function promoteDecision(entry: StoredEntry): InboxPut {
    return {
        kind: 'decision', title: '这条经验要升为原则吗？', lineId: null, employeeId: entry.coordinates.employee ?? null,
        dedupeKey: `memory:promote:${entry.id}`,
        payload: {
            question: `${entry.text}\n（被提到 ${entry.support} 次，被用上 ${entry.usedCount} 次）`,
            options: [{ id: 'promote', label: '升为原则', recommended: true }, { id: 'keep', label: '保持经验' }],
            source: `memory:promote:${entry.id}`
        }
    }
}

export function newLayerDecision(layer: { key: string; label: string; parent: string | null }): InboxPut {
    return {
        kind: 'decision', title: `新地址层「${layer.label}」试用中，转正吗？`, lineId: null, employeeId: null,
        dedupeKey: `memory:layer:${layer.key}`,
        payload: {
            question: `地址层 ${layer.key}（${layer.label}），上一层是 ${layer.parent ?? '无'}。转正后开工注入会按它分块。`,
            options: [{ id: 'accept', label: '转正' }, { id: 'drop', label: '丢弃' }, { id: 'later', label: '再试用一阵' }],
            source: `memory:layer:${layer.key}`
        }
    }
}

export function facetValueDecision(facet: string, value: FacetRow['values'][number]): InboxPut {
    return {
        kind: 'decision', title: `新分面值「${value.label}」试用中，转正吗？`, lineId: null, employeeId: null,
        dedupeKey: `memory:facet_value:${facet}:${value.value}`,
        payload: {
            question: `${facet}:${value.value} — ${value.covers}（已命中 ${value.hits} 条）`,
            options: [{ id: 'accept', label: '转正', recommended: value.hits >= 5 }, { id: 'drop', label: '丢弃' }, { id: 'later', label: '再试用一阵' }],
            source: `memory:facet_value:${facet}:${value.value}`
        }
    }
}

export function parseScope(scope: string): CoordinateSet {
    const coords: CoordinateSet = {}
    for (const part of scope.split(',')) {
        const m = /^@([a-z][a-z0-9_]{0,31}):(.+)$/.exec(part.trim())
        if (m) coords[m[1]!] = m[2]!
    }
    return coords
}

function depth(coords: CoordinateSet, order: Map<string, number>): number {
    return Math.max(-1, ...Object.keys(coords).map((key) => order.get(key) ?? 99)) * 100 + Object.keys(coords).length
}
