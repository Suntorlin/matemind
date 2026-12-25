import { parseCoordinate, type CoordinateSet, type EmbeddingPort, type MemoryHit, type MemorySearchInput, type MemoryStatus, type RecallMode } from '@matemind/protocol/v2'

import { listLayers, normalizeCoordinates } from './registry'
import type { MemoryV2Store, StoredEntry } from './store'
import { cosineF32 } from './vector'

/** RRF constant and the per-route depth. */
export const SEARCH = { rrfK: 60, depth: 50, vectorFloor: 0.25 } as const

/** Multipliers applied after RRF: pinned and principles first, residents slightly ahead. */
export const SEARCH_WEIGHTS = { vector: 1, keyword: 1, pinned: 1.3, principle: 1.15, resident: 1.05, usedEach: 0.02, usedMax: 0.2, candidate: 0.8 } as const

export type SearchDeps = { store: MemoryV2Store; embedder?: EmbeddingPort | null }

/**
 * Hybrid search: coordinate filter first, then a vector route and an FTS5 BM25 route over the
 * filtered set, merged with reciprocal rank fusion, weighted, and booked as recalls.
 */
export async function searchMemories(deps: SearchDeps, input: MemorySearchInput & { lineCoordinates: CoordinateSet | null; lineId: string | null; mode?: RecallMode; excludeIds?: Set<string>; book?: boolean; statuses?: MemoryStatus[]; /** A line that names no domain sees the memories of every domain (12-25: no line names one, so 85 rules were out of reach). */ anyDomain?: boolean }): Promise<MemoryHit[]> {
    const { store } = deps
    const filter = resolveScope(store, input.scope, input.lineCoordinates)
    const open = !!input.anyDomain && !!filter && !filter.domain
    const pool = store.listMatching({ line: open ? null : filter, statuses: input.statuses ?? ['active'], facet: input.facet ?? null })
        .filter((entry) => !input.excludeIds?.has(entry.id) && (!open || Object.entries(entry.coordinates).every(([layer, value]) => layer === 'domain' || filter[layer] === value)))
    if (pool.length === 0) return []
    const byId = new Map(pool.map((entry) => [entry.id as string, entry]))

    const vectorRanked: string[] = []
    if (deps.embedder) {
        try {
            const [query] = await deps.embedder.embed([input.query])
            if (query) {
                const vectors = store.vectors([...byId.keys()])
                const scored: Array<[string, number]> = []
                for (const [id, vector] of vectors) {
                    const score = cosineF32(query, vector)
                    if (score >= SEARCH.vectorFloor) scored.push([id, score])
                }
                scored.sort((a, b) => b[1] - a[1])
                for (const [id] of scored.slice(0, SEARCH.depth)) vectorRanked.push(id)
            }
        } catch {
            // Keyword route still answers.
        }
    }

    // FTS runs over the whole index; keep the hits inside the filtered pool.
    const match = ftsQuery(input.query)
    // Chinese words of two characters are not in the index, also when a longer word stands next to them (「发票 deploy」).
    // Beside an indexed word only those are added: an English 「to」 or 「in」 is part of half of all words.
    const keywordRanked = [...new Set([...(match ? store.keyword(match, SEARCH.depth * 10).filter((id) => byId.has(id)) : []), ...shortTermMatches(pool, input.query, !!match)])].slice(0, SEARCH.depth)

    const fused = new Map<string, { score: number; via: Set<'vector' | 'keyword'> }>()
    const add = (ids: string[], route: 'vector' | 'keyword', weight: number) => {
        ids.forEach((id, index) => {
            const item = fused.get(id) ?? { score: 0, via: new Set() }
            item.score += weight / (SEARCH.rrfK + index + 1)
            item.via.add(route)
            fused.set(id, item)
        })
    }
    add(vectorRanked, 'vector', SEARCH_WEIGHTS.vector)
    add(keywordRanked, 'keyword', SEARCH_WEIGHTS.keyword)

    const hits: MemoryHit[] = [...fused.entries()]
        .map(([id, item]) => {
            const entry = byId.get(id)!
            return { entry: publicEntry(entry), score: item.score * boost(entry), via: [...item.via] }
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, input.limit ?? 10)

    if (input.book !== false) hits.forEach((hit, index) => store.recall(hit.entry.id, input.lineId, input.mode ?? 'search', input.query, index + 1))
    return hits
}

/** Terms under 3 characters (e.g. "积分") cannot use the trigram index: plain substring match, most hits first. */
function shortTermMatches(pool: StoredEntry[], query: string, onlyChinese = false): string[] {
    const terms = query.toLowerCase().split(/[\s\p{P}\p{S}]+/u).filter((term) => (onlyChinese ? /^\p{Script=Han}{2}$/u.test(term) : term.length >= 2))
    if (terms.length === 0) return []
    return pool
        .map((entry) => ({ id: entry.id as string, hits: terms.filter((term) => entry.text.toLowerCase().includes(term)).length }))
        .filter((item) => item.hits > 0)
        .sort((a, b) => b.hits - a.hits)
        .map((item) => item.id)
}

export function boost(entry: StoredEntry): number {
    let factor = 1
    if (entry.pinned) factor *= SEARCH_WEIGHTS.pinned
    if (entry.maturity === 'principle') factor *= SEARCH_WEIGHTS.principle
    if (entry.tier === 'resident') factor *= SEARCH_WEIGHTS.resident
    if (entry.status === 'candidate') factor *= SEARCH_WEIGHTS.candidate
    factor *= 1 + Math.min(SEARCH_WEIGHTS.usedMax, entry.usedCount * SEARCH_WEIGHTS.usedEach)
    return factor
}

/** "line" (default) = the line's coordinates; "all" = no filter; "@layer:value,..." = those coordinates. */
export function resolveScope(store: MemoryV2Store, scope: string | undefined, line: CoordinateSet | null): CoordinateSet | null {
    if (!scope || scope === 'line') return line
    if (scope === 'all') return null
    const coords: CoordinateSet = {}
    for (const part of scope.split(',')) {
        const parsed = parseCoordinate(part)
        if (parsed) coords[parsed.layer] = parsed.value
    }
    return normalizeCoordinates(coords, listLayers(store.db))
}

/**
 * The trigram index needs at least 3 characters per term. Latin words of 3+ letters go in as they are;
 * runs of CJK are cut into overlapping 3-character pieces. Terms are OR-ed and BM25 ranks by overlap.
 */
export function ftsQuery(query: string): string {
    const terms = new Set<string>()
    for (const token of query.toLowerCase().split(/[\s\p{P}\p{S}]+/u)) {
        if (!token) continue
        const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(token)
        if (!cjk) {
            if (token.length >= 3) terms.add(token)
            continue
        }
        if (token.length <= 3) {
            if (token.length === 3) terms.add(token)
            continue
        }
        for (let i = 0; i + 3 <= token.length; i++) terms.add(token.slice(i, i + 3))
    }
    return [...terms].slice(0, 64).map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ')
}

/** The contract shape (MemoryEntry) without the store-only fields. */
export function publicEntry(entry: StoredEntry) {
    const { chainId: _c, supersedes: _s, supersededBy: _b, lastUsedAt: _u, lastSeenAt: _l, shadowFacets: _f, ...rest } = entry
    return rest
}
