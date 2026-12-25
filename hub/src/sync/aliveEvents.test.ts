import { describe, expect, it } from 'bun:test'
import type { SyncEvent } from '@matemind/protocol/types'
import { Store } from '../store'
import type { EventPublisher } from './eventPublisher'
import { MachineCache } from './machineCache'
import { SessionCache } from './sessionCache'

function createPublisher(events: SyncEvent[]): EventPublisher {
    return {
        emit: (event: SyncEvent) => {
            events.push(event)
        }
    } as unknown as EventPublisher
}

describe('alive incremental events', () => {
    it('includes active=true in session alive updates', () => {
        const store = new Store(':memory:')
        const events: SyncEvent[] = []
        const cache = new SessionCache(store, createPublisher(events))

        const session = cache.getOrCreateSession(
            'session-alive-test',
            { path: '/tmp/project', host: 'localhost' },
            { requests: {}, completedRequests: {} },
            'default'
        )

        events.length = 0
        cache.handleSessionAlive({ sid: session.id, time: Date.now(), thinking: false })

        const update = events.find((event) => event.type === 'session-updated')
        expect(update).toBeDefined()
        if (!update || update.type !== 'session-updated') {
            return
        }

        expect(update.data).toEqual(expect.objectContaining({ active: true }))
    })

    it('reports the start and the end of a busy stretch with the reported times', () => {
        const store = new Store(':memory:')
        const cache = new SessionCache(store, createPublisher([]))
        const session = cache.getOrCreateSession('session-busy-test', { path: '/tmp/project', host: 'localhost' }, null, 'default')
        const seen: Array<[string, number]> = []
        cache.setBusyListener((_sessionId, event, at) => seen.push([event, at]))
        const t0 = Date.now() - 10_000

        cache.handleSessionAlive({ sid: session.id, time: t0, thinking: false })
        cache.handleSessionAlive({ sid: session.id, time: t0 + 2_000, thinking: true })
        cache.handleSessionAlive({ sid: session.id, time: t0 + 4_000, thinking: true })
        cache.handleSessionAlive({ sid: session.id, time: t0 + 6_000, thinking: false })
        cache.handleSessionAlive({ sid: session.id, time: t0 + 7_000, thinking: true })
        cache.handleSessionEnd({ sid: session.id, time: t0 + 9_000 })

        expect(seen).toEqual([['start', t0 + 2_000], ['end', t0 + 6_000], ['start', t0 + 7_000], ['end', t0 + 9_000]])
    })

    it('emits full active machine object on machine alive', () => {
        const store = new Store(':memory:')
        const events: SyncEvent[] = []
        const cache = new MachineCache(store, createPublisher(events))

        const machine = cache.getOrCreateMachine(
            'machine-alive-test',
            { host: 'localhost', platform: 'linux', happyCliVersion: '0.1.0' },
            null,
            'default'
        )

        events.length = 0
        cache.handleMachineAlive({ machineId: machine.id, time: Date.now() })

        const update = events.find((event) => event.type === 'machine-updated')
        expect(update).toBeDefined()
        if (!update || update.type !== 'machine-updated') {
            return
        }

        expect(update.data).toEqual(expect.objectContaining({ id: machine.id, active: true }))
    })
})
