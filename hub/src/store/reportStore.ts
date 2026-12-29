import type { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'

import { blobsOf } from '../blobs/blobStore'
import { restorePage, storePage } from '../blobs/pageMedia'
import type {
    StoredGalleryEntry,
    StoredReport,
    StoredReportAsset,
    StoredReportShare
} from './types'
import {
    createReport,
    createReportAsset,
    createReportShare,
    getReport,
    getReportAsset,
    getReportAssetByNamespace,
    getReportByNamespace,
    getReportShareByToken,
    listReportAssets,
    listReportAssetsByNamespace,
    listReportSharesByNamespace,
    listReportsByNamespace,
    listReportsForSessions,
    revokeReportShareByNamespace,
    updateReport
} from './reports'
import {
    countGalleryCandidatesByBucket,
    getGalleryEntry,
    HANDBOOK_OPEN_MS,
    handbookOf,
    isEntryOnShow,
    listGallery,
    listGalleryCandidates,
    listGalleryExtras,
    listHandbooks,
    putGalleryEntry,
    removeGalleryEntry,
    type CandidateCursor,
    type CandidateFilter,
    type GalleryExtras
} from './reportGallery'

const DEFAULT_SHARE_TOKEN_BYTES = 24
/** Every public report link expires: three days is the default and the longest life. */
export const SHARE_MAX_LIFETIME_MS = 3 * 24 * 60 * 60 * 1000

export class ReportStore {
    private readonly db: Database

    constructor(db: Database) {
        this.db = db
    }

    createReport(options: {
        namespace: string
        sessionId?: string | null
        taskId?: string | null
        title?: string | null
        status?: string | null
        markdown?: string | null
        metadata?: unknown
    }): StoredReport {
        return this.hangHandbook(createReport(this.db, options), null)
    }

    getReport(id: string): StoredReport | null {
        return getReport(this.db, id)
    }

    getReportByNamespace(id: string, namespace: string): StoredReport | null {
        return getReportByNamespace(this.db, id, namespace)
    }

    listReportsByNamespace(
        namespace: string,
        options?: {
            limit?: number
            sessionId?: string | null
        }
    ): StoredReport[] {
        return listReportsByNamespace(this.db, namespace, options)
    }

    updateReport(options: {
        id: string
        namespace: string
        title?: string | null
        status?: string | null
        markdown?: string | null
        metadata?: unknown
        taskId?: string | null
    }): StoredReport | null {
        const before = getReportByNamespace(this.db, options.id, options.namespace)
        const report = updateReport(this.db, options)
        return report && this.hangHandbook(report, handbookOf(before?.metadata))
    }

    /** A report that becomes a handbook goes up in the gallery; its links open for HANDBOOK_OPEN_MS. Later changes do not hang it again. */
    private hangHandbook(report: StoredReport, before: string | null): StoredReport {
        if (handbookOf(report.metadata) && !before) {
            putGalleryEntry(this.db, { reportId: report.id, namespace: report.namespace, expiresAt: Date.now() + HANDBOOK_OPEN_MS })
        }
        return report
    }

    /** The user opened a handbook: its links open for HANDBOOK_OPEN_MS from now. Null when it is no handbook or not in the gallery. */
    keepHandbook(report: StoredReport): StoredGalleryEntry | null {
        if (!handbookOf(report.metadata) || !getGalleryEntry(this.db, report.id)) return null
        return putGalleryEntry(this.db, { reportId: report.id, namespace: report.namespace, expiresAt: Date.now() + HANDBOOK_OPEN_MS })
    }

    listHandbooks(namespace: string): Array<{ employeeId: string; report: StoredReport }> {
        return listHandbooks(this.db, namespace)
    }

    /** null removes the page; the share link shows the markdown again. */
    setPage(reportId: string, namespace: string, html: string | null): void {
        if (html === null) {
            this.db.prepare('DELETE FROM report_pages WHERE report_id = ? AND namespace = ?').run(reportId, namespace)
            return
        }
        const blobs = blobsOf(this.db)
        this.db.prepare(`
            INSERT INTO report_pages (report_id, namespace, html, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(report_id) DO UPDATE SET html = excluded.html, updated_at = excluded.updated_at
        `).run(reportId, namespace, blobs ? storePage(html, blobs) : html, Date.now())
    }

    getPage(reportId: string): { html: string; updatedAt: number } | null {
        const row = this.db.prepare('SELECT html, updated_at FROM report_pages WHERE report_id = ?').get(reportId) as { html: string; updated_at: number } | null
        return row ? { html: restorePage(row.html, blobsOf(this.db)), updatedAt: row.updated_at } : null
    }

    /** The page without its pictures, to look for links in it. */
    getPageText(reportId: string): string | null {
        return (this.db.prepare('SELECT html FROM report_pages WHERE report_id = ?').get(reportId) as { html: string } | null)?.html ?? null
    }

    /**
     * A session came back under a new id (account switch, resume): its reports follow it. Without this the old
     * session row is deleted and reports.session_id goes to NULL (ON DELETE SET NULL): the report loses its owner.
     */
    replaceSession(fromSessionId: string, toSessionId: string): number {
        return this.db.prepare('UPDATE reports SET session_id = ? WHERE session_id = ?').run(toSessionId, fromSessionId).changes
    }

    /** When the full page last changed, without loading its HTML; null when the report has no page. */
    pageUpdatedAt(reportId: string): number | null {
        const row = this.db.prepare('SELECT updated_at FROM report_pages WHERE report_id = ?').get(reportId) as { updated_at: number } | null
        return row ? row.updated_at : null
    }

    hasPage(reportId: string): boolean {
        return Boolean(this.db.prepare('SELECT 1 FROM report_pages WHERE report_id = ?').get(reportId))
    }

    createAsset(options: {
        reportId: string
        namespace: string
        fileName: string
        storageKey: string
        mimeType: string
        size: number
        caption?: string | null
    }): StoredReportAsset {
        return createReportAsset(this.db, options)
    }

    listAssetsByNamespace(reportId: string, namespace: string): StoredReportAsset[] {
        return listReportAssetsByNamespace(this.db, reportId, namespace)
    }

    listAssets(reportId: string): StoredReportAsset[] {
        return listReportAssets(this.db, reportId)
    }

    getAssetByNamespace(reportId: string, assetId: string, namespace: string): StoredReportAsset | null {
        return getReportAssetByNamespace(this.db, reportId, assetId, namespace)
    }

    getAsset(reportId: string, assetId: string): StoredReportAsset | null {
        return getReportAsset(this.db, reportId, assetId)
    }

    createShare(options: {
        reportId: string
        namespace: string
        createdBy?: string | null
        expiresAt?: number | null
        token?: string
    }): StoredReportShare {
        const latestExpiresAt = Date.now() + SHARE_MAX_LIFETIME_MS
        const expiresAt = Math.min(options.expiresAt ?? latestExpiresAt, latestExpiresAt)
        const maxAttempts = 6
        let attempt = 0

        while (attempt < maxAttempts) {
            attempt += 1
            const token = options.token ?? randomBytes(DEFAULT_SHARE_TOKEN_BYTES).toString('base64url')
            try {
                return createReportShare(this.db, {
                    reportId: options.reportId,
                    namespace: options.namespace,
                    token,
                    createdBy: options.createdBy,
                    expiresAt
                })
            } catch (error) {
                const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
                const tokenConflict = message.includes('unique') && message.includes('token')
                if (!tokenConflict || options.token) {
                    throw error
                }
            }
        }

        throw new Error('Failed to create unique share token')
    }

    listForSessions(namespace: string, sessionIds: string[], since: number): StoredReport[] {
        return listReportsForSessions(this.db, namespace, sessionIds, since)
    }

    listSharesByNamespace(
        reportId: string,
        namespace: string,
        options?: { includeRevoked?: boolean }
    ): StoredReportShare[] {
        return listReportSharesByNamespace(this.db, reportId, namespace, options)
    }

    revokeShareByNamespace(reportId: string, shareId: string, namespace: string): StoredReportShare | null {
        return revokeReportShareByNamespace(this.db, reportId, shareId, namespace)
    }

    getShareByToken(token: string): StoredReportShare | null {
        return getReportShareByToken(this.db, token)
    }

    listGallery(namespace: string): Array<{ entry: StoredGalleryEntry; report: StoredReport }> {
        return listGallery(this.db, namespace)
    }

    getGalleryEntry(reportId: string): StoredGalleryEntry | null {
        return getGalleryEntry(this.db, reportId)
    }

    putGalleryEntry(options: { reportId: string; namespace: string; expiresAt?: number | null; starred?: boolean }): StoredGalleryEntry {
        return putGalleryEntry(this.db, options)
    }

    removeGalleryEntry(reportId: string, namespace: string): boolean {
        return removeGalleryEntry(this.db, reportId, namespace)
    }

    listGalleryCandidates(namespace: string, options: CandidateFilter & { limit: number; before?: CandidateCursor | null }): StoredReport[] {
        return listGalleryCandidates(this.db, namespace, options)
    }

    countGalleryCandidatesByBucket(namespace: string, options: CandidateFilter): Array<{ at: number; count: number }> {
        return countGalleryCandidatesByBucket(this.db, namespace, options)
    }

    listGalleryExtras(namespace: string, reportIds: readonly string[]): Map<string, GalleryExtras> {
        return listGalleryExtras(this.db, namespace, reportIds)
    }

    /**
     * True while the report is on show in the gallery: its share links keep opening past their own expiry. A star puts
     * a handbook first, but does not keep its links open: only the user opening it does.
     */
    isOnShow(reportId: string, now: number = Date.now()): boolean {
        const entry = getGalleryEntry(this.db, reportId)
        if (entry === null) return false
        const starless = entry.starredAt !== null && handbookOf(getReport(this.db, reportId)?.metadata) !== null
        return isEntryOnShow(starless ? { ...entry, starredAt: null } : entry, now)
    }
}
