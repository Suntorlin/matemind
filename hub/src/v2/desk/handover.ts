/**
 * The morning handover: what happened from 20:00 yesterday until now, at most until 10:00 today, so the
 * page does not change under the user for the rest of the day. Every number and title comes from a table;
 * the lead is put together by rules, no model writes it. Times are the server's local time, like the
 * nightly memory pass.
 */
import { LINE_KIND_REGISTRY, type Handover, type LineKind } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import type { Asks } from './asks'
import { listHeld } from './gate'
import type { DeskPorts } from './ports'
import { needsUser, runOf } from '../lines/runReports'

export const HANDOVER = { fromHour: 20, untilHour: 10, maxItems: 50 } as const

type Item = Handover['items'][number]
type Line = { id: string; kind: LineKind; status: string; parent_id: string | null; title: string | null; employee_id: string | null; created_at: number; updated_at: number; closed_at: number | null }
type Delivered = { line_id: string; status: string; text: string; report_id: string | null; created_at: number }

export function handoverWindow(now: number): { day: string; since: number; until: number } {
    const d = new Date(now)
    const at = (dayOffset: number, hour: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, hour).getTime()
    const pad = (n: number) => String(n).padStart(2, '0')
    return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, since: at(-1, HANDOVER.fromHour), until: Math.min(now, at(0, HANDOVER.untilHour)) }
}

export function buildHandover(kernel: V2Kernel, ports: DeskPorts, asks: Asks): Handover | null {
    const { db, namespace } = kernel
    const { day, since, until } = handoverWindow(kernel.clock.now())
    const lineQuery = db.query('SELECT l.id, l.kind, l.status, l.parent_id, l.created_at, l.updated_at, l.closed_at, s.title, s.employee_id FROM work_lines l LEFT JOIN line_specs s ON s.line_id = l.id WHERE l.id = ?')
    const lineOf = (id: string) => lineQuery.get(id) as Line | null
    const resident = (line: Line) => LINE_KIND_REGISTRY[line.kind].resident

    /** The item a line belongs to: itself, or the highest line above it that is not resident. */
    const itemOf = (id: string): Line | null => {
        let line = lineOf(id)
        for (let depth = 0; line?.parent_id && depth < 8; depth++) {
            const parent = lineOf(line.parent_id)
            if (!parent || resident(parent)) break
            line = parent
        }
        return line
    }
    const reportTitle = (id: string) => (db.query('SELECT title FROM reports WHERE id = ?').get(id) as { title: string } | null)?.title ?? null

    const items = new Map<string, Item>()
    const running = new Set<string>()

    // 1. What was handed over. Migrated rows (command_id NULL) happened on the old system.
    const deliveries = db
        .query(`SELECT d.line_id, d.status, d.text, d.report_id, d.created_at FROM deliveries d JOIN work_lines l ON l.id = d.line_id
            WHERE d.namespace = ? AND d.command_id IS NOT NULL AND d.created_at >= ? AND d.created_at <= ? AND l.kind NOT IN ('ask','tell') ORDER BY d.created_at`)
        .all(namespace, since, until) as Delivered[]
    for (const d of deliveries) {
        const line = itemOf(d.line_id)
        if (!line) continue
        if (resident(line)) {
            // A main line has no end; only a report it handed over is a finished thing.
            const title = d.report_id && reportTitle(d.report_id)
            if (title) items.set(`report:${d.report_id}`, { lineId: line.id, reportId: d.report_id, title, note: firstSentence(d.text), employeeId: line.employee_id, state: d.status === 'ok' ? 'done' : 'stuck' })
            continue
        }
        const before = items.get(line.id)
        const own = d.line_id === line.id
        // A part of the item came in, or the item is at work again: not done yet.
        const done = own && d.status === 'ok' && (line.status === 'delivered' || line.status === 'closed')
        if (!own && before) continue
        items.set(line.id, {
            lineId: line.id, reportId: d.report_id ?? before?.reportId ?? null, title: titleOf(line, d.text), employeeId: line.employee_id,
            note: own ? firstSentence(d.text) : '还在做。', state: done ? 'done' : own && d.status !== 'ok' ? 'stuck' : 'wait',
        })
        if (!done && !(own && d.status !== 'ok')) running.add(line.id)
        else running.delete(line.id)
    }

    // 2. Reports written with report_create, which leaves no delivery row.
    for (const r of reportsWritten(kernel, since, until)) {
        const line = itemOf(r.line_id)
        if (!line || [...items.values()].some((i) => i.reportId === r.id)) continue
        const item = items.get(line.id)
        if (item) item.reportId ??= r.id
        else if (resident(line) || line.status === 'closed') items.set(`report:${r.id}`, { lineId: line.id, reportId: r.id, title: r.title, note: '写了报告。', employeeId: line.employee_id, state: 'done' })
    }

    // 3. Items that moved in the window and are not done. A held item was put down on purpose, unless its start failed.
    const open = db
        .query(`SELECT l.id FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id
            WHERE l.namespace = ? AND l.kind IN ('session','clone','task','run') AND (p.id IS NULL OR p.kind IN ('main','key')) AND l.created_at <= ?
              AND ((l.status IN ('opening','running','blocked') AND (l.updated_at >= ? OR EXISTS (SELECT 1 FROM line_queue q WHERE q.work_line_id = l.id AND q.updated_at >= ?)))
                OR (l.status = 'failed' AND l.closed_at >= ? AND l.closed_at <= ?))`)
        .all(namespace, until, since, since, since, until) as { id: string }[]
    const waiting = new Map<string, string>()
    for (const ask of asks.list()) {
        const line = ask.lineId ? itemOf(ask.lineId) : null
        if (line && !waiting.has(line.id)) waiting.set(line.id, ask.question)
    }
    for (const { id } of open) {
        if (items.get(id)?.state === 'done' || items.get(id)?.state === 'stuck') continue
        const line = lineOf(id)!
        const pause = ports.lines.pauseReason(id)
        if (pause !== null && pause !== 'spawn_failed') {
            items.delete(id)
            running.delete(id)
            continue
        }
        const question = waiting.get(id)
        const base = { lineId: id, reportId: items.get(id)?.reportId ?? null, title: titleOf(line, ''), employeeId: line.employee_id }
        running.delete(id)
        if (line.status === 'failed') items.set(id, { ...base, note: '没做成，已经停了。', state: 'stuck' })
        else if (pause === 'spawn_failed') items.set(id, { ...base, note: '几次都没能开工，先停下了。', state: 'stuck' })
        else if (question) items.set(id, { ...base, note: `等你定：${cut(question.split('\n')[0]!, 60)}`, state: 'wait' })
        else if (line.status === 'blocked') items.set(id, { ...base, note: '卡住了，在等别的事。', state: 'stuck' })
        else {
            items.set(id, { ...base, note: '还在做。', state: 'wait' })
            running.add(id)
        }
    }

    // 4. The runs of a schedule are one line, the newest, with how many. One that the user wants to hear nothing of is not here, unless the user has to do something or it failed.
    const bySchedule = new Map<string, string>()
    for (const [key, i] of [...items]) {
        const run = i.lineId ? runOf(db, i.lineId) : null
        if (!run) continue
        if (run.quiet && i.state !== 'stuck' && !waiting.has(i.lineId!) && !needsUser(i.note)) { items.delete(key); running.delete(i.lineId!); continue }
        const other = bySchedule.get(run.scheduleId), was = other ? items.get(other)! : null
        if (!was) { bySchedule.set(run.scheduleId, key); continue }
        // The one that needs the user stands for all of them, else the newest.
        const weight = (x: Item) => (x.state === 'stuck' || waiting.has(x.lineId!) || needsUser(x.note) ? 1 : 0), at = (x: Item) => lineOf(x.lineId!)?.created_at ?? 0
        const wins = weight(i) - weight(was) || at(i) - at(was)
        const [kept, gone] = wins > 0 ? [i, was] : [was, i]
        kept.runs = (was.runs ?? 1) + 1
        // In the place of the first of them: at the end the page may cut it off (HANDOVER.maxItems).
        items.set(other!, kept); items.delete(key); running.delete(gone.lineId!)
    }

    const held = listHeld(kernel, since, until)
    const redone = reworks(kernel, since, until).map((r) => {
        const line = itemOf(r.line_id)
        return { employeeId: line?.employee_id ?? null, text: `《${line ? titleOf(line, '') : ''}》退回重做：${firstSentence(r.text.replace(/^\[[^\]]*\]\s*/, ''))}` }
    })
    const all = [...items.values()]
    if (all.length === 0 && held.length === 0 && redone.length === 0) return null
    const order = { done: 0, stuck: 1, wait: 2 } as const
    all.sort((a, b) => order[a.state] - order[b.state])
    const done = all.filter((i) => i.state === 'done')
    return {
        id: day,
        at: until,
        lead: lead({ done: done.map((i) => i.title), stuck: all.filter((i) => i.state === 'stuck').length, asking: all.filter((i) => i.state === 'wait').length - running.size, running: running.size, held: held.length, redone: redone.length }),
        done: done.length,
        unfinished: all.length - done.length,
        costUsd: null, // no table records what the sessions cost; memory_spend is only the judge
        items: all.slice(0, HANDOVER.maxItems),
        held,
        redone,
    }
}

/** One to three sentences, the result first. The page writes the counts of done and not done in its title, so they are not here. */
export function lead(x: { done: string[]; stuck: number; asking: number; running: number; held: number; redone: number }): string {
    const out: string[] = []
    if (x.done.length > 0) out.push(`做完的有${x.done.slice(0, 2).map((t) => `《${cut(t, 24)}》`).join('、')}${x.done.length > 2 ? '等' : ''}。`)
    const left = [x.stuck && `${x.stuck} 件卡住`, x.asking && `${x.asking} 件等你定`, x.running && `${x.running} 件还在做`].filter(Boolean)
    if (left.length > 0) out.push(`没做完的，${left.join('，')}。`)
    const rest = [x.held && `${x.held} 个问题没来问你，员工自己处理了`, x.redone && `退回重做 ${x.redone} 次`].filter(Boolean)
    if (rest.length > 0) out.push(`${rest.join('，')}。`)
    return out.join('')
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)
const titleOf = (line: Line, text: string) => line.title?.trim() || firstSentence(text) || '没有标题的事'

/** The first sentence of a delivery, without markdown marks. */
export function firstSentence(text: string): string {
    const line = text.split('\n').map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*>]\s+|\d+[.)]\s+)/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim()).find((l) => l && !/^(```|---|\|)/.test(l)) ?? ''
    return cut(/^.*?[。！？!?](?=.|$)/.exec(line)?.[0] ?? line, 80)
}

function reportsWritten(kernel: V2Kernel, since: number, until: number): { id: string; title: string; line_id: string }[] {
    if (!kernel.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reports'").get()) return []
    return kernel.db
        .query(`SELECT r.id, r.title, b.line_id FROM line_bindings b JOIN reports r ON r.session_id = b.session_id
            WHERE r.namespace = ? AND r.created_at >= ? AND r.created_at <= ? GROUP BY r.id ORDER BY r.created_at`)
        .all(kernel.namespace, since, until) as { id: string; title: string; line_id: string }[]
}

/** Every 「退回重做」 of the window: the scheduler queues the note under a rework:… command. */
function reworks(kernel: V2Kernel, since: number, until: number): { line_id: string; text: string }[] {
    return kernel.db
        .query(`SELECT q.work_line_id AS line_id, q.text FROM line_queue q JOIN line_commands c ON c.id = q.command_id
            WHERE q.namespace = ? AND c.request_id LIKE 'rework:%' AND q.created_at >= ? AND q.created_at <= ? ORDER BY q.created_at`)
        .all(kernel.namespace, since, until) as { line_id: string; text: string }[]
}
