import type { Database } from 'bun:sqlite'

import type { AddressLayer, CoordinateSet, Facet, FacetValue } from '@matemind/protocol/v2'

/**
 * The two registries (tables address_layers, facets, facet_values). Everything downstream — judge
 * questions, injection blocks, filters, the generated MEMORY.md — reads them at call time, so a new
 * layer or facet value is a row, not code (open-closed).
 */

export type RegistryStatus = 'active' | 'trial' | 'retired'

export type LayerRow = AddressLayer & { sort: number }

export type FacetValueRow = FacetValue & {
    label: string
    extraSchema: Record<string, string> | null
    recallPolicy: string
    hits: number
    sort: number
}

export type FacetRow = Omit<Facet, 'values'> & {
    /** The judge's question. Generated from the label when the row has none. */
    question: string
    /** Value used when the judge is not sure (confidence < SURE). */
    fallback: string | null
    values: FacetValueRow[]
}

type LayerDbRow = {
    key: string; label: string; parent: string | null; instance_source: string; inject_limit: number; max_instances_per_line: number
    carried_by: string; lift_rule: string | null; readers: string; status: string; sort: number; created_at: number
}

/** Layers in path order (root first). Retired layers are left out unless asked. */
export function listLayers(db: Database, includeRetired = false): LayerRow[] {
    const rows = db.query('SELECT * FROM address_layers ORDER BY sort, key').all() as LayerDbRow[]
    return rows
        .filter((row) => includeRetired || row.status !== 'retired')
        .map((row) => ({
            key: row.key, label: row.label, parent: row.parent, instanceSource: row.instance_source, injectLimit: row.inject_limit,
            maxInstancesPerLine: row.max_instances_per_line, carriedBy: JSON.parse(row.carried_by) as string[], liftRule: row.lift_rule,
            readers: row.readers, status: row.status as RegistryStatus, createdAt: row.created_at, sort: row.sort
        }))
}

export function upsertLayer(db: Database, layer: Omit<LayerRow, 'createdAt'> & { createdAt?: number }): void {
    db.query(`INSERT INTO address_layers (key, label, parent, instance_source, inject_limit, max_instances_per_line, carried_by, lift_rule, readers, status, sort, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET label = excluded.label, parent = excluded.parent, instance_source = excluded.instance_source,
            inject_limit = excluded.inject_limit, max_instances_per_line = excluded.max_instances_per_line, carried_by = excluded.carried_by,
            lift_rule = excluded.lift_rule, readers = excluded.readers, status = excluded.status, sort = excluded.sort`)
        .run(layer.key, layer.label, layer.parent, layer.instanceSource, layer.injectLimit, layer.maxInstancesPerLine,
            JSON.stringify(layer.carriedBy), layer.liftRule, layer.readers, layer.status, layer.sort, layer.createdAt ?? 0)
}

type FacetDbRow = { key: string; label: string; mode: string; required: number; system: number; status: string; question: string | null; fallback: string | null }
type FacetValueDbRow = {
    facet_key: string; value: string; covers: string; example: string | null; counter_example: string | null; status: string; sort: number
    label: string | null; extra_schema: string | null; recall_policy: string | null; hits: number | null
}

/** Facets with their values. Retired facets and values are left out unless asked. */
export function listFacets(db: Database, includeRetired = false): FacetRow[] {
    const facets = db.query('SELECT * FROM facets ORDER BY system DESC, key').all() as FacetDbRow[]
    const values = db.query('SELECT * FROM facet_values ORDER BY sort, value').all() as FacetValueDbRow[]
    return facets
        .filter((facet) => includeRetired || facet.status !== 'retired')
        .map((facet) => ({
            key: facet.key, label: facet.label, mode: facet.mode as 'single' | 'multi', required: facet.required === 1,
            system: facet.system === 1, status: facet.status as RegistryStatus,
            question: facet.question ?? `Which ${facet.label} (${facet.key}) fits \`candidate\`?${facet.mode === 'multi' ? ' Pick every value that fits.' : ''}`,
            fallback: facet.fallback,
            values: values
                .filter((row) => row.facet_key === facet.key && (includeRetired || row.status !== 'retired'))
                .map((row) => ({
                    value: row.value, label: row.label ?? row.value, covers: row.covers, example: row.example ?? undefined,
                    counterExample: row.counter_example ?? undefined, status: row.status as RegistryStatus, sort: row.sort,
                    extraSchema: row.extra_schema ? JSON.parse(row.extra_schema) as Record<string, string> : null,
                    recallPolicy: row.recall_policy ?? 'on_demand', hits: row.hits ?? 0
                }))
        }))
}

export function upsertFacetValue(db: Database, facet: string, value: { value: string; covers: string; status: RegistryStatus; example?: string; counterExample?: string; label?: string; extraSchema?: Record<string, string> | null; sort?: number }, now = 0): void {
    db.query(`INSERT INTO facet_values (facet_key, value, covers, example, counter_example, status, sort, created_at, label, extra_schema)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(facet_key, value) DO UPDATE SET covers = excluded.covers, example = excluded.example, counter_example = excluded.counter_example,
            status = excluded.status, sort = excluded.sort, label = excluded.label, extra_schema = excluded.extra_schema`)
        .run(facet, value.value, value.covers, value.example ?? null, value.counterExample ?? null, value.status, value.sort ?? 100, now,
            value.label ?? value.value, value.extraSchema ? JSON.stringify(value.extraSchema) : null)
}

/** Keep only layers the registry knows (and that are not retired), in registry order. */
export function normalizeCoordinates(coords: CoordinateSet, layers: LayerRow[]): CoordinateSet {
    const out: CoordinateSet = {}
    for (const layer of layers) {
        const value = coords[layer.key]
        if (value) out[layer.key] = value
    }
    return out
}

/** The deepest registered layer an entry sets: this decides which injection block it belongs to. */
export function deepestLayer(coords: CoordinateSet, layers: LayerRow[]): LayerRow | null {
    let found: LayerRow | null = null
    for (const layer of layers) if (coords[layer.key]) found = layer
    return found
}

/** Coordinates narrowed to `keep` and its ancestors in the registry; the root layer always stays. */
export function widenTo(coords: CoordinateSet, keep: string, layers: LayerRow[]): CoordinateSet {
    const byKey = new Map(layers.map((layer) => [layer.key, layer]))
    const allowed = new Set<string>()
    let current = byKey.get(keep)
    while (current && !allowed.has(current.key)) {
        allowed.add(current.key)
        current = current.parent ? byKey.get(current.parent) : undefined
    }
    for (const layer of layers) if (layer.parent === null) allowed.add(layer.key)
    const out: CoordinateSet = {}
    for (const [layer, value] of Object.entries(coords)) if (allowed.has(layer)) out[layer] = value
    return out
}

export function coordinateTags(coords: CoordinateSet): string[] {
    return Object.entries(coords).map(([layer, value]) => `@${layer}:${value}`)
}

export function formatCoordinates(coords: CoordinateSet): string {
    return coordinateTags(coords).join(',')
}
