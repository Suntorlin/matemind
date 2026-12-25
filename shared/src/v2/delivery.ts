/**
 * Delivery: what a line hands back up the V's right arm.
 */
import { z } from 'zod'
import { DeliveryIdSchema, EpochMsSchema, LineIdSchema, type DeliveryId, type EpochMs, type LineId, type SessionId } from './core'

export const DELIVERY_KINDS = ['result', 'report', 'answer', 'draft', 'plan', 'review', 'integrated'] as const
export type DeliveryKind = (typeof DELIVERY_KINDS)[number]
export const DeliveryKindSchema = z.enum(DELIVERY_KINDS)

export const DELIVERY_STATUSES = ['ok', 'failed', 'partial'] as const
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number]

export const ACCEPTANCES = ['pending', 'accepted', 'rejected', 'n/a'] as const
export type Acceptance = (typeof ACCEPTANCES)[number]
export const ACCEPTANCE_STATE_MACHINE: { readonly [A in Acceptance]: readonly Acceptance[] } = {
    pending: ['accepted', 'rejected', 'n/a'],
    accepted: [],
    rejected: [],
    'n/a': [],
}

/**
 * Invariants:
 * D1 fromSessionId + fromBindingVersion equal the line's active binding at write time (stale_binding otherwise).
 * D2 sourceRef is unique: a retried deliver returns the first delivery.
 * D3 toLineId is null only when upstream is user/schedule/system; then the delivery feeds the inbox.
 * D4 A late answer to an ask is accepted and flagged `late`.
 */
export interface Delivery {
    id: DeliveryId
    namespace: string
    commandId: string | null
    lineId: LineId
    toLineId: LineId | null
    kind: DeliveryKind
    status: DeliveryStatus
    verdict: 'pass' | 'rework' | null
    text: string
    reportId: string | null
    links: string[]
    memories: string[] // memory ids written or used
    fromSessionId: SessionId | null
    fromBindingVersion: number | null
    sourceRef: string | null
    queueId: string | null
    late: boolean
    acceptance: Acceptance
    createdAt: EpochMs
    decidedAt: EpochMs | null
}

export const DeliverySchema = z.object({
    id: DeliveryIdSchema,
    namespace: z.string(),
    commandId: z.string().nullable(),
    lineId: LineIdSchema,
    toLineId: LineIdSchema.nullable(),
    kind: DeliveryKindSchema,
    status: z.enum(DELIVERY_STATUSES),
    verdict: z.enum(['pass', 'rework']).nullable(),
    text: z.string(),
    reportId: z.string().nullable(),
    links: z.array(z.string()),
    memories: z.array(z.string()),
    fromSessionId: z.string().nullable(),
    fromBindingVersion: z.number().int().nullable(),
    sourceRef: z.string().nullable(),
    queueId: z.string().nullable(),
    late: z.boolean(),
    acceptance: z.enum(ACCEPTANCES),
    createdAt: EpochMsSchema,
    decidedAt: EpochMsSchema.nullable(),
})
