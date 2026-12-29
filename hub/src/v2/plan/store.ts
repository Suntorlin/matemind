/**
 * What the plan context remembers: every plan (sentences, suggested employee) and what the user made of it.
 * Its own tables: compose_plans, plan_parts, compose_runs. It reads line_specs.employee_id (never writes it):
 * the owner of the opened item now is the answer, so a later 换人 on the item page counts without a hook.
 */
import type { Database } from 'bun:sqlite'
import { ownWords } from '../kernel/ownWords'
import type { Given } from './history'
import type { PlannedPart, PlanSample } from './route'

const DAY = 24 * 3600_000
/** Plans the user never ran are kept this long. */
export const DRAFT_DAYS = 7
/** How many choices of the user go to the judge as earlier requests. */
const GIVEN_LIMIT = 1000
/** How many finished hand-overs count as samples. */
const SAMPLE_LIMIT = 300

export interface StoredPart { id: string; planId: string; words: string; suggestedEmployeeId: string | null }

/** Who has it by the word of the user. When the last move was an employee's own idea, it is who the user started it with: a guess of theirs is no lesson. */
const CHOSEN = `CASE WHEN (SELECT substr(q.text, 1, 160) FROM line_queue q WHERE q.destination_line_id = p.final_line_id AND q.kind = 'notice' AND q.text LIKE '[Matemind 换人]%' ORDER BY q.created_at DESC LIMIT 1) LIKE '%by=employee%'
    THEN p.final_employee_id ELSE coalesce(s.employee_id, p.final_employee_id) END`

/** The words an item began with: of its parts, else of its brief. */
export function wordsOfItem(db: Database, ns: string, lineId: string): string {
    const parts = db.query<{ words: string }, [string, string]>('SELECT words FROM plan_parts WHERE namespace = ? AND final_line_id = ? ORDER BY created_at').all(ns, lineId).map((p) => p.words).join('\n')
    return parts || ownWords(db.query<{ t: string | null }, [string, string]>('SELECT coalesce(brief, title) AS t FROM line_specs WHERE namespace = ? AND line_id = ?').get(ns, lineId)?.t ?? '')
}

export class PlanStore {
    constructor(private readonly db: Database, private readonly ns: string, private readonly now: () => number) {}

    savePlan(id: string, segments: string[], parts: PlannedPart[], judged: boolean): void {
        const at = this.now()
        this.db.transaction(() => {
            this.db.query(`DELETE FROM compose_plans WHERE namespace = ? AND created_at < ? AND NOT EXISTS (SELECT 1 FROM plan_parts p WHERE p.plan_id = compose_plans.id AND p.run_at IS NOT NULL)`).run(this.ns, at - DRAFT_DAYS * DAY)
            this.db.query('INSERT INTO compose_plans (id, namespace, segments, judged, created_at) VALUES (?, ?, ?, ?, ?)').run(id, this.ns, JSON.stringify(segments), judged ? 1 : 0, at)
            const put = this.db.query('INSERT INTO plan_parts (id, plan_id, namespace, kind, words, basis, suggested_employee_id, suggested_line_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            for (const p of parts) put.run(p.id, id, this.ns, p.kind, p.words, p.basis, p.employeeId, p.lineId, at)
        })()
    }

    part(id: string): StoredPart | null {
        return this.db.query<StoredPart, [string, string]>('SELECT id, plan_id AS planId, words, suggested_employee_id AS suggestedEmployeeId FROM plan_parts WHERE namespace = ? AND id = ?').get(this.ns, id) ?? null
    }

    segments(planId: string): string[] {
        const row = this.db.query<{ segments: string }, [string]>('SELECT segments FROM compose_plans WHERE id = ?').get(planId)
        return row ? (JSON.parse(row.segments) as string[]) : []
    }

    /** What became of the parts of a plan, for the ones that are not in this start. */
    parts(planId: string): { id: string; kind: string; words: string; employeeId: string | null; lineId: string | null; title: string | null; ran: boolean }[] {
        return (this.db.query(`SELECT p.id, p.kind, p.words, coalesce(s.employee_id, p.final_employee_id) AS employeeId, p.final_line_id AS lineId, s.title, p.run_at IS NOT NULL AS ran
            FROM plan_parts p LEFT JOIN line_specs s ON s.line_id = p.final_line_id WHERE p.namespace = ? AND p.plan_id = ? ORDER BY p.created_at, p.rowid`).all(this.ns, planId) as { id: string; kind: string; words: string; employeeId: string | null; lineId: string | null; title: string | null; ran: number }[]).map((p) => ({ ...p, ran: !!p.ran }))
    }

    recordRun(partId: string, employeeId: string | null, lineId: string | null, carry?: string[]): void {
        this.db.query('UPDATE plan_parts SET final_employee_id = ?, final_line_id = ?, carry = ?, run_at = ? WHERE namespace = ? AND id = ?').run(employeeId, lineId, carry?.length ? JSON.stringify(carry) : null, this.now(), this.ns, partId)
    }

    /** The item this part opened, when it did not go on with an older one. */
    opened(partId: string): string | null {
        return (this.db.query('SELECT p.final_line_id AS id FROM plan_parts p JOIN work_lines w ON w.id = p.final_line_id WHERE p.namespace = ? AND p.id = ? AND p.kind = \'do\' AND p.final_line_id IS NOT p.suggested_line_id').get(this.ns, partId) as { id: string } | null)?.id ?? null
    }

    samples(): PlanSample[] {
        return this.db.query<PlanSample, [string, number]>(`SELECT p.words, p.suggested_employee_id AS suggestedId, ${CHOSEN} AS employeeId
            FROM plan_parts p LEFT JOIN line_specs s ON s.line_id = p.final_line_id
            WHERE p.namespace = ? AND p.kind = 'do' AND p.run_at IS NOT NULL AND ${CHOSEN} IS NOT NULL
            ORDER BY p.run_at DESC LIMIT ?`).all(this.ns, SAMPLE_LIMIT)
    }

    /** Parts whose employee the user chose: picked, named, or changed. One left as suggested is no lesson, it may not have been looked at.
     *  A question goes to 小哈 and is kept with the supervisor, so with anybody else it was changed too. */
    given(): Given[] {
        return this.db.query<Given, [string, number]>(`SELECT p.words, ${CHOSEN} AS employeeId, p.run_at AS at
            FROM plan_parts p LEFT JOIN line_specs s ON s.line_id = p.final_line_id
            WHERE p.namespace = ? AND p.run_at IS NOT NULL AND ${CHOSEN} IS NOT NULL
              AND ((p.kind = 'do' AND (p.basis IN ('picked', 'named') OR p.suggested_employee_id IS NOT ${CHOSEN}))
                OR (p.kind = 'question' AND NOT EXISTS (SELECT 1 FROM employee_roles r WHERE r.employee_id = ${CHOSEN} AND r.position IN ('supervisor', 'overseer'))))
            ORDER BY p.run_at DESC LIMIT ?`).all(this.ns, GIVEN_LIMIT)
    }

    /** Who handed in the one report whose link stands in the words. Several of several people: nobody. */
    reportOwner(words: string): string | null {
        const who = new Set([...words.matchAll(/\/share\/r\/([A-Za-z0-9_-]{16,})/g)].map((m) => {
            try {
                return this.db.query<{ id: string | null }, [string, string]>(`SELECT s.employee_id AS id FROM report_shares sh JOIN reports r ON r.id = sh.report_id
                    LEFT JOIN deliveries d ON d.id = (SELECT d2.id FROM deliveries d2 WHERE d2.report_id = r.id ORDER BY d2.created_at LIMIT 1)
                    LEFT JOIN line_bindings b ON b.id = (SELECT b2.id FROM line_bindings b2 WHERE b2.session_id = r.session_id ORDER BY b2.bound_at DESC LIMIT 1)
                    LEFT JOIN line_specs s ON s.line_id = coalesce(d.line_id, b.line_id) WHERE sh.namespace = ? AND sh.token = ?`).get(this.ns, m[1]!)?.id ?? null
            } catch { return null } // an instance without reports
        }))
        return who.size === 1 ? [...who][0]! : null
    }

    /** How often the suggested employee is the one who has the item now. */
    accuracy(sinceMs = 0): { total: number; right: number; byBasis: { basis: string; total: number; right: number }[] } {
        const rows = this.db.query<{ basis: string; total: number; right: number }, [string, number]>(`SELECT coalesce(p.basis, 'none') AS basis, count(*) AS total,
                sum(p.suggested_employee_id IS coalesce(s.employee_id, p.final_employee_id)) AS right
            FROM plan_parts p LEFT JOIN line_specs s ON s.line_id = p.final_line_id
            WHERE p.namespace = ? AND p.kind = 'do' AND p.run_at >= ? GROUP BY 1 ORDER BY total DESC, basis`).all(this.ns, sinceMs)
        return { total: rows.reduce((n, r) => n + r.total, 0), right: rows.reduce((n, r) => n + r.right, 0), byBasis: rows }
    }

    run(requestId: string): { hash: string; result: string } | null {
        return this.db.query<{ hash: string; result: string }, [string, string]>('SELECT payload_hash AS hash, result FROM compose_runs WHERE namespace = ? AND request_id = ?').get(this.ns, requestId) ?? null
    }

    saveRun(requestId: string, hash: string, result: unknown): void {
        this.db.query('INSERT OR IGNORE INTO compose_runs (namespace, request_id, payload_hash, result, created_at) VALUES (?, ?, ?, ?, ?)').run(this.ns, requestId, hash, JSON.stringify(result), this.now())
    }
}
