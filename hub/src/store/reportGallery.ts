import type { Database } from 'bun:sqlite'
import { keptIn } from '../v2/kernel/changes'

import type { StoredGalleryEntry, StoredReport } from './types'
import { safeJsonParse } from './json'

type DbGalleryRow = {
    report_id: string
    namespace: string
    added_at: number
    expires_at: number | null
    starred_at: number | null
}

/** A report row cut to its first part: the gallery reads only the lead, the key number and the first image. */
type DbGalleryReportRow = DbGalleryRow & {
    id: string
    session_id: string | null
    task_id: string | null
    title: string
    status: string
    head: string
    metadata: string | null
    created_at: number
    updated_at: number
}

/** How much of the markdown the gallery reads: enough for the lead and the first stats block. */
const HEAD_CHARS = 6000

function toEntry(row: DbGalleryRow): StoredGalleryEntry {
    return {
        reportId: row.report_id,
        namespace: row.namespace,
        addedAt: row.added_at,
        expiresAt: row.expires_at,
        starredAt: row.starred_at
    }
}

function toReport(row: DbGalleryReportRow): StoredReport {
    return {
        id: row.id,
        namespace: row.namespace,
        sessionId: row.session_id,
        taskId: row.task_id,
        title: row.title,
        status: row.status,
        markdown: row.head,
        metadata: row.metadata ? safeJsonParse(row.metadata) : null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    }
}

/**
 * The employee whose handbook a report is: metadata.handbook holds the employee id. Null for every other report.
 * Some agents send metadata as JSON text, so a string is read too.
 */
export function handbookOf(metadata: unknown): string | null {
    const value = typeof metadata === 'string' ? safeJsonParse(metadata) : metadata
    const id = value && typeof value === 'object' ? (value as Record<string, unknown>).handbook : null
    return typeof id === 'string' && id.trim() ? id.trim() : null
}

/**
 * How long the links of a handbook open after the user last opened it. Every opening starts the time again, so a
 * handbook in use never closes, and one that nobody reads does not stay open to whoever has a link.
 */
export const HANDBOOK_OPEN_MS = 3 * 24 * 60 * 60 * 1000

/**
 * The handbook of each employee: the one changed last when two reports name the same employee. It reads the end of every report
 * there is (70 ms from the disk, and the hub does nothing else meanwhile), so the answer is kept until a report changes.
 */
export function listHandbooks(db: Database, namespace: string): Array<{ employeeId: string; report: StoredReport }> {
    return keptIn(db, `handbooks ${namespace}`, () => readHandbooks(db, namespace))
}

function readHandbooks(db: Database, namespace: string): Array<{ employeeId: string; report: StoredReport }> {
    const rows = db.prepare(`
        SELECT r.id, r.namespace, r.session_id, r.task_id, r.title, r.status, substr(r.markdown, 1, ${HEAD_CHARS}) AS head,
               r.metadata, r.created_at, r.updated_at,
               r.id AS report_id, 0 AS added_at, NULL AS expires_at, NULL AS starred_at
        FROM reports r
        WHERE r.namespace = ? AND r.metadata LIKE '%handbook%'
        ORDER BY r.updated_at DESC, r.id DESC
    `).all(namespace) as DbGalleryReportRow[]
    const latest = new Map<string, StoredReport>()
    for (const report of rows.map(toReport)) {
        const employeeId = handbookOf(report.metadata)
        if (employeeId && !latest.has(employeeId)) latest.set(employeeId, report)
    }
    return [...latest].map(([employeeId, report]) => ({ employeeId, report }))
}

/** On show: starred, kept until removed, or not yet expired. */
export function isEntryOnShow(entry: StoredGalleryEntry, now: number = Date.now()): boolean {
    return entry.starredAt !== null || entry.expiresAt === null || entry.expiresAt > now
}

export function getGalleryEntry(db: Database, reportId: string): StoredGalleryEntry | null {
    const row = db.prepare('SELECT * FROM report_gallery WHERE report_id = ?').get(reportId) as DbGalleryRow | undefined
    return row ? toEntry(row) : null
}

export function listGallery(db: Database, namespace: string): Array<{ entry: StoredGalleryEntry; report: StoredReport }> {
    const rows = db.prepare(`
        SELECT g.*, r.id, r.session_id, r.task_id, r.title, r.status, substr(r.markdown, 1, ${HEAD_CHARS}) AS head,
               r.metadata, r.created_at, r.updated_at
        FROM report_gallery g JOIN reports r ON r.id = g.report_id
        WHERE g.namespace = ?
        ORDER BY g.added_at DESC
    `).all(namespace) as DbGalleryReportRow[]
    return rows.map((row) => ({ entry: toEntry(row), report: toReport(row) }))
}

/**
 * Adds a report to the gallery or changes its entry. expiresAt undefined keeps the current value (a new entry gets
 * null); starred undefined keeps the star.
 */
export function putGalleryEntry(
    db: Database,
    options: { reportId: string; namespace: string; expiresAt?: number | null; starred?: boolean }
): StoredGalleryEntry {
    const now = Date.now()
    const existing = getGalleryEntry(db, options.reportId)
    const expiresAt = options.expiresAt !== undefined ? options.expiresAt : (existing?.expiresAt ?? null)
    const starredAt = options.starred === undefined
        ? (existing?.starredAt ?? null)
        : options.starred ? (existing?.starredAt ?? now) : null
    db.prepare(`
        INSERT INTO report_gallery (report_id, namespace, added_at, expires_at, starred_at)
        VALUES (@report_id, @namespace, @added_at, @expires_at, @starred_at)
        ON CONFLICT(report_id) DO UPDATE SET expires_at = excluded.expires_at, starred_at = excluded.starred_at
    `).run({
        report_id: options.reportId,
        namespace: options.namespace,
        added_at: now,
        expires_at: expiresAt,
        starred_at: starredAt
    })
    const entry = getGalleryEntry(db, options.reportId)
    if (!entry) throw new Error('Failed to save gallery entry')
    return entry
}

export function removeGalleryEntry(db: Database, reportId: string, namespace: string): boolean {
    const result = db.prepare('DELETE FROM report_gallery WHERE report_id = ? AND namespace = ?').run(reportId, namespace)
    return result.changes > 0
}

export type CandidateFilter = {
    query?: string | null
    /** Written at or after this time (ms). */
    since?: number | null
    /** Written before this time (ms). */
    until?: number | null
}

function candidateWhere(filter: CandidateFilter): { sql: string; params: Array<string | number> } {
    const query = filter.query?.trim() ?? ''
    const parts = [
        'r.namespace = ?',
        'NOT EXISTS (SELECT 1 FROM report_gallery g WHERE g.report_id = r.id)'
    ]
    const params: Array<string | number> = []
    if (query) {
        parts.push("r.title LIKE ? ESCAPE '\\'")
        params.push(`%${query.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)
    }
    if (filter.since != null) {
        parts.push('r.created_at >= ?')
        params.push(filter.since)
    }
    if (filter.until != null) {
        parts.push('r.created_at < ?')
        params.push(filter.until)
    }
    return { sql: parts.join(' AND '), params }
}

/** Where the previous page of candidates ended: the last report's time, and its id to break ties. */
export type CandidateCursor = { at: number; id: string }

/** Reports not yet in the gallery, newest written first (ties by id). `before` pages on after the given report. */
export function listGalleryCandidates(
    db: Database,
    namespace: string,
    options: CandidateFilter & { limit: number; before?: CandidateCursor | null }
): StoredReport[] {
    const where = candidateWhere(options)
    const cursor = options.before
        ? { sql: ' AND (r.created_at < ? OR (r.created_at = ? AND r.id < ?))', params: [options.before.at, options.before.at, options.before.id] }
        : { sql: '', params: [] }
    const rows = db.prepare(`
        SELECT r.id, r.namespace, r.session_id, r.task_id, r.title, r.status, substr(r.markdown, 1, ${HEAD_CHARS}) AS head,
               r.metadata, r.created_at, r.updated_at,
               r.id AS report_id, 0 AS added_at, NULL AS expires_at, NULL AS starred_at
        FROM reports r
        WHERE ${where.sql}${cursor.sql}
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT ?
    `).all(namespace, ...where.params, ...cursor.params, options.limit) as DbGalleryReportRow[]
    return rows.map(toReport)
}

/** Bucket size for the time strip: a quarter hour, so the reader's browser can put every bucket in its own local day. */
export const CANDIDATE_BUCKET_MS = 15 * 60 * 1000

/** How many reports not yet in the gallery were written in each quarter hour (bucket start in ms), newest first. */
export function countGalleryCandidatesByBucket(
    db: Database,
    namespace: string,
    options: CandidateFilter
): Array<{ at: number; count: number }> {
    const where = candidateWhere(options)
    return db.prepare(`
        SELECT (r.created_at / ${CANDIDATE_BUCKET_MS}) * ${CANDIDATE_BUCKET_MS} AS at, count(*) AS count
        FROM reports r
        WHERE ${where.sql}
        GROUP BY at
        ORDER BY at DESC
    `).all(namespace, ...where.params) as Array<{ at: number; count: number }>
}

/** What a gallery card needs besides the report, for many reports in three queries: links, images and pages. */
export type GalleryExtras = {
    shares: Array<{ token: string; createdAt: number; expiresAt: number | null; revokedAt: number | null }>
    assets: Array<{ id: string; mimeType: string }>
    hasPage: boolean
}

export function listGalleryExtras(db: Database, namespace: string, reportIds: readonly string[]): Map<string, GalleryExtras> {
    const extras = new Map<string, GalleryExtras>(reportIds.map((id) => [id, { shares: [], assets: [], hasPage: false }]))
    if (reportIds.length === 0) return extras
    const marks = reportIds.map(() => '?').join(',')
    const shares = db.prepare(`
        SELECT report_id, token, created_at, expires_at, revoked_at FROM report_shares
        WHERE namespace = ? AND report_id IN (${marks}) ORDER BY created_at DESC
    `).all(namespace, ...reportIds) as Array<{ report_id: string; token: string; created_at: number; expires_at: number | null; revoked_at: number | null }>
    for (const row of shares) {
        extras.get(row.report_id)?.shares.push({ token: row.token, createdAt: row.created_at, expiresAt: row.expires_at, revokedAt: row.revoked_at })
    }
    const assets = db.prepare(`
        SELECT report_id, id, mime_type FROM report_assets
        WHERE namespace = ? AND report_id IN (${marks}) ORDER BY created_at ASC
    `).all(namespace, ...reportIds) as Array<{ report_id: string; id: string; mime_type: string }>
    for (const row of assets) {
        extras.get(row.report_id)?.assets.push({ id: row.id, mimeType: row.mime_type })
    }
    const pages = db.prepare(`SELECT report_id FROM report_pages WHERE report_id IN (${marks})`).all(...reportIds) as Array<{ report_id: string }>
    for (const row of pages) {
        const entry = extras.get(row.report_id)
        if (entry) entry.hasPage = true
    }
    return extras
}
