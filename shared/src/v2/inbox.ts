/**
 * Inbox: the attention gate. Only what needs the user passes into it.
 * See docs/v2/ARCHITECTURE.md §3.6.
 */
import { z } from 'zod'
import { EpochMsSchema, InboxItemIdSchema, LineIdSchema, type EpochMs, type InboxItemId, type LineId } from './core'

/**
 * Inbox item kinds. Discriminated by `kind`; `payload` shape depends on kind.
 * decision  — the user must choose. payload.source says who asked: 'line:<id>' (ask_user),
 *             memory decisions: 'memory:conflict:<smaller id>:<larger id>', 'memory:promote:<memoryId>',
 *             'memory:facet_value:<facet>:<value>', 'memory:layer:<key>', 'memory:domain:<id>'.
 *             For memory cards dedupeKey = source.
 * delivery  — a line delivered to the user (upstream=user)
 * violation — a result conflicts with a principle the user said
 * fault     — a fault the self-heal could not fix
 * digest    — morning report / daily health check
 */
export type InboxItem =
    | (InboxBase & { kind: 'decision'; payload: { question: string; options: { id: string; label: string; recommended?: boolean }[]; source: string; answer?: string; note?: string } })
    | (InboxBase & { kind: 'delivery'; payload: { deliveryId: string; reportId: string | null; excerpt: string } })
    | (InboxBase & { kind: 'violation'; payload: { memoryId: string; principle: string; evidence: string } })
    | (InboxBase & { kind: 'fault'; payload: { ruleKey: string; target: string; detail: string } })
    | (InboxBase & { kind: 'digest'; payload: { digest: 'morning' | 'health'; reportId: string | null; stats: Record<string, number> } })

/** The alerts that say a line hangs or cannot start: 卡住了. Every other fault is something to know (a command, an account, a machine). */
export const HANG_RULES: readonly string[] = ['patrol.stuck', 'patrol.queue_wait', 'spawn_failed']

/**
 * Alerts that are only kept as a record. They are written like
 * any other; a page shows them where it asks for the rule: the page of the item, and a part of its own in 运行情况.
 * With them, under the same rule, stand the 操作记录: what an employee did on a word given before. Its target starts with 'record:'.
 */
export const DANGER_RULE = 'guard.danger_command'
export const RECORD_RULES: readonly string[] = [DANGER_RULE]

export type InboxKind = InboxItem['kind']
export const INBOX_KINDS = ['decision', 'delivery', 'violation', 'fault', 'digest'] as const satisfies readonly InboxKind[]

export const INBOX_STATUSES = ['open', 'seen', 'done', 'dismissed'] as const
export type InboxStatus = (typeof INBOX_STATUSES)[number]
export const INBOX_STATE_MACHINE: { readonly [S in InboxStatus]: readonly InboxStatus[] } = {
    open: ['seen', 'done', 'dismissed'],
    seen: ['done', 'dismissed', 'open'],
    done: ['open'],
    dismissed: ['open'],
}

interface InboxBase {
    id: InboxItemId
    namespace: string
    title: string
    lineId: LineId | null
    employeeId: string | null
    status: InboxStatus
    /** Same dedupeKey while open = count +1, no new row. */
    dedupeKey: string | null
    count: number
    createdAt: EpochMs
    updatedAt: EpochMs
}

const base = {
    id: InboxItemIdSchema,
    namespace: z.string(),
    title: z.string(),
    lineId: LineIdSchema.nullable(),
    employeeId: z.string().nullable(),
    status: z.enum(INBOX_STATUSES),
    dedupeKey: z.string().nullable(),
    count: z.number().int().positive(),
    createdAt: EpochMsSchema,
    updatedAt: EpochMsSchema,
}

export const InboxItemSchema = z.discriminatedUnion('kind', [
    z.object({
        ...base,
        kind: z.literal('decision'),
        payload: z.object({
            question: z.string(),
            options: z.array(z.object({ id: z.string(), label: z.string(), recommended: z.boolean().optional() })),
            source: z.string(),
            answer: z.string().optional(),
            note: z.string().optional(), // the user's words on a memory card that did not pick an option; it stays open
        }),
    }),
    z.object({ ...base, kind: z.literal('delivery'), payload: z.object({ deliveryId: z.string(), reportId: z.string().nullable(), excerpt: z.string() }) }),
    z.object({ ...base, kind: z.literal('violation'), payload: z.object({ memoryId: z.string(), principle: z.string(), evidence: z.string() }) }),
    z.object({ ...base, kind: z.literal('fault'), payload: z.object({ ruleKey: z.string(), target: z.string(), detail: z.string() }) }),
    z.object({
        ...base,
        kind: z.literal('digest'),
        payload: z.object({ digest: z.enum(['morning', 'health']), reportId: z.string().nullable(), stats: z.record(z.string(), z.number()) }),
    }),
])
