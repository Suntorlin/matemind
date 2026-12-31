/**
 * Daily health check: 5 metrics per day, computed from the v2 tables.
 * - interruptions: inbox items created that day (digests excluded) — the V-model gate metric
 * - reworks: line_status events with transition = rework
 * - queueWaitP95Ms: p95 of (round claimed − message queued) for messages queued that day
 * - stuck: hits of patrol.stuck
 * - heals: heal events (ok or not)
 * Computed when somebody asks (GET /ops/health). It is not told in the inbox any more.
 */
import { RECORD_RULES } from '@matemind/protocol/v2'
import type { Database } from 'bun:sqlite'
import { dayBounds, lastDays } from '../events/day'

export type HealthDay = { day: string; interruptions: number; reworks: number; queueWaitP95Ms: number | null; stuck: number; heals: number }

function p95(values: number[]): number | null {
    if (values.length === 0) return null
    const sorted = [...values].sort((a, b) => a - b)
    return Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!)
}

export function healthOf(db: Database, namespace: string, day: string): HealthDay {
    const { start, end } = dayBounds(day)
    const one = (sql: string, ...args: (string | number)[]) => ((db.query(sql).get(...args) as { n: number | null } | null)?.n ?? 0)
    // What is only kept as a record interrupts nobody.
    const interruptions = one(`SELECT COUNT(*) AS n FROM inbox_items WHERE namespace = ? AND kind <> 'digest' AND created_at >= ? AND created_at < ?
        AND NOT (kind = 'fault' AND coalesce(json_extract(payload, '$.ruleKey'), '') IN (SELECT value FROM json_each(?)))`, namespace, start, end, JSON.stringify(RECORD_RULES))
    const reworks = one(
        `SELECT COUNT(*) AS n FROM line_events WHERE namespace = ? AND type = 'line_status' AND json_extract(data, '$.transition') = 'rework' AND at >= ? AND at < ?`,
        namespace,
        start,
        end,
    )
    const waits = (db
        .query(
            `SELECT r.created_at - q.created_at AS wait FROM line_queue q JOIN line_rounds r ON r.id = q.round_id
             WHERE q.namespace = ? AND q.created_at >= ? AND q.created_at < ?`,
        )
        .all(namespace, start, end) as { wait: number }[]).map((r) => Math.max(0, r.wait))
    const stuck = one(`SELECT SUM(hits) AS n FROM monitor_rule_daily WHERE namespace = ? AND day = ? AND rule_key = 'patrol.stuck'`, namespace, day)
    const heals = one(`SELECT COUNT(*) AS n FROM line_events WHERE namespace = ? AND type = 'heal' AND at >= ? AND at < ?`, namespace, start, end)
    return { day, interruptions, reworks, queueWaitP95Ms: p95(waits), stuck, heals }
}

export function healthDays(db: Database, namespace: string, now: number, days: number): HealthDay[] {
    return lastDays(now, Math.max(1, days)).map((d) => healthOf(db, namespace, d))
}
