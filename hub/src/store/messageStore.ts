import type { Database } from 'bun:sqlite'

import { blobsOf } from '../blobs/blobStore'
import { mediaAt, type FoundMedia } from '../blobs/messageMedia'
import type { StoredMessage } from './types'
import { addMessage, copySessionMessages, getMessage, getMessages, getMessagesAfter, getReportToolResults, getStartContext, mergeSessionMessages } from './messages'

export class MessageStore {
    private readonly db: Database

    constructor(db: Database) {
        this.db = db
    }

    addMessage(sessionId: string, content: unknown, localId?: string): StoredMessage {
        return addMessage(this.db, sessionId, content, localId)
    }

    /** Picture n of a message of this session. null: no such message or picture. */
    getMedia(sessionId: string, messageId: string, n: number): FoundMedia | null {
        const message = getMessage(this.db, sessionId, messageId)
        return message ? mediaAt(message.content, n, blobsOf(this.db)) : null
    }

    getMessages(sessionId: string, limit: number = 200, beforeSeq?: number): StoredMessage[] {
        return getMessages(this.db, sessionId, limit, beforeSeq)
    }

    getMessagesAfter(sessionId: string, afterSeq: number, limit: number = 200): StoredMessage[] {
        return getMessagesAfter(this.db, sessionId, afterSeq, limit)
    }

    startContext(sessionId: string, seq: number, roundId: string | null): StoredMessage | null {
        return getStartContext(this.db, sessionId, seq, roundId)
    }

    getReportToolResults(sessionId: string, fromSeq: number, toSeq: number): Array<{ seq: number; content: string }> {
        return getReportToolResults(this.db, sessionId, fromSeq, toSeq)
    }

    mergeSessionMessages(fromSessionId: string, toSessionId: string): { moved: number; oldMaxSeq: number; newMaxSeq: number } {
        return mergeSessionMessages(this.db, fromSessionId, toSessionId)
    }

    copySessionMessages(fromSessionId: string, toSessionId: string): { copied: number; oldMaxSeq: number; newMaxSeq: number } {
        return copySessionMessages(this.db, fromSessionId, toSessionId)
    }
}
