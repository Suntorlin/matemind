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
    const engine = new SyncEngine(store, { of: () => ({ to: () => ({ emit: () => {} }) }) } as unknown as Server, new RpcRegistry(), sseManager)
    cleanups.push(() => { engine.stop(); sseManager.stop() })
    const newSession = (tag: string) => store.sessions.getOrCreateSession(tag, { path: '/repo', host: 'vm', flavor: 'claude', name: 'Worker' }, null, 'default')
    const merge = (from: string, to: string) =>
        (engine as unknown as { mergeSessions: (from: string, to: string, ns: string) => Promise<void> }).mergeSessions(from, to, 'default')
    return { store, engine, newSession, merge }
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

describe('the conversation across a session merge (account switch)', () => {
    const idOf = (t: ReturnType<typeof setup>, id: string) => (t.store.sessions.getSessionByNamespace(id, 'default')?.metadata as { claudeSessionId?: string } | null)?.claudeSessionId
    const session = (t: ReturnType<typeof setup>, tag: string, claudeSessionId?: string) =>
        t.store.sessions.getOrCreateSession(tag, { path: '/repo', host: 'vm', flavor: 'claude', ...(claudeSessionId ? { claudeSessionId } : {}) }, null, 'default')

    it('the new session knows it before Claude says a word: the old one, which knew it, is gone', async () => {
        const t = setup()
        const old = session(t, 'a', 'c-1'), next = session(t, 'b')
        await t.merge(old.id, next.id)
        expect(idOf(t, next.id)).toBe('c-1')
    })
    it('an account switch: the new session knows conversation and account before its CLI checked the login (it may be closed first)', async () => {
        const t = setup()
        const account = (id: string) => ({ id, email: `${id}@example.com`, automatic: true, status: 'active', updatedAt: 1 })
        const old = t.store.sessions.getOrCreateSession('a', { path: '/repo', host: 'vm', machineId: 'm1', flavor: 'claude', claudeSessionId: 'c-1', claudeAccount: account('one') }, null, 'default')
        const next = session(t, 'b')
        const inside = t.engine as unknown as Record<string, unknown> & { machineCache: Record<string, unknown>; rpcGateway: Record<string, unknown> }
        inside.machineCache.getOnlineMachinesByNamespace = () => [{ id: 'm1', metadata: { host: 'vm' } }]
        inside.rpcGateway.spawnSession = async () => ({ type: 'success', sessionId: next.id })
        inside.rpcGateway.killSession = async () => {}
        inside.waitForSessionActive = async () => true
        inside.claudeAccounts = async () => ({ pool: { initialAccount: 'one', autoSwitch: true, profiles: ['one', 'two'].map((id) => ({ id, email: `${id}@example.com`, trustGroup: 'g', enabled: true })) } })

        expect(await t.engine.switchClaudeAccount(old.id, 'default', { accountId: 'two', automatic: true })).toEqual({ type: 'success', sessionId: next.id })
        expect(t.store.sessions.getSessionByNamespace(old.id, 'default')).toBeNull()
        expect(t.store.sessions.getSessionByNamespace(next.id, 'default')?.metadata).toMatchObject({ claudeSessionId: 'c-1', claudeAccount: { id: 'two', email: 'two@example.com', status: 'switching' } })
    })
    it('the id Claude gave the new session stands', async () => {
        const t = setup()
        const old = session(t, 'a', 'c-1'), next = session(t, 'b', 'c-2')
        await t.merge(old.id, next.id)
        expect(idOf(t, next.id)).toBe('c-2')
    })
})
