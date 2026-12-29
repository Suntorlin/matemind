/**
 * Where the attachments of temporary reports wait before they go: <MATEMIND_HOME>/reports-trash/<report>/<file>, next to
 * reports/. The row in report_assets stays as long as the file is there. When a file came in is its time of change, as with
 * the pictures of messages (blobs/maintain.ts sweep), so no table is needed.
 */
import type { Database } from 'bun:sqlite'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, utimesSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export const TRASH = 'reports-trash'
export const CLEANUP_ACTOR = 'system:cleanup'
export const reportsDirOf = (dataDir: string): string => join(dataDir, 'reports')
export const trashOf = (reportsDir: string): string => join(dirname(reportsDir), TRASH)

/** The place of a file under a folder, or null when its name leads out of it. */
export function placeIn(root: string, report: string, key: string): string | null {
    const p = resolve(root, report, key), dir = resolve(root, report)
    return dir.startsWith(resolve(root) + sep) && p.startsWith(dir + sep) ? p : null
}

export interface Trashed { report: string; key: string; path: string; size: number; /** When it came in. */ at: number }
export function listTrash(reportsDir: string): Trashed[] {
    const root = trashOf(reportsDir), out: Trashed[] = []
    if (!existsSync(root)) return out
    for (const r of readdirSync(root, { withFileTypes: true })) {
        if (!r.isDirectory()) continue
        for (const f of readdirSync(join(root, r.name), { withFileTypes: true })) {
            if (!f.isFile()) continue
            const path = join(root, r.name, f.name)
            try { const s = statSync(path); out.push({ report: r.name, key: f.name, path, size: s.size, at: s.mtimeMs }) } catch { /* it went this moment */ }
        }
    }
    return out
}

/** The folder is really the one of this instance. A copy of an instance can have a link to the files of another one there. */
export function ownReportsDir(dataDir: string): boolean {
    const dir = reportsDirOf(dataDir)
    // A new installation has no report with a file yet, so the folder is not made. A link that leads nowhere is not this case.
    if (!lstatSync(dir, { throwIfNoEntry: false })) return true
    try { return realpathSync(dir) === join(realpathSync(dataDir), 'reports') } catch { return false }
}

/** False: the file is not there. The time first: cut off in between, the file is still in its place. */
export function putAside(reportsDir: string, report: string, key: string, now: number): boolean {
    const from = placeIn(reportsDir, report, key), to = placeIn(trashOf(reportsDir), report, key)
    if (!from || !to || !existsSync(from)) return false
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
    utimesSync(from, new Date(now), new Date(now))
    renameSync(from, to)
    return true
}

/** Back to its place. A file that is there already wins; then the one aside stays where it is. */
export function putBack(reportsDir: string, t: Pick<Trashed, 'report' | 'key'>): boolean {
    const from = placeIn(trashOf(reportsDir), t.report, t.key), to = placeIn(reportsDir, t.report, t.key)
    if (!from || !to || !existsSync(from) || existsSync(to)) return false
    mkdirSync(dirname(to), { recursive: true })
    renameSync(from, to)
    dropEmpty(dirname(from))
    return true
}
export const dropEmpty = (dir: string): void => { try { rmdirSync(dir) } catch { /* not empty */ } }

/**
 * Was this file taken away by the cleanup? Its name and type, for the place in the report where it stood; else null. It
 * may still wait in the trash (its row is there) or be gone (the audit row is there).
 */
export function cleanedAsset(db: Database, reportsDir: string, reportId: string, assetId: string): { fileName: string; mimeType: string } | null {
    const row = db.query('SELECT file_name AS fileName, mime_type AS mimeType, storage_key AS k FROM report_assets WHERE id = ? AND report_id = ?').get(assetId, reportId) as { fileName: string; mimeType: string; k: string } | null
    if (row) {
        const here = placeIn(reportsDir, reportId, row.k), aside = placeIn(trashOf(reportsDir), reportId, row.k)
        return here && aside && !existsSync(here) && existsSync(aside) ? { fileName: row.fileName, mimeType: row.mimeType } : null
    }
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'report_asset_deletions'").get()) return null
    return db.query('SELECT file_name AS fileName, mime_type AS mimeType FROM report_asset_deletions WHERE asset_id = ? AND report_id = ? AND actor = ? LIMIT 1').get(assetId, reportId, CLEANUP_ACTOR) as { fileName: string; mimeType: string } | null
}

/** In the place of a picture that was cleaned. */
export const CLEANED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="200" viewBox="0 0 640 200" role="img" aria-label="已清理"><rect width="640" height="200" rx="16" fill="#8881"/><text x="320" y="108" text-anchor="middle" font-family="system-ui,sans-serif" font-size="20" fill="#888">已清理</text></svg>'
