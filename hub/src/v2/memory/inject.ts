import { INJECT_BUDGET, type CoordinateSet, type EmbeddingPort, type MemoryEntry } from '@matemind/protocol/v2'

import { standingOf } from './permission'
import { deepestLayer, listLayers, type LayerRow } from './registry'
import { publicEntry, searchMemories } from './search'
import { hasProjects, isLean, leanStart, NO_CONFIG, startKind, type StartConfig } from './start'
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
    /** rulesOnly: rules a limit left out. None of them is from the user or keeps harm away (start.ts). */
    leftOut: number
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
    /** rulesOnly: what start-memory.json says, and whether the rules file has a rule that begins so. */
    config?: StartConfig
    inFile?: (head: string) => boolean
    /** rulesOnly: the projects of the employee, whose rules come along. null: not known. */
    projects?: readonly string[] | null
}): Promise<StatePackMemory> {
    const { store } = deps
    const layers = listLayers(store.db).filter((layer) => layer.status === 'active')
    const budget = input.budget ?? INJECT_BUDGET.total
    const relatedLimit = input.relatedLimit ?? INJECT_BUDGET.related
    // The limits below are for what is worth knowing. What the user said and what keeps harm away is carried, however much it is.
    const must = (entry: StoredEntry) => !!input.rulesOnly && startKind(entry) !== null

    const given = input.config ?? NO_CONFIG, backed = new Set<string>()
    // What reads as a permission and has no word of the user behind it comes with no start, whatever else asks for it (permission.ts).
    // A rule that has one comes with it, as the user's own do.
    const mayStart = (entry: StoredEntry) => {
        const standing = standingOf(store, entry, given)
        if (typeof standing === 'object' && entry.maturity === 'principle') backed.add(entry.id)
        return standing !== 'hint'
    }
    const everything = store.listMatching({ line: input.coordinates, statuses: ['active'] }), matching = everything.filter(mayStart)
    const config: StartConfig = backed.size ? { ...given, also: new Set([...given.also, ...backed]) } : given
    const { employee } = input.coordinates, projects = input.rulesOnly && !input.coordinates.domain && hasProjects(config, employee) ? input.projects ?? [] : []
    // What stands under a project is not under the line, which names none. Only the user's words come by themselves, and what `also` names:
    // an employee's notes there are for the search.
    const ofProjects = projects.flatMap((domain) => store.listMatching({ line: { ...input.coordinates, domain }, statuses: ['active'] }).filter((entry) => entry.coordinates.domain === domain && (entry.origin !== 'agent' || entry.pinned || config.also.has(entry.id)) && mayStart(entry)))
    const lean = input.rulesOnly && isLean(config, employee) ? new Set(leanStart([...matching, ...ofProjects], config, employee, input.inFile ?? (() => false), input.projects ?? null)) : null
    const withheld = everything.length - matching.length
    let lookedUp = 0
    const byLayer = new Map<string, StoredEntry[]>()
    for (const entry of [...matching, ...ofProjects.filter((one) => lean?.has(one))]) {
        if (input.rulesOnly && (lean ? !lean.has(entry) : config.hold.has(entry.id) || (entry.maturity !== 'principle' && !entry.pinned))) { lookedUp++; continue }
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
        const value = input.coordinates[layer.key] ?? (byLayer.has(layer.key) ? projects.join('、') : '')
        if (!value) continue
        // A lean start keeps one order, whatever was used since: the same rules make the same text, and the prompt cache holds.
        const all = (byLayer.get(layer.key) ?? []).sort(lean ? (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id) : residentOrder)
        let free = layer.injectLimit
        const entries = all.filter((entry) => must(entry) || free-- > 0)
        blocks.push({ layer, entries })
        layerCuts.push({ layer: layer.key, matched: all.length, limit: layer.injectLimit, cut: all.length - entries.length })
        inBlocks += all.length
    }
    const outsideBlocks = Math.max(0, matching.length + ofProjects.filter((one) => lean?.has(one)).length - lookedUp - inBlocks)

    const injectedIds = new Set(blocks.flatMap((block) => block.entries.map((entry) => entry.id as string)))
    let related: StoredEntry[] = []
    if (input.query?.trim() && relatedLimit > 0) {
        const hits = await searchMemories(deps, {
            query: input.query.slice(0, 500), scope: 'line', limit: relatedLimit,
            lineCoordinates: input.coordinates, lineId: input.lineId, mode: 'inject', excludeIds: injectedIds, book: false
        })
        related = store.getMany(hits.map((hit) => hit.entry.id)).filter(mayStart)
    }

    // Trim to the budget: related first, then from the deepest block upward.
    let total = blocks.reduce((sum, block) => sum + block.entries.filter((entry) => !must(entry)).length, 0) + related.length
    const beforeCount = total
    while (total > budget && related.length > 0) {
        related.pop()
        total -= 1
    }
    for (let i = blocks.length - 1; i >= 0 && total > budget; i--) {
        const block = blocks[i]!
        for (let at = block.entries.length - 1; at >= 0 && total > budget; at--) {
            if (must(block.entries[at]!)) continue
            block.entries.splice(at, 1)
            total -= 1
        }
    }
    const cutByCount = beforeCount - total

    // Same order again for the character budget.
    const maxChars = input.maxChars ?? INJECT_MAX_CHARS
    const size = (entry: StoredEntry) => entry.text.length + 60 // text + maturity label + id comment
    let chars = [...blocks.flatMap((block) => block.entries), ...related].filter((entry) => !must(entry)).reduce((sum, entry) => sum + size(entry), 0)
    const beforeChars = blocks.reduce((sum, block) => sum + block.entries.length, 0) + related.length
    while (chars > maxChars && related.length > 0) chars -= size(related.pop()!)
    for (let i = blocks.length - 1; i >= 0 && chars > maxChars; i--) {
        const block = blocks[i]!
        for (let at = block.entries.length - 1; at >= 0 && chars > maxChars; at--) if (!must(block.entries[at]!)) chars -= size(block.entries.splice(at, 1)[0]!)
    }

    const blockEntries = blocks.flatMap((block) => block.entries)
    const cutByChars = beforeChars - blockEntries.length - related.length
    if (!input.preview) {
        blockEntries.forEach((entry, index) => store.recall(entry.id, input.lineId, 'inject', null, index + 1))
        related.forEach((entry, index) => store.recall(entry.id, input.lineId, 'inject', input.query ?? null, blockEntries.length + index + 1))
    }
    const injected = blockEntries.length + related.length
    const shown = new Set([...blockEntries, ...related].map((entry) => entry.id as string))
    const more = withheld + matching.filter((entry) => !shown.has(entry.id)).length

    const outBlocks: InjectBlock[] = blocks.map((block) => ({
        layer: block.layer.key, label: block.layer.label, value: input.coordinates[block.layer.key] ?? projects.join('、'), entries: block.entries.map(publicEntry)
    }))
    const outRelated = related.map(publicEntry)
    const markdown = renderPack(outBlocks, outRelated, injected, more)
    const leftOut = input.rulesOnly ? layerCuts.reduce((sum, layer) => sum + layer.cut, 0) + cutByCount + cutByChars : 0
    return { blocks: outBlocks, related: outRelated, injected, more, layerCuts, outsideBlocks, lookedUp: lookedUp + withheld, leftOut, cutByCount, cutByChars, chars: markdown.length, markdown }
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
