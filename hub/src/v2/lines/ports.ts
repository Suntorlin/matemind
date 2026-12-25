/**
 * Ports the line scheduler needs beyond the kernel. The executor itself is the shared
 * ExecutorPort (kernel.executors, key = Placement.agent).
 */

/** Session presence is the shared contract (shared/src/v2/drill.ts, kernel.liveness). */
export type { LivenessPort, SessionPresence } from '@matemind/protocol/v2'

/** Outbox topics the lines context writes for itself (contract: shared/src/v2/outbox.ts). The payload repeats the topic. */
export const LINE_OUTBOX_TOPICS = {
    spawn: 'lines.spawn',
    abort: 'lines.abort',
    archive: 'lines.archive',
} as const

export type LineOutboxPayload =
    | { topic: 'lines.spawn'; payload: { topic: 'lines.spawn'; operationId: string } }
    | { topic: 'lines.abort'; payload: { topic: 'lines.abort'; agent: string; sessionId: string; roundId: string; bindingVersion: number } }
    | { topic: 'lines.archive'; payload: { topic: 'lines.archive'; agent: string; sessionId: string } }
