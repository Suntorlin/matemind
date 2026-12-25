/**
 * Monitor rules: guards (event-triggered) and patrols (clock-triggered) in one table.
 * Predicates and heal actions are code registered by name; thresholds live in params.
 * See docs/v2/ARCHITECTURE.md §3.5.
 */
import { z } from 'zod'
import { EVENT_TYPES } from './event'
import type { EpochMs, LineId } from './core'
import type { StoredEvent } from './event'

export const RULE_KINDS = ['guard', 'patrol', 'watch'] as const
export const RULE_ACTIONS = ['remind', 'heal', 'pause', 'alert', 'escalate'] as const
export type RuleAction = (typeof RULE_ACTIONS)[number]
export const RULE_OUTLETS = ['inbox', 'ops', 'daily'] as const
export type RuleOutlet = (typeof RULE_OUTLETS)[number]

const ruleBase = {
    key: z.string().regex(/^(guard|patrol|watch)\.[a-z0-9_]+$/),
    kind: z.enum(RULE_KINDS),
    predicate: z.string().min(1), // name in PredicateRegistry
    params: z.record(z.string(), z.unknown()).default({}),
    action: z.enum(RULE_ACTIONS),
    heal: z.string().nullable().default(null), // name in HealRegistry, required when action=heal
    outlet: z.enum(RULE_OUTLETS),
    cooldownMs: z.number().int().nonnegative().default(0),
    enabled: z.boolean().default(true),
    description: z.string().default(''),
}

export const RuleSchema = z
    .discriminatedUnion('trigger', [
        z.object({ ...ruleBase, trigger: z.literal('event'), onEvents: z.array(z.enum(EVENT_TYPES)).min(1) }),
        z.object({ ...ruleBase, trigger: z.literal('clock'), everyMs: z.number().int().positive() }),
    ])
    .refine((r) => r.action !== 'heal' || !!r.heal, { message: 'action=heal requires heal' })
export type Rule = z.infer<typeof RuleSchema>

/** What a predicate returns: zero or more targets that hit. */
export interface RuleHit {
    target: string // stable target key, e.g. "line:<id>", "machine:<id>", "account:<id>"
    lineId: LineId | null
    summary: string // one line for the inbox / ops page
    evidence?: Record<string, unknown>
}

export interface PredicateContext {
    now: EpochMs
    params: Record<string, unknown>
    /** Present for event-triggered rules. */
    event?: StoredEvent
}

/** Registered predicate. Pure read of state; must not write. */
export type Predicate = (ctx: PredicateContext) => RuleHit[] | Promise<RuleHit[]>

/** Registered heal action. Runs after commit; returns ok=false to count a failed heal. */
export type HealAction = (hit: RuleHit, params: Record<string, unknown>) => Promise<{ ok: boolean; note?: string }>

/** A heal on the same (rule, target) more than this many times a day escalates to an issue. */
export const HEAL_ESCALATE_PER_DAY = 5

/** The core rules. */
export const CORE_RULE_KEYS = [
    'guard.quota_refused',
    'guard.auth_failed',
    'guard.approval_wait',
    'patrol.stuck',
    'patrol.queue_backstop',
    'patrol.orphan_line',
    'watch.machine_offline',
    'watch.flood',
] as const

/** Extra rules seeded on top of CORE_RULE_KEYS (AD-20). */
export const EXTRA_RULE_KEYS = ['guard.danger_command', 'patrol.queue_wait', 'patrol.delivery_lost', 'watch.run_watchdog', 'patrol.silent_remind'] as const

/** Rules from plan §12 rows 4, 7, 13, 14, 17, 18, added as registry rows only (open-closed drill O1). Seeds total 21. */
export const PLAN_RULE_KEYS = [
    'guard.auth_sweep',
    'watch.run_idle',
    'watch.run_no_result',
    'patrol.deliver_timeout',
    'patrol.archive_idle_clone',
    'patrol.archive_stale_run',
    'patrol.issue_escalate',
    'patrol.issue_expire',
] as const
