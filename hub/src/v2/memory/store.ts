import type { Database } from 'bun:sqlite'

import type { CoordinateSet, FacetTags, Maturity, MemoryEdgeKind, MemoryEntry, MemoryId, MemoryOrigin, MemoryStatus, MemoryTier, RecallMode } from '@matemind/protocol/v2'

import { newId } from '../kernel/ids'

/**
 * Data access for the v2 memory tables (schema: hub/src/v2/db/schema.ts, migrations 3 and 5).
 * No judgement here: the pipeline and the service decide.
 */

type EntryRow = {
    id: string; namespace: string; chain_id: string; text: string; coordinates: string; facets: string; maturity: string; origin: string
    source_refs: string; version: number; valid_from: number; valid_to: number | null; status: string; tier: string; pinned: number
    support: number; recall_count: number; used_count: number; last_seen_at: number | null; last_used_at: number | null
    created_at: number; updated_at: number
}

export type StoredEntry = MemoryEntry & {
    chainId: string
    supersedes: MemoryId | null
    supersededBy: MemoryId | null
    lastUsedAt: number | null
    lastSeenAt: number
    /** Facet tags of trial values: visible on the page, never used to filter or rank. */
    shadowFacets: FacetTags
}

export type NewEntry = {
    text: string
    coordinates: CoordinateSet
    facets: FacetTags
    maturity: Maturity
    origin: MemoryOrigin
    sourceRefs: string[]
    status: MemoryStatus
    tier: MemoryTier
    pinned?: boolean
    validTo?: number | null
    /** Join an existing version chain (edit, supersede). Default: a new chain. */
    chainId?: string
    support?: number
    /** v1 memory id, for an idempotent import (unique). */
    legacyRef?: string
    createdAt?: number
    /** Fixed id (the migration derives it from the v1 id so two runs give the same rows). Default: time-sorted random. */
    id?: string
}

/** An undo instruction stored with a change: how to restore the state before it. */
export type UndoOp =
    | { op: 'archive'; id: string }
    | { op: 'restore'; id: string; status: MemoryStatus; tier?: MemoryTier; pinned?: boolean; support?: number; validTo?: number | null; sourceRefs?: string[] }
    | { op: 'unsupersede'; newId: string; oldId: string; oldStatus: MemoryStatus }
    | { op: 'retag'; id: string; coordinates: CoordinateSet; facets: FacetTags; maturity: Maturity }
    | { op: 'unmerge'; id: string; support: number; sourceRefs: string[]; mergedId: string }
    | { op: 'reconflict'; a: string; b: string; aStatus: MemoryStatus; bStatus: MemoryStatus }
    | { op: 'domain_label'; name: string; label: string | null }
    | { op: 'registry'; table: 'layer' | 'facet_value'; key: string; value: string | null; status: string }

export type MemoryChange = {
    id: string; memoryId: string | null; action: string; actor: string; detail: unknown; undo: UndoOp | null; undoneAt: number | null; createdAt: number
}

type ChangeRow = { id: string; memory_id: string | null; action: string; actor: string; detail: string | null; undo: string | null; undone_at: number | null; created_at: number }

export class MemoryV2Store {
    constructor(readonly db: Database, readonly namespace: string, readonly now: () => number) {}

    insert(input: NewEntry, actor: string): StoredEntry {
        const at = input.createdAt ?? this.now()
        const id = input.id ?? newId('mem', at)
        const chainId = input.chainId ?? id
        this.db.transaction(() => {
            const version = input.chainId
                ? ((this.db.query('SELECT MAX(version) AS v FROM memory_entries WHERE chain_id = ?').get(chainId) as { v: number | null }).v ?? 0) + 1
                : 1
            this.db.query(`INSERT INTO memory_entries (id, namespace, chain_id, text, coordinates, facets, maturity, origin, source_refs, version, valid_from, valid_to, status, tier, pinned, support, last_seen_at, created_at, updated_at, legacy_ref)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
                .run(id, this.namespace, chainId, input.text, JSON.stringify(input.coordinates), JSON.stringify(input.facets), input.maturity, input.origin,
                    JSON.stringify(input.sourceRefs), version, at, input.validTo ?? null, input.status, input.tier, input.pinned ? 1 : 0, input.support ?? 1, at, at, this.now(), input.legacyRef ?? null)
            this.writeTags(id, input.coordinates, input.facets)
            this.db.query('INSERT INTO memory_fts (rowid, text) SELECT rowid, text FROM memory_entries WHERE id = ?').run(id)
            for (const ref of input.sourceRefs) this.addEdge(id, ref, 'source')
            this.change(id, 'create', actor, { status: input.status, origin: input.origin, text: input.text }, { op: 'archive', id }, input.id ? `mch_${input.id}_create` : undefined)
        })()
        return this.get(id)!
    }

    get(id: string): StoredEntry | null {
        const row = this.db.query('SELECT * FROM memory_entries WHERE id = ? AND namespace = ?').get(id, this.namespace) as EntryRow | null
        return row ? this.hydrate([row])[0]! : null
    }

    /** Entries by id, in the given order; unknown ids are skipped. */
    getMany(ids: string[]): StoredEntry[] {
        if (ids.length === 0) return []
        const rows = this.db.query(`SELECT * FROM memory_entries WHERE namespace = ? AND id IN (${ids.map(() => '?').join(',')})`).all(this.namespace, ...ids) as EntryRow[]
        const byId = new Map(this.hydrate(rows).map((entry) => [entry.id as string, entry]))
        return ids.map((id) => byId.get(id)).filter((entry): entry is StoredEntry => Boolean(entry))
    }

    /** Find by an 8+ character id prefix (as shown in MEMORY.md and the state pack). */
    findByPrefix(prefix: string): StoredEntry | null {
        const row = this.db.query('SELECT * FROM memory_entries WHERE namespace = ? AND id LIKE ? LIMIT 2').all(this.namespace, `${prefix}%`) as EntryRow[]
        return row.length === 1 ? this.hydrate(row)[0]! : null
    }

    /**
     * Entries whose every coordinate matches `line` (a layer not set on the entry matches anything).
     * `line` = null: no coordinate filter. `facet` = "key:value" (trial values never filter).
     */
    listMatching(options: { line: CoordinateSet | null; statuses?: MemoryStatus[]; facet?: string | null }): StoredEntry[] {
        const statuses = options.statuses ?? ['active']
        const params: Array<string | number> = [this.namespace, ...statuses]
        let sql = `SELECT e.* FROM memory_entries e WHERE e.namespace = ? AND e.status IN (${statuses.map(() => '?').join(',')})`
        if (options.line) {
            const pairs = Object.entries(options.line)
            const allowed = pairs.map(() => '(t.key = ? AND t.value = ?)').join(' OR ')
            sql += ` AND NOT EXISTS (SELECT 1 FROM memory_entry_tags t WHERE t.memory_id = e.id AND t.kind = 'coord'${pairs.length ? ` AND NOT (${allowed})` : ''})`
            for (const [key, value] of pairs) params.push(key, value)
        }
        if (options.facet) {
            const at = options.facet.indexOf(':')
            sql += ` AND EXISTS (SELECT 1 FROM memory_entry_tags f JOIN facet_values fv ON fv.facet_key = f.key AND fv.value = f.value
                WHERE f.memory_id = e.id AND f.kind = 'facet' AND f.key = ? AND f.value = ? AND fv.status = 'active')`
            params.push(options.facet.slice(0, at), options.facet.slice(at + 1))
        }
        sql += ' ORDER BY e.updated_at DESC'
        return this.hydrate(this.db.query(sql).all(...params) as EntryRow[])
    }

    /** Entries whose coordinate set is exactly `coords` (one address on the memory page). */
    listAtAddress(coords: CoordinateSet, statuses: MemoryStatus[] = ['active', 'candidate']): StoredEntry[] {
        const key = addressKey(coords)
        return this.listMatching({ line: coords, statuses }).filter((entry) => addressKey(entry.coordinates) === key)
    }

    update(id: string, patch: Partial<{ status: MemoryStatus; tier: MemoryTier; pinned: boolean; support: number; validTo: number | null; sourceRefs: string[]; lastSeenAt: number; usedCount: number; lastUsedAt: number; maturity: Maturity }>): void {
        const columns: Record<string, string> = { status: 'status', tier: 'tier', support: 'support', validTo: 'valid_to', lastSeenAt: 'last_seen_at', usedCount: 'used_count', lastUsedAt: 'last_used_at', maturity: 'maturity' }
        const sets: string[] = []
        const params: Array<string | number | null> = []
        for (const [key, column] of Object.entries(columns)) {
            const value = (patch as Record<string, unknown>)[key]
            if (value === undefined) continue
            sets.push(`${column} = ?`)
            params.push(value as string | number | null)
        }
        if (patch.pinned !== undefined) {
            sets.push('pinned = ?')
            params.push(patch.pinned ? 1 : 0)
        }
        if (patch.sourceRefs) {
            sets.push('source_refs = ?')
            params.push(JSON.stringify(patch.sourceRefs))
        }
        if (sets.length === 0) return
        sets.push('updated_at = ?')
        params.push(this.now(), id, this.namespace)
        this.db.query(`UPDATE memory_entries SET ${sets.join(', ')} WHERE id = ? AND namespace = ?`).run(...params)
    }

    /** Replace coordinates and facets (column and tag rows together). */
    retag(id: string, coords: CoordinateSet, facets: FacetTags): void {
        this.db.transaction(() => {
            this.db.query('DELETE FROM memory_entry_tags WHERE memory_id = ?').run(id)
            this.writeTags(id, coords, facets)
            this.db.query('UPDATE memory_entries SET coordinates = ?, facets = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(coords), JSON.stringify(facets), this.now(), id)
        })()
    }

    addEdge(fromId: string, toRef: string, kind: MemoryEdgeKind): void {
        this.db.query('INSERT OR IGNORE INTO memory_edges (from_id, to_ref, kind, created_at) VALUES (?, ?, ?, ?)').run(fromId, toRef, kind, this.now())
    }

    removeEdge(fromId: string, toRef: string, kind: MemoryEdgeKind): void {
        this.db.query('DELETE FROM memory_edges WHERE from_id = ? AND to_ref = ? AND kind = ?').run(fromId, toRef, kind)
    }

    edges(id: string): Array<{ fromId: string; toRef: string; kind: MemoryEdgeKind }> {
        const rows = this.db.query('SELECT from_id, to_ref, kind FROM memory_edges WHERE from_id = ? OR to_ref = ?').all(id, id) as Array<{ from_id: string; to_ref: string; kind: MemoryEdgeKind }>
        return rows.map((row) => ({ fromId: row.from_id, toRef: row.to_ref, kind: row.kind }))
    }

    /** Conflict edges between two entries that are both still live. */
    openConflicts(): Array<{ fromId: string; toRef: string; createdAt: number }> {
        const rows = this.db.query(`SELECT m.from_id, m.to_ref, m.created_at FROM memory_edges m
            JOIN memory_entries a ON a.id = m.from_id JOIN memory_entries b ON b.id = m.to_ref
            WHERE m.kind = 'conflicts' AND a.namespace = ? AND a.status IN ('active','candidate') AND b.status IN ('active','candidate')
            ORDER BY m.created_at`).all(this.namespace) as Array<{ from_id: string; to_ref: string; created_at: number }>
        return rows.map((row) => ({ fromId: row.from_id, toRef: row.to_ref, createdAt: row.created_at }))
    }

    /** All versions of the chain, oldest first. */
    versionChain(id: string): StoredEntry[] {
        const entry = this.get(id)
        if (!entry) return []
        const rows = this.db.query('SELECT * FROM memory_entries WHERE chain_id = ? ORDER BY version').all(entry.chainId) as EntryRow[]
        return this.hydrate(rows)
    }

    change(memoryId: string | null, action: string, actor: string, detail: unknown, undo: UndoOp | null = null, fixedId?: string): string {
        const at = this.now()
        const id = fixedId ?? newId('mch', at)
        this.db.query('INSERT INTO memory_changes (id, namespace, memory_id, action, actor, detail, undo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(id, this.namespace, memoryId, action, actor, detail == null ? null : JSON.stringify(detail), undo ? JSON.stringify(undo) : null, at)
        return id
    }

    changesSince(since: number): MemoryChange[] {
        const rows = this.db.query('SELECT * FROM memory_changes WHERE namespace = ? AND created_at >= ? ORDER BY rowid').all(this.namespace, since) as ChangeRow[]
        return rows.map(toChange)
    }

    getChange(id: string): MemoryChange | null {
        const row = this.db.query('SELECT * FROM memory_changes WHERE id = ? AND namespace = ?').get(id, this.namespace) as ChangeRow | null
        return row ? toChange(row) : null
    }

    /** The newest change of a memory that can still be undone. */
    lastUndoable(memoryId: string): MemoryChange | null {
        const row = this.db.query("SELECT * FROM memory_changes WHERE namespace = ? AND memory_id = ? AND undo IS NOT NULL AND undone_at IS NULL AND action != 'undo' ORDER BY rowid DESC LIMIT 1")
            .get(this.namespace, memoryId) as ChangeRow | null
        return row ? toChange(row) : null
    }

    markUndone(changeId: string): void {
        this.db.query('UPDATE memory_changes SET undone_at = ? WHERE id = ?').run(this.now(), changeId)
    }

    recall(memoryId: string, lineId: string | null, mode: RecallMode, query: string | null, rank: number): void {
        this.db.query('INSERT INTO memory_recalls (id, memory_id, line_id, mode, query, rank, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(newId('rc', this.now()), memoryId, lineId, mode, query, rank, this.now())
        this.db.query('UPDATE memory_entries SET recall_count = recall_count + 1 WHERE id = ?').run(memoryId)
    }

    recallsOfLine(lineId: string): Array<{ memoryId: string; mode: RecallMode; used: boolean | null }> {
        const rows = this.db.query('SELECT memory_id, mode, used FROM memory_recalls WHERE line_id = ? ORDER BY created_at').all(lineId) as Array<{ memory_id: string; mode: RecallMode; used: number | null }>
        return rows.map((row) => ({ memoryId: row.memory_id, mode: row.mode, used: row.used === null ? null : row.used === 1 }))
    }

    recallStats(memoryId: string): { recalled: number; used: number } {
        const row = this.db.query('SELECT COUNT(*) AS recalled, COALESCE(SUM(used = 1), 0) AS used FROM memory_recalls WHERE memory_id = ?').get(memoryId) as { recalled: number; used: number }
        return { recalled: row.recalled, used: row.used }
    }

    markRecallUsed(lineId: string, memoryId: string, used: boolean): void {
        this.db.query('UPDATE memory_recalls SET used = ? WHERE line_id = ? AND memory_id = ?').run(used ? 1 : 0, lineId, memoryId)
    }

    setVector(memoryId: string, vector: Float32Array): void {
        this.db.query('UPDATE memory_entries SET embedding = ? WHERE id = ?').run(new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength), memoryId)
    }

    vectors(ids: string[]): Map<string, Float32Array> {
        const out = new Map<string, Float32Array>()
        for (let i = 0; i < ids.length; i += 500) {
            const chunk = ids.slice(i, i + 500)
            const rows = this.db.query(`SELECT id, embedding FROM memory_entries WHERE embedding IS NOT NULL AND id IN (${chunk.map(() => '?').join(',')})`).all(...chunk) as Array<{ id: string; embedding: Uint8Array }>
            for (const row of rows) {
                const bytes = new Uint8Array(row.embedding)
                out.set(row.id, new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4)))
            }
        }
        return out
    }

    /** BM25 over memory_fts; returned best first. */
    keyword(match: string, limit: number): string[] {
        if (!match) return []
        try {
            const rows = this.db.query(`SELECT e.id FROM memory_fts f JOIN memory_entries e ON e.rowid = f.rowid
                WHERE memory_fts MATCH ? AND e.namespace = ? ORDER BY bm25(memory_fts) LIMIT ?`).all(match, this.namespace, limit) as Array<{ id: string }>
            return rows.map((row) => row.id)
        } catch {
            return []
        }
    }

    spend(kind: string, costUsd: number, latencyMs: number): void {
        this.db.query('INSERT INTO memory_spend (id, namespace, kind, cost_usd, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(newId('sp', this.now()), this.namespace, kind, costUsd, latencyMs, this.now())
    }

    spentSince(since: number): number {
        return (this.db.query('SELECT COALESCE(SUM(cost_usd), 0) AS total FROM memory_spend WHERE namespace = ? AND created_at >= ?').get(this.namespace, since) as { total: number }).total
    }

    bumpFacetHits(tags: FacetTags): void {
        for (const [facet, values] of Object.entries(tags)) {
            for (const item of values) this.db.query('UPDATE facet_values SET hits = hits + 1 WHERE facet_key = ? AND value = ?').run(facet, item.value)
        }
    }

    private writeTags(id: string, coords: CoordinateSet, facets: FacetTags): void {
        const insert = this.db.query('INSERT OR REPLACE INTO memory_entry_tags (memory_id, kind, key, value, confidence) VALUES (?, ?, ?, ?, ?)')
        for (const [layer, value] of Object.entries(coords)) insert.run(id, 'coord', layer, value, 1)
        for (const [facet, values] of Object.entries(facets)) for (const item of values) insert.run(id, 'facet', facet, item.value, item.confidence)
    }

    private hydrate(rows: EntryRow[]): StoredEntry[] {
        if (rows.length === 0) return []
        const trial = new Set((this.db.query("SELECT facet_key || ':' || value AS tag FROM facet_values WHERE status = 'trial'").all() as Array<{ tag: string }>).map((row) => row.tag))
        const ids = rows.map((row) => row.id)
        const supersedes = new Map<string, string>()
        const supersededBy = new Map<string, string>()
        for (let i = 0; i < ids.length; i += 400) {
            const chunk = ids.slice(i, i + 400)
            const marks = chunk.map(() => '?').join(',')
            const edges = this.db.query(`SELECT from_id, to_ref FROM memory_edges WHERE kind = 'supersedes' AND (from_id IN (${marks}) OR to_ref IN (${marks})) ORDER BY created_at`)
                .all(...chunk, ...chunk) as Array<{ from_id: string; to_ref: string }>
            for (const edge of edges) {
                supersedes.set(edge.from_id, edge.to_ref)
                supersededBy.set(edge.to_ref, edge.from_id)
            }
        }
        return rows.map((row) => {
            const all = JSON.parse(row.facets) as FacetTags
            const facets: FacetTags = {}
            const shadowFacets: FacetTags = {}
            for (const [facet, values] of Object.entries(all)) {
                for (const item of values) ((trial.has(`${facet}:${item.value}`) ? shadowFacets : facets)[facet] ??= []).push(item)
            }
            return {
                id: row.id as MemoryId, namespace: row.namespace, chainId: row.chain_id, text: row.text,
                coordinates: JSON.parse(row.coordinates) as CoordinateSet, facets, shadowFacets,
                maturity: row.maturity as Maturity, origin: row.origin as MemoryOrigin, sourceRefs: JSON.parse(row.source_refs) as string[],
                version: row.version, validFrom: row.valid_from, validTo: row.valid_to, status: row.status as MemoryStatus,
                tier: row.tier as MemoryTier, pinned: row.pinned === 1, support: row.support, recallCount: row.recall_count,
                usedCount: row.used_count, createdAt: row.created_at, updatedAt: row.updated_at,
                supersedes: (supersedes.get(row.id) ?? null) as MemoryId | null,
                supersededBy: (row.status === 'superseded' ? supersededBy.get(row.id) ?? null : null) as MemoryId | null,
                lastUsedAt: row.last_used_at, lastSeenAt: row.last_seen_at ?? row.updated_at
            }
        })
    }
}

export function addressKey(coords: CoordinateSet): string {
    return Object.entries(coords).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('|')
}

function toChange(row: ChangeRow): MemoryChange {
    return {
        id: row.id, memoryId: row.memory_id, action: row.action, actor: row.actor,
        detail: row.detail ? JSON.parse(row.detail) : null, undo: row.undo ? JSON.parse(row.undo) as UndoOp : null,
        undoneAt: row.undone_at, createdAt: row.created_at
    }
}
