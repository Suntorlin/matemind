/**
 * MCP tool `log`: one run-log line, or open / close an issue.
 * - goal, done, decision, todo, note: appended to the run log file of the day,
 *   <db dir>/run-logs/<YYYY-MM-DD>/<employee or line>.md, one markdown bullet per line.
 *   done with ref 「依据：…」 is a 操作记录 as well (written.ts).
 * - issue_open: one open issue per (employee, text); a repeat raises its count. At most 120 characters.
 * - issue_close: text = the first 8+ characters of the issue id; closes it.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Actor, Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { putRecord, writtenOf } from './written'
import { dayOf, EVENT_DAY_TZ } from '../events/day'

export const ISSUE_MAX_CHARS = 120

export type LogIn = { kind: 'goal' | 'done' | 'decision' | 'todo' | 'note' | 'issue_open' | 'issue_close'; text: string; ref?: string; request_id: string }

const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: EVENT_DAY_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function runLogDir(kernel: V2Kernel): string | null {
    const path = kernel.db.filename
    if (!path || path === ':memory:' || path.startsWith('file::memory:')) return null
    return join(dirname(path), 'run-logs')
}

export function writeLog(kernel: V2Kernel, caller: Actor, input: LogIn, baseDir = runLogDir(kernel)): { ok: true; issue_id?: string } | Refusal {
    const lineId = caller.kind === 'line' ? caller.lineId : null
    const employeeId = lineId
        ? ((kernel.db.query('SELECT employee_id FROM line_specs WHERE line_id = ?').get(lineId) as { employee_id: string | null } | null)?.employee_id ?? null)
        : null
    const now = kernel.clock.now()
    const flat = input.text.replace(/\s+/g, ' ').trim()

    const record = writtenOf(input)
    if (record && 'ok' in record) return record
    if (record) putRecord(kernel, record, { lineId, employeeId, requestId: input.request_id })

    if (input.kind === 'issue_open') {
        if (flat.length > ISSUE_MAX_CHARS) {
            return { ok: false, code: 'invalid_input', message: `an issue is at most ${ISSUE_MAX_CHARS} characters (got ${flat.length})`, next: 'write one problem in one short line' }
        }
        const open = kernel.db
            .query("SELECT id FROM issues WHERE namespace = ? AND employee_id IS ? AND text = ? AND status = 'open'")
            .get(kernel.namespace, employeeId, flat) as { id: string } | null
        if (open) {
            kernel.db.query('UPDATE issues SET count = count + 1, updated_at = ? WHERE id = ?').run(now, open.id)
            return { ok: true, issue_id: open.id }
        }
        const id = newId('is', now)
        kernel.db
            .query("INSERT INTO issues (id, namespace, employee_id, text, count, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'open', ?, ?, ?)")
            .run(id, kernel.namespace, employeeId, flat, lineId ? `line:${lineId}` : 'log', now, now)
        return { ok: true, issue_id: id }
    }

    if (input.kind === 'issue_close') {
        const prefix = flat.split(/\s+/)[0] ?? ''
        if (prefix.length < 8) return { ok: false, code: 'invalid_input', message: 'give at least the first 8 characters of the issue id' }
        const rows = kernel.db
            .query("SELECT id FROM issues WHERE namespace = ? AND status = 'open' AND id LIKE ? || '%' AND (? IS NULL OR employee_id IS ?)")
            .all(kernel.namespace, prefix, employeeId, employeeId) as { id: string }[]
        if (rows.length === 0) return { ok: false, code: 'not_found', message: `no open issue starts with ${prefix}` }
        if (rows.length > 1) return { ok: false, code: 'conflict', message: `${rows.length} open issues start with ${prefix}`, next: 'give more characters of the id' }
        kernel.db.query("UPDATE issues SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(now, now, rows[0]!.id)
        return { ok: true, issue_id: rows[0]!.id }
    }

    if (baseDir) {
        const dir = join(baseDir, dayOf(now))
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        const who = (employeeId ?? lineId ?? 'system').replace(/[^A-Za-z0-9_-]/g, '_')
        const ref = input.ref ? ` （${input.ref.replace(/\s+/g, ' ')}）` : ''
        appendFileSync(join(dir, `${who}.md`), `- ${timeFormat.format(new Date(now))} ${input.kind}: ${flat}${ref}${lineId ? ` <!-- line:${lineId} -->` : ''}\n`, { mode: 0o600 })
    }
    return { ok: true }
}
