/**
 * Which reports are worth keeping, said in one place: a handover, one that was starred or stood in the gallery, or one with
 * an answer of the user that was not taken back. The backup takes their attachments; the cleanup leaves them alone.
 */
import type { Database } from 'bun:sqlite'

const has = (db: Database, table: string) => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)

/** SQL that gives the ids of the useful reports, for `id IN (…)`. */
export const usefulReports = (db: Database): string => [
    "SELECT id FROM reports WHERE json_valid(metadata) AND json_extract(metadata, '$.handoff') IS NOT NULL",
    has(db, 'report_gallery') ? 'SELECT report_id FROM report_gallery' : '',
    has(db, 'report_ask_answers') ? 'SELECT report_id FROM report_ask_answers WHERE withdrawn_at IS NULL' : '',
].filter(Boolean).join(' UNION ')
