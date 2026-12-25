/**
 * History of migrated lines: v1 reports → deliveries, v1 conversation → a read-only history session.
 *
 *
 * Reports (one line per report, first match wins):
 *   1. an open employee item whose recorder event names the report (employee_item_events.report_id)
 *   2. an open task: reports.task_id, then the task's own sessions (lead, note, worker/reviewer, spawned task:<id>)
 *   3. the employee main line of the report's session employee (metadata.v1.employeeId)
 *   Others stay without a line; the verify lists them by reason.
 * Conversation: each item and task line gets one history session `v1-history-<line>` (active=0, no
 * agent session id, so nothing can resume it) with a binding at version 0 that is already unbound:
 * GET /lines/:id/messages shows it, the scheduler sees no live binding and starts nothing.
 * Items take only the turns the recorder filed under them (not the whole main session); tasks take
 * their own sessions. Employee main lines get reports only (their main sessions are too large).
 * Runs on a fresh target or alone (--only history) on a copy of a running instance's database.
 */
import type { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { stats, type MigrationStep } from '../context'
import { count, NS, parseJson, tableExists, upsert } from '../util'
import { toConversation } from '../../lines/routes'
import { mainLineId } from './employees'

export const HISTORY_SESSION_PREFIX = 'v1-history-'
const OPEN_TASK = "g.kind = 'task' AND g.status IN ('active','guiding') AND g.archived_at IS NULL"

export function historySessionId(lineId: string): string {
    return `${HISTORY_SESSION_PREFIX}${lineId}`
}

function hid(prefix: string, ...parts: string[]): string {
    return `${prefix}${createHash('sha1').update(parts.join('\u0000')).digest('hex').slice(0, 24)}`
}

type Line = { lineId: string; ref: string; parentId: string | null; title: string; employeeId: string | null; createdAt: number }
type Report = { id: string; title: string; createdAt: number; taskId: string | null; sid: string | null; emp: string | null }
export type ReportMatch = { reportId: string; lineId: string; how: 'item' | 'task' | 'task_session' | 'employee' }
export type HistoryPlan = {
    matches: ReportMatch[]
    unmatched: Record<string, number>
    /** line → v1 sessions (tasks) or (session, seq range) list (items) */
    convo: Map<string, { sid: string; from: number; to: number }[]>
    missingTurns: number
}

function migratedLines(dst: Database): Line[] {
    return (dst.query(`SELECT w.id AS lineId, s.legacy_ref AS ref, w.parent_id AS parentId, coalesce(s.title, w.kind) AS title, s.employee_id AS employeeId, w.created_at AS createdAt
        FROM work_lines w JOIN line_specs s ON s.line_id = w.id
        WHERE w.namespace = ? AND (s.legacy_ref LIKE 'v1:employee_items:%' OR s.legacy_ref LIKE 'v1:groups:%')`).all(NS) as Line[])
}

const itemId = (ref: string) => ref.slice('v1:employee_items:'.length)
const groupId = (ref: string) => ref.slice('v1:groups:'.length)

/** The plan is computed from the snapshot and the target only, so verify can recompute it. */
export function planHistory(src: Database, dst: Database): HistoryPlan {
    const lines = migratedLines(dst)
    const mains = new Set((dst.query("SELECT id FROM work_lines WHERE kind = 'main'").all() as { id: string }[]).map((r) => r.id))
    const mainSessions = new Set((src.query('SELECT main_session_id AS s FROM employees WHERE main_session_id IS NOT NULL').all() as { s: string }[]).map((r) => r.s))
    const reports = (dst.query(`SELECT id, title, created_at AS createdAt, task_id AS taskId,
            json_extract(CASE WHEN json_valid(metadata) THEN metadata END, '$.v1.sessionId') AS sid,
            json_extract(CASE WHEN json_valid(metadata) THEN metadata END, '$.v1.employeeId') AS emp
        FROM reports WHERE namespace = ?`).all(NS) as Report[])
    const reportIds = new Set(reports.map((r) => r.id))
    const picked = new Map<string, ReportMatch>()
    const pick = (reportId: string | null, lineId: string, how: ReportMatch['how']) => {
        if (reportId && reportIds.has(reportId) && !picked.has(reportId)) picked.set(reportId, { reportId, lineId, how })
    }
    const has = (t: string) => tableExists(src, t)

    // 1. items
    const items = lines.filter((l) => l.ref.startsWith('v1:employee_items:'))
    const convo = new Map<string, { sid: string; from: number; to: number }[]>()
    let missingTurns = 0
    if (has('employee_item_events')) {
        const ev = src.query('SELECT session_id, turn_index, report_id FROM employee_item_events WHERE item_id = ? ORDER BY at, turn_index')
        const turn = has('conversation_turns') ? src.query('SELECT user_seq, agent_start_seq, agent_end_seq FROM conversation_turns WHERE session_id = ? AND turn_index = ?') : null
        for (const l of items) {
            const ranges: { sid: string; from: number; to: number }[] = []
            const seen = new Set<string>()
            for (const e of ev.all(itemId(l.ref)) as { session_id: string; turn_index: number; report_id: string | null }[]) {
                pick(e.report_id, l.lineId, 'item')
                const k = `${e.session_id}:${e.turn_index}`
                if (seen.has(k)) continue
                seen.add(k)
                const t = turn?.get(e.session_id, e.turn_index) as { user_seq: number | null; agent_start_seq: number | null; agent_end_seq: number | null } | null
                const from = t ? (t.user_seq ?? t.agent_start_seq) : null
                const to = t ? (t.agent_end_seq ?? t.agent_start_seq ?? t.user_seq) : null
                if (from === null || to === null) { missingTurns++; continue }
                ranges.push({ sid: e.session_id, from, to })
            }
            convo.set(l.lineId, ranges)
        }
    }

    // 2. tasks
    const tasks = lines.filter((l) => l.ref.startsWith('v1:groups:'))
    for (const l of tasks) for (const r of reports) if (r.taskId === groupId(l.ref)) pick(r.id, l.lineId, 'task')
    for (const l of tasks) {
        const g = groupId(l.ref)
        const sids = new Set<string>()
        const add = (rows: { s: string | null }[]) => { for (const r of rows) if (r.s && !mainSessions.has(r.s)) sids.add(r.s) }
        add(src.query(`SELECT g.lead_session_id AS s FROM groups g WHERE g.id = ? AND ${OPEN_TASK} UNION SELECT g.note_session_id FROM groups g WHERE g.id = ? AND ${OPEN_TASK}`).all(g, g) as { s: string | null }[])
        if (has('group_members')) add(src.query("SELECT session_id AS s FROM group_members WHERE group_id = ? AND role <> 'member'").all(g) as { s: string | null }[])
        add(src.query('SELECT session_id AS s FROM employee_sessions WHERE spawned_by = ?').all(`task:${g}`) as { s: string | null }[])
        for (const r of reports) if (r.sid && sids.has(r.sid)) pick(r.id, l.lineId, 'task_session')
        convo.set(l.lineId, [...sids].sort().map((sid) => ({ sid, from: Number.MIN_SAFE_INTEGER, to: Number.MAX_SAFE_INTEGER })))
    }

    // 3. employee main lines
    for (const r of reports) if (r.emp && mains.has(mainLineId(r.emp))) pick(r.id, mainLineId(r.emp), 'employee')

    // Reasons for the rest.
    const openTaskIds = new Set(tasks.map((l) => groupId(l.ref)))
    const doneItemReports = has('employee_item_events')
        ? new Set((src.query("SELECT e.report_id AS r FROM employee_item_events e JOIN employee_items i ON i.id = e.item_id WHERE i.status <> 'open' AND e.report_id IS NOT NULL").all() as { r: string }[]).map((x) => x.r))
        : new Set<string>()
    const sessionIds = new Set((src.query('SELECT id FROM sessions').all() as { id: string }[]).map((r) => r.id))
    const unmatched: Record<string, number> = {}
    for (const r of reports) {
        if (picked.has(r.id)) continue
        const why = !r.sid && !r.taskId ? '没有会话也没有任务（v1 直接生成的报告）'
            : r.taskId && !openTaskIds.has(r.taskId) ? '所属任务已结束或归档，没迁'
            : doneItemReports.has(r.id) ? '所属事项已完成，没迁'
            : r.emp ? '所属员工在 v2 没有主线'
            : r.sid && sessionIds.has(r.sid) ? '会话不属于任何员工或任务（普通会话、定时等）'
            : '会话在 v1 已删除，查不到归属'
        unmatched[why] = (unmatched[why] ?? 0) + 1
    }
    return { matches: [...picked.values()], unmatched, convo, missingTurns }
}

export const historyStep: MigrationStep = {
    name: 'history',
    label: '事项的报告和对话（只读历史）',
    run(src, dst) {
        const plan = planHistory(src, dst)
        const lines = new Map(migratedLines(dst).map((l) => [l.lineId, l]))
        const parentOf = (id: string) => (dst.query('SELECT parent_id FROM work_lines WHERE id = ?').get(id) as { parent_id: string | null } | null)?.parent_id ?? null
        const rep = dst.query('SELECT title, created_at, metadata FROM reports WHERE id = ?')
        for (const m of plan.matches) {
            const r = rep.get(m.reportId) as { title: string; created_at: number; metadata: string | null }
            upsert(dst, 'deliveries', {
                id: hid('dlv-v1-', m.reportId), namespace: NS, command_id: null, line_id: m.lineId, to_line_id: parentOf(m.lineId),
                kind: 'report', status: 'ok', verdict: null, text: r.title || '（无标题报告）', report_id: m.reportId, links: '[]', memories: '[]',
                from_session_id: parseJson<{ v1?: { sessionId?: string } }>(r.metadata, {}).v1?.sessionId ?? null, from_binding_version: null,
                source_ref: `v1:reports:${m.reportId}`, queue_id: null, late: 0, acceptance: 'n/a', created_at: r.created_at, decided_at: null,
            }, ['id'])
        }

        let sessions = 0, messages = 0
        if (tableExists(src, 'messages')) {
            const range = src.query('SELECT id, session_id, content, created_at, seq FROM messages WHERE session_id = ? AND seq BETWEEN ? AND ? ORDER BY seq')
            for (const [lineId, ranges] of plan.convo) {
                const l = lines.get(lineId)
                if (!l) continue
                const rows: { id: string; session_id: string; content: string; created_at: number }[] = []
                const seen = new Set<string>()
                for (const g of ranges) for (const m of range.all(g.sid, g.from, g.to) as typeof rows) {
                    if (seen.has(m.id)) continue
                    seen.add(m.id)
                    if (toConversation(lineId, m).text) rows.push(m)
                }
                if (rows.length === 0) continue
                rows.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))
                const sid = historySessionId(lineId)
                const first = rows[0]!.created_at, last = rows[rows.length - 1]!.created_at
                upsert(dst, 'sessions', {
                    id: sid, namespace: NS, machine_id: null, created_at: first, updated_at: last, active: 0, active_at: null, seq: rows.length,
                    metadata: JSON.stringify({
                        name: `旧对话：${l.title}`, lifecycleState: 'archived', archivedBy: 'migration', archiveReason: 'v1 history (read-only)',
                        v1History: { lineId, sources: [...new Set(ranges.map((g) => g.sid))] },
                    }),
                }, ['id'])
                sessions++
                rows.forEach((m, i) => {
                    upsert(dst, 'messages', { id: hid('v1h-', lineId, m.id), session_id: sid, content: m.content, created_at: m.created_at, seq: i + 1, local_id: null }, ['id'])
                })
                messages += rows.length
                upsert(dst, 'line_bindings', { id: `bind-${sid}`, line_id: lineId, session_id: sid, version: 0, reason: 'open', bound_at: first, unbound_at: last }, ['id'])
            }
        }
        const unmatched = Object.values(plan.unmatched).reduce((a, b) => a + b, 0)
        const by = (h: ReportMatch['how']) => plan.matches.filter((m) => m.how === h).length
        return stats(plan.matches.length + unmatched, plan.matches.length + messages, unmatched, [
            `报告挂到线 ${plan.matches.length} 份：事项 ${by('item')}、任务 ${by('task') + by('task_session')}、员工主线 ${by('employee')}；挂不上 ${unmatched} 份（原因见下）`,
            `历史会话 ${sessions} 个、消息 ${messages} 条（只留有文字的）；事项轮次在 v1 轮次表里查不到 ${plan.missingTurns} 轮`,
        ])
    },
    verify(src, dst) {
        const plan = planHistory(src, dst)
        const diffs: string[] = []
        const got = count(dst, "SELECT count(*) FROM deliveries WHERE source_ref LIKE 'v1:reports:%'")
        if (got !== plan.matches.length) diffs.push(`报告交付 ${plan.matches.length} → ${got}`)
        const wrong = plan.matches.filter((m) => (dst.query('SELECT line_id FROM deliveries WHERE source_ref = ?').get(`v1:reports:${m.reportId}`) as { line_id: string } | null)?.line_id !== m.lineId).length
        if (wrong) diffs.push(`${wrong} 份报告挂错了线`)
        const live = count(dst, `SELECT count(*) FROM line_bindings WHERE session_id LIKE '${HISTORY_SESSION_PREFIX}%' AND unbound_at IS NULL`)
        if (live) diffs.push(`${live} 个历史绑定没有解绑`)
        const active = count(dst, `SELECT count(*) FROM sessions WHERE id LIKE '${HISTORY_SESSION_PREFIX}%' AND active <> 0`)
        if (active) diffs.push(`${active} 个历史会话 active≠0`)
        const pending = count(dst, "SELECT count(*) FROM deliveries WHERE source_ref LIKE 'v1:reports:%' AND acceptance <> 'n/a'")
        if (pending) diffs.push(`${pending} 份报告交付待验收（应为 n/a）`)
        const noConvo = [...plan.convo.keys()].filter((id) => !count(dst, 'SELECT count(*) FROM line_bindings WHERE line_id = ? AND session_id = ?', id, historySessionId(id))).length
        return {
            ok: diffs.length === 0, diffs, samples: [],
            explained: [
                ...Object.entries(plan.unmatched).map(([why, n]) => `挂不上的报告 ${n} 份：${why}`),
                `没有旧对话的线 ${noConvo} 条（v1 里找不到对应消息）；事项轮次缺 ${plan.missingTurns} 轮（v1 轮次表里没有）`,
                '员工主线只挂报告，不挂对话（主会话太大，旧实例仍可只读查看）',
                '历史会话 active=0、没有 agent 会话 id，绑定 version=0 且已解绑：只供查看，调度器不会起会话',
            ],
        }
    },
}
