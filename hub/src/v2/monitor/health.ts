/**
 * Daily health check: 5 metrics per day, computed from the v2 tables.
 * - interruptions: inbox items created that day (digests excluded) — the V-model gate metric
 * - reworks: line_status events with transition = rework
 * - queueWaitP95Ms: p95 of (round claimed − message queued) for messages queued that day
 * - stuck: hits of patrol.stuck
 * - heals: heal events (ok or not)
 * The result for yesterday goes into the inbox as one digest item each morning.
 */
import { RECORD_RULES } from '@matemind/protocol/v2'
import type { Database } from 'bun:sqlite'
import type { V2Kernel } from '../kernel/ports'
import { dayBounds, dayOf, lastDays, minuteOfDay, previousDay } from '../events/day'

export type HealthDay = { day: string; interruptions: number; reworks: number; queueWaitP95Ms: number | null; stuck: number; heals: number }

export const HEALTH_DIGEST_AT_MINUTE = 8 * 60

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

/** Rules with zero hits in the last 30 days: candidates to switch off ("拐杖可拆"). */
export function idleRules(db: Database, namespace: string, now: number): string[] {
    const since = lastDays(now, 30)[0]!
    const rows = db
        .query(
            `SELECT key FROM monitor_rules r WHERE enabled = 1 AND created_at <= ? AND NOT EXISTS (
                SELECT 1 FROM monitor_rule_daily d WHERE d.namespace = ? AND d.rule_key = r.key AND d.day >= ? AND d.hits > 0)`,
        )
        .all(now - 30 * 86_400_000, namespace, since) as { key: string }[]
    return rows.map((r) => r.key)
}

/** Put yesterday's health into the inbox once, after 08:00. Returns the item id when written. */
export function maybeDigest(kernel: V2Kernel, now: number, state: { lastDay: string | null }): string | null {
    if (minuteOfDay(now) < HEALTH_DIGEST_AT_MINUTE) return null
    const day = previousDay(dayOf(now))
    if (state.lastDay === day) return null
    state.lastDay = day
    const exists = kernel.db.query("SELECT id FROM inbox_items WHERE namespace = ? AND dedupe_key = ?").get(kernel.namespace, `health:${day}`)
    if (exists) return null
    const h = healthOf(kernel.db, kernel.namespace, day)
    const idle = idleRules(kernel.db, kernel.namespace, now)
    const stats: Record<string, number> = {
        interruptions: h.interruptions,
        reworks: h.reworks,
        stuck: h.stuck,
        heals: h.heals,
        idleRules: idle.length,
    }
    if (h.queueWaitP95Ms !== null) stats.queueWaitP95Ms = h.queueWaitP95Ms
    const started = Date.now()
    const id = kernel.db.transaction(() => {
        const itemId = kernel.inbox.put({
            kind: 'digest',
            title: `每日体检 ${day}：打扰 ${h.interruptions} 次，返工 ${h.reworks} 次，卡住 ${h.stuck} 次，自愈 ${h.heals} 次`,
            lineId: null,
            employeeId: null,
            dedupeKey: `health:${day}`,
            payload: { digest: 'health', reportId: null, stats },
        })
        kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'monitor.health', ok: true, ms: Date.now() - started }, actor: 'system:monitor', dedupeKey: `job_run:monitor.health:${day}` })
        return itemId
    })()
    return id
}
