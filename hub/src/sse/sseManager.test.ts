import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { createEventsRoutes } from '../web/routes/events'
import { SSEManager } from './sseManager'
import type { SyncEvent } from '../sync/syncEngine'
import { VisibilityTracker } from '../visibility/visibilityTracker'

describe('SSEManager namespace filtering', () => {
    it('routes events to matching namespace', () => {
        const manager = new SSEManager(0, new VisibilityTracker())
        const receivedAlpha: SyncEvent[] = []
        const receivedBeta: SyncEvent[] = []

        manager.subscribe({
            id: 'alpha',
            namespace: 'alpha',
            all: true,
            send: (event) => {
                receivedAlpha.push(event)
            },
            sendHeartbeat: () => {}
        })

        manager.subscribe({
            id: 'beta',
            namespace: 'beta',
            all: true,
            send: (event) => {
                receivedBeta.push(event)
            },
            sendHeartbeat: () => {}
        })

        manager.broadcast({ type: 'session-updated', sessionId: 's1', namespace: 'alpha' })

        expect(receivedAlpha).toHaveLength(1)
        expect(receivedBeta).toHaveLength(0)
    })

    it('leaves out what a client said it does not use, for that client only', () => {
        const manager = new SSEManager(0, new VisibilityTracker()), got: Record<string, string[]> = { old: [], v2: [] }
        for (const id of ['old', 'v2']) manager.subscribe({ id, namespace: 'n', all: true, ...(id === 'v2' ? { skip: ['session-updated'] } : {}), send: (event) => { got[id]!.push(event.type) }, sendHeartbeat: () => {} })
        manager.broadcast({ type: 'session-updated', sessionId: 's', namespace: 'n' })
        manager.broadcast({ type: 'session-removed', sessionId: 's', namespace: 'n' })
        expect(got).toEqual({ old: ['session-updated', 'session-removed'], v2: ['session-removed'] })
    })

    it('GET /events: skip names the types; without it nothing is left out', async () => {
        const skipped: unknown[] = [], manager = { subscribe: (o: { skip?: string[] }) => { skipped.push(o.skip) }, unsubscribe: () => {} }
        const app = new Hono().route('/', createEventsRoutes(() => manager as never, () => null, () => null) as never)
        for (const query of ['?all=true', '?all=true&skip=session-updated', '?skip=session-updated,%20machine-updated,']) {
            const stop = new AbortController(), res = await app.request(new Request(`http://x/events${query}`, { signal: stop.signal }))
            await res.body!.getReader().read()
            stop.abort()
        }
        expect(skipped).toEqual([[], ['session-updated'], ['session-updated', 'machine-updated']])
    })

    it('broadcasts connection-changed to all namespaces', () => {
        const manager = new SSEManager(0, new VisibilityTracker())
        const received: Array<{ id: string; event: SyncEvent }> = []

        manager.subscribe({
            id: 'alpha',
            namespace: 'alpha',
            all: true,
            send: (event) => {
                received.push({ id: 'alpha', event })
            },
            sendHeartbeat: () => {}
        })

        manager.subscribe({
            id: 'beta',
            namespace: 'beta',
            all: true,
            send: (event) => {
                received.push({ id: 'beta', event })
            },
            sendHeartbeat: () => {}
        })

        manager.broadcast({ type: 'connection-changed', data: { status: 'connected' } })

        expect(received).toHaveLength(2)
        expect(received.map((entry) => entry.id).sort()).toEqual(['alpha', 'beta'])
    })

    it('sends toast only to visible connections in a namespace', async () => {
        const manager = new SSEManager(0, new VisibilityTracker())
        const received: Array<{ id: string; event: SyncEvent }> = []

        manager.subscribe({
            id: 'visible',
            namespace: 'alpha',
            all: true,
            visibility: 'visible',
            send: (event) => {
                received.push({ id: 'visible', event })
            },
            sendHeartbeat: () => {}
        })

        manager.subscribe({
            id: 'hidden',
            namespace: 'alpha',
            all: true,
            visibility: 'hidden',
            send: (event) => {
                received.push({ id: 'hidden', event })
            },
            sendHeartbeat: () => {}
        })

        manager.subscribe({
            id: 'other',
            namespace: 'beta',
            all: true,
            visibility: 'visible',
            send: (event) => {
                received.push({ id: 'other', event })
            },
            sendHeartbeat: () => {}
        })

        const toastEvent: Extract<SyncEvent, { type: 'toast' }> = {
            type: 'toast',
            data: {
                title: 'Test',
                body: 'Toast body',
                sessionId: 'session-1',
                url: '/sessions/session-1'
            }
        }

        const delivered = await manager.sendToast('alpha', toastEvent)

        expect(delivered).toBe(1)
        expect(received).toHaveLength(1)
        expect(received[0]?.id).toBe('visible')
    })
})
