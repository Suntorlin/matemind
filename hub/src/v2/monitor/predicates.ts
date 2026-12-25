/**
 * Registered rule predicates. Each one is a pure read (R1): it looks at the event or the
 * tables and returns the targets that hit. Thresholds come from the rule's params, so one
 * predicate serves several rules (patrol.silent_remind and patrol.stuck share line_silent).
 */
import type { Database } from 'bun:sqlite'
import type { LineId, Predicate, PredicateContext, RuleHit } from '@matemind/protocol/v2'

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const strs = (v: unknown, d: string[]) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : d)
const data = (ctx: PredicateContext) => (ctx.event?.data ?? {}) as Record<string, unknown>
const lid = (v: unknown) => (typeof v === 'string' && v ? (v as LineId) : null)

/**
 * What counts as progress of a line: things the line or the user did. Not enqueued or round_claimed (a reminder
 * queued at the line writes those), not the monitor's own events. Chaos M1.
 */
export const PROGRESS_EVENTS = ['delivered', 'round_end', 'tool_call', 'user_message', 'line_status', 'line_resumed'] as const

/**
 * One line for an account problem. With no account id the session never picked an account: that is not a login
 * to fix, so the title says so instead of asking for a new login.
 */
function isUnknownAccount(account: string | null | undefined): boolean {
    return !account || account === 'unknown' || account === 'null'
}

function accountSummary(account: string, state: string): string {
    if (isUnknownAccount(account)) return state === 'quota' ? '会话的额度用完，没有记下是哪个账号' : '会话没有可用账号（没选到账号就起了会话）'
    return `账号 ${account}：${state === 'quota' ? '额度用完' : '登录失效，要本人重新登录'}`
}

/**
 * Display name of a machine from the v1 machines table: metadata.displayName, then metadata.host, then the id.
 * The table may be missing (a bare v2 database in tests): the id is used then.
 */
export function machineName(db: Database, machineId: string): string {
    try {
        const row = db
            .query("SELECT json_extract(metadata, '$.displayName') AS display, json_extract(metadata, '$.host') AS host FROM machines WHERE id = ?")
            .get(machineId) as { display: string | null; host: string | null } | null
        return row?.display || row?.host || machineId
    } catch {
        return machineId
    }
}

export function isMachine(db: Database, machineId: string): boolean {
    try { return !!db.query('SELECT 1 FROM machines WHERE id = ?').get(machineId) } catch { return false }
}

/** Machines whose newest machine_state says offline. */
function offlineMachines(db: Database): Set<string> {
    const rows = db
        .query(
            `SELECT json_extract(data, '$.machineId') AS machine_id, json_extract(data, '$.online') AS online, MAX(id) AS last
             FROM line_events WHERE type = 'machine_state' GROUP BY machine_id`,
        )
        .all() as { machine_id: string; online: number }[]
    return new Set(rows.filter((r) => !r.online).map((r) => String(r.machine_id)))
}

export function buildPredicates(db: Database): Record<string, Predicate> {
    return {
        /** account_state event with data.state = params.state. Target: the account. */
        account_state(ctx) {
            const d = data(ctx)
            if (d.state !== ctx.params.state) return []
            const account = String(d.accountId ?? 'unknown')
            return [{ target: `account:${account}`, lineId: ctx.event?.lineId ?? null, summary: accountSummary(account, String(d.state)), evidence: { accountId: account, resetsAt: d.resetsAt ?? null, episode: `event:${ctx.event?.id}` } }]
        },

        /** approval_wait event: a session waits on a permission request. */
        approval_wait(ctx) {
            const d = data(ctx)
            return [{ target: `approval:${String(d.requestId)}`, lineId: ctx.event?.lineId ?? null, summary: `会话在等你批准：${String(d.tool ?? '')}`, evidence: { sessionId: d.sessionId } }]
        },

        /** tool_call event whose command matches one of params.patterns ({pattern, label}). */
        command_match(ctx) {
            const command = String(data(ctx).command ?? '')
            const patterns = Array.isArray(ctx.params.patterns) ? (ctx.params.patterns as { pattern: string; label: string }[]) : []
            for (const p of patterns) {
                let re: RegExp
                try {
                    re = new RegExp(p.pattern)
                } catch {
                    continue
                }
                if (re.test(command)) {
                    return [{ target: `event:${ctx.event?.id}`, lineId: ctx.event?.lineId ?? null, summary: `危险命令：${p.label}`, evidence: { command: command.slice(0, 200) } }]
                }
            }
            return []
        },

        /**
         * Lines with an active round and no progress event for params.silentMs. The monitor's own
         * events (rule_hit, heal, inbox_item) are not progress. Paused lines are skipped
         * by the engine (R5).
         */
        line_silent(ctx) {
            const silentMs = num(ctx.params.silentMs, 20 * 60_000)
            // A line whose machine is offline cannot hear a reminder; watch.machine_offline tells the user instead.
            const skipOffline = ctx.params.skipOffline !== false
            const rows = db
                .query(
                    `SELECT r.destination_line_id AS line_id, r.created_at AS round_at,
                            (SELECT MAX(at) FROM line_events e WHERE e.line_id = r.destination_line_id
                               AND e.type IN (SELECT value FROM json_each(?))) AS last_at,
                            (SELECT s.machine_id FROM spawn_operations s WHERE s.line_id = r.destination_line_id AND s.status = 'bound'
                               ORDER BY s.updated_at DESC LIMIT 1) AS machine_id
                     FROM line_rounds r JOIN work_lines w ON w.id = r.destination_line_id
                     WHERE r.status IN ('claimed','sent','running') AND w.status IN ('running','blocked')`,
                )
                .all(JSON.stringify(PROGRESS_EVENTS)) as { line_id: string; round_at: number; last_at: number | null; machine_id: string | null }[]
            const offline = skipOffline ? offlineMachines(db) : new Set<string>()
            const hits: RuleHit[] = []
            for (const r of rows) {
                const last = Math.max(r.round_at, r.last_at ?? 0)
                if (ctx.now - last < silentMs) continue
                if (r.machine_id && offline.has(r.machine_id)) continue
                hits.push({
                    target: `line:${r.line_id}`,
                    lineId: r.line_id as LineId,
                    summary: `线 ${r.line_id} 已 ${Math.round((ctx.now - last) / 60_000)} 分钟没有进展`,
                    // One silent stretch = one episode: the engine acts once per episode, a new progress event starts a new one.
                    evidence: { lastAt: last, episode: String(last) },
                })
            }
            return hits
        },

        /** Pending queue items older than params.waitMs, one hit per destination line. */
        queue_wait(ctx) {
            const waitMs = num(ctx.params.waitMs, 10 * 60_000)
            const rows = db
                .query(
                    `SELECT q.destination_line_id AS line_id, COUNT(*) AS n, MIN(q.created_at) AS oldest
                     FROM line_queue q JOIN work_lines w ON w.id = q.destination_line_id
                     WHERE q.status = 'pending' AND q.created_at <= ? AND w.status IN ('opening','running','blocked','delivered')
                     GROUP BY q.destination_line_id`,
                )
                .all(ctx.now - waitMs) as { line_id: string; n: number; oldest: number }[]
            return rows.map((r) => ({
                target: `line:${r.line_id}`,
                lineId: r.line_id as LineId,
                summary: `${r.n} 条消息排队 ${Math.round((ctx.now - r.oldest) / 60_000)} 分钟还没注入`,
                // Same oldest message still waiting = same problem: a revive that did not help is not repeated.
                evidence: { pending: r.n, oldestAt: r.oldest, episode: String(r.oldest) },
            }))
        },

        /** Enqueued or running queue items not settled for params.maxMs. */
        queue_backstop(ctx) {
            const maxMs = num(ctx.params.maxMs, 72 * 3_600_000)
            const rows = db
                .query(`SELECT id, destination_line_id AS line_id FROM line_queue WHERE status IN ('enqueued','running') AND updated_at <= ? LIMIT 200`)
                .all(ctx.now - maxMs) as { id: string; line_id: string }[]
            return rows.map((r) => ({ target: `queue:${r.id}`, lineId: r.line_id as LineId, summary: `消息 ${r.id} 已注入但超过 72 小时没收尾`, evidence: { queueId: r.id } }))
        },

        /**
         * Deliveries to an upstream line that did not arrive: no queue item, or the queue item
         * failed or was canceled, after params.graceMs.
         */
        delivery_lost(ctx) {
            const graceMs = num(ctx.params.graceMs, 60_000)
            const rows = db
                .query(
                    `SELECT d.id, d.line_id, d.to_line_id, q.id AS queue_id FROM deliveries d
                     LEFT JOIN line_queue q ON q.id = d.queue_id
                     WHERE d.to_line_id IS NOT NULL AND d.acceptance = 'pending' AND d.created_at <= ?
                       AND (d.queue_id IS NULL OR q.id IS NULL OR q.status IN ('failed','canceled','returned'))
                     LIMIT 200`,
                )
                .all(ctx.now - graceMs) as { id: string; line_id: string; to_line_id: string; queue_id: string | null }[]
            return rows.map((r) => ({ target: `delivery:${r.id}`, lineId: r.line_id as LineId, summary: `交付 ${r.id} 没送到上游 ${r.to_line_id}`, evidence: { deliveryId: r.id, toLineId: r.to_line_id, queueId: r.queue_id } }))
        },

        /** Open non-resident lines whose parent is closed or failed. */
        orphan_line() {
            const rows = db
                .query(
                    `SELECT c.id, c.parent_id FROM work_lines c JOIN work_lines p ON p.id = c.parent_id
                     WHERE c.status IN ('opening','running','blocked','delivered') AND p.status IN ('closed','failed')
                       AND c.kind NOT IN ('main','key') LIMIT 200`,
                )
                .all() as { id: string; parent_id: string }[]
            return rows.map((r) => ({ target: `line:${r.id}`, lineId: r.id as LineId, summary: `上游 ${r.parent_id} 已关，子线 ${r.id} 还开着`, evidence: { parentId: r.parent_id } }))
        },

        /** Machines whose newest machine_state says offline for params.offlineMs, and that were online here before. */
        machine_offline(ctx) {
            const offlineMs = num(ctx.params.offlineMs, 5 * 60_000)
            const rows = db
                .query(
                    `SELECT json_extract(data, '$.machineId') AS machine, json_extract(data, '$.online') AS online, MAX(id) AS id, at
                     FROM line_events WHERE type = 'machine_state' GROUP BY machine`,
                )
                .all() as { machine: string; online: number; id: number; at: number }[]
            // Only machines this instance saw online within params.seenWithinMs before they went down: a machine row
            // copied in by the migration, with no runner for this instance, is not "offline", it was never here.
            const seenWithinMs = num(ctx.params.seenWithinMs, 24 * 3_600_000)
            const seenOnline = db.query(
                `SELECT 1 FROM line_events WHERE type = 'machine_state' AND json_extract(data, '$.machineId') = ?
                   AND json_extract(data, '$.online') = 1 AND at >= ? LIMIT 1`,
            )
            return rows
                .filter((r) => !r.online && ctx.now - r.at >= offlineMs && !!seenOnline.get(r.machine, r.at - seenWithinMs))
                .map((r) => {
                    const name = machineName(db, r.machine)
                    return { target: `machine:${r.machine}`, lineId: null, summary: `机器 ${name} 已离线 ${Math.round((ctx.now - r.at) / 60_000)} 分钟`, evidence: { since: r.at, machineName: name } }
                })
        },

        /**
         * Short-window rate (plan §11, R16): a line with more than params.maxPerLine events in
         * params.windowMs, or one opener opening more than params.maxOpensPerRoot lines under one
         * root in the window. The user's own events never count (R6). Main and key lines are only
         * alerted, not paused (evidence.action).
         */
        flood(ctx) {
            const e = ctx.event
            if (!e || e.actor === 'user' || !e.lineId) return []
            const windowMs = num(ctx.params.windowMs, 5 * 60_000)
            const since = ctx.now - windowMs
            const alertOnly = new Set(strs(ctx.params.alertOnlyKinds, ['main', 'key']))
            const line = db.query('SELECT id, kind, root_id FROM work_lines WHERE id = ?').get(e.lineId) as { id: string; kind: string; root_id: string } | null
            const hits: RuleHit[] = []
            const perLine = (db.query(`SELECT COUNT(*) AS n FROM line_events WHERE line_id = ? AND at >= ? AND actor <> 'user' AND type IN ('enqueued','line_opened','delivered','round_claimed')`).get(e.lineId, since) as { n: number }).n
            if (perLine > num(ctx.params.maxPerLine, 40)) {
                hits.push({
                    target: `line:${e.lineId}`,
                    lineId: e.lineId,
                    summary: `线 ${e.lineId} 在 ${Math.round(windowMs / 60_000)} 分钟内有 ${perLine} 条动作，疑似刷屏`,
                    evidence: { count: perLine, action: line && alertOnly.has(line.kind) ? 'alert' : 'pause' },
                })
            }
            if (e.type === 'line_opened' && line) {
                const opens = (db
                    .query(
                        `SELECT COUNT(*) AS n FROM line_events e JOIN work_lines w ON w.id = e.line_id
                         WHERE e.type = 'line_opened' AND e.at >= ? AND e.actor = ? AND w.root_id = ?`,
                    )
                    .get(since, e.actor, line.root_id) as { n: number }).n
                if (opens > num(ctx.params.maxOpensPerRoot, 30)) {
                    const root = db.query('SELECT kind FROM work_lines WHERE id = ?').get(line.root_id) as { kind: string } | null
                    hits.push({
                        target: `opener:${e.actor}:${line.root_id}`,
                        lineId: line.root_id as LineId,
                        summary: `${e.actor} 在 ${Math.round(windowMs / 60_000)} 分钟内开了 ${opens} 条线，疑似失控`,
                        evidence: { count: opens, action: root && alertOnly.has(root.kind) ? 'alert' : 'pause' },
                    })
                }
            }
            return hits
        },

        /** Scheduled runs that did not start in params.noStartMs, or ran past their max minutes. */
        run_watchdog(ctx) {
            const noStartMs = num(ctx.params.noStartMs, 5 * 60_000)
            const defMax = num(ctx.params.defaultMaxMinutes, 120)
            const rows = db
                .query(
                    `SELECT r.id, r.status, r.line_id, r.created_at, r.updated_at, s.name, s.max_minutes
                     FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
                     WHERE r.status IN ('claimed','prepared','started')`,
                )
                .all() as { id: string; status: string; line_id: string | null; created_at: number; updated_at: number; name: string; max_minutes: number | null }[]
            const hits: RuleHit[] = []
            for (const r of rows) {
                if (r.status !== 'started' && ctx.now - r.created_at >= noStartMs) {
                    hits.push({ target: `run:${r.id}`, lineId: lid(r.line_id), summary: `定时「${r.name}」${Math.round((ctx.now - r.created_at) / 60_000)} 分钟没起来`, evidence: { runId: r.id } })
                } else if (r.status === 'started' && ctx.now - r.updated_at >= (r.max_minutes ?? defMax) * 60_000) {
                    hits.push({ target: `run:${r.id}`, lineId: lid(r.line_id), summary: `定时「${r.name}」超过 ${r.max_minutes ?? defMax} 分钟还没结束`, evidence: { runId: r.id } })
                }
            }
            return hits
        },
        /** Accounts whose newest account_state is params.state (the 5-minute sweep next to the event guard). */
        account_latest_state(ctx) {
            const want = String(ctx.params.state ?? 'auth_failed')
            // A newest state older than this is not a live problem: the account is no longer used anywhere. The
            // monitor cannot see the runners' account pools, so "not used for staleMs" stands for "out of every pool".
            const staleMs = num(ctx.params.staleMs, 24 * 3_600_000)
            const rows = db
                .query(
                    `SELECT json_extract(data, '$.accountId') AS account_id, json_extract(data, '$.state') AS state, MAX(id) AS last, at
                     FROM line_events WHERE type = 'account_state' GROUP BY account_id`,
                )
                .all() as { account_id: string | null; state: string; at: number }[]
            return rows
                // No account id: the session picked no account (fixed in the pool), not a login to fix.
                .filter((r) => !isUnknownAccount(r.account_id))
                .filter((r) => r.state === want && ctx.now - r.at < staleMs)
                .map((r) => ({ target: `account:${r.account_id}`, lineId: null, summary: accountSummary(String(r.account_id), 'auth_failed'), evidence: { accountId: r.account_id } }))
        },

        /** Started scheduled runs whose line has made no progress for params.idleMs. */
        run_idle(ctx) {
            const idleMs = num(ctx.params.idleMs, 20 * 60_000)
            const rows = db
                .query(
                    `SELECT r.id, r.line_id, r.updated_at, s.name,
                            (SELECT MAX(at) FROM line_events e WHERE e.line_id = r.line_id AND e.type NOT IN ('rule_hit','heal','inbox_item','job_run')) AS last_at
                     FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
                     WHERE r.status = 'started' AND r.line_id IS NOT NULL`,
                )
                .all() as { id: string; line_id: string; updated_at: number; name: string; last_at: number | null }[]
            return rows
                .filter((r) => ctx.now - Math.max(r.updated_at, r.last_at ?? 0) >= idleMs)
                .map((r) => ({ target: `run:${r.id}`, lineId: r.line_id as LineId, summary: `定时「${r.name}」已 ${Math.round((ctx.now - Math.max(r.updated_at, r.last_at ?? 0)) / 60_000)} 分钟没有进展`, evidence: { runId: r.id } }))
        },

        /** Runs marked done whose line delivered nothing within params.graceMs. */
        run_no_result(ctx) {
            const graceMs = num(ctx.params.graceMs, 5 * 60_000)
            const rows = db
                .query(
                    `SELECT r.id, r.line_id, s.name FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id
                     WHERE r.status = 'done' AND r.line_id IS NOT NULL AND r.updated_at <= ? AND r.updated_at >= ?
                       AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.line_id = r.line_id)`,
                )
                .all(ctx.now - graceMs, ctx.now - num(ctx.params.lookbackMs, 86_400_000)) as { id: string; line_id: string; name: string }[]
            return rows.map((r) => ({ target: `run:${r.id}`, lineId: r.line_id as LineId, summary: `定时「${r.name}」跑完了但没有交付结果`, evidence: { runId: r.id } }))
        },

        /** Active lines past line_specs.deadline_at that were not notified yet. */
        deadline_passed(ctx) {
            const graceMs = num(ctx.params.graceMs, 0)
            const rows = db
                .query(
                    `SELECT w.id, s.title, s.deadline_at FROM work_lines w JOIN line_specs s ON s.line_id = w.id
                     WHERE w.status IN ('opening','running','blocked') AND s.deadline_at IS NOT NULL AND s.timeout_notified_at IS NULL
                       AND s.deadline_at + ? <= ?`,
                )
                .all(graceMs, ctx.now) as { id: string; title: string | null; deadline_at: number }[]
            return rows.map((r) => ({
                target: `line:${r.id}`,
                lineId: r.id as LineId,
                summary: `「${r.title ?? r.id}」超过截止时间 ${Math.round((ctx.now - r.deadline_at) / 60_000)} 分钟还没交付`,
                evidence: { deadlineAt: r.deadline_at },
            }))
        },

        /** Lines of params.kinds that delivered and stayed idle for params.idleMs. */
        idle_delivered(ctx) {
            const idleMs = num(ctx.params.idleMs, 24 * 3_600_000)
            const kinds = strs(ctx.params.kinds, ['clone'])
            const rows = db
                .query(
                    `SELECT w.id, w.kind,
                            (SELECT MAX(at) FROM line_events e WHERE e.line_id = w.id AND e.type NOT IN ('rule_hit','heal','inbox_item','job_run')) AS last_at, w.updated_at
                     FROM work_lines w WHERE w.status = 'delivered' AND w.kind IN (SELECT value FROM json_each(?))`,
                )
                .all(JSON.stringify(kinds)) as { id: string; kind: string; last_at: number | null; updated_at: number }[]
            return rows
                .filter((r) => ctx.now - Math.max(r.updated_at, r.last_at ?? 0) >= idleMs)
                .map((r) => ({ target: `line:${r.id}`, lineId: r.id as LineId, summary: `${r.kind} ${r.id} 交付后闲置超过 ${Math.round(idleMs / 3_600_000)} 小时，归档`, evidence: {} }))
        },

        /** Scheduled runs finished long ago whose line is still open: done after params.doneMs, failed after params.failedMs. */
        stale_run_line(ctx) {
            const doneMs = num(ctx.params.doneMs, 30 * 60_000)
            const failedMs = num(ctx.params.failedMs, 6 * 3_600_000)
            const rows = db
                .query(
                    `SELECT r.id, r.status, r.line_id, r.updated_at FROM schedule_runs r JOIN work_lines w ON w.id = r.line_id
                     WHERE r.status IN ('done','failed','skipped') AND w.status IN ('opening','running','blocked','delivered')`,
                )
                .all() as { id: string; status: string; line_id: string; updated_at: number }[]
            return rows
                .filter((r) => ctx.now - r.updated_at >= (r.status === 'failed' ? failedMs : doneMs))
                .map((r) => ({ target: `line:${r.line_id}`, lineId: r.line_id as LineId, summary: `定时运行 ${r.id}（${r.status}）结束后线还开着，归档`, evidence: { runId: r.id } }))
        },

        /** Open issues not raised again for params.ageMs (by updated_at). */
        issue_age(ctx) {
            const ageMs = num(ctx.params.ageMs, 7 * 86_400_000)
            const rows = db
                .query(`SELECT id, text, employee_id, source FROM issues WHERE status = 'open' AND updated_at <= ? LIMIT 200`)
                .all(ctx.now - ageMs) as { id: string; text: string; employee_id: string | null; source: string | null }[]
            const lineExists = db.query('SELECT 1 FROM work_lines WHERE id = ?')
            return rows.map((r) => {
                // The line the issue came from, when its source names one: "line:<id>" (log tool) or "rule:<key>:line:<id>".
                const named = /(?:^|:)line:([^:]+)$/.exec(r.source ?? '')?.[1] ?? null
                const lineId = named && lineExists.get(named) ? (named as LineId) : null
                return {
                    target: `issue:${r.id}`,
                    lineId,
                    summary: `遗留问题 ${Math.round(ageMs / 86_400_000)} 天没人再提：${r.text}`,
                    evidence: { issueId: r.id, employeeId: r.employee_id },
                }
            })
        },
    }
}
