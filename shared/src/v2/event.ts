/**
 * Event log: one append-only stream. All metrics, monitor rules, inbox and ops views
 * are projections of it. Payloads hold ids that point at source tables, never bodies.
 * See docs/v2/ARCHITECTURE.md §3.4.
 */
import { z } from 'zod'
import { assertNever, type EpochMs, type LineId } from './core'

/** Max serialized payload size in bytes (CHECK in schema). */
export const EVENT_DATA_MAX_BYTES = 512

/**
 * Event registry. Discriminated by `type`. Adding an event type = add one member here
 * and one entry in EVENT_TYPES; projections ignore unknown types by default.
 */
export type MatemindEvent =
    | { type: 'line_opened'; lineId: LineId; data: { kind: string; parentId: string | null; by: string } }
    | { type: 'line_status'; lineId: LineId; data: { from: string; to: string; transition: string; reason?: 'cli_exited' | 'runner_lost' | 'ended_while_down' | (string & {}); sessionId?: string } } // reason and sessionId only with transition=session_gone
    | { type: 'line_paused'; lineId: LineId; data: { holdId: string; reason: string; force: boolean } }
    | { type: 'line_resumed'; lineId: LineId; data: { holdId: string; deadlineShiftMs: number } }
    | { type: 'enqueued'; lineId: LineId; data: { queueId: string; kind: string; from: string | null } }
    | { type: 'round_claimed'; lineId: LineId; data: { roundId: string; sessionId: string; items: number } }
    | { type: 'round_end'; lineId: LineId; data: { roundId: string | null; outcome: string; messageId: string } }
    | { type: 'round_uncertain'; lineId: LineId; data: { roundId: string; attempts: number } }
    | { type: 'delivered'; lineId: LineId; data: { deliveryId: string; kind: string; toLineId: string | null; late: boolean } }
    | { type: 'rebound'; lineId: LineId; data: { from: string | null; to: string; reason: string; version: number; handoff?: { previousSessionId: string; turns: number; truncated: boolean; chars: number; sha256: string }; wake?: { how: 'resumed' | 'handoff'; why?: string } } } // wake: a line that had a session before went on with the same conversation, or started empty with the handoff (and why). handoff: summary only (event data ≤ 512 bytes); the full text is the new session's first message
    | { type: 'spawn'; lineId: LineId; data: { operationId: string; status: string; machineId: string } }
    | { type: 'heal'; lineId: LineId | null; data: { ruleKey: string; action: string; target: string; ok: boolean } }
    | { type: 'rule_hit'; lineId: LineId | null; data: { ruleKey: string; target: string; outlet: string } }
    | { type: 'user_message'; lineId: LineId; data: { messageId: string } }
    | { type: 'user_message_taken_back'; lineId: LineId; data: { queueId: string } } // the user took back words no session had read
    // the user took back a thing only written down (lineUpdate discard). The line and its own events
    // are gone, so the event names no line (lineId null) and carries the id in data; requestId makes a replay answer the same.
    | { type: 'line_discarded'; lineId: null; data: { lineId: string; requestId: string; line?: unknown } }
    // the user pressed 停下 on this line (lineUpdate stop); rounds = how many rounds it broke off on it and under it.
    | { type: 'line_stopped'; lineId: LineId; data: { requestId: string; rounds: number } }
    | { type: 'user_decision'; lineId: LineId | null; data: { inboxItemId: string; choice: string } }
    | { type: 'memory_written'; lineId: LineId | null; data: { memoryId: string; action: string } }
    | { type: 'memory_recalled'; lineId: LineId | null; data: { mode: string; count: number } }
    | { type: 'inbox_item'; lineId: LineId | null; data: { inboxItemId: string; kind: string } }
    // small changes of the user's own lists, so that another device sees them without polling. Only ids. They name no
    // line on purpose: the newest event of a line counts as its last sign of life (monitor/predicates.ts), and pinning it is none.
    | { type: 'item_marked'; lineId: null; data: { lineIds: string[] } } // 置顶, 归档, 挂起, 知道了. Many lines: several events
    | { type: 'item_grouped'; lineId: null; data: { groupId: string } } // made, changed, taken apart, closed, or another one of it is in
    | { type: 'ask_marked'; lineId: null; data: { askId: string } } // 先放着, 不用定了, brought back, an answer picked beforehand (ask_answered); a question of a report answered or taken back
    | { type: 'inbox_changed'; lineId: null; data: { inboxItemId: string } } // closed by itself or by hand, seen, opened again, hit once more. A new card is inbox_item, an answer user_decision
    | { type: 'line_edited'; lineId: null; data: { lineId: string } } // its name, goal, model or account
    | { type: 'schedule_changed'; lineId: null; data: { scheduleId: string } } // made, changed, deleted, brought back, another owner; a run of it began, was passed over or is over
    | { type: 'job_run'; lineId: null; data: { job: string; ok: boolean; ms: number } }
    | { type: 'account_state'; lineId: null; data: { accountId: string; state: 'ok' | 'quota' | 'auth_failed'; resetsAt: number | null } }
    | { type: 'machine_state'; lineId: null; data: { machineId: string; online: boolean } }
    | { type: 'tool_call'; lineId: LineId | null; data: { sessionId: string; tool: string; command: string } } // command ≤ 200 chars
    | { type: 'approval_wait'; lineId: LineId | null; data: { sessionId: string; requestId: string; tool: string } }

export type MatemindEventType = MatemindEvent['type']

export const EVENT_TYPES = [
    'line_opened',
    'line_status',
    'line_paused',
    'line_resumed',
    'enqueued',
    'round_claimed',
    'round_end',
    'round_uncertain',
    'delivered',
    'rebound',
    'spawn',
    'heal',
    'rule_hit',
    'user_message',
    'user_message_taken_back',
    'line_discarded',
    'line_stopped',
    'user_decision',
    'memory_written',
    'memory_recalled',
    'inbox_item',
    'item_marked',
    'item_grouped',
    'ask_marked',
    'inbox_changed',
    'line_edited',
    'schedule_changed',
    'job_run',
    'account_state',
    'machine_state',
    'tool_call',
    'approval_wait',
] as const satisfies readonly MatemindEventType[]

// Compile-time proof that EVENT_TYPES covers every union member.
type _MissingEventTypes = Exclude<MatemindEventType, (typeof EVENT_TYPES)[number]>
const _eventTypesExhaustive: _MissingEventTypes extends never ? true : false = true
void _eventTypesExhaustive

/** Stored row. `id` is AUTOINCREMENT so cursors survive archiving. */
export type StoredEvent = MatemindEvent & {
    id: number
    namespace: string
    at: EpochMs
    actor: string
    /** Unique per logical fact, e.g. "round_end:<messageId>". Duplicate inserts are ignored. */
    dedupeKey: string | null
}

export const EventTypeSchema = z.enum(EVENT_TYPES)

/** Ids in portions that fit into one event each. */
export function idsForEvents(ids: readonly string[]): string[][] {
    const out: string[][] = [], bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length
    let room = 0
    for (const id of ids) {
        const need = bytes(id) + 1
        // What stands around the list: {"lineIds":[…]}.
        if (!out.length || need > room) { out.push([]); room = EVENT_DATA_MAX_BYTES - 32 }
        out.at(-1)!.push(id)
        room -= need
    }
    return out
}

/** Exhaustive mapping helper for projections. */
export function eventCategory(e: MatemindEvent): 'line' | 'round' | 'delivery' | 'ops' | 'user' | 'memory' {
    switch (e.type) {
        case 'line_opened':
        case 'line_status':
        case 'line_paused':
        case 'line_resumed':
        case 'rebound':
        case 'spawn':
            return 'line'
        case 'enqueued':
        case 'tool_call':
        case 'approval_wait':
        case 'round_claimed':
        case 'round_end':
        case 'round_uncertain':
            return 'round'
        case 'delivered':
            return 'delivery'
        case 'heal':
        case 'rule_hit':
        case 'job_run':
        case 'inbox_item':
        case 'inbox_changed':
        case 'account_state':
        case 'machine_state':
            return 'ops'
        case 'user_message':
        case 'user_message_taken_back':
        case 'line_discarded':
        case 'line_stopped':
        case 'user_decision':
        case 'item_marked':
        case 'item_grouped':
        case 'ask_marked':
        case 'line_edited':
        case 'schedule_changed':
            return 'user'
        case 'memory_written':
        case 'memory_recalled':
            return 'memory'
        default:
            return assertNever(e, 'event')
    }
}

/**
 * Event log port. `append` must be called inside the caller's DB transaction.
 * Subscribers run after commit (see Outbox in docs/v2/protocols/outbox-and-dependencies.md).
 */
export interface EventLogPort {
    append(e: MatemindEvent & { actor: string; dedupeKey?: string | null; at?: EpochMs }): number | null
    readAfter(cursor: number, limit: number): StoredEvent[]
}
