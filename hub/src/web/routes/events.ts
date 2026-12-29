import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { SSEManager } from '../../sse/sseManager'
import type { SyncEngine } from '../../sync/syncEngine'
import type { VisibilityState } from '../../visibility/visibilityTracker'
import type { VisibilityTracker } from '../../visibility/visibilityTracker'
import type { WebAppEnv } from '../middleware/auth'
import { messageForWeb } from '../messageMedia'
import { requireSession } from './guards'

function parseOptionalId(value: string | undefined): string | null {
    if (!value) {
        return null
    }
    return value.trim() ? value : null
}

function parseBoolean(value: string | undefined): boolean {
    if (!value) {
        return false
    }
    return value === 'true' || value === '1'
}

function parseVisibility(value: string | undefined): VisibilityState {
    return value === 'visible' ? 'visible' : 'hidden'
}

const visibilitySchema = z.object({
    subscriptionId: z.string().min(1),
    visibility: z.enum(['visible', 'hidden'])
})

const subscriptionUpdateSchema = z.object({
    subscriptionId: z.string().min(1),
    all: z.boolean().optional(),
    sessionId: z.string().min(1).nullable().optional(),
    machineId: z.string().min(1).nullable().optional(),
    groupId: z.string().min(1).nullable().optional()
})

export function createEventsRoutes(
    getSseManager: () => SSEManager | null,
    getSyncEngine: () => SyncEngine | null,
    getVisibilityTracker: () => VisibilityTracker | null
): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/events', (c) => {
        const manager = getSseManager()
        if (!manager) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const query = c.req.query()
        const all = parseBoolean(query.all)
        const sessionId = parseOptionalId(query.sessionId)
        const machineId = parseOptionalId(query.machineId)
        const groupId = parseOptionalId(query.groupId)
        const subscriptionId = randomUUID()
        const visibility = parseVisibility(query.visibility)
        // Each session tells every ten seconds that it is alive (session-updated): with 40 of them four events a second for every
        // tab. Only a client that says so goes without; an old page in a browser cache still lives on them.
        const skip = (query.skip ?? '').split(',').map((type) => type.trim()).filter(Boolean)
        const namespace = c.get('namespace')
        let resolvedSessionId = sessionId

        if (sessionId || machineId || groupId) {
            const engine = getSyncEngine()
            if (!engine) {
                return c.json({ error: 'Not connected' }, 503)
            }
            if (sessionId) {
                const sessionResult = requireSession(c, engine, sessionId)
                if (sessionResult instanceof Response) {
                    return sessionResult
                }
                resolvedSessionId = sessionResult.sessionId
            }
            if (machineId) {
                const machine = engine.getMachine(machineId)
                if (!machine) {
                    return c.json({ error: 'Machine not found' }, 404)
                }
                if (machine.namespace !== namespace) {
                    return c.json({ error: 'Machine access denied' }, 403)
                }
            }
            if (groupId) {
                const group = engine.getGroupByNamespace(groupId, namespace)
                if (!group) {
                    return c.json({ error: 'Group not found' }, 404)
                }
            }
        }

        return streamSSE(c, async (stream) => {
            manager.subscribe({
                id: subscriptionId,
                namespace,
                all,
                sessionId: resolvedSessionId,
                machineId,
                groupId,
                visibility,
                skip,
                send: (event) => stream.writeSSE({ data: JSON.stringify(event.type === 'message-received' ? { ...event, message: messageForWeb(event.sessionId, event.message) } : event) }),
                sendHeartbeat: async () => {
                    await stream.writeSSE({
                        data: JSON.stringify({
                            type: 'heartbeat',
                            namespace,
                            data: {
                                timestamp: Date.now()
                            }
                        })
                    })
                }
            })

            await stream.writeSSE({
                data: JSON.stringify({
                    type: 'connection-changed',
                    data: {
                        status: 'connected',
                        subscriptionId
                    }
                })
            })

            await new Promise<void>((resolve) => {
                const done = () => resolve()
                c.req.raw.signal.addEventListener('abort', done, { once: true })
                stream.onAbort(done)
            })

            manager.unsubscribe(subscriptionId)
        })
    })

    app.post('/visibility', async (c) => {
        const tracker = getVisibilityTracker()
        if (!tracker) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const json = await c.req.json().catch(() => null)
        const parsed = visibilitySchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const updated = tracker.setVisibility(parsed.data.subscriptionId, namespace, parsed.data.visibility)
        if (!updated) {
            return c.json({ error: 'Subscription not found' }, 404)
        }

        return c.json({ ok: true })
    })

    app.post('/events/subscription', async (c) => {
        const manager = getSseManager()
        if (!manager) {
            return c.json({ error: 'Not connected' }, 503)
        }

        const json = await c.req.json().catch(() => null)
        const parsed = subscriptionUpdateSchema.safeParse(json)
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        let resolvedSessionId: string | null | undefined = parsed.data.sessionId
        const machineId = parsed.data.machineId
        const groupId = parsed.data.groupId

        if (resolvedSessionId || machineId || groupId) {
            const engine = getSyncEngine()
            if (!engine) {
                return c.json({ error: 'Not connected' }, 503)
            }
            if (resolvedSessionId) {
                const sessionResult = requireSession(c, engine, resolvedSessionId)
                if (sessionResult instanceof Response) {
                    return sessionResult
                }
                resolvedSessionId = sessionResult.sessionId
            }
            if (machineId) {
                const machine = engine.getMachine(machineId)
                if (!machine) {
                    return c.json({ error: 'Machine not found' }, 404)
                }
                if (machine.namespace !== namespace) {
                    return c.json({ error: 'Machine access denied' }, 403)
                }
            }
            if (groupId) {
                const group = engine.getGroupByNamespace(groupId, namespace)
                if (!group) {
                    return c.json({ error: 'Group not found' }, 404)
                }
            }
        }

        const updated = manager.updateSubscription(parsed.data.subscriptionId, namespace, {
            all: parsed.data.all,
            sessionId: resolvedSessionId,
            machineId,
            groupId
        })
        if (!updated) {
            return c.json({ error: 'Subscription not found' }, 404)
        }

        return c.json({ ok: true })
    })

    return app
}
