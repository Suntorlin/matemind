import type { ClientToServerEvents } from '@matemind/protocol'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { ModelMode, PermissionMode } from '@matemind/protocol/types'
import type { Store, StoredSession } from '../../../store'
import { unlessLocked } from '../../../store/locked'
import type { SyncEvent } from '../../../sync/syncEngine'
import { extractTodoWriteTodosFromMessageContent } from '../../../sync/todos'
import { extractTeamStateFromMessageContent, applyTeamStateDelta } from '../../../sync/teams'
import type { CliSocketWithData } from '../../socketTypes'
import type { AccessErrorReason, AccessResult } from './types'

type SessionAlivePayload = {
    sid: string
    time: number
    thinking?: boolean
    mode?: 'local' | 'remote'
    permissionMode?: PermissionMode
    modelMode?: ModelMode
}

type SessionEndPayload = {
    sid: string
    time: number
}

type ResolveSessionAccess = (sessionId: string) => AccessResult<StoredSession>

type EmitAccessError = (scope: 'session' | 'machine', id: string, reason: AccessErrorReason) => void

type UpdateMetadataHandler = ClientToServerEvents['update-metadata']
type UpdateStateHandler = ClientToServerEvents['update-state']

const messageSchema = z.object({
    sid: z.string(),
    message: z.union([z.string(), z.unknown()]),
    localId: z.string().optional()
})

const updateMetadataSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    metadata: z.unknown()
})

const updateStateSchema = z.object({
    sid: z.string(),
    expectedVersion: z.number().int(),
    agentState: z.unknown().nullable()
})

const updateTeamStateSchema = z.object({
    sid: z.string(),
    teamState: z.unknown().nullable()
})

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Web-only session fields (currently tags and the user-visible name) are not
 * known to old/long-running CLI processes. Their metadata updates are full
 * snapshots, so preserve those fields when an older client omits them.
 * Explicit values, including an empty tags array, still win.
 */
export function preserveWebSessionMetadata(current: unknown, incoming: unknown): unknown {
    if (!isRecord(current) || !isRecord(incoming)) {
        return incoming
    }

    const merged = { ...incoming }
    for (const key of ['tags', 'name', 'claudeSessionId'] as const) {
        if (!Object.prototype.hasOwnProperty.call(incoming, key) && key in current) {
            merged[key] = current[key]
        }
    }
    // v2Line (the session's v2 line identity) belongs to the hub: the CLI's own copy of the metadata may lack it or
    // carry an old one, so the stored value always stands (also when the hub cleared it).
    delete merged.v2Line
    if (current.v2Line !== undefined) merged.v2Line = current.v2Line
    return merged
}

export type SessionHandlersDeps = {
    store: Store
    resolveSessionAccess: ResolveSessionAccess
    emitAccessError: EmitAccessError
    onSessionAlive?: (payload: SessionAlivePayload) => void
    onSessionEnd?: (payload: SessionEndPayload) => void
    onWebappEvent?: (event: SyncEvent) => void
}

export function registerSessionHandlers(socket: CliSocketWithData, deps: SessionHandlersDeps): void {
    const { store, resolveSessionAccess, emitAccessError, onSessionAlive, onSessionEnd, onWebappEvent } = deps

    socket.on('message', (data: unknown) => {
        const parsed = messageSchema.safeParse(data)
        if (!parsed.success) {
            return
        }

        const { sid, localId } = parsed.data
        const raw = parsed.data.message

        const content = typeof raw === 'string'
            ? (() => {
                try {
                    return JSON.parse(raw) as unknown
                } catch {
                    return raw
                }
            })()
            : raw

        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', sid, sessionAccess.reason)
            return
        }
        const session = sessionAccess.value

        // The CLI does not wait for an answer, so a message that cannot be written now is kept until it can.
        store.writes.run(() => store.messages.addMessage(sid, content, localId), (msg) => {
            const told = (updated: boolean) => { if (updated) onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid } }) }

            const todos = extractTodoWriteTodosFromMessageContent(content)
            if (todos) {
                store.writes.run(() => store.sessions.setSessionTodos(sid, todos, msg.createdAt, session.namespace), told)
            }

            const teamDelta = extractTeamStateFromMessageContent(content)
            if (teamDelta) {
                store.writes.run(() => {
                    const existingTeamState = store.sessions.getSession(sid)?.teamState as import('@matemind/protocol/types').TeamState | null | undefined
                    return store.sessions.setSessionTeamState(sid, applyTeamStateDelta(existingTeamState ?? null, teamDelta), msg.createdAt, session.namespace)
                }, told)
            }

            const update = {
                id: randomUUID(),
                seq: msg.seq,
                createdAt: Date.now(),
                body: {
                    t: 'new-message' as const,
                    sid,
                    message: {
                        id: msg.id,
                        seq: msg.seq,
                        createdAt: msg.createdAt,
                        localId: msg.localId,
                        content: msg.content
                    }
                }
            }
            socket.to(`session:${sid}`).emit('update', update)

            // It writes too: the group of the session, facts for the monitor.
            store.writes.run(() => onWebappEvent?.({
                type: 'message-received',
                sessionId: sid,
                message: {
                    id: msg.id,
                    seq: msg.seq,
                    localId: msg.localId,
                    content: msg.content,
                    createdAt: msg.createdAt
                }
            }))
        })
    })

    const handleUpdateMetadata: UpdateMetadataHandler = (data, cb) => {
        const parsed = updateMetadataSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, metadata, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const metadataForStore = preserveWebSessionMetadata(sessionAccess.value.metadata, metadata)
        const result = store.sessions.updateSessionMetadata(
            sid,
            metadataForStore,
            expectedVersion,
            sessionAccess.value.namespace
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, metadata: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, metadata: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    metadata: { version: result.version, value: result.value },
                    agentState: null
                }
            }
            socket.to(`session:${sid}`).emit('update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid } })
        }
    }

    // After an error the CLI sends it again.
    socket.on('update-metadata', (data: Parameters<typeof handleUpdateMetadata>[0], cb: Parameters<typeof handleUpdateMetadata>[1]) => unlessLocked('update-metadata', () => handleUpdateMetadata(data, cb), () => cb({ result: 'error' })))

    const handleUpdateState: UpdateStateHandler = (data, cb) => {
        const parsed = updateStateSchema.safeParse(data)
        if (!parsed.success) {
            cb({ result: 'error' })
            return
        }

        const { sid, agentState, expectedVersion } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            cb({ result: 'error', reason: sessionAccess.reason })
            return
        }

        const result = store.sessions.updateSessionAgentState(
            sid,
            agentState,
            expectedVersion,
            sessionAccess.value.namespace
        )
        if (result.result === 'success') {
            cb({ result: 'success', version: result.version, agentState: result.value })
        } else if (result.result === 'version-mismatch') {
            cb({ result: 'version-mismatch', version: result.version, agentState: result.value })
        } else {
            cb({ result: 'error' })
        }

        if (result.result === 'success') {
            const update = {
                id: randomUUID(),
                seq: Date.now(),
                createdAt: Date.now(),
                body: {
                    t: 'update-session' as const,
                    sid,
                    metadata: null,
                    agentState: { version: result.version, value: agentState }
                }
            }
            socket.to(`session:${sid}`).emit('update', update)
            onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid } })
        }
    }

    // After an error the CLI sends it again.
    socket.on('update-state', (data: Parameters<typeof handleUpdateState>[0], cb: Parameters<typeof handleUpdateState>[1]) => unlessLocked('update-state', () => handleUpdateState(data, cb), () => cb({ result: 'error' })))

    socket.on('update-team-state', (data: unknown) => {
        const parsed = updateTeamStateSchema.safeParse(data)
        if (!parsed.success) {
            return
        }

        const { sid, teamState } = parsed.data
        const sessionAccess = resolveSessionAccess(sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', sid, sessionAccess.reason)
            return
        }

        const { namespace } = sessionAccess.value, now = Date.now()
        store.writes.run(() => store.sessions.setSessionTeamState(sid, teamState, now, namespace), (updated) => {
            if (updated) {
                onWebappEvent?.({ type: 'session-updated', sessionId: sid, data: { sid } })
            }
        })
    })

    socket.on('session-alive', (data: SessionAlivePayload) => {
        if (!data || typeof data.sid !== 'string' || typeof data.time !== 'number') {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        // The next sign of life comes in seconds.
        unlessLocked('session-alive', () => onSessionAlive?.(data))
    })

    socket.on('session-end', (data: SessionEndPayload) => {
        if (!data || typeof data.sid !== 'string' || typeof data.time !== 'number') {
            return
        }
        const sessionAccess = resolveSessionAccess(data.sid)
        if (!sessionAccess.ok) {
            emitAccessError('session', data.sid, sessionAccess.reason)
            return
        }
        store.writes.run(() => onSessionEnd?.(data))
    })
}
