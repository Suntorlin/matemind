import { INJECT_BUDGET, type CoordinateSet, type EmbeddingPort, type MemoryEntry } from '@matemind/protocol/v2'

import { deepestLayer, listLayers, type LayerRow } from './registry'
import { publicEntry, searchMemories } from './search'
import type { MemoryV2Store, StoredEntry } from './store'

export type InjectBlock = {
    layer: string
    label: string
    value: string
    entries: MemoryEntry[]
}

export type StatePackMemory = {
    blocks: InjectBlock[]
    related: MemoryEntry[]
    injected: number
    /** Matching active memories left out; the agent can still find them with memory_search. */
    more: number
    /** Per layer: matching active memories, the registry limit, and how many that limit left out. */
    layerCuts: Array<{ layer: string; matched: number; limit: number; cut: number }>
    /** Matching active memories in no block of this line (their deepest layer is not one the line carries). */
    outsideBlocks: number
    /** rulesOnly: active memories that are no rule. The session looks them up. */
    lookedUp: number
    /** Left out by the 60-entry budget / by the 6000-character budget (after the per-layer limits). */
    cutByCount: number
    cutByChars: number
    /** Characters of the rendered markdown. */
    chars: number
    markdown: string
}

/** About 6000 characters of memory at line start (design §六). */
export const INJECT_MAX_CHARS = 6000

const MATURITY_ORDER: Record<string, number> = { principle: 0, experience: 1, fact: 2 }

/** Resident block order: pinned, resident, principles first, then use, support and recency. */
export function residentOrder(a: StoredEntry, b: StoredEntry): number {
    return Number(b.pinned) - Number(a.pinned)
        || Number(b.tier === 'resident') - Number(a.tier === 'resident')
        || (MATURITY_ORDER[a.maturity] ?? 3) - (MATURITY_ORDER[b.maturity] ?? 3)
        || b.usedCount - a.usedCount
        || b.support - a.support
        || b.updatedAt - a.updatedAt
        || a.id.localeCompare(b.id) // last tie-break: stable across runs (migration reproducibility)
}

/**
 * The memory part of a line's state pack. One block per registered layer the line carries
 * (limit from the registry), plus a few search results for the line's title and first message.
 * Over the total budget, the related results go first, then blocks from the deepest layer up.
 * Every injected entry is booked as a recall of mode "inject".
 */
export async function buildMemoryPack(deps: { store: MemoryV2Store; embedder?: EmbeddingPort | null }, input: {
    lineId: string | null
    coordinates: CoordinateSet
    query?: string | null
    budget?: number
    /** Character budget of the rendered entries (design: about 6000). */
    maxChars?: number
    relatedLimit?: number
    /** Preview (memory page): same selection, but no recall is booked. */
    preview?: boolean
    /** Only what must hold before the first step: principles, and what the user pinned. The rest is looked up when needed. */
    rulesOnly?: boolean
}): Promise<StatePackMemory> {
    const { store } = deps
    const layers = listLayers(store.db).filter((layer) => layer.status === 'active')
    const budget = input.budget ?? INJECT_BUDGET.total
    const relatedLimit = input.relatedLimit ?? INJECT_BUDGET.related

    const matching = store.listMatching({ line: input.coordinates, statuses: ['active'] })
    let lookedUp = 0
    const byLayer = new Map<string, StoredEntry[]>()
    for (const entry of matching) {
        if (input.rulesOnly && entry.maturity !== 'principle' && !entry.pinned) { lookedUp++; continue }
        const layer = deepestLayer(entry.coordinates, layers)
        if (!layer) continue
        const list = byLayer.get(layer.key) ?? []
        list.push(entry)
        byLayer.set(layer.key, list)
    }

    const blocks: Array<{ layer: LayerRow; entries: StoredEntry[] }> = []
    const layerCuts: StatePackMemory['layerCuts'] = []
    let inBlocks = 0
    for (const layer of layers) {
        const value = input.coordinates[layer.key]
        if (!value) continue
        const all = (byLayer.get(layer.key) ?? []).sort(residentOrder)
        const entries = all.slice(0, layer.injectLimit)
        blocks.push({ layer, entries })
        layerCuts.push({ layer: layer.key, matched: all.length, limit: layer.injectLimit, cut: all.length - entries.length })
        inBlocks += all.length
    }
    const outsideBlocks = matching.length - lookedUp - inBlocks

    const injectedIds = new Set(blocks.flatMap((block) => block.entries.map((entry) => entry.id as string)))
    let related: StoredEntry[] = []
    if (input.query?.trim() && relatedLimit > 0) {
        const hits = await searchMemories(deps, {
            query: input.query.slice(0, 500), scope: 'line', limit: relatedLimit,
            lineCoordinates: input.coordinates, lineId: input.lineId, mode: 'inject', excludeIds: injectedIds, book: false
        })
        related = store.getMany(hits.map((hit) => hit.entry.id))
    }

    // Trim to the budget: related first, then from the deepest block upward.
    let total = injectedIds.size + related.length
    const beforeCount = total
    while (total > budget && related.length > 0) {
        related.pop()
        total -= 1
    }
    for (let i = blocks.length - 1; i >= 0 && total > budget; i--) {
        const block = blocks[i]!
        const cut = Math.min(block.entries.length, total - budget)
        block.entries = block.entries.slice(0, block.entries.length - cut)
        total -= cut
    }
    const cutByCount = beforeCount - total

    // Same order again for the character budget.
    const maxChars = input.maxChars ?? INJECT_MAX_CHARS
    const size = (entry: StoredEntry) => entry.text.length + 60 // text + maturity label + id comment
    let chars = [...blocks.flatMap((block) => block.entries), ...related].reduce((sum, entry) => sum + size(entry), 0)
    const beforeChars = blocks.reduce((sum, block) => sum + block.entries.length, 0) + related.length
    while (chars > maxChars && related.length > 0) chars -= size(related.pop()!)
    for (let i = blocks.length - 1; i >= 0 && chars > maxChars; i--) {
        const block = blocks[i]!
        while (chars > maxChars && block.entries.length > 0) chars -= size(block.entries.pop()!)
    }

    const blockEntries = blocks.flatMap((block) => block.entries)
    const cutByChars = beforeChars - blockEntries.length - related.length
    if (!input.preview) {
        blockEntries.forEach((entry, index) => store.recall(entry.id, input.lineId, 'inject', null, index + 1))
        related.forEach((entry, index) => store.recall(entry.id, input.lineId, 'inject', input.query ?? null, blockEntries.length + index + 1))
    }
    const injected = blockEntries.length + related.length
    const shown = new Set([...blockEntries, ...related].map((entry) => entry.id as string))
    const more = matching.filter((entry) => !shown.has(entry.id)).length

    const outBlocks: InjectBlock[] = blocks.map((block) => ({
        layer: block.layer.key, label: block.layer.label, value: input.coordinates[block.layer.key]!, entries: block.entries.map(publicEntry)
    }))
    const outRelated = related.map(publicEntry)
    const markdown = renderPack(outBlocks, outRelated, injected, more)
    return { blocks: outBlocks, related: outRelated, injected, more, layerCuts, outsideBlocks, lookedUp, cutByCount, cutByChars, chars: markdown.length, markdown }
}

const MATURITY_LABEL: Record<string, string> = { principle: '原则', experience: '经验', fact: '事实' }

export function renderPack(blocks: InjectBlock[], related: MemoryEntry[], injected: number, more: number): string {
    const lines = [`## 记忆（带上了 ${injected} 条${more > 0 ? `，还有 ${more} 条可查：用 memory_search` : ''}）`]
    for (const block of blocks) {
        if (block.entries.length === 0) continue
        lines.push('', `### ${block.label}：${block.value}`)
        for (const entry of block.entries) lines.push(`- [${MATURITY_LABEL[entry.maturity] ?? entry.maturity}] ${entry.text} <!-- m:${entry.id} -->`)
    }
    if (related.length) {
        lines.push('', '### 相关')
        for (const entry of related) lines.push(`- [${MATURITY_LABEL[entry.maturity] ?? entry.maturity}] ${entry.text} <!-- m:${entry.id} -->`)
    }
    return lines.join('\n')
}
