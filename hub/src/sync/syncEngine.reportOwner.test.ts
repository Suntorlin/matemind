import { afterEach, describe, expect, it } from 'bun:test'
import type { Server } from 'socket.io'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from './syncEngine'

const cleanups: Array<() => void> = []
afterEach(() => {
    for (const stop of cleanups.splice(0)) stop()
})

function setup() {
    const store = new Store(':memory:')
    const sseManager = new SSEManager(0, new VisibilityTracker())
    const engine = new SyncEngine(store, {} as Server, new RpcRegistry(), sseManager)
    cleanups.push(() => { engine.stop(); sseManager.stop() })
    const newSession = (tag: string) => store.sessions.getOrCreateSession(tag, { path: '/repo', host: 'vm', flavor: 'claude', name: 'Worker' }, null, 'default')
    const merge = (from: string, to: string) =>
        (engine as unknown as { mergeSessions: (from: string, to: string, ns: string) => Promise<void> }).mergeSessions(from, to, 'default')
    return { store, newSession, merge }
}

describe('report owner across a session merge (account switch)', () => {
    it('the reports of the old session move to the new one; they used to lose their owner', async () => {
        const t = setup()
        const old = t.newSession('worker-claude')
        const other = t.newSession('other-claude')
        const mine = t.store.reports.createReport({ namespace: 'default', sessionId: old.id, title: 'mine', markdown: '' })
        const theirs = t.store.reports.createReport({ namespace: 'default', sessionId: other.id, title: 'theirs', markdown: '' })
        const next = t.newSession('worker-claude-2')

        await t.merge(old.id, next.id)

        expect(t.store.sessions.getSessionByNamespace(old.id, 'default')).toBeNull()
        expect(t.store.reports.getReport(mine.id)?.sessionId).toBe(next.id)
        expect(t.store.reports.getReport(theirs.id)?.sessionId).toBe(other.id)
    })
})
