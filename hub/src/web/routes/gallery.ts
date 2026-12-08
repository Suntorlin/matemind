import { Hono } from 'hono'
import { z } from 'zod'

import type { Store, StoredGalleryEntry, StoredReport } from '../../store'
import { isEntryOnShow, type GalleryExtras } from '../../store/reportGallery'
import type { WebAppEnv } from '../middleware/auth'
import type { ReportPublicBaseUrlSettings } from '../../config/reportPublicBaseUrl'

/** A new gallery entry stays on show this long unless the user picks another period. */
export const DEFAULT_GALLERY_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

const putEntrySchema = z.object({
    /** Days from now; null keeps it on show until removed. Leave out to keep the current period. */
    expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
    starred: z.boolean().optional()
})

const candidatesQuerySchema = z.object({
    q: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    /** Written at or after / before these times (ms). */
    since: z.coerce.number().int().nonnegative().optional(),
    until: z.coerce.number().int().nonnegative().optional(),
    /** The next page: reports after this one (its time, and its id to break ties). */
    beforeAt: z.coerce.number().int().nonnegative().optional(),
    beforeId: z.string().min(1).max(255).optional()
})

const candidateBucketsQuerySchema = z.object({
    q: z.string().max(500).optional(),
    since: z.coerce.number().int().nonnegative().optional(),
    until: z.coerce.number().int().nonnegative().optional()
})

/** A share link pasted into the search box: the gallery looks the report up by its token. */
const SHARE_LINK = /\/share\/r\/([A-Za-z0-9_-]{8,})/

/** Inline markdown to plain text: links keep their label, images and code marks go. */
function plainInline(text: string): string {
    return text
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/[*_~`]+/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

/** The report's first paragraph: the conclusion the layout guide asks every report to open with. */
export function leadOf(markdown: string, maxChars = 160): string | null {
    const withoutCode = markdown.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '\n')
    for (const block of withoutCode.split(/\n\s*\n/)) {
        const lines = block.split('\n').map((line) => line.trim()).filter(Boolean)
        if (lines.length === 0) continue
        const first = lines[0] ?? ''
        // Headings, callouts, quotes, tables, lists, rules and images are not the lead.
        if (/^(#|>|\||[-*+]\s|\d+\.\s|---|\*\*\*|!\[|<)/.test(first)) continue
        const text = plainInline(lines.join(' '))
        if (text.length < 8) continue
        return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text
    }
    return null
}

type Stat = { value: string; label: string; note: string; key: boolean }

/** The tiles of the report's first stats block, up to four: the gallery shows them as the work's attributes. */
export function statsOf(markdown: string): Stat[] {
    const block = /^(`{3,}|~{3,})stats[ \t]*\n([\s\S]*?)^\1[ \t]*$/m.exec(markdown)?.[2]
    if (!block) return []
    return block.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 4).flatMap((line) => {
        const key = line.startsWith('*')
        const [value = '', label = '', note = ''] = line.replace(/^\*\s*/, '').split('|').map((cell) => plainInline(cell))
        return value ? [{ value: value.slice(0, 16), label: label.slice(0, 40), note: note.slice(0, 60), key }] : []
    })
}

/** The key number of the report's first stats block: the line marked with *, or its first line. */
export function keyStatOf(markdown: string): { value: string; label: string } | null {
    const stats = statsOf(markdown)
    const stat = stats.find((entry) => entry.key) ?? stats[0]
    return stat ? { value: stat.value, label: stat.label } : null
}

function toAbsoluteUrl(requestUrl: string, path: string, publicBaseUrl: string): string {
    const base = publicBaseUrl.trim().replace(/\/+$/, '')
    return `${base || new URL(requestUrl).origin}${path}`
}

export function createGalleryRoutes(options: {
    store: Store
    getReportPublicBaseUrl: () => ReportPublicBaseUrlSettings
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    const reports = options.store.reports

    /**
     * The link a gallery card opens: the report's newest link that opens now (not revoked, and not expired unless the
     * report is on show). When none opens, for example a work whose period is over, the gallery makes a new one.
     */
    const shareTokenFor = (report: StoredReport, entry: StoredGalleryEntry, extras: GalleryExtras, userId: number): string => {
        const now = Date.now()
        const onShow = isEntryOnShow(entry, now)
        const open = extras.shares.find((share) => share.revokedAt === null && (share.expiresAt === null || share.expiresAt > now || onShow))
        if (open) return open.token
        return reports.createShare({ reportId: report.id, namespace: report.namespace, createdBy: `user:${userId}` }).token
    }

    const toItem = (report: StoredReport, entry: StoredGalleryEntry, extras: GalleryExtras, requestUrl: string, userId: number) => {
        const token = shareTokenFor(report, entry, extras, userId)
        const sharePath = `/share/r/${encodeURIComponent(token)}`
        const image = extras.assets.find((asset) => asset.mimeType.toLowerCase().startsWith('image/'))
        return {
            reportId: report.id,
            sessionId: report.sessionId,
            title: report.title,
            status: report.status,
            createdAt: report.createdAt,
            updatedAt: report.updatedAt,
            hasPage: extras.hasPage,
            lead: leadOf(report.markdown),
            keyStat: keyStatOf(report.markdown),
            stats: statsOf(report.markdown),
            assetCount: extras.assets.length,
            coverPath: image ? `${sharePath}/assets/${encodeURIComponent(image.id)}` : null,
            sharePath,
            shareUrl: toAbsoluteUrl(requestUrl, sharePath, options.getReportPublicBaseUrl().value),
            addedAt: entry.addedAt,
            expiresAt: entry.expiresAt,
            starredAt: entry.starredAt
        }
    }

    /** One work, with its links, images and page looked up in the same batch way as the list. */
    const itemFor = (report: StoredReport, entry: StoredGalleryEntry, requestUrl: string, userId: number) => {
        const extras = reports.listGalleryExtras(report.namespace, [report.id]).get(report.id) ?? { shares: [], assets: [], hasPage: false }
        return toItem(report, entry, extras, requestUrl, userId)
    }

    app.get('/gallery', (c) => {
        const namespace = c.get('namespace')
        const works = reports.listGallery(namespace)
        const extras = reports.listGalleryExtras(namespace, works.map(({ report }) => report.id))
        const items = works.map(({ entry, report }) => toItem(
            report, entry, extras.get(report.id) ?? { shares: [], assets: [], hasPage: false }, c.req.url, c.get('userId')
        ))
        return c.json({ items })
    })

    app.get('/gallery/candidates', (c) => {
        const namespace = c.get('namespace')
        const parsed = candidatesQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query' }, 400)
        }
        const query = parsed.data.q?.trim() ?? ''
        const limit = parsed.data.limit ?? 40

        // A pasted share link finds its report, in the gallery or not.
        const token = SHARE_LINK.exec(query)?.[1]
        const found = token ? reports.getShareByToken(token) : null
        const byLink = found ? reports.getReportByNamespace(found.reportId, namespace) : null
        const list = token
            ? (byLink ? [byLink] : [])
            : reports.listGalleryCandidates(namespace, {
                query,
                limit,
                since: parsed.data.since ?? null,
                until: parsed.data.until ?? null,
                before: parsed.data.beforeAt !== undefined && parsed.data.beforeId
                    ? { at: parsed.data.beforeAt, id: parsed.data.beforeId }
                    : null
            })

        return c.json({
            candidates: list.map((report) => ({
                reportId: report.id,
                title: report.title,
                status: report.status,
                createdAt: report.createdAt,
                updatedAt: report.updatedAt,
                lead: leadOf(report.markdown, 90),
                keyStat: keyStatOf(report.markdown),
                inGallery: reports.getGalleryEntry(report.id) !== null
            }))
        })
    })

    /**
     * How the reports not on the wall spread over time, in quarter hours: the browser sums them into its own local
     * days (daylight saving and half-hour zones included) for the time strip.
     */
    app.get('/gallery/candidates/buckets', (c) => {
        const parsed = candidateBucketsQuerySchema.safeParse(c.req.query())
        if (!parsed.success) {
            return c.json({ error: 'Invalid query' }, 400)
        }
        const buckets = reports.countGalleryCandidatesByBucket(c.get('namespace'), {
            query: parsed.data.q ?? null,
            since: parsed.data.since ?? null,
            until: parsed.data.until ?? null
        })
        return c.json({ buckets })
    })

    /** A report seen by its share link (a chat turn's report): is it on the wall? */
    app.get('/gallery/by-token/:token', (c) => {
        const namespace = c.get('namespace')
        const share = reports.getShareByToken(c.req.param('token'))
        const report = share ? reports.getReportByNamespace(share.reportId, namespace) : null
        if (!report) {
            return c.json({ error: 'Report not found' }, 404)
        }
        const entry = reports.getGalleryEntry(report.id)
        return c.json({ reportId: report.id, inGallery: entry !== null, starred: entry?.starredAt != null })
    })

    app.put('/gallery/:reportId', async (c) => {
        const namespace = c.get('namespace')
        const report = reports.getReportByNamespace(c.req.param('reportId'), namespace)
        if (!report) {
            return c.json({ error: 'Report not found' }, 404)
        }
        const parsed = putEntrySchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const isNew = reports.getGalleryEntry(report.id) === null
        const days = parsed.data.expiresInDays !== undefined
            ? parsed.data.expiresInDays
            : isNew ? DEFAULT_GALLERY_DAYS : undefined
        const entry = reports.putGalleryEntry({
            reportId: report.id,
            namespace,
            expiresAt: days === undefined ? undefined : days === null ? null : Date.now() + days * DAY_MS,
            starred: parsed.data.starred
        })
        const full = reports.getReportByNamespace(report.id, namespace) ?? report
        return c.json({ item: itemFor(full, entry, c.req.url, c.get('userId')) }, isNew ? 201 : 200)
    })

    app.delete('/gallery/:reportId', (c) => {
        const removed = reports.removeGalleryEntry(c.req.param('reportId'), c.get('namespace'))
        return removed ? c.json({ ok: true }) : c.json({ error: 'Not in the gallery' }, 404)
    })

    return app
}
