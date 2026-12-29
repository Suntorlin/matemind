/**
 * The directory of items: what everybody works on, one line each. Nobody is told; who wants to know looks
 * here. It reads the lines context's tables and writes nothing, like the employee card (AD-25).
 */
import type { V2Kernel } from '../kernel/ports'
import { ownWords } from '../kernel/ownWords'
import { waitOf } from '../lines/waits'
import { conclusionOf, decisionsOf, safeLine } from '../lines/conclusion'
import { DECIDED_NOTE, decidedInItem } from '../lines/decided'

/** Things that are over stay in the list this long. */
const RECENT_MS = 3 * 86_400_000
const DELIVERY_MAX = 2000

type Row = { id: string; status: string; title: string | null; brief: string | null; employee_id: string | null; who: string | null; updated_at: number; closed_at: number | null; paused: number; busy: number }

const ROWS = `WITH RECURSIVE up(line, id, parent) AS (SELECT id, id, parent_id FROM work_lines UNION ALL SELECT up.line, w.id, w.parent_id FROM work_lines w JOIN up ON w.id = up.parent)
    SELECT w.id, w.status, s.title, s.brief, s.employee_id, e.name AS who, w.updated_at, w.closed_at,
        EXISTS (SELECT 1 FROM up JOIN line_pause_holds h ON h.line_id = up.id WHERE up.line = w.id AND h.released_at IS NULL) AS paused,
        (EXISTS (SELECT 1 FROM line_rounds r WHERE r.destination_line_id = w.id AND r.status IN ('claimed','sent','running'))
            OR EXISTS (SELECT 1 FROM line_queue q WHERE q.destination_line_id = w.id AND q.status IN ('pending','enqueued','running'))) AS busy
    FROM work_lines w JOIN line_specs s ON s.line_id = w.id LEFT JOIN work_lines p ON p.id = w.parent_id LEFT JOIN employees e ON e.id = s.employee_id
    WHERE w.namespace = ? AND ((w.parent_id IS NULL AND w.kind IN ('session','task','clone','run')) OR (p.kind = 'main' AND w.kind IN ('task','clone','run')))`

/** The state in words, for an agent to repeat to the user. */
export function stateWord(r: Pick<Row, 'status' | 'paused' | 'busy'>, waits?: { who: string; what: string } | null): string {
    if (r.status === 'closed') return '做完了'
    if (r.status === 'failed') return '没做成'
    if (r.paused) return '停着'
    if (r.status === 'opening') return '还没开工'
    if (r.busy) return '在做'
    if (waits) return `在等${waits.who}：${waits.what}`
    return r.status === 'blocked' ? '等用户定' : r.status === 'delivered' ? '交了，等用户看' : '答完了，等用户说'
}

export class ItemDirectory {
    constructor(private readonly kernel: V2Kernel) {}

    private get db() { return this.kernel.db }
    private state(r: Row): string { const now = this.kernel.clock.now(), w = waitOf(this.kernel, [r.id], now); return stateWord(r, w && w.until > now ? w : null) }

    /** owner null = everybody's. Open ones first, then those that are over since a few days, newest first. */
    list(owner: string | null, query: string | undefined, limit: number) {
        const words = (query ?? '').trim().toLowerCase(), since = this.kernel.clock.now() - RECENT_MS
        const rows = (this.db.query(`${ROWS} AND (? IS NULL OR s.employee_id = ?) AND (w.status NOT IN ('closed','failed') OR coalesce(w.closed_at, w.updated_at) >= ?) ORDER BY w.status IN ('closed','failed'), w.updated_at DESC`).all(this.kernel.namespace, owner, owner, since) as Row[])
            .filter((r) => !words || `${r.title ?? ''} ${ownWords(r.brief ?? '')}`.toLowerCase().includes(words))
        const items = rows.slice(0, limit).map((r) => {
            const c = conclusionOf(this.db, r.id)
            return { ref: `line/${r.id}`, title: safeLine((r.title ?? r.brief ?? '').replace(/^\s*【([^】]*)】?\s*/, '$1 '), 60), state: this.state(r), who: r.who ?? undefined, conclusion: c?.text ?? null, at: Math.max(c?.at ?? 0, r.updated_at) }
        })
        return { items, ...(rows.length > items.length ? { more: rows.length - items.length } : {}) }
    }

    /** An employee by id or by name; null = there is no such one. */
    employee(said: string): string | null {
        return (this.db.query(`SELECT id FROM employees WHERE namespace = ? AND (id = ? OR name = ?) ORDER BY id = ? DESC LIMIT 1`).get(this.kernel.namespace, said, said, said) as { id: string } | null)?.id ?? null
    }

    /**
     * What the user decided, as the reader may see it. Its own employee: all of the thing, from the item down to the helpers, with the
     * user's words, so it need not ask again. A colleague: as before, the last cards and questions of that line, no words.
     */
    decisions(lineId: string, own: boolean) {
        return own ? { decisionsNote: DECIDED_NOTE, decisions: decidedInItem(this.db, this.kernel.namespace, lineId) } : { decisions: decisionsOf(this.db, lineId) }
    }

    /** All about one item that a colleague needs, so nobody has to page through its reports. */
    card(lineId: string, own = false) {
        const r = this.db.query(`${ROWS} AND w.id = ?`).get(this.kernel.namespace, lineId) as Row | null
        if (!r) return null
        const c = conclusionOf(this.db, lineId)
        const last = this.db.query('SELECT text, report_id, created_at FROM deliveries WHERE line_id = ? ORDER BY created_at DESC LIMIT 1').get(lineId) as { text: string; report_id: string | null; created_at: number } | null
        const reports = this.db.query(`SELECT DISTINCT r.id, r.title, r.updated_at FROM reports r WHERE r.namespace = ? AND (r.id IN (SELECT report_id FROM deliveries WHERE line_id = ?) OR r.session_id IN (SELECT session_id FROM line_bindings WHERE line_id = ?)) ORDER BY r.updated_at DESC LIMIT 10`).all(this.kernel.namespace, lineId, lineId) as { id: string; title: string; updated_at: number }[]
        const group = this.db.query('SELECT g.id, g.title FROM item_groups g JOIN item_group_members m ON m.group_id = g.id WHERE m.line_id = ?').get(lineId) as { id: string; title: string } | null
        const others = group ? (this.db.query('SELECT m.line_id AS id FROM item_group_members m WHERE m.group_id = ? AND m.line_id <> ? ORDER BY m.position').all(group.id, lineId) as { id: string }[]) : []
        const half = (id: string) => { const o = this.db.query(`${ROWS} AND w.id = ?`).get(this.kernel.namespace, id) as Row | null; return o ? { ref: `line/${id}`, title: safeLine(o.title ?? '', 60), who: o.who, employee: o.employee_id ? `employee/${o.employee_id}` : null, state: this.state(o), conclusion: conclusionOf(this.db, id)?.text ?? null } : null }
        return {
            ...(group ? { partOf: { title: group.title, others: others.flatMap((o) => half(o.id) ?? []) } } : {}),
            card: { state: this.state(r), who: r.who, conclusion: c?.text ?? null, at: Math.max(c?.at ?? 0, r.updated_at) },
            lastDelivery: last ? { text: last.text.length > DELIVERY_MAX ? `${last.text.slice(0, DELIVERY_MAX)}…` : last.text, report: last.report_id ? `report/${last.report_id}` : null, at: last.created_at } : null,
            reports: reports.map((x) => ({ ref: `report/${x.id}`, title: x.title, at: x.updated_at })),
            ...this.decisions(lineId, own),
        }
    }
}
