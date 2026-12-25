/**
 * Read models for the 运行情况 page: overview (lines, queue, accounts, machines, heals, rule hits)
 * and the rule list with 7-day hits. Pure reads.
 */
import type { Database } from 'bun:sqlite'
import { RuleSchema, type Rule, type V2Response } from '@matemind/protocol/v2'
import { lastDays } from '../events/day'
import { loadRules, rowToRule } from './rules'
import { isMachine, machineName } from './predicates'

const DAY = 86_400_000

export function opsOverview(db: Database, namespace: string, now: number): V2Response<'opsOverview'> {
    const n = (sql: string, ...a: (string | number)[]) => ((db.query(sql).get(...a) as { n: number | null } | null)?.n ?? 0)
    const active = "('opening','running','blocked','delivered')"
    const lines = {
        active: n(`SELECT COUNT(*) AS n FROM work_lines WHERE namespace = ? AND status IN ${active}`, namespace),
        paused: n(
            `SELECT COUNT(DISTINCT h.line_id) AS n FROM line_pause_holds h JOIN work_lines w ON w.id = h.line_id
             WHERE w.namespace = ? AND h.released_at IS NULL AND w.status IN ${active}`,
            namespace,
        ),
        blocked: n(`SELECT COUNT(*) AS n FROM work_lines WHERE namespace = ? AND status = 'blocked'`, namespace),
        stuck: n(
            `SELECT COUNT(*) AS n FROM inbox_items WHERE namespace = ? AND kind = 'fault' AND status IN ('open','seen')
             AND json_extract(payload, '$.ruleKey') = 'patrol.stuck'`,
            namespace,
        ),
    }
    const oldest = (db.query(`SELECT MIN(created_at) AS t FROM line_queue WHERE namespace = ? AND status = 'pending'`).get(namespace) as { t: number | null }).t
    const queue = {
        pending: n(`SELECT COUNT(*) AS n FROM line_queue WHERE namespace = ? AND status = 'pending'`, namespace),
        oldestPendingMs: oldest === null ? null : Math.max(0, now - oldest),
        uncertain: n(`SELECT COUNT(*) AS n FROM line_queue WHERE namespace = ? AND status = 'uncertain'`, namespace),
    }
    // 'unknown' = a session failed and nobody could tell its account: nothing to sign in to, and no later event ever clears it.
    const accountRows = db
        .query(
            `SELECT json_extract(data, '$.accountId') AS account_id, json_extract(data, '$.state') AS state, json_extract(data, '$.resetsAt') AS resets_at, MAX(id) AS last
             FROM line_events WHERE namespace = ? AND type = 'account_state' AND at >= ? AND json_extract(data, '$.accountId') <> 'unknown' GROUP BY account_id ORDER BY account_id`,
        )
        .all(namespace, now - 7 * DAY) as { account_id: string; state: string; resets_at: number | null }[]
    const accounts = accountRows.map((r) => ({
        id: String(r.account_id),
        label: String(r.account_id),
        state: (['ok', 'quota', 'auth_failed'].includes(r.state) ? r.state : 'unknown') as 'ok' | 'quota' | 'auth_failed' | 'unknown',
        resetsAt: typeof r.resets_at === 'number' ? r.resets_at : null,
    }))
    const machineState = new Map<string, boolean>()
    for (const r of db
        .query(
            `SELECT json_extract(data, '$.machineId') AS machine_id, json_extract(data, '$.online') AS online, MAX(id) AS last
             FROM line_events WHERE namespace = ? AND type = 'machine_state' GROUP BY machine_id`,
        )
        .all(namespace) as { machine_id: string; online: number }[]) {
        machineState.set(String(r.machine_id), !!r.online)
    }
    const sessionsByMachine = new Map<string, number>()
    for (const r of db
        .query(
            `SELECT s.machine_id AS id, COUNT(DISTINCT s.line_id) AS n FROM spawn_operations s JOIN work_lines w ON w.id = s.line_id
             WHERE s.status = 'bound' AND w.status IN ${active} GROUP BY s.machine_id`,
        )
        .all() as { id: string; n: number }[]) {
        sessionsByMachine.set(r.id, r.n)
    }
    // A line may carry a name that is no machine (「default」): it is one only when it connected once or stands in the list
    // of machines. Nobody saw its state = not online.
    const machineIds = [...new Set([...machineState.keys(), ...sessionsByMachine.keys()])].filter((id) => machineState.has(id) || isMachine(db, id)).sort()
    const machines = machineIds.map((id) => ({ id, name: machineName(db, id), online: machineState.get(id) ?? false, sessions: sessionsByMachine.get(id) ?? 0 }))
    const heals24h = n(`SELECT COUNT(*) AS n FROM line_events WHERE namespace = ? AND type = 'heal' AND at >= ?`, namespace, now - DAY)
    const ruleHits24h = (db
        .query(
            `SELECT json_extract(data, '$.ruleKey') AS rule_key, COUNT(*) AS hits FROM line_events
             WHERE namespace = ? AND type = 'rule_hit' AND at >= ? GROUP BY rule_key ORDER BY hits DESC`,
        )
        .all(namespace, now - DAY) as { rule_key: string; hits: number }[]).map((r) => ({ ruleKey: String(r.rule_key), hits: r.hits }))
    return { lines, queue, accounts, machines, heals24h, ruleHits24h }
}

export function opsRules(db: Database, namespace: string, now: number): (Rule & { hits7d: number })[] {
    const since = lastDays(now, 7)[0]!
    const hits = new Map(
        (db.query('SELECT rule_key, SUM(hits) AS n FROM monitor_rule_daily WHERE namespace = ? AND day >= ? GROUP BY rule_key').all(namespace, since) as { rule_key: string; n: number }[]).map((r) => [r.rule_key, r.n]),
    )
    return loadRules(db).rules.map((r) => ({ ...r, hits7d: hits.get(r.key) ?? 0 }))
}

export type PatchResult = { ok: true } | { ok: false; code: 'not_found' | 'invalid_input'; message: string }

/** Patch a rule's params (shallow merge) and/or enabled. Takes effect on the next tick. */
export function patchRule(db: Database, key: string, patch: { params?: Record<string, unknown>; enabled?: boolean }, now: number): PatchResult {
    const row = db.query('SELECT * FROM monitor_rules WHERE key = ?').get(key) as Record<string, unknown> | null
    if (!row) return { ok: false, code: 'not_found', message: `no rule ${key}` }
    const params = { ...(JSON.parse(String(row.params ?? '{}')) as Record<string, unknown>), ...(patch.params ?? {}) }
    const enabled = patch.enabled === undefined ? Number(row.enabled) : patch.enabled ? 1 : 0
    const next = rowToRule({ ...(row as Record<string, unknown>), params: JSON.stringify(params), enabled } as unknown as Parameters<typeof rowToRule>[0])
    if (!next || !RuleSchema.safeParse(next).success) return { ok: false, code: 'invalid_input', message: 'patched rule does not validate' }
    db.query('UPDATE monitor_rules SET params = ?, enabled = ?, updated_at = ? WHERE key = ?').run(JSON.stringify(params), enabled, now, key)
    return { ok: true }
}
