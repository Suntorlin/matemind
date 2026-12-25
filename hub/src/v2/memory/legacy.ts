import type { Database } from 'bun:sqlite'

import type { CoordinateSet, FacetTags, Maturity, MemoryOrigin, MemoryStatus } from '@matemind/protocol/v2'

import { listLayers } from './registry'
import { createHash } from 'node:crypto'

import { rerankStep } from './nightly'
import { unescapeHtml } from './unescape'
import type { MemoryService } from './service'

/**
 * v1 → v2 memory conversion, for the migration context (hub/src/v2/migrate). Pure mapping plus an
 * idempotent insert keyed on legacy_ref = "v1:<id>". No paid calls: topics stay empty and the nightly
 * re-rank sets the resident blocks. Rules (design §十 迁移):
 * - archived: not migrated (the v1 table stays read-only).
 * - decisions (source = decision): not memories; they stay raw material. Skipped here.
 * - pending in the user's own words: active (the user said it). Other pending: candidate.
 * - project → @domain:<project> (worktree suffixes dropped); employee_id → @employee:<id>; root always set.
 * - pinned → resident and pinned; the rest on demand.
 */
export type LegacyMemoryRow = {
    id: string
    text: string
    level: string
    scope: string
    status: string
    source: string
    said: number
    support: number
    employee_id: string | null
    pinned: number
    created_at: number
}

export type LegacyMapping =
    | { skip: 'archived' | 'decision' | 'empty' }
    | { skip?: undefined; text: string; coordinates: CoordinateSet; facets: FacetTags; maturity: Maturity; origin: MemoryOrigin; status: MemoryStatus; pinned: boolean; support: number; legacyRef: string; createdAt: number }

const ORIGIN_BY_SOURCE: Record<string, MemoryOrigin> = {
    user_message: 'user_said',
    user_edit: 'user_edit',
    import: 'user_edit',
    propose: 'agent',
    employee_curator: 'agent',
    claude_auto: 'agent'
}

export function mapLegacy(row: LegacyMemoryRow, root: { layer: string; value: string }): LegacyMapping {
    if (row.status === 'archived') return { skip: 'archived' }
    if (row.source === 'decision') return { skip: 'decision' }
    const text = row.text.trim()
    if (!text) return { skip: 'empty' }
    let origin = ORIGIN_BY_SOURCE[row.source] ?? 'agent'
    if (row.said === 1 && origin === 'agent') origin = 'user_said'
    const userWords = origin === 'user_said' || origin === 'user_edit'
    const status: MemoryStatus = row.status === 'active' ? 'active' : row.status === 'pending' && userWords ? 'active' : 'candidate'
    const maturity: Maturity = row.level === 'fact' || row.level === 'principle' ? row.level : 'experience'
    const coordinates: CoordinateSet = { [root.layer]: root.value }
    if (row.employee_id) coordinates.employee = row.employee_id
    const domain = domainOf(row.scope)
    if (domain) coordinates.domain = domain
    return {
        text: userWords ? text : unescapeHtml(text), coordinates, facets: { maturity: [{ value: maturity, confidence: 1 }] }, maturity, origin, status,
        pinned: row.pinned === 1, support: Math.max(1, row.support), legacyRef: `v1:${row.id}`, createdAt: row.created_at
    }
}

/** "web-app-wt-motion-mannequin" → "web-app"; "" → null. */
export function domainOf(scope: string): string | null {
    const clean = scope.trim().replace(/-wt-.*$/, '').replace(/-worktrees?$/, '')
    return clean || null
}

/** Import v1 rows. Rows already imported (same legacy_ref) are skipped. Returns counts by outcome. */
export function importLegacy(service: MemoryService, rows: LegacyMemoryRow[], actor = 'system:migrate'): Record<string, number> {
    const { db, namespace } = service.store
    const root = listLayers(db).find((layer) => layer.parent === null)
    const counts: Record<string, number> = {}
    const bump = (key: string) => { counts[key] = (counts[key] ?? 0) + 1 }
    for (const row of rows) {
        const mapped = mapLegacy(row, { layer: root?.key ?? 'user', value: namespace })
        if (mapped.skip) {
            bump(`skip_${mapped.skip}`)
            continue
        }
        if (db.query('SELECT 1 FROM memory_entries WHERE legacy_ref = ?').get(mapped.legacyRef)) {
            bump('already')
            continue
        }
        service.store.insert({
            text: mapped.text, coordinates: mapped.coordinates, facets: mapped.facets, maturity: mapped.maturity, origin: mapped.origin,
            sourceRefs: [`legacy:${mapped.legacyRef}`], status: mapped.status, tier: mapped.pinned ? 'resident' : 'on_demand',
            pinned: mapped.pinned, support: mapped.support, legacyRef: mapped.legacyRef, createdAt: mapped.createdAt, id: legacyEntryId(mapped.legacyRef)
        }, actor)
        bump(mapped.status)
    }
    return counts
}

/** Read the v1 rows from a v1 database (opened read-only by the caller). */
export function readLegacyRows(v1: Database, namespace = 'default'): LegacyMemoryRow[] {
    return v1.query(`SELECT id, text, level, scope, status, source, said, support, employee_id, pinned, created_at FROM memories
        WHERE namespace = ? AND status != 'archived' ORDER BY created_at`).all(namespace) as LegacyMemoryRow[]
}

/**
 * Stable count keys of migrateLegacyMemory. Every key is always present (0 when nothing happened),
 * so the migration report can compare them one by one. Do not rename; add new keys at the end.
 */
export const LEGACY_COUNT_KEYS = {
    memory_imported: 'v1 memories written as entries this run (= memory_active + memory_candidate)',
    memory_active: 'of those, active',
    memory_candidate: 'of those, candidate',
    memory_already: 'already imported earlier (same legacy_ref), skipped',
    memory_skip_archived: 'archived non-decision v1 memories, not migrated (design §十)',
    memory_skip_decision: 'decision memories not archived; they go to decision_records instead',
    memory_skip_empty: 'empty text, skipped',
    vector_copied: 'v1 vectors of the same model written to embedding',
    vector_bad: 'v1 vectors that could not be parsed',
    decision_record: 'decision_records written this run (all decisions, archived too)',
    decision_already: 'decision_records already present',
    link_related: "memory_links written as 'related' edges",
    link_skipped: 'links with an end that is archived, a decision, or missing',
    inbox_candidate: 'untidied employee_inbox memories written as candidates',
    inbox_already: 'inbox memories already imported',
    inbox_empty: 'inbox memories with empty text, skipped',
    rerank_changed: 'tier changes of the resident re-rank right after the import'
} as const
export type LegacyCountKey = keyof typeof LEGACY_COUNT_KEYS
export type LegacyCounts = Record<LegacyCountKey, number>

/** "情境：…；选项：a/b；你选了：x" → parts (same parser as the migration context). */
export function parseDecision(text: string): { question: string; options: string[]; choice: string } {
    const m = /^情境[:：](.*?)[；;]\s*选项[:：](.*?)[；;]\s*你选了[:：](.*)$/s.exec(text.trim())
    if (!m) return { question: text.trim(), options: [], choice: text.trim() }
    return { question: m[1]!.trim(), options: m[2]!.split(/\s*\/\s*/).map((option) => option.trim()).filter(Boolean), choice: m[3]!.trim() }
}

type V1DecisionRow = LegacyMemoryRow & { session_id: string | null }

/**
 * Everything memory-shaped in a v1 database, in one call (the migration context only verifies and reports):
 * 1. memories (not archived, not decisions) → memory_entries, with the v1 vector when it is the same model;
 * 2. every decision (archived too) → decision_records, raw material, no paid calls;
 * 3. memory_links → one 'related' edge per pair, from the smaller new id;
 * 4. employee_inbox kind=memory status=new → candidates at @employee;
 * 5. re-rank residents once so the blocks are right before the first night.
 * Idempotent: legacy_ref "v1:<id>" / "v1:employee_inbox:<id>"; decision_records "v1:<id>".
 */
export function migrateLegacyMemory(service: MemoryService, v1: Database, options: { embedModel?: string; namespace?: string } = {}): LegacyCounts {
    const namespace = options.namespace ?? 'default'
    const { db } = service.store
    const counts = Object.fromEntries(Object.keys(LEGACY_COUNT_KEYS).map((key) => [key, 0])) as LegacyCounts
    const add = (key: LegacyCountKey, n = 1) => { counts[key] += n }
    const root = listLayers(db).find((layer) => layer.parent === null)
    const rootCoord = { [root?.key ?? 'user']: service.store.namespace }

    // 1. memories
    const imported = importLegacy(service, readLegacyRows(v1, namespace))
    add('memory_active', imported.active ?? 0)
    add('memory_candidate', imported.candidate ?? 0)
    add('memory_imported', (imported.active ?? 0) + (imported.candidate ?? 0))
    add('memory_already', imported.already ?? 0)
    add('memory_skip_decision', imported.skip_decision ?? 0)
    add('memory_skip_empty', imported.skip_empty ?? 0)
    add('memory_skip_archived', (v1.query("SELECT COUNT(*) AS n FROM memories WHERE namespace = ? AND status = 'archived' AND source != 'decision'").get(namespace) as { n: number }).n)

    // vectors of the same model, written once
    const model = options.embedModel ?? 'openai/text-embedding-3-small'
    const vectors = v1.query('SELECT memory_id, vector FROM memory_vectors WHERE namespace = ? AND model = ?').all(namespace, model) as Array<{ memory_id: string; vector: string }>
    const byLegacy = legacyIdMap(db)
    for (const row of vectors) {
        const id = byLegacy.get(`v1:${row.memory_id}`)
        if (!id || db.query('SELECT 1 FROM memory_entries WHERE id = ? AND embedding IS NOT NULL').get(id)) continue
        try {
            service.store.setVector(id, Float32Array.from(JSON.parse(row.vector) as number[]))
            add('vector_copied')
        } catch {
            add('vector_bad')
        }
    }

    // 2. decisions → decision_records
    const decisions = v1.query("SELECT id, text, level, scope, status, source, said, support, employee_id, pinned, created_at, session_id FROM memories WHERE namespace = ? AND source = 'decision' ORDER BY created_at")
        .all(namespace) as V1DecisionRow[]
    for (const row of decisions) {
        const d = parseDecision(row.text)
        const coordinates: Record<string, string> = { ...rootCoord }
        if (row.employee_id) coordinates.employee = row.employee_id
        const domain = domainOf(row.scope)
        if (domain) coordinates.domain = domain
        const result = db.query(`INSERT OR IGNORE INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, source_ref, legacy_ref, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            `dec_v1_${row.id}`, service.store.namespace, d.question, JSON.stringify(d.options), d.choice,
            row.said === 1 || !row.employee_id ? 'user' : 'employee', JSON.stringify(coordinates),
            row.session_id ? `session:${row.session_id}` : null, `v1:${row.id}`, row.created_at)
        add(result.changes > 0 ? 'decision_record' : 'decision_already')
    }

    // 3. links → related edges
    const links = v1.query('SELECT from_id, to_id FROM memory_links WHERE namespace = ?').all(namespace) as Array<{ from_id: string; to_id: string }>
    const fresh = legacyIdMap(db)
    for (const link of links) {
        const a = fresh.get(`v1:${link.from_id}`)
        const b = fresh.get(`v1:${link.to_id}`)
        if (!a || !b || a === b) {
            add('link_skipped')
            continue
        }
        const [from, to] = [a, b].sort() as [string, string]
        service.store.addEdge(from, to, 'related')
        add('link_related')
    }

    // 4. untidied employee inbox memories → candidates
    let inbox: Array<{ id: string; employee_id: string; text: string; created_at: number }> = []
    try {
        inbox = v1.query("SELECT id, employee_id, text, created_at FROM employee_inbox WHERE namespace = ? AND kind = 'memory' AND status = 'new'").all(namespace) as typeof inbox
    } catch {
        inbox = []
    }
    for (const row of inbox) {
        const legacyRef = `v1:employee_inbox:${row.id}`
        if (!row.text.trim()) {
            add('inbox_empty')
            continue
        }
        if (db.query('SELECT 1 FROM memory_entries WHERE legacy_ref = ?').get(legacyRef)) {
            add('inbox_already')
            continue
        }
        service.store.insert({
            text: unescapeHtml(row.text).trim(), coordinates: { ...rootCoord, employee: row.employee_id }, facets: { maturity: [{ value: 'experience', confidence: 1 }] },
            maturity: 'experience', origin: 'agent', sourceRefs: [`legacy:${legacyRef}`], status: 'candidate', tier: 'on_demand', legacyRef, createdAt: row.created_at, id: legacyEntryId(legacyRef)
        }, 'system:migrate')
        add('inbox_candidate')
    }

    // 5. resident blocks right away
    add('rerank_changed', rerankStep(service, { fixedChangeIds: true }))
    return counts
}

function legacyIdMap(db: Database): Map<string, string> {
    const rows = db.query('SELECT id, legacy_ref FROM memory_entries WHERE legacy_ref IS NOT NULL').all() as Array<{ id: string; legacy_ref: string }>
    return new Map(rows.map((row) => [row.legacy_ref, row.id]))
}

/**
 * Entry id of a migrated memory, derived from its legacy_ref: two runs of the migration into two empty
 * databases give the same rows (chaos scenario 19). "mem_v1_" + 24 hex of sha1.
 */
export function legacyEntryId(legacyRef: string): string {
    return `mem_v1_${createHash('sha1').update(legacyRef).digest('hex').slice(0, 24)}`
}
