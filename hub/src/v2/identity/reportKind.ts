/**
 * Report kind rule (ARCHITECTURE: ReportSummary.kind).
 *
 * 1. metadata.reportKind set to 'delivery' or 'material' wins (explicit tag; the migration writes it).
 *    The key is reportKind because v1 metadata already uses `kind` for other things (avatar-watch, dashboard …).
 * 2. Otherwise a report with a line source is a delivery: its session is bound to a line, a
 *    delivery points at it (deliveries.report_id), or it came from a v1 session (metadata.v1.sessionId).
 * 3. Otherwise it is material: what the user gave, turned into a report, with no line behind it.
 * Migrated v1 reports are all tagged delivery: v1 reports were all written by sessions (report_create).
 */
export type ReportKind = 'delivery' | 'material'

export function reportKind(explicit: unknown, hasLineSource: boolean): ReportKind {
    if (explicit === 'delivery' || explicit === 'material') return explicit
    return hasLineSource ? 'delivery' : 'material'
}

/** The same rule as SQL over `reports r` with `b` = latest line binding of r.session_id (may be NULL). */
export const REPORT_KIND_SQL = `CASE
    WHEN json_extract(CASE WHEN json_valid(r.metadata) THEN r.metadata END, '$.reportKind') IN ('delivery','material')
        THEN json_extract(r.metadata, '$.reportKind')
    WHEN b.line_id IS NOT NULL
        OR json_extract(CASE WHEN json_valid(r.metadata) THEN r.metadata END, '$.v1.sessionId') IS NOT NULL
        OR EXISTS (SELECT 1 FROM deliveries d WHERE d.report_id = r.id)
        THEN 'delivery'
    ELSE 'material' END`
