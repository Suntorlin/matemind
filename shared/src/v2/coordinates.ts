/**
 * Coordinates (hard filter: who may see) and facets (soft sort: what it is).
 * Both are driven by registries stored as config rows. Adding a layer or a facet value
 * is a row insert, never a code change (open-closed).
 * See docs/v2/ARCHITECTURE.md §3.3.
 */
import { z } from 'zod'

/** Built-in address layers. Further layers come from the address_layers registry at runtime. */
export const BUILTIN_LAYERS = ['user', 'employee', 'domain', 'item'] as const
export type BuiltinLayer = (typeof BUILTIN_LAYERS)[number]
/** A layer key. Built-in or registered (lowercase ascii, e.g. "project"). */
export type LayerKey = BuiltinLayer | (string & {})
export const LayerKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/)

/** One coordinate: "@layer:value". A set has at most one value per layer. */
export const CoordinateSchema = z.object({ layer: LayerKeySchema, value: z.string().min(1).max(200) })
export type Coordinate = z.infer<typeof CoordinateSchema>

/** A coordinate set as a map layer → value. Missing layer = applies to every value of that layer. */
export const CoordinateSetSchema = z.record(LayerKeySchema, z.string().min(1).max(200))
export type CoordinateSet = z.infer<typeof CoordinateSetSchema>

export function formatCoordinate(c: Coordinate): string {
    return `@${c.layer}:${c.value}`
}

export function parseCoordinate(s: string): Coordinate | null {
    const m = /^@([a-z][a-z0-9_]{0,31}):(.+)$/.exec(s.trim())
    return m ? { layer: m[1]!, value: m[2]! } : null
}

/**
 * Matching rule: every coordinate on the memory must equal the line's coordinate of the same layer.
 * Layers the memory does not set match anything.
 */
export function coordinatesMatch(memory: CoordinateSet, line: CoordinateSet): boolean {
    for (const [layer, value] of Object.entries(memory)) {
        if (line[layer] !== value) return false
    }
    return true
}

/** Specificity: more coordinates wins on conflict. */
export function coordinateSpecificity(c: CoordinateSet): number {
    return Object.keys(c).length
}

/** Address layer registry row. */
export const AddressLayerSchema = z.object({
    key: LayerKeySchema,
    label: z.string(),
    parent: LayerKeySchema.nullable(),
    instanceSource: z.string(), // e.g. "accounts", "employees", "domains", "items"
    injectLimit: z.number().int().nonnegative(), // per instance, at line start
    maxInstancesPerLine: z.number().int().positive().default(1),
    carriedBy: z.array(z.string()), // line kinds that carry this layer when opened
    liftRule: z.string().nullable(), // nightly lift-up rule name, null = none
    readers: z.string(), // read-permission rule name
    status: z.enum(['active', 'trial', 'retired']),
    createdAt: z.number().int(),
})
export type AddressLayer = z.infer<typeof AddressLayerSchema>

/** Facet registry: a facet and its values. Values carry the text that becomes Jev's options. */
export const FacetValueSchema = z.object({
    value: z.string().min(1),
    covers: z.string(), // one-line description
    example: z.string().optional(),
    counterExample: z.string().optional(),
    status: z.enum(['active', 'trial', 'retired']),
})
export type FacetValue = z.infer<typeof FacetValueSchema>

export const FacetSchema = z.object({
    key: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), // e.g. "maturity", "topic"
    label: z.string(),
    mode: z.enum(['single', 'multi']),
    required: z.boolean(),
    system: z.boolean(), // system facets cannot be removed
    values: z.array(FacetValueSchema),
    status: z.enum(['active', 'trial', 'retired']),
})
export type Facet = z.infer<typeof FacetSchema>

/** Facet tags on one entry: facet → values with confidence. */
export const FacetTagsSchema = z.record(z.string(), z.array(z.object({ value: z.string(), confidence: z.number().min(0).max(1) })))
export type FacetTags = z.infer<typeof FacetTagsSchema>

export const MATURITY_VALUES = ['fact', 'experience', 'principle'] as const
export type Maturity = (typeof MATURITY_VALUES)[number]
