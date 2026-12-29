import { randomUUID } from 'node:crypto'
import type { AttachmentMetadata, DecryptedMessage } from '@matemind/protocol/types'
import type { Server } from 'socket.io'
import type { Store } from '../store'
import type { StoredMessage } from '../store/types'
import { EventPublisher } from './eventPublisher'
import { ownReportTokens } from './turnReports'

/** Closed turns whose own reports are known; about 40 bytes of key and a few tokens each. */
const OWN_REPORT_CACHE_LIMIT = 5000

export class MessageService {
    private readonly ownReportCache = new Map<string, string[]>()

    constructor(
        private readonly store: Store,
        private readonly io: Server,
        private readonly publisher: EventPublisher
    ) {
    }

    getMessagesPage(sessionId: string, options: { limit: number; beforeSeq: number | null }): {
        messages: DecryptedMessage[]
        page: {
            limit: number
            beforeSeq: number | null
            nextBeforeSeq: number | null
            hasMore: boolean
        }
    } {
        const stored = this.store.messages.getMessages(sessionId, options.limit, options.beforeSeq ?? undefined)
        const messages: DecryptedMessage[] = stored.map((message) => ({
            id: message.id,
            seq: message.seq,
            localId: message.localId,
            content: message.content,
            createdAt: message.createdAt
        }))

        let oldestSeq: number | null = null
        for (const message of messages) {
            if (typeof message.seq !== 'number') continue
            if (oldestSeq === null || message.seq < oldestSeq) {
                oldestSeq = message.seq
            }
        }

        const nextBeforeSeq = oldestSeq
        const hasMore = nextBeforeSeq !== null
            && this.store.messages.getMessages(sessionId, 1, nextBeforeSeq).length > 0

        return {
            messages,
            page: {
                limit: options.limit,
                beforeSeq: options.beforeSeq,
                nextBeforeSeq,
                hasMore
            }
        }
    }

    getMessagesAfter(sessionId: string, options: { afterSeq: number; limit: number }): DecryptedMessage[] {
        const stored = this.store.messages.getMessagesAfter(sessionId, options.afterSeq, options.limit)
        return stored.map((message) => ({
            id: message.id,
            seq: message.seq,
            localId: message.localId,
            content: message.content,
            createdAt: message.createdAt
        }))
    }

    getConversationTurnsPage(sessionId: string, options: { limit: number; beforeTurnIndex: number | null }): {
        turns: Array<{
            id: string
            sessionId: string
            turnIndex: number
            status: 'open' | 'closed'
            userMessageId: string | null
            userSeq: number | null
            agentStartSeq: number | null
            agentEndSeq: number | null
            messageCount: number
            userPreview: string | null
            assistantPreview: string | null
            createdAt: number
            updatedAt: number
            /** The reports this turn created or updated among the links its reply names. */
            reportTokens: string[]
        }>
        page: {
            limit: number
            beforeTurnIndex: number | null
            nextBeforeTurnIndex: number | null
            hasMore: boolean
        }
    } {
        const stored = this.store.turns.getTurns(sessionId, options.limit, options.beforeTurnIndex ?? undefined)
        // A closed turn's own reports do not change, so they are worked out once; only new turns read messages.
        const cacheKey = (turn: { id: string; updatedAt: number }) => `${turn.id}:${turn.updatedAt}`
        const pending = stored.filter((turn) => turn.status !== 'closed' || !this.ownReportCache.has(cacheKey(turn)))
        const fresh = ownReportTokens(stored, {
            toolResults: (fromSeq, toSeq) => this.store.messages.getReportToolResults(sessionId, fromSeq, toSeq),
            reportOfToken: (token) => {
                const share = this.store.reports.getShareByToken(token)
                const report = share ? this.store.reports.getReport(share.reportId) : null
                return report ? { id: report.id, createdAt: report.createdAt } : null
            }
        }, new Set(pending.map((turn) => turn.id)))
        for (const turn of pending) {
            if (turn.status !== 'closed') continue
            this.ownReportCache.set(cacheKey(turn), fresh.get(turn.id) ?? [])
            if (this.ownReportCache.size > OWN_REPORT_CACHE_LIMIT) {
                const oldest = this.ownReportCache.keys().next().value
                if (oldest !== undefined) this.ownReportCache.delete(oldest)
            }
        }
        const own = (turn: { id: string; updatedAt: number }) => fresh.get(turn.id) ?? this.ownReportCache.get(cacheKey(turn)) ?? []
        const turns = stored.map((turn) => ({
            id: turn.id,
            sessionId: turn.sessionId,
            turnIndex: turn.turnIndex,
            status: turn.status,
            userMessageId: turn.userMessageId,
            userSeq: turn.userSeq,
            agentStartSeq: turn.agentStartSeq,
            agentEndSeq: turn.agentEndSeq,
            messageCount: turn.messageCount,
            userPreview: turn.userPreview,
            assistantPreview: turn.assistantPreview,
            createdAt: turn.createdAt,
            updatedAt: turn.updatedAt,
            reportTokens: own(turn)
        }))

        let oldestTurnIndex: number | null = null
        for (const turn of turns) {
            if (oldestTurnIndex === null || turn.turnIndex < oldestTurnIndex) {
                oldestTurnIndex = turn.turnIndex
            }
        }

        const nextBeforeTurnIndex = oldestTurnIndex
        const hasMore = nextBeforeTurnIndex !== null
            && this.store.turns.getTurns(sessionId, 1, nextBeforeTurnIndex).length > 0

        return {
            turns,
            page: {
                limit: options.limit,
                beforeTurnIndex: options.beforeTurnIndex,
                nextBeforeTurnIndex,
                hasMore
            }
        }
    }

    getConversationTurnMessagesPage(
        sessionId: string,
        turnId: string,
        options: { limit: number; beforeSeq: number | null }
    ): {
        turn: {
            id: string
            sessionId: string
            turnIndex: number
            status: 'open' | 'closed'
            userMessageId: string | null
            userSeq: number | null
            agentStartSeq: number | null
            agentEndSeq: number | null
            messageCount: number
            userPreview: string | null
            assistantPreview: string | null
            createdAt: number
            updatedAt: number
        }
        messages: DecryptedMessage[]
        page: {
            limit: number
            beforeSeq: number | null
            nextBeforeSeq: number | null
            hasMore: boolean
            startSeq: number | null
            endSeq: number | null
        }
    } | null {
        const stored = this.store.turns.getTurnMessagesPage(sessionId, turnId, options)
        if (!stored) {
            return null
        }

        const messages: DecryptedMessage[] = stored.messages.map((message) => ({
            id: message.id,
            seq: message.seq,
            localId: message.localId,
            content: message.content,
            createdAt: message.createdAt
        }))

        return {
            turn: {
                id: stored.turn.id,
                sessionId: stored.turn.sessionId,
                turnIndex: stored.turn.turnIndex,
                status: stored.turn.status,
                userMessageId: stored.turn.userMessageId,
                userSeq: stored.turn.userSeq,
                agentStartSeq: stored.turn.agentStartSeq,
                agentEndSeq: stored.turn.agentEndSeq,
                messageCount: stored.turn.messageCount,
                userPreview: stored.turn.userPreview,
                assistantPreview: stored.turn.assistantPreview,
                createdAt: stored.turn.createdAt,
                updatedAt: stored.turn.updatedAt
            },
            messages,
            page: stored.page
        }
    }

    /**
     * A line from Matemind in the session's timeline (an agent event, like the CLI's own "账号已核验" note). It is shown
     * on the page only: the session's agent never reads it as input.
     */
    addEventMessage(sessionId: string, text: string): void {
        const msg = this.store.messages.addMessage(sessionId, {
            role: 'agent',
            content: { id: randomUUID(), type: 'event', data: { type: 'message', message: text } }
        })
        this.publisher.emit({
            type: 'message-received',
            sessionId,
            message: { id: msg.id, seq: msg.seq, localId: msg.localId, content: msg.content, createdAt: msg.createdAt }
        })
    }

    async sendMessage(
        sessionId: string,
        payload: {
            text: string
            localId?: string | null
            attachments?: AttachmentMetadata[]
            sentFrom?: 'telegram-bot' | 'webapp'
            meta?: Record<string, unknown>
        }
    ): Promise<void> {
        const sentFrom = payload.sentFrom ?? 'webapp'

        const content = {
            role: 'user',
            content: {
                type: 'text',
                text: payload.text,
                attachments: payload.attachments
            },
            meta: {
                ...payload.meta,
                sentFrom
            }
        }

        const msg = this.store.messages.addMessage(sessionId, content, payload.localId ?? undefined)
        // The start context of a v2 session is no turn of its own: it goes with the first words (withStart).
        if (payload.meta?.source !== 'status-pack') this.emitToCli(sessionId, this.withStart(sessionId, msg))

        this.publisher.emit({
            type: 'message-received',
            sessionId,
            message: {
                id: msg.id,
                seq: msg.seq,
                localId: msg.localId,
                content: msg.content,
                createdAt: msg.createdAt
            }
        })
    }

    private emitToCli(sessionId: string, msg: StoredMessage): void {
        this.io.of('/cli').to(`session:${sessionId}`).emit('update', {
            id: msg.id,
            seq: msg.seq,
            createdAt: msg.createdAt,
            body: {
                t: 'new-message' as const,
                sid: sessionId,
                message: { id: msg.id, seq: msg.seq, createdAt: msg.createdAt, localId: msg.localId, content: msg.content }
            }
        })
    }

    /**
     * The first words of a session, with its start context (meta.source status-pack: identity and rules beside it, notes and handoff in
     * it) in front. One message, so none comes without the other: by itself the context was lost before the CLI listened,
     * and when it arrived, Claude took it for a turn, looked its work up and did it, while the words waited.
     * Only what goes to the CLI: in the store and on the page they stay two. A round sent again has it again.
     */
    private withStart(sessionId: string, msg: StoredMessage): StoredMessage {
        type Words = { content?: { text?: string }; meta?: { appendSystemPrompt?: string; round?: { roundId?: string } } }
        const words = msg.content as Words
        const start = this.store.messages.startContext(sessionId, msg.seq, words.meta?.round?.roundId ?? null)?.content as Words | undefined
        if (!start?.content?.text) return msg
        const prompt = words.meta?.appendSystemPrompt ?? start.meta?.appendSystemPrompt
        return { ...msg, content: { ...words, content: { ...words.content, text: `${start.content.text}\n\n---\n\n${words.content?.text ?? ''}` }, meta: { ...words.meta, ...(prompt ? { appendSystemPrompt: prompt } : {}) } } }
    }
}
