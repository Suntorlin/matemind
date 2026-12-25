import type { Database } from 'bun:sqlite'

import type { CoordinateSet, JudgeAnswer, JudgePort, MemorySearchInput, MemoryWriteOutcome, MemoryWriteToolInput } from '@matemind/protocol/v2'
import type { z } from 'zod'

import { SECRET_PATTERN } from './pipeline'
import { listLayers, normalizeCoordinates } from './registry'
import { parseScope, type MemoryService } from './service'

/** What the memory module knows about a line: its coordinates and what it is about. */
export type LineContext = { id: string; coordinates: CoordinateSet; title: string | null; brief: string | null; employeeId: string | null }

/**
 * Read a line's coordinates from line_specs (read-only; the lines context owns the table).
 * The root layer is always filled: `@<root>:<namespace>` when the line does not carry it.
 */
export function lineContext(db: Database, namespace: string, lineId: string): LineContext | null {
    const row = db.query('SELECT employee_id, title, brief, coordinates FROM line_specs WHERE line_id = ?').get(lineId) as
        { employee_id: string | null; title: string | null; brief: string | null; coordinates: string } | null
    if (!row) return null
    const layers = listLayers(db)
    const raw = { ...(safeJson(row.coordinates) as CoordinateSet) }
    if (row.employee_id && layers.some((layer) => layer.key === 'employee') && !raw.employee) raw.employee = row.employee_id
    return { id: lineId, coordinates: withRoot(normalizeCoordinates(raw, layers), db, namespace), title: row.title, brief: row.brief, employeeId: row.employee_id }
}

export function withRoot(coords: CoordinateSet, db: Database, namespace: string): CoordinateSet {
    const root = listLayers(db).find((layer) => layer.parent === null)
    if (!root || coords[root.key]) return coords
    return { [root.key]: namespace, ...coords }
}

/** memory_search: results plus how many more matched than were returned. */
export async function memorySearchTool(service: MemoryService, line: LineContext | null, input: MemorySearchInput) {
    const hits = await service.search({ ...input, limit: Math.min(50, input.limit + 20) }, { id: line?.id ?? null, coordinates: line?.coordinates ?? null })
    const shown = hits.slice(0, input.limit)
    return {
        hits: shown.map((hit) => ({
            id: hit.entry.id, text: hit.entry.text, maturity: hit.entry.maturity, score: Number(hit.score.toFixed(5)),
            coordinates: Object.entries(hit.entry.coordinates).map(([layer, value]) => `@${layer}:${value}`).join(',')
        })),
        more: hits.length - shown.length
    }
}

/**
 * memory_write: the single memory write entry (v1 mapping: ARCHITECTURE §12). Idempotent on
 * (caller, request_id): the first result is stored in memory_changes and returned again.
 * An agent may pass the user's words (origin user_said) but never claims a user edit.
 */
export async function memoryWriteTool(service: MemoryService, caller: { key: string; line: LineContext | null }, input: z.output<typeof MemoryWriteToolInput>): Promise<{ action: string; id: string | null }> {
    const { db } = service.store
    const requestKey = `${caller.key}#${input.request_id}`
    const seen = db.query("SELECT detail FROM memory_changes WHERE namespace = ? AND action = 'request' AND actor = ? ORDER BY created_at DESC LIMIT 200")
        .all(service.store.namespace, caller.key) as Array<{ detail: string }>
    for (const row of seen) {
        const detail = JSON.parse(row.detail) as { key: string; result: { action: string; id: string | null } }
        if (detail.key === requestKey) return detail.result
    }
    const base = caller.line?.coordinates ?? withRoot({}, db, service.store.namespace)
    const coordinates = input.scope ? withRoot(normalizeCoordinates(parseScope(input.scope), listLayers(db)), db, service.store.namespace) : base
    const origin = input.origin === 'user_edit' ? 'agent' : input.origin
    const outcomes = await service.write({
        text: input.text, origin, coordinates, actor: caller.key,
        sourceRefs: [...input.source, ...(caller.line ? [`line:${caller.line.id}`] : [])]
    })
    const result = summarize(outcomes)
    service.store.change(null, 'request', caller.key, { key: requestKey, result })
    return result
}

/** One tool answer for possibly several sentences: the first kept outcome wins. */
export function summarize(outcomes: MemoryWriteOutcome[]): { action: string; id: string | null } {
    const kept = outcomes.find((outcome) => outcome.action !== 'dropped') ?? outcomes[0]
    if (!kept) return { action: 'dropped', id: null }
    switch (kept.action) {
        case 'created': return { action: kept.status === 'active' ? 'created' : 'candidate', id: kept.id }
        case 'merged': return { action: 'merged', id: kept.into }
        case 'superseded': return { action: 'superseded', id: kept.id }
        case 'conflict': return { action: 'conflict', id: kept.id }
        case 'dropped': return { action: `dropped:${kept.reason}`, id: null }
    }
}

/**
 * Words that say a thing holds from now on. Without a model nothing else makes a rule of what the user says or picks:
 * a plain task (「把按钮改成蓝色」) must not become one.
 */
const FROM_NOW_ON = /以后(?!再说|再看|再做|再弄|有机会)|今后|从现在起|永远|每次都|一律|\bfrom now on\b|(?:^|[.!?;\n]\s*)(?:please )?(?:always|never)\b/i

/** No paid API: keep what is not obviously a secret, no merges, no contradictions, scope = the line's. */
export function offlineJudge(): JudgePort {
    return {
        async ask(questions): Promise<JudgeAnswer[]> {
            return questions.map((question) => {
                if (question.type !== 'yes_no') return { id: question.id, probabilities: {} as Record<string, number> }
                if (question.id === 'secret') return { id: question.id, probabilities: { yes: SECRET_PATTERN.test(question.candidate) ? 1 : 0 } }
                if (question.id === 'lasting') return { id: question.id, probabilities: { yes: FROM_NOW_ON.test(question.candidate) ? 0.9 : 0 } }
                if (question.id === 'keep') return { id: question.id, probabilities: { yes: 0.7 } }
                return { id: question.id, probabilities: { yes: 0 } }
            })
        }
    }
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        return {}
    }
}
