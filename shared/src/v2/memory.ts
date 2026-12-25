/**
 * Memory context: MemoryEntry, edges, recalls, write pipeline verdicts.
 * See docs/v2/ARCHITECTURE.md §3.3.
 */
import { z } from 'zod'
import { EpochMsSchema, LineIdSchema, MemoryIdSchema, type EpochMs, type LineId, type MemoryId } from './core'
import { CoordinateSetSchema, FacetTagsSchema, MATURITY_VALUES, type CoordinateSet, type FacetTags, type Maturity } from './coordinates'

export const MEMORY_ORIGINS = ['user_said', 'user_edit', 'material', 'decision', 'agent'] as const
export type MemoryOrigin = (typeof MEMORY_ORIGINS)[number]
/** Higher rank wins a contradiction; equal rank creates a conflict edge. */
export const MEMORY_ORIGIN_RANK: { readonly [O in MemoryOrigin]: number } = {
    user_edit: 5,
    user_said: 4,
    decision: 3,
    material: 2,
    agent: 1,
}

export const MEMORY_STATUSES = ['candidate', 'active', 'superseded', 'archived'] as const
export type MemoryStatus = (typeof MEMORY_STATUSES)[number]
export const MEMORY_STATE_MACHINE: { readonly [S in MemoryStatus]: readonly MemoryStatus[] } = {
    candidate: ['active', 'archived', 'superseded'],
    active: ['superseded', 'archived'],
    superseded: ['active'], // undo = restore previous version
    archived: ['active'],
}

export const MEMORY_TIERS = ['resident', 'on_demand'] as const
export type MemoryTier = (typeof MEMORY_TIERS)[number]

export interface MemoryEntry {
    id: MemoryId
    namespace: string
    text: string // one sentence, one thing, ≤120 chars (soft)
    coordinates: CoordinateSet
    facets: FacetTags // must contain "maturity"
    maturity: Maturity // denormalized from facets.maturity for indexing
    origin: MemoryOrigin
    sourceRefs: string[] // "report:<id>", "line:<id>", "delivery:<id>", "decision:<id>", "session:<id>"
    version: number
    validFrom: EpochMs
    validTo: EpochMs | null
    status: MemoryStatus
    tier: MemoryTier
    pinned: boolean
    support: number
    recallCount: number
    usedCount: number
    createdAt: EpochMs
    updatedAt: EpochMs
}

export const MemoryEntrySchema = z.object({
    id: MemoryIdSchema,
    namespace: z.string(),
    text: z.string().min(1).max(600),
    coordinates: CoordinateSetSchema,
    facets: FacetTagsSchema,
    maturity: z.enum(MATURITY_VALUES),
    origin: z.enum(MEMORY_ORIGINS),
    sourceRefs: z.array(z.string()),
    version: z.number().int().positive(),
    validFrom: EpochMsSchema,
    validTo: EpochMsSchema.nullable(),
    status: z.enum(MEMORY_STATUSES),
    tier: z.enum(MEMORY_TIERS),
    pinned: z.boolean(),
    support: z.number().int().nonnegative(),
    recallCount: z.number().int().nonnegative(),
    usedCount: z.number().int().nonnegative(),
    createdAt: EpochMsSchema,
    updatedAt: EpochMsSchema,
})

/** related = an undirected link the user made by hand (stored once, from the smaller id). */
export const MEMORY_EDGE_KINDS = ['supersedes', 'source', 'conflicts', 'distilled_from', 'related'] as const
export type MemoryEdgeKind = (typeof MEMORY_EDGE_KINDS)[number]
export interface MemoryEdge {
    fromId: MemoryId
    toRef: string // memory id, or "report:<id>" / "line:<id>" / "decision:<id>" for source edges
    kind: MemoryEdgeKind
    createdAt: EpochMs
}

export const RECALL_MODES = ['inject', 'search', 'hook'] as const
export type RecallMode = (typeof RECALL_MODES)[number]
export interface MemoryRecall {
    id: string
    memoryId: MemoryId
    lineId: LineId | null
    mode: RecallMode
    query: string | null
    rank: number
    used: boolean | null // judged at delivery
    missed: boolean // relevant but not recalled ("should have searched")
    createdAt: EpochMs
}

/** Input of the single memory write entry (tool memory_write). */
export const MemoryWriteInputSchema = z.object({
    text: z.string().min(1).max(2000),
    origin: z.enum(MEMORY_ORIGINS).default('agent'),
    coordinates: CoordinateSetSchema.optional(), // default: the caller line's coordinates
    sourceRefs: z.array(z.string()).default([]),
    hint: z.object({ maturity: z.enum(MATURITY_VALUES).optional() }).optional(),
})
export type MemoryWriteInput = z.infer<typeof MemoryWriteInputSchema>

/** Outcome of the write pipeline for one candidate sentence. Discriminated by `action`. */
export type MemoryWriteOutcome =
    | { action: 'dropped'; reason: 'not_worth' | 'secret' | 'progress' }
    | { action: 'merged'; into: MemoryId }
    | { action: 'superseded'; id: MemoryId; replaced: MemoryId }
    | { action: 'conflict'; id: MemoryId; with: MemoryId }
    | { action: 'created'; id: MemoryId; status: 'candidate' | 'active' }

/** The judge port. Jev answers choice questions; the system thresholds the probabilities. */
export type JudgeQuestion =
    | { id: string; type: 'yes_no'; instructions: string; candidate: string }
    | { id: string; type: 'choice'; instructions: string; candidate: string; options: Record<string, { covers: string; example?: string }>; multi?: boolean }
export type JudgeAnswer = { id: string; probabilities: Record<string, number> }

export interface JudgePort {
    ask(questions: JudgeQuestion[]): Promise<JudgeAnswer[]>
}

/** Embedding port. Default adapter: text-embedding-3-small via OpenRouter. */
export interface EmbeddingPort {
    embed(texts: string[]): Promise<Float32Array[]>
}

export const MemorySearchInputSchema = z.object({
    query: z.string().min(1),
    scope: z.string().optional(), // "line" (default) | "all" | "@layer:value[,@layer:value]"
    facet: z.string().optional(), // "topic:审美"
    limit: z.number().int().min(1).max(50).default(10),
})
export type MemorySearchInput = z.infer<typeof MemorySearchInputSchema>

export const MemoryHitSchema = z.object({
    entry: MemoryEntrySchema,
    score: z.number(),
    via: z.array(z.enum(['vector', 'keyword'])),
})
export type MemoryHit = z.infer<typeof MemoryHitSchema>

/** Injection budget at line start. Not a storage limit. */
export const INJECT_BUDGET = { total: 60, user: 15, employee: 20, domainEach: 10, domainMax: 2, item: 8, related: 8 } as const

/**
 * Decision record: raw-material layer (layer 1). A decision is not a memory. The write
 * pipeline asks Jev "is this how it will always be?" and only then distills a memory with
 * a source edge "decision:<id>".
 */
export interface DecisionRecord {
    id: string
    namespace: string
    question: string // the situation
    options: string[]
    choice: string
    decidedBy: 'user' | 'employee' | 'rule'
    coordinates: Record<string, string>
    sourceRef: string | null // "inbox:<id>", "line:<id>", "legacy:<table>:<id>"
    createdAt: number
}

export type { LineId }
