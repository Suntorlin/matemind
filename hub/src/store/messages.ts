import type { Database } from 'bun:sqlite'
import { rewritten, tellChange } from '../v2/kernel/changes'
import { randomUUID } from 'node:crypto'

import { blobsOf } from '../blobs/blobStore'
import { storeMedia } from '../blobs/messageMedia'
import type { StoredMessage } from './types'
import { safeJsonParse } from './json'
import { appendMessageToConversationTurns, rebuildSessionConversationTurns } from './turns'

type DbMessageRow = {
    id: string
    session_id: string
    content: string
    created_at: number
    seq: number
    local_id: string | null
}

function toStoredMessage(row: DbMessageRow): StoredMessage {
    return {
        id: row.id,
        sessionId: row.session_id,
        content: safeJsonParse(row.content),
        createdAt: row.created_at,
        seq: row.seq,
        localId: row.local_id
    }
}

export function addMessage(
    db: Database,
    sessionId: string,
    content: unknown,
    localId?: string
): StoredMessage {
    const now = Date.now()

    if (localId) {
        const existing = db.prepare(
            'SELECT * FROM messages WHERE session_id = ? AND local_id = ? LIMIT 1'
        ).get(sessionId, localId) as DbMessageRow | undefined
        if (existing) {
            return toStoredMessage(existing)
        }
    }

    // Before the transaction: the files are there when the row that names them is.
    const blobs = blobsOf(db)
    const json = JSON.stringify(blobs ? storeMedia(content, blobs) : content)

    db.exec('BEGIN IMMEDIATE')
    try {

        const msgSeqRow = db.prepare(
            'SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM messages WHERE session_id = ?'
        ).get(sessionId) as { nextSeq: number }
        const msgSeq = msgSeqRow.nextSeq

        const id = randomUUID()

        db.prepare(`
            INSERT INTO messages (
                id, session_id, content, created_at, seq, local_id
            ) VALUES (
                @id, @session_id, @content, @created_at, @seq, @local_id
            )
        `).run({
            id,
            session_id: sessionId,
            content: json,
            created_at: now,
            seq: msgSeq,
            local_id: localId ?? null
        })

        const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as DbMessageRow | undefined
        if (!row) {
            throw new Error('Failed to create message')
        }

        const stored = toStoredMessage(row)
        appendMessageToConversationTurns(db, stored)

        db.exec('COMMIT')
        return stored
    } catch (error) {
        db.exec('ROLLBACK')
        throw error
    }
}

export function getMessage(db: Database, sessionId: string, id: string): StoredMessage | null {
    const row = db.prepare('SELECT * FROM messages WHERE id = ? AND session_id = ?').get(id, sessionId) as DbMessageRow | null
    return row ? toStoredMessage(row) : null
}

export function getMessages(
    db: Database,
    sessionId: string,
    limit: number = 200,
    beforeSeq?: number
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200

    const rows = (beforeSeq !== undefined && beforeSeq !== null && Number.isFinite(beforeSeq))
        ? db.prepare(
            'SELECT * FROM messages WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?'
        ).all(sessionId, beforeSeq, safeLimit) as DbMessageRow[]
        : db.prepare(
            'SELECT * FROM messages WHERE session_id = ? ORDER BY seq DESC LIMIT ?'
        ).all(sessionId, safeLimit) as DbMessageRow[]

    return rows.reverse().map(toStoredMessage)
}

/**
 * The start context of a session (meta.source status-pack), for a message at `seq`: null when there is none, or when somebody spoke in
 * between. The same round sent before does not count.
 */
export function getStartContext(db: Database, sessionId: string, seq: number, roundId: string | null): StoredMessage | null {
    const first = db.prepare("SELECT * FROM messages WHERE session_id = ? AND seq < ? AND json_extract(content, '$.role') = 'user' ORDER BY seq LIMIT 1").get(sessionId, seq) as DbMessageRow | null
    if (!first) return null
    const start = toStoredMessage(first)
    if ((start.content as { meta?: { source?: unknown } } | null)?.meta?.source !== 'status-pack') return null
    const spoke = db.prepare("SELECT 1 FROM messages WHERE session_id = ? AND seq > ? AND seq < ? AND json_extract(content, '$.role') = 'user' AND (? IS NULL OR json_extract(content, '$.meta.round.roundId') IS NOT ?) LIMIT 1").get(sessionId, first.seq, seq, roundId, roundId)
    return spoke ? null : start
}

export function getMessagesAfter(
    db: Database,
    sessionId: string,
    afterSeq: number,
    limit: number = 200
): StoredMessage[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(200, limit)) : 200
    const safeAfterSeq = Number.isFinite(afterSeq) ? afterSeq : 0

    const rows = db.prepare(
        'SELECT * FROM messages WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?'
    ).all(sessionId, safeAfterSeq, safeLimit) as DbMessageRow[]

    return rows.map(toStoredMessage)
}

export function getMaxSeq(db: Database, sessionId: string): number {
    const row = db.prepare(
        'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM messages WHERE session_id = ?'
    ).get(sessionId) as { maxSeq: number } | undefined
    return row?.maxSeq ?? 0
}

export function mergeSessionMessages(
    db: Database,
    fromSessionId: string,
    toSessionId: string
): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
    if (fromSessionId === toSessionId) {
        return { moved: 0, oldMaxSeq: 0, newMaxSeq: 0 }
    }

    const oldMaxSeq = getMaxSeq(db, fromSessionId)
    const newMaxSeq = getMaxSeq(db, toSessionId)

    db.exec('BEGIN IMMEDIATE')
    try {

        if (newMaxSeq > 0 && oldMaxSeq > 0) {
            db.prepare(
                'UPDATE messages SET seq = seq + ? WHERE session_id = ?'
            ).run(oldMaxSeq, toSessionId)
        }

        const collisions = db.prepare(`
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
            INTERSECT
            SELECT local_id FROM messages
            WHERE session_id = ? AND local_id IS NOT NULL
        `).all(toSessionId, fromSessionId) as Array<{ local_id: string }>

        if (collisions.length > 0) {
            const localIds = collisions.map((row) => row.local_id)
            const placeholders = localIds.map(() => '?').join(', ')
            db.prepare(
                `UPDATE messages SET local_id = NULL WHERE session_id = ? AND local_id IN (${placeholders})`
            ).run(fromSessionId, ...localIds)
        }

        const result = db.prepare(
            'UPDATE messages SET session_id = ? WHERE session_id = ?'
        ).run(toSessionId, fromSessionId)

        rebuildSessionConversationTurns(db, fromSessionId)
        rebuildSessionConversationTurns(db, toSessionId)

        db.exec('COMMIT')
        return { moved: result.changes, oldMaxSeq, newMaxSeq }
    } catch (error) {
        db.exec('ROLLBACK')
        throw error
    }
}

export function copySessionMessages(
    db: Database,
    fromSessionId: string,
    toSessionId: string
): { copied: number; oldMaxSeq: number; newMaxSeq: number } {
    if (fromSessionId === toSessionId) {
        return { copied: 0, oldMaxSeq: 0, newMaxSeq: getMaxSeq(db, toSessionId) }
    }

    const oldMaxSeq = getMaxSeq(db, fromSessionId)
    const newMaxSeq = getMaxSeq(db, toSessionId)

    if (oldMaxSeq <= 0) {
        return { copied: 0, oldMaxSeq, newMaxSeq }
    }

    db.exec('BEGIN IMMEDIATE')
    try {

        if (newMaxSeq > 0) {
            db.prepare(
                'UPDATE messages SET seq = seq + ? WHERE session_id = ?'
            ).run(oldMaxSeq, toSessionId)
        }

        const result = db.prepare(`
            INSERT INTO messages (id, session_id, content, created_at, seq, local_id)
            SELECT
                lower(hex(randomblob(16))),
                @to_session_id,
                content,
                created_at,
                seq,
                NULL
            FROM messages
            WHERE session_id = @from_session_id
            ORDER BY seq ASC
        `).run({
            to_session_id: toSessionId,
            from_session_id: fromSessionId
        })
        // New rows, but with old times: they can lie in a round that is over.
        tellChange(db, rewritten('messages'))

        rebuildSessionConversationTurns(db, toSessionId)

        db.exec('COMMIT')
        return { copied: result.changes, oldMaxSeq, newMaxSeq }
    } catch (error) {
        db.exec('ROLLBACK')
        throw error
    }
}

/** Messages with seq in [fromSeq, toSeq] that may hold a report_create or report_update result. */
export function getReportToolResults(
    db: Database,
    sessionId: string,
    fromSeq: number,
    toSeq: number
): Array<{ seq: number; content: string }> {
    return db.prepare(
        "SELECT seq, content FROM messages WHERE session_id = ? AND seq >= ? AND seq <= ? AND (content LIKE '%Report created: %' OR content LIKE '%Report updated: %') ORDER BY seq ASC"
    ).all(sessionId, fromSeq, toSeq) as Array<{ seq: number; content: string }>
}
