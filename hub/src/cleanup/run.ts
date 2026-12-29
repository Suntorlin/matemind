/**
 * The attachments of temporary reports go after some days. Temporary: not useful (store/reportUse.ts), and not changed for
 * that long. The text and the page of a report always stay.
 *
 *   list    which files would go. Nothing is moved.
 *   run     files that are due go aside for 7 days (trash.ts); after that they are deleted, with a row in report_asset_deletions.
 *
 * Both first bring back what is aside and no longer due: the report was starred, answered or changed, a link was opened again,
 * another report shows the file, the user set more days, or the report is older than the start of the cleanup.
 */
import type { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { writePrivate } from '../backup/config'
import { BackupError } from '../backup/errors'
import { usefulReports } from '../store/reportUse'
import { newId } from '../v2/kernel/ids'
import { CLEANUP_ACTOR, dropEmpty, listTrash, ownReportsDir, placeIn, putAside, putBack, reportsDirOf, trashOf } from './trash'

export const DAY_MS = 86_400_000
export const ASIDE_MS = 7 * DAY_MS

export interface Due { report: string; title: string; updatedAt: number; asset: string; file: string; mime: string; size: number; key: string; namespace: string }
/** Files of temporary, old reports that stay all the same, by the reason. */
export interface Spared { /** A link to the report is still open. */ linked: number; /** Another report shows the file. */ quoted: number; /** The user brought the report back. */ kept: number; /** There is a row, but no file. */ missing: number }
export interface Plan { due: Due[]; spared: Spared }

const OPEN_LINK = 'EXISTS (SELECT 1 FROM report_shares s WHERE s.report_id = r.id AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?2))'
const IDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|asset:\/\/[^\s)"'<>\]#?/]+|\d{13}-[0-9a-f]{8}-[\w.-]+/g

export function planOf(db: Database, reportsDir: string, o: { now: number; days: number; since: number | null; kept: ReadonlySet<string> }): Plan {
    const rows = db.query(`SELECT r.id AS report, r.title, r.updated_at AS updatedAt, a.id AS asset, a.file_name AS file, a.mime_type AS mime, a.size, a.storage_key AS key, a.namespace, ${OPEN_LINK} AS linked
        FROM report_assets a JOIN reports r ON r.id = a.report_id
        WHERE r.updated_at < ?1 AND r.created_at >= ?3 AND r.id NOT IN (${usefulReports(db)}) ORDER BY r.updated_at, a.id`).all(o.now - o.days * DAY_MS, o.now, o.since ?? 0) as (Due & { linked: number })[]
    const spared: Spared = { linked: 0, quoted: 0, kept: 0, missing: 0 }, maybe: Due[] = []
    for (const { linked, ...d } of rows) {
        const here = placeIn(reportsDir, d.report, d.key), aside = placeIn(trashOf(reportsDir), d.report, d.key)
        if (linked) spared.linked += 1
        else if (o.kept.has(d.report)) spared.kept += 1
        else if (!here || !aside || (!existsSync(here) && !existsSync(aside))) spared.missing += 1
        else maybe.push(d)
    }
    const quoted = quotedElsewhere(db, reportsDir, maybe), due = maybe.filter((d) => !quoted.has(d.asset))
    spared.quoted = maybe.length - due.length
    return { due, spared }
}

/**
 * The files that the text of another report names, by the id or by the name on the disk. Any mention counts: text, page, or a
 * markdown file attached to a report. Better one file too many stays.
 */
function quotedElsewhere(db: Database, reportsDir: string, files: readonly Due[]): Set<string> {
    const owner = new Map<string, Due>(), out = new Set<string>()
    for (const d of files) { owner.set(d.asset, d); owner.set(d.key, d) }
    const look = (report: string, text: string) => { for (const [m] of text.matchAll(IDS)) { const d = owner.get(m.startsWith('asset://') ? m.slice(8) : m); if (d && d.report !== report) out.add(d.asset) } }
    for (const r of db.query('SELECT id, markdown FROM reports').iterate() as Iterable<{ id: string; markdown: string }>) look(r.id, r.markdown)
    for (const r of db.query('SELECT report_id AS id, html FROM report_pages').iterate() as Iterable<{ id: string; html: string }>) look(r.id, r.html)
    for (const a of db.query("SELECT report_id AS report, storage_key AS key FROM report_assets WHERE file_name LIKE '%.md' OR file_name LIKE '%.html' OR mime_type LIKE 'text/%'").all() as { report: string; key: string }[]) {
        for (const root of [reportsDir, trashOf(reportsDir)]) { const p = placeIn(root, a.report, a.key); if (p && existsSync(p)) { look(a.report, readFileSync(p, 'utf8')); break } }
    }
    return out
}

export interface CleanupLast {
    startedAt: number; endedAt: number
    /** Whether files were moved, or this was only the list. */ moved: boolean
    days: number; /** Reports made before this were left out. */ since: number | null
    /** What this run moved, or would have moved. */ files: number; bytes: number; reports: number
    spared: Spared
    /** Files put aside, deleted for good and brought back by this run. */ aside: number; deleted: number; back: number
    /** The list as a file, for a person to check. */ list: string
}
export interface ListedReport { report: string; title: string; updatedAt: number; files: number; bytes: number }
export interface ListFile { at: string; days: number; since: string | null; moved: boolean; files: number; bytes: number; spared: Spared; reports: (ListedReport & { names: { asset: string; file: string; size: number }[] })[] }

export const cleanupDir = (dataDir: string): string => join(dataDir, 'cleanup')
const LIST = /^list-\d{4}-\d\d-\d\d\.json$/

export interface CleanupOptions { db: Database; dataDir: string; days: number; /** Reports made before this moment are left alone. */ since: number | null; kept: readonly string[]; /** false: only the list. */ move: boolean; now?: number }

export function runCleanup(o: CleanupOptions): CleanupLast {
    const now = o.now ?? Date.now(), started = Date.now(), reportsDir = reportsDirOf(o.dataDir)
    if (!ownReportsDir(o.dataDir)) throw new BackupError('config', '报告的文件夹不是这个实例自己的，不清理')
    const { due, spared } = planOf(o.db, reportsDir, { now, days: o.days, since: o.since, kept: new Set(o.kept) })
    const dueNow = new Map(due.map((d) => [`${d.report}/${d.key}`, d]))
    let aside = 0, deleted = 0, back = 0
    for (const t of listTrash(reportsDir)) {
        const d = dueNow.get(`${t.report}/${t.key}`)
        const row = d ? true : !!o.db.query('SELECT 1 FROM report_assets WHERE report_id = ? AND storage_key = ?').get(t.report, t.key)
        if (!d && row) { if (putBack(reportsDir, t)) back += 1; continue }
        if (!o.move || now - t.at < ASIDE_MS) continue
        // No row any more: its report was deleted, or a run was cut off after the row went.
        if (d && !forget(o.db, d, o, now)) continue
        rmSync(t.path, { force: true })
        dropEmpty(dirname(t.path))
        deleted += 1
    }
    const fresh = due.filter((d) => existsSync(placeIn(reportsDir, d.report, d.key)!))
    if (o.move) for (const d of fresh) if (putAside(reportsDir, d.report, d.key, now)) aside += 1

    // What was aside before is no news: the list has what this run moved, or would move.
    const reports = byReport(fresh), bytes = fresh.reduce((n, d) => n + d.size, 0), dir = cleanupDir(o.dataDir), list = join(dir, `list-${new Date(now).toLocaleDateString('sv-SE')}.json`)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writePrivate(list, `${JSON.stringify({ at: new Date(now).toISOString(), days: o.days, since: o.since === null ? null : new Date(o.since).toISOString(), moved: o.move, files: fresh.length, bytes, spared, reports } satisfies ListFile, null, 1)}\n`)
    for (const f of readdirSync(dir).filter((x) => LIST.test(x)).sort().slice(0, -30)) rmSync(join(dir, f))
    return { startedAt: now, endedAt: now + Date.now() - started, moved: o.move, days: o.days, since: o.since, files: fresh.length, bytes, reports: reports.length, spared, aside, deleted, back, list }
}

/** The row goes and its audit comes, together. Asked once more right here: the user may have starred the report a second ago. */
function forget(db: Database, d: Due, { days, since }: Pick<CleanupOptions, 'days' | 'since'>, now: number): boolean {
    return db.transaction(() => {
        const still = db.query(`SELECT 1 FROM reports r WHERE r.id = ?1 AND NOT ${OPEN_LINK} AND r.updated_at < ?3 AND r.created_at >= ?4 AND r.id NOT IN (${usefulReports(db)})`).get(d.report, now, now - days * DAY_MS, since ?? 0)
        if (!still) return false
        db.query(`INSERT INTO report_asset_deletions (id, namespace, report_id, asset_id, file_name, mime_type, size, reason, actor, unreferenced_since, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
            .run(newId('rad', now), d.namespace, d.report, d.asset, d.file, d.mime, d.size, `临时报告满 ${days} 天，自动清理`, CLEANUP_ACTOR, now)
        db.query('DELETE FROM report_assets WHERE id = ? AND report_id = ?').run(d.asset, d.report)
        return true
    }).immediate()
}

function byReport(due: readonly Due[]): ListFile['reports'] {
    const all = new Map<string, ListFile['reports'][number]>()
    for (const d of due) {
        const r = all.get(d.report) ?? { report: d.report, title: d.title, updatedAt: d.updatedAt, files: 0, bytes: 0, names: [] }
        r.files += 1; r.bytes += d.size; r.names.push({ asset: d.asset, file: d.file, size: d.size })
        all.set(d.report, r)
    }
    return [...all.values()].sort((a, b) => b.bytes - a.bytes)
}
