/**
 * Open ```decide questions of reports that v2 lines delivered.
 *
 * Which reports count (checked on the real instance, 2026-12-22): a report is new when
 *   a) a delivery written by the v2 scheduler carries it: deliveries.command_id is set, or
 *   b) its session is bound to a line (report_create in a v2 session writes no delivery row).
 * Migrated reports pass neither: their 598 delivery rows have command_id NULL and source_ref 'v1:reports:…'
 * (539 of them on main lines), and reports.session_id is NULL for all 4,506. This does not depend on a
 * date, so a second migration before the cutover changes nothing.
 */
import { changesOf } from '../kernel/changes'
import type { V2Kernel } from '../kernel/ports'
import { parseDecisions, type DecideQuestion } from './decide'
import { tableExists } from './util'

export type AskedReport = { id: string; title: string; createdAt: number; updatedAt: number; lineId: string | null; employeeId: string | null; questions: DecideQuestion[] }

type Cached = { updatedAt: number; id: string; title: string; createdAt: number; questions: DecideQuestion[] }

const NATIVE = `
    SELECT r.rowid AS rid, d.line_id AS line_id, 0 AS rank, d.created_at AS at
      FROM deliveries d JOIN reports r ON r.id = d.report_id
     WHERE d.report_id IS NOT NULL AND d.command_id IS NOT NULL AND (d.source_ref IS NULL OR d.source_ref NOT LIKE 'v1:%')
    UNION ALL
    SELECT r.rowid, b.line_id, 1, b.bound_at
      FROM line_bindings b JOIN reports r ON r.session_id = b.session_id`

/** Any report a line handed over, also one that came from the old system. Only for a report the user has open. */
const ANY = `
    SELECT r.rowid AS rid, d.line_id AS line_id, 0 AS rank, d.created_at AS at
      FROM deliveries d JOIN reports r ON r.id = d.report_id
    UNION ALL
    SELECT r.rowid, b.line_id, 1, b.bound_at
      FROM line_bindings b JOIN reports r ON r.session_id = b.session_id`

export class ReportAsks {
    /** Parsed questions by report rowid; a changed updated_at drops the entry. */
    private readonly cache = new Map<number, Cached>()
    private ready = false

    constructor(private readonly kernel: V2Kernel) {}

    private hasReports(): boolean {
        return (this.ready ||= tableExists(this.kernel, 'reports'))
    }

    /** Reports with at least one question. `only` = one report id: found also when it came from the old system. */
    list(only?: string): AskedReport[] {
        if (!this.hasReports()) return []
        // All of them are asked for several times in one request, and by the ticker.
        return only ? this.read(only) : changesOf(this.kernel.db).cached('reportAsks', this.kernel.clock.now(), () => this.read())
    }

    private read(only?: string): AskedReport[] {
        const { db, namespace } = this.kernel
        const rows = db.query(`${only ? `SELECT * FROM (${ANY}) WHERE rid = (SELECT rowid FROM reports WHERE id = ?)` : NATIVE}`).all(...(only ? [only] : [])) as { rid: number; line_id: string; rank: number; at: number }[]
        if (rows.length === 0) return []
        // The line of a report: the first delivery that carries it, else the newest line of its session.
        const lineOf = new Map<number, (typeof rows)[number]>()
        for (const row of rows) {
            const had = lineOf.get(row.rid)
            if (!had || row.rank < had.rank || (row.rank === had.rank && (row.rank === 0 ? row.at < had.at : row.at > had.at))) lineOf.set(row.rid, row)
        }
        // updated_at sits behind the markdown in the row; the index answers it without reading the text.
        const stamps = only
            ? (db.query('SELECT rowid AS rid, updated_at FROM reports WHERE namespace = ? AND id = ?').all(namespace, only) as { rid: number; updated_at: number }[])
            : (db.query('SELECT rowid AS rid, updated_at FROM reports WHERE namespace = ?').all(namespace) as { rid: number; updated_at: number }[])
        const employee = db.query('SELECT employee_id FROM line_specs WHERE line_id = ?')
        const out: AskedReport[] = []
        for (const { rid, updated_at } of stamps) {
            const line = lineOf.get(rid)
            if (!line) continue
            const head = this.head(rid, updated_at)
            if (head.questions.length === 0) continue
            const spec = employee.get(line.line_id) as { employee_id: string | null } | null
            out.push({ id: head.id, title: head.title, createdAt: line.rank === 0 ? Math.max(line.at, head.createdAt) : head.createdAt, updatedAt: updated_at, lineId: line.line_id, employeeId: spec?.employee_id ?? null, questions: head.questions })
        }
        return out
    }

    /** What is on record about a report, also when it asks nothing any more. Null = the report itself is gone. updatedAt null = never changed. */
    about(reportId: string): { title: string; employeeId: string | null; updatedAt: number | null } | null {
        if (!this.hasReports()) return null
        const { db, namespace } = this.kernel
        const row = db.query('SELECT rowid AS rid, title, created_at, updated_at FROM reports WHERE namespace = ? AND id = ?').get(namespace, reportId) as { rid: number; title: string; created_at: number; updated_at: number } | null
        if (!row) return null
        // The same line as in list().
        const by = db.query(`SELECT s.employee_id FROM (${ANY}) x JOIN line_specs s ON s.line_id = x.line_id WHERE x.rid = ? ORDER BY x.rank, CASE x.rank WHEN 0 THEN x.at ELSE -x.at END LIMIT 1`).get(row.rid) as { employee_id: string | null } | null
        return { title: row.title, employeeId: by?.employee_id ?? null, updatedAt: row.updated_at > row.created_at ? row.updated_at : null }
    }

    /** The report came from the old system, so its questions are not in the list of open ones. */
    isOld(reportId: string): boolean {
        return this.kernel.db.query(`SELECT 1 FROM (${NATIVE}) WHERE rid = (SELECT rowid FROM reports WHERE id = ?) LIMIT 1`).get(reportId) === null
    }

    private head(rid: number, updatedAt: number): Cached {
        const hit = this.cache.get(rid)
        if (hit?.updatedAt === updatedAt) return hit
        const row = this.kernel.db.query('SELECT id, title, markdown, created_at FROM reports WHERE rowid = ?').get(rid) as { id: string; title: string; markdown: string; created_at: number }
        const fresh = { updatedAt, id: row.id, title: row.title, createdAt: row.created_at, questions: parseDecisions(row.markdown) }
        this.cache.set(rid, fresh)
        return fresh
    }
}
