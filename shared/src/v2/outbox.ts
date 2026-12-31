/**
 * Outbox topics (transactional outbox, docs/v2/protocols/outbox-and-dependencies.md). A context that needs another
 * context to act enqueues a topic; the owning context registers the handler. Handlers must
 * be idempotent on the outbox row id.
 */
import { assertNever } from './core'

export type OutboxMessage =
    // handled by lines; sent by monitor (rule actions and heals). `target` = the rule hit target.
    | { topic: 'line.remind'; payload: { lineId: string; ruleKey: string; text: string } }
    | { topic: 'line.pause'; payload: { lineId: string; reason: string; by: string; untilAt?: number; target?: string } }
    | { topic: 'line.close'; payload: { lineId: string; reason: string; target?: string } }
    | { topic: 'line.revive'; payload: { lineId: string; reason: string; target?: string } }
    | { topic: 'queue.settle'; payload: { queueId: string; reason: string; target?: string } }
    | { topic: 'delivery.resend'; payload: { deliveryId: string; reason: string; target?: string } }
    | { topic: 'account.rebind'; payload: { lineId: string; fromAccountId: string | null; reason: string; target?: string } }
    // handled by lines; sent by inbox when the user answers a decision (I3)
    | { topic: 'inbox.answered'; payload: { inboxItemId: string; lineId: string | null; source: string; choice: string; note: string | null; question?: string; choiceLabel?: string | null } } // question and choiceLabel let the waiting line read the decision without the inbox
    // handled by lines; sent by lines itself inside its transactions (post-commit RPC). Payload carries topic too.
    | { topic: 'lines.spawn'; payload: { topic: 'lines.spawn'; operationId: string } }
    | { topic: 'lines.abort'; payload: { topic: 'lines.abort'; agent: string; sessionId: string; roundId: string; bindingVersion: number } }
    | { topic: 'lines.archive'; payload: { topic: 'lines.archive'; agent: string; sessionId: string } }
    // sent by the desk itself from its tick (no handler: a row waits, unspent, while the instance is frozen)
    | { topic: 'desk.say'; payload: { lineId: string | null; text: string; /** A question of the user about an open question (asks.ts askBack): words of their own, not a note of the desk. */ asked?: true; /** A note of Matemind (reportGate.ts), not in the name of the user. */ system?: true } }
    // handled by memory
    | { topic: 'memory.ingest'; payload: { sourceRef: string; lineId: string | null } }

export type OutboxTopic = OutboxMessage['topic']
export type OutboxPayload<T extends OutboxTopic> = Extract<OutboxMessage, { topic: T }>['payload']

export const OUTBOX_TOPIC_OWNER: { readonly [T in OutboxTopic]: 'lines' | 'memory' | 'desk' } = {
    'line.remind': 'lines',
    'line.pause': 'lines',
    'line.close': 'lines',
    'line.revive': 'lines',
    'queue.settle': 'lines',
    'delivery.resend': 'lines',
    'account.rebind': 'lines',
    'inbox.answered': 'lines',
    'lines.spawn': 'lines',
    'lines.abort': 'lines',
    'lines.archive': 'lines',
    'desk.say': 'desk',
    'memory.ingest': 'memory',
}

/**
 * Topics that must finish: when one goes dead the inbox gets a fault the user can replay
 * by the outbox id. Other topics only write a failed heal event.
 */
export const OUTBOX_CRITICAL_TOPICS: readonly OutboxTopic[] = ['lines.spawn', 'lines.archive', 'inbox.answered', 'desk.say']

export function outboxOwner(m: OutboxMessage): 'lines' | 'memory' | 'desk' {
    switch (m.topic) {
        case 'line.remind':
        case 'line.pause':
        case 'line.close':
        case 'line.revive':
        case 'queue.settle':
        case 'delivery.resend':
        case 'account.rebind':
        case 'inbox.answered':
        case 'lines.spawn':
        case 'lines.abort':
        case 'lines.archive':
            return 'lines'
        case 'desk.say':
            return 'desk'
        case 'memory.ingest':
            return 'memory'
        default:
            return assertNever(m, 'outbox topic')
    }
}
