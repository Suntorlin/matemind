/**
 * v2 contract core: ids, time, exhaustiveness helpers.
 */
import { z } from 'zod'

/** Exhaustiveness check for discriminated unions. Call in the `default` branch of a switch. */
export function assertNever(value: never, what = 'value'): never {
    throw new Error(`Unhandled ${what}: ${JSON.stringify(value)}`)
}

/** Branded string ids. The brand exists only at compile time. */
export type Brand<T, B extends string> = T & { readonly __brand: B }
export type LineId = Brand<string, 'LineId'>
export type RoundId = Brand<string, 'RoundId'>
export type QueueId = Brand<string, 'QueueId'>
export type DeliveryId = Brand<string, 'DeliveryId'>
export type MemoryId = Brand<string, 'MemoryId'>
export type InboxItemId = Brand<string, 'InboxItemId'>
export type RuleKey = Brand<string, 'RuleKey'>
export type EmployeeId = Brand<string, 'EmployeeId'>
export type SessionId = Brand<string, 'SessionId'>
export type MachineId = Brand<string, 'MachineId'>
export type RequestId = Brand<string, 'RequestId'>

export const idSchema = <B extends string>() => z.string().min(1).max(128) as unknown as z.ZodType<Brand<string, B>>

export const LineIdSchema = idSchema<'LineId'>()
export const RoundIdSchema = idSchema<'RoundId'>()
export const QueueIdSchema = idSchema<'QueueId'>()
export const DeliveryIdSchema = idSchema<'DeliveryId'>()
export const MemoryIdSchema = idSchema<'MemoryId'>()
export const InboxItemIdSchema = idSchema<'InboxItemId'>()
export const RuleKeySchema = idSchema<'RuleKey'>()
export const EmployeeIdSchema = idSchema<'EmployeeId'>()
export const SessionIdSchema = idSchema<'SessionId'>()
export const MachineIdSchema = idSchema<'MachineId'>()
export const RequestIdSchema = idSchema<'RequestId'>()

/** Epoch milliseconds. All v2 time values use this unit. */
export type EpochMs = number
export const EpochMsSchema = z.number().int().nonnegative()

/** Default namespace for a single-user instance. */
export const DEFAULT_NAMESPACE = 'default'

/** Who performs an action. Every write path records an actor. */
export type Actor =
    | { kind: 'user' }
    | { kind: 'line'; lineId: LineId; sessionId: SessionId; bindingVersion: number }
    | { kind: 'rule'; ruleKey: RuleKey }
    | { kind: 'system'; component: string }

export const ActorSchema: z.ZodType<Actor> = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user') }),
    z.object({ kind: z.literal('line'), lineId: LineIdSchema, sessionId: SessionIdSchema, bindingVersion: z.number().int().nonnegative() }),
    z.object({ kind: z.literal('rule'), ruleKey: RuleKeySchema }),
    z.object({ kind: z.literal('system'), component: z.string().min(1) }),
]) as z.ZodType<Actor>

/** Stable string form of an actor, used as line_commands.actor_id. */
export function actorKey(actor: Actor): string {
    switch (actor.kind) {
        case 'user': return 'user'
        case 'line': return `line:${actor.lineId}`
        case 'rule': return `rule:${actor.ruleKey}`
        case 'system': return `system:${actor.component}`
        default: return assertNever(actor, 'actor')
    }
}

/** Uniform refusal shape for API and MCP. `next` tells the caller what to do instead. */
export type Refusal = { ok: false; code: RefusalCode; message: string; next?: string; /** not_found of a question: what became of its report. */ gone?: GoneAsk }
/** What the user answered to the same question in another report of the same item. picked: one of the options; else their own words. */
export const SaidBeforeSchema = z.object({ reportId: z.string(), title: z.string(), answer: z.string(), picked: z.boolean(), at: z.number().int() })
export type SaidBefore = z.infer<typeof SaidBeforeSchema>
/**
 * A question that is not there any more, and what is on record about its report. Only facts: null = not known, never a guess.
 *   title null       the report itself is gone
 *   updatedAt null   the report was not changed since it was written
 */
export const GoneAskSchema = z.object({
    id: z.string(),
    reportId: z.string().nullable(), // null = it was no question of a report
    title: z.string().nullable(),
    employeeId: z.string().nullable(),
    updatedAt: z.number().int().nullable(),
    said: SaidBeforeSchema.optional(), // absent also when the hub does not know the words of the question any more (it started again since)
})
export type GoneAsk = z.infer<typeof GoneAskSchema>
export const REFUSAL_CODES = [
    'not_found',
    'forbidden',
    'stale_binding',
    'invalid_transition',
    'paused',
    'conflict',
    'idempotency_conflict', // the same request_id from the same caller with other input
    'depth_exceeded',
    'invalid_input',
    'rate_limited',
    'unavailable',
    'no_supervisor', // a line without a picked employee needs the 主管 (position=supervisor), and there is none (AD-35)
] as const
export type RefusalCode = (typeof REFUSAL_CODES)[number]
export const RefusalSchema = z.object({
    ok: z.literal(false),
    code: z.enum(REFUSAL_CODES),
    message: z.string(),
    next: z.string().optional(),
    gone: GoneAskSchema.optional(),
})
export type Result<T> = ({ ok: true } & T) | Refusal
