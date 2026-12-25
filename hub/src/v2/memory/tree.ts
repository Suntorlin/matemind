import { INJECT_BUDGET, type CoordinateSet, type MemoryEntry, type MemoryStatus } from '@matemind/protocol/v2'

import { INJECT_MAX_CHARS } from './inject'
import { listLayers, normalizeCoordinates, type LayerRow } from './registry'
import { publicEntry } from './search'
import type { MemoryService } from './service'
import { addressKey, type StoredEntry } from './store'

/**
 * The memory page as a tree. A view names the layer that comes right under the root; the other layers
 * follow in registry order (employee view: 你 → 员工 → 领域 → 事项; domain view: 你 → 领域 → 员工 → 事项).
 * A new layer is a new possible view, no code change. Facets are filters, never tree levels.
 *
 * Each memory hangs on exactly one node: the path of the coordinates it sets, in view order (its deepest
 * coordinate). It is counted once there and in every ancestor's total. Where it also holds on another
 * branch (a domain memory under each employee who works in that domain), that node counts it as `shared`,
 * not in its total, and the memory lists the node in `alsoIn`.
 */

export type MemoryTreeNode = {
    coordinate: string
    layer: string
    value: string
    label: string
    own: number
    total: number
    shared: number
    children: MemoryTreeNode[]
}

export type TreeOptions = { view?: string; facet?: string | null; statuses?: MemoryStatus[] }

type Built = {
    order: LayerRow[]
    root: MemoryTreeNode
    nodes: Map<string, { node: MemoryTreeNode; coords: CoordinateSet; path: string[] }>
    entries: StoredEntry[]
    nodeOf: Map<string, string>
    alsoIn: Map<string, string[]>
}

export function viewOrder(layers: LayerRow[], view: string): LayerRow[] {
    const roots = layers.filter((layer) => layer.parent === null)
    const first = layers.find((layer) => layer.key === view && layer.parent !== null)
    const rest = layers.filter((layer) => layer.parent !== null && layer !== first)
    return [...roots, ...(first ? [first] : []), ...rest]
}

/** "@user:default,@employee:e1" in view order. */
export function coordinateString(coords: CoordinateSet, order: LayerRow[]): string {
    return order.filter((layer) => coords[layer.key]).map((layer) => `@${layer.key}:${coords[layer.key]}`).join(',')
}

export function nodeLabel(service: MemoryService, layer: LayerRow, value: string): string {
    if (layer.parent === null) return layer.label
    if (layer.key === 'employee') return employeeName(service, value)
    if (layer.key === 'domain') return domainLabel(service, value) ?? `${value.charAt(0).toUpperCase()}${value.slice(1)} 领域`
    if (layer.key === 'item') return value
    return `${layer.label}：${value}`
}

/** Display name of a domain from the domains registry (label), by key or alias; null when none is set. */
export function domainLabel(service: MemoryService, key: string): string | null {
    return domainLabels(service).get(key) ?? null
}

/** key and every alias → label, for the domains that have a label. Empty when the column does not exist yet. */
export function domainLabels(service: MemoryService): Map<string, string> {
    const out = new Map<string, string>()
    try {
        const rows = service.store.db.query("SELECT name, label, aliases FROM domains WHERE namespace = ? AND label IS NOT NULL AND label != ''").all(service.store.namespace) as Array<{ name: string; label: string; aliases: string }>
        for (const row of rows) {
            out.set(row.name, row.label)
            for (const alias of JSON.parse(row.aliases || '[]') as string[]) out.set(alias, row.label)
        }
    } catch {
        // domains.label not migrated yet
    }
    return out
}

/**
 * Every domain the page can meet: the registry rows, plus keys used in memory or line coordinates that have
 * no row yet (for example a line opened with @domain:agent). Label falls back to the capitalized key.
 */
export function listDomains(service: MemoryService): Array<{ key: string; label: string; aliases: string[] }> {
    const cap = (key: string) => `${key.charAt(0).toUpperCase()}${key.slice(1)}`
    let rows: Array<{ name: string; label: string | null; aliases: string }> = []
    try {
        rows = service.store.db.query("SELECT name, label, aliases FROM domains WHERE namespace = ? AND status != 'retired' ORDER BY name").all(service.store.namespace) as typeof rows
    } catch {
        rows = []
    }
    const out = rows.map((row) => ({ key: row.name, label: row.label || cap(row.name), aliases: JSON.parse(row.aliases || '[]') as string[] }))
    const known = new Set(out.flatMap((domain) => [domain.key, ...domain.aliases]))
    for (const key of usedDomainKeys(service)) if (!known.has(key)) out.push({ key, label: cap(key), aliases: [] })
    return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** Domain keys in use: memory coordinates and line coordinates (line_specs, read-only). */
export function usedDomainKeys(service: MemoryService): string[] {
    const keys = new Set<string>()
    for (const row of service.store.db.query("SELECT DISTINCT value FROM memory_entry_tags WHERE kind = 'coord' AND key = 'domain'").all() as Array<{ value: string }>) keys.add(row.value)
    try {
        for (const row of service.store.db.query("SELECT DISTINCT json_extract(coordinates, '$.domain') AS value FROM line_specs WHERE namespace = ? AND json_extract(coordinates, '$.domain') IS NOT NULL").all(service.store.namespace) as Array<{ value: string }>) keys.add(row.value)
    } catch {
        // no line_specs in this database
    }
    return [...keys]
}

function employeeName(service: MemoryService, id: string): string {
    try {
        const row = service.store.db.query('SELECT name FROM employees WHERE id = ?').get(id) as { name: string } | null
        return row?.name ?? id
    } catch {
        return id
    }
}

function build(service: MemoryService, options: TreeOptions): Built {
    const layers = listLayers(service.store.db)
    const order = viewOrder(layers, options.view ?? 'employee')
    const rootLayer = order[0]!
    const entries = service.store.listMatching({ line: null, statuses: options.statuses ?? ['active'], facet: options.facet ?? null })
    const rootCoords: CoordinateSet = { [rootLayer.key]: service.store.namespace }
    const root: MemoryTreeNode = { coordinate: coordinateString(rootCoords, order), layer: rootLayer.key, value: service.store.namespace, label: rootLayer.label, own: 0, total: 0, shared: 0, children: [] }
    const nodes = new Map<string, { node: MemoryTreeNode; coords: CoordinateSet; path: string[] }>([[root.coordinate, { node: root, coords: rootCoords, path: [root.coordinate] }]])
    const nodeOf = new Map<string, string>()

    for (const entry of entries) {
        const coords = { ...rootCoords, ...normalizeCoordinates(entry.coordinates, layers) }
        let parent = nodes.get(root.coordinate)!
        parent.node.total += 1
        const acc: CoordinateSet = { ...rootCoords }
        for (const layer of order.slice(1)) {
            const value = coords[layer.key]
            if (!value) continue
            acc[layer.key] = value
            const key = coordinateString(acc, order)
            let next = nodes.get(key)
            if (!next) {
                const node: MemoryTreeNode = { coordinate: key, layer: layer.key, value, label: nodeLabel(service, layer, value), own: 0, total: 0, shared: 0, children: [] }
                parent.node.children.push(node)
                next = { node, coords: { ...acc }, path: [...parent.path, key] }
                nodes.set(key, next)
            }
            next.node.total += 1
            parent = next
        }
        parent.node.own += 1
        nodeOf.set(entry.id, parent.node.coordinate)
    }

    // Shared: the memory holds on a node (its coordinates are a subset) that is not on its own path down.
    const alsoIn = new Map<string, string[]>()
    for (const entry of entries) {
        const home = nodes.get(nodeOf.get(entry.id)!)!
        const coords = { ...rootCoords, ...normalizeCoordinates(entry.coordinates, layers) }
        const matched = new Set<string>()
        for (const other of [...nodes.values()].sort((x, y) => x.path.length - y.path.length)) {
            if (other.path.includes(home.node.coordinate)) continue // the home node and its descendants inherit it
            if (home.path.includes(other.node.coordinate)) continue // ancestors already count it
            if (!Object.entries(coords).every(([layer, value]) => other.coords[layer] === value)) continue
            if (other.path.slice(0, -1).some((ancestor) => matched.has(ancestor))) continue // only the top node of each other branch
            matched.add(other.node.coordinate)
            other.node.shared += 1
            alsoIn.set(entry.id, [...(alsoIn.get(entry.id) ?? []), other.node.coordinate])
        }
    }
    sortTree(root)
    return { order, root, nodes, entries, nodeOf, alsoIn }
}

function sortTree(node: MemoryTreeNode): void {
    node.children.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label))
    for (const child of node.children) sortTree(child)
}

export function memoryTree(service: MemoryService, options: TreeOptions = {}) {
    const built = build(service, options)
    return {
        view: options.view ?? 'employee',
        layers: built.order.map((layer) => ({ key: layer.key, label: layer.label })),
        total: built.root.total,
        root: built.root
    }
}

/**
 * One node: the memories that hang here, the ones inherited from above (and from other branches that hold
 * here), and a preview of the injection a line with exactly these coordinates would get - computed by the
 * real injection code in preview mode (no recall booked).
 */
export async function memoryNode(service: MemoryService, options: TreeOptions & { coords: CoordinateSet }) {
    const built = build(service, options)
    const layers = listLayers(service.store.db)
    const rootLayer = built.order[0]!
    const coords = { [rootLayer.key]: service.store.namespace, ...normalizeCoordinates(options.coords, layers) }
    const coordinate = coordinateString(coords, built.order)
    const key = addressKey(coords)
    const here: Array<{ entry: MemoryEntry; alsoIn: string[] }> = []
    const inherited: Array<{ entry: MemoryEntry; from: string }> = []
    for (const entry of built.entries) {
        const own = { [rootLayer.key]: service.store.namespace, ...normalizeCoordinates(entry.coordinates, layers) }
        if (addressKey(own) === key) {
            here.push({ entry: publicEntry(entry) as MemoryEntry, alsoIn: built.alsoIn.get(entry.id) ?? [] })
        } else if (Object.entries(own).every(([layer, value]) => coords[layer] === value)) {
            inherited.push({ entry: publicEntry(entry) as MemoryEntry, from: built.nodeOf.get(entry.id)! })
        }
    }
    const pack = await service.statePack({ lineId: null, coordinates: coords, preview: true, rulesOnly: true })
    // Why something is not injected, rule by rule. Not-active memories (candidates…) are never injected.
    const notActive = here.concat(inherited as never[]).filter((item) => item.entry.status !== 'active').length
    const considered = here.length + inherited.length
    const byLayer = pack.layerCuts.reduce((sum, cut) => sum + cut.cut, 0)
    const labels = new Map(layers.map((layer) => [layer.key, layer.label]))
    const parts = [`注入 ${pack.injected}`]
    for (const cut of pack.layerCuts) if (cut.cut > 0) parts.push(`${labels.get(cut.layer) ?? cut.layer}层上限 ${cut.limit} 条，按需 ${cut.cut}`)
    if (notActive) parts.push(`未生效 ${notActive} 不注入`)
    if (pack.cutByCount) parts.push(`超 ${INJECT_BUDGET.total} 条截掉 ${pack.cutByCount}`)
    if (pack.cutByChars) parts.push(`超 ${INJECT_MAX_CHARS} 字截掉 ${pack.cutByChars}`)
    if (pack.lookedUp) parts.push(`经验和事实 ${pack.lookedUp} 条，用时再查`)
    if (pack.outsideBlocks) parts.push(`不在本线的层 ${pack.outsideBlocks}`)
    // Candidates are outside the active view: said once by an agent, they wait to be seen again or used.
    const candidates = (options.statuses ?? ['active']).includes('candidate') ? 0 : service.store.listMatching({ line: coords, statuses: ['candidate'], facet: options.facet ?? null }).length
    const candidateNote = candidates ? `另有候选 ${candidates} 条，再被提到或被用上才生效，生效前不注入。` : ''
    const lastLayer = built.order.filter((layer) => coords[layer.key]).pop()!
    return {
        coordinate,
        label: built.nodes.get(coordinate)?.node.label ?? nodeLabel(service, lastLayer, coords[lastLayer.key]!),
        here,
        inherited,
        injection: {
            considered,
            summary: `${considered} 条：${parts.join('，')}。按需的不会丢，开工后用 memory_search 能查到。${candidateNote}`,
            breakdown: { injected: pack.injected, byLayerLimit: byLayer, notActive, byCount: pack.cutByCount, byChars: pack.cutByChars, outsideBlocks: pack.outsideBlocks, lookedUp: pack.lookedUp },
            candidates,
            injected: pack.injected,
            chars: pack.chars,
            cutByCount: pack.cutByCount,
            cutByChars: pack.cutByChars,
            budget: { total: INJECT_BUDGET.total, maxChars: INJECT_MAX_CHARS },
            blocks: pack.blocks.map((block) => {
                const cut = pack.layerCuts.find((item) => item.layer === block.layer)
                return { layer: block.layer, label: block.label, value: block.value, count: block.entries.length, matched: cut?.matched ?? block.entries.length, limit: cut?.limit ?? block.entries.length }
            })
        }
    }
}
