import { afterEach, describe, expect, it } from 'bun:test'
import type { Server } from 'socket.io'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from './syncEngine'

const cleanups: Array<() => void> = []

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.()
})

function createHarness() {
    const store = new Store(':memory:')
    const sseManager = new SSEManager(0, new VisibilityTracker())
    const engine = new SyncEngine(store, {} as Server, new RpcRegistry(), sseManager)
    cleanups.push(() => {
        engine.stop()
        sseManager.stop()
    })
    const internals = engine as unknown as Record<string, unknown>
    ;(internals.machineCache as { getOnlineMachinesByNamespace: () => unknown[] }).getOnlineMachinesByNamespace =
        () => [{ id: 'machine-1', metadata: { host: 'dev' } }]
    const rpcCalls: unknown[][] = []
    // A resume reuses the same hub session id, so no merge is needed.
    const spawnedSessionId = { value: '' }
    ;(internals.rpcGateway as { spawnSession: (...args: unknown[]) => Promise<unknown> }).spawnSession = async (...args) => {
        rpcCalls.push(args)
        return { type: 'success', sessionId: spawnedSessionId.value }
    }
    return { engine, store, rpcCalls, internals, spawnedSessionId }
}

// rpcGateway.spawnSession positional args: model = 3, thinkEffort = 4, serviceTier = 5, yolo = 6, resumeSessionId = 9
describe('SyncEngine.resumeSession settings', () => {
    it('wakes a session with the model, effort and YOLO it was started with', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'old-session',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id', model: 'claude-opus-5-5', thinkEffort: 'high' },
            null,
            'default'
        )
        ;(internals.sessionCache as { applySessionConfig: (id: string, c: unknown) => void }).applySessionConfig(
            session.id,
            { permissionMode: 'bypassPermissions' }
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true

        const result = await engine.resumeSession(session.id, 'default')

        expect(result.type).toBe('success')
        expect(rpcCalls).toHaveLength(1)
        expect(rpcCalls[0]![3]).toBe('claude-opus-5-5')
        expect(rpcCalls[0]![4]).toBe('high')
        expect(rpcCalls[0]![6]).toBe(true)
        expect(rpcCalls[0]![9]).toBe('native-id')
    })

    it('a session its line has left is not started beside the line, and stays as it is', async () => {
        const { engine, store, rpcCalls } = createHarness()
        const session = store.sessions.getOrCreateSession('slept', { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id' }, null, 'default')
        engine.setRoundSink({ leftByLine: (id: string) => id === session.id } as never)

        expect(await engine.resumeSession(session.id, 'default')).toMatchObject({ type: 'error', code: 'resume_unavailable' })
        expect(rpcCalls).toHaveLength(0)
        expect(store.sessions.getSessionByNamespace(session.id, 'default')).not.toBeNull()
    })

    // claudeAccount = 10, sourceClaudeAccountId = 11
    it('wakes a pinned session under its account, also on the fresh-process fallback', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'pinned-session',
            {
                path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id',
                claudeAccount: { id: 'account-a', email: 'a@example.com', automatic: true, status: 'active', updatedAt: 1 }
            },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true
        // The native resume fails once (stale token); the fresh process must stay on the same account.
        ;(internals.rpcGateway as { spawnSession: (...args: unknown[]) => Promise<unknown> }).spawnSession = async (...args) => {
            rpcCalls.push(args)
            return rpcCalls.length === 1
                ? { type: 'error', message: 'resume failed' }
                : { type: 'success', sessionId: session.id }
        }

        const result = await engine.resumeSession(session.id, 'default')

        expect(result.type).toBe('success')
        expect(rpcCalls).toHaveLength(2)
        expect(rpcCalls[0]![9]).toBe('native-id')
        expect(rpcCalls[0]![10]).toEqual({ accountId: 'account-a', automatic: true })
        expect(rpcCalls[0]![11]).toBe('account-a')
        expect(rpcCalls[1]![9]).toBeUndefined()
        expect(rpcCalls[1]![10]).toEqual({ accountId: 'account-a', automatic: true })
        expect(rpcCalls[1]![11]).toBeUndefined()
    })

    it('wakes a session whose login expired on a logged-in account, keeps it pinned, and says so in its timeline', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'expired-session',
            {
                path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id',
                claudeAccount: { id: 'account-a', email: 'a@example.com', automatic: false, status: 'active', updatedAt: 1 }
            },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true
        const checked: string[] = []
        ;(internals.rpcGateway as { claudeAccounts: (...args: unknown[]) => Promise<unknown> }).claudeAccounts = async (_machine, operation, payload) => {
            if (operation === 'get') {
                return { pool: { initialAccount: 'account-a', autoSwitch: false, profiles: [
                    { id: 'account-a', email: 'a@example.com', trustGroup: 'personal', enabled: true },
                    { id: 'account-c', email: 'c@example.com', trustGroup: 'work', enabled: true },
                    { id: 'account-b', email: 'b@example.com', trustGroup: 'personal', enabled: true }
                ] } }
            }
            const id = (payload as { id: string }).id
            checked.push(id)
            return id === 'account-a'
                ? { error: '账号 a@example.com 尚未在隔离目录登录，请先执行 claude auth login' }
                : { email: `${id.slice(-1)}@example.com`, checkedAt: 1 }
        }

        const result = await engine.resumeSession(session.id, 'default')

        expect(result.type).toBe('success')
        // The other trust group is never tried.
        expect(checked).toEqual(['account-a', 'account-b'])
        expect(rpcCalls[0]![10]).toEqual({ accountId: 'account-b', automatic: false })
        // The transcript is read from the old account.
        expect(rpcCalls[0]![11]).toBe('account-a')
        const notes = store.messages.getMessages(session.id, 10).map((m) => JSON.stringify(m.content))
        expect(notes.some((n) => n.includes('原账号 a@example.com 已失效，已换到 b@example.com'))).toBe(true)
    })

    it('wakes a session on its own account when the login check cannot run', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'unchecked-session',
            {
                path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id',
                claudeAccount: { id: 'account-a', email: 'a@example.com', automatic: true, status: 'active', updatedAt: 1 }
            },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true
        ;(internals.rpcGateway as { claudeAccounts: (...args: unknown[]) => Promise<unknown> }).claudeAccounts = async () => ({ error: '无法确认 Claude 登录状态' })

        await engine.resumeSession(session.id, 'default')

        expect(rpcCalls[0]![10]).toEqual({ accountId: 'account-a', automatic: true })
        expect(store.messages.getMessages(session.id, 10)).toHaveLength(0)
    })

    it('wakes a Codex session with the max, ultra or persistent effort it was started with', async () => {
        for (const effort of ['max', 'ultra', 'persistent']) {
            const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
            const session = store.sessions.getOrCreateSession(
                `codex-${effort}`,
                { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'codex', model: 'gpt-6.3-astra', thinkEffort: effort },
                null,
                'default'
            )
            spawnedSessionId.value = session.id
            internals.waitForSessionActive = async () => true

            await engine.resumeSession(session.id, 'default')

            expect(rpcCalls[0]![3]).toBe('gpt-6.3-astra')
            expect(rpcCalls[0]![4]).toBe(effort)
        }
    })

    it('drops a Codex-only effort when it wakes a Claude session', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'claude-persistent',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', thinkEffort: 'persistent' },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true

        await engine.resumeSession(session.id, 'default')

        expect(rpcCalls[0]![4]).toBeUndefined()
    })

    it('does not turn YOLO on for a session that was not in YOLO', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'plain-session',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude' },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.waitForSessionActive = async () => true

        await engine.resumeSession(session.id, 'default')

        expect(rpcCalls[0]![6]).toBeUndefined()
        expect(rpcCalls[0]![10]).toBeUndefined()
    })
})

describe('SyncEngine.spawnSession YOLO', () => {
    it('records the requested YOLO on the new session before the agent reports it', async () => {
        const { engine, store, internals } = createHarness()
        const created = store.sessions.getOrCreateSession(
            'new-session',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude' },
            null,
            'default'
        )
        ;(internals.rpcGateway as { spawnSession: (...args: unknown[]) => Promise<unknown> }).spawnSession =
            async () => ({ type: 'success', sessionId: created.id })

        await engine.spawnSession('machine-1', '/repo', 'claude', undefined, undefined, undefined, true)

        expect(engine.getSession(created.id)?.permissionMode).toBe('bypassPermissions')
    })
})

describe('SyncEngine "YOLO for every session" switch', () => {
    it('starts a session in YOLO although the caller did not ask, and wakes a plain session in YOLO', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        internals.alwaysYolo = async () => true
        const created = store.sessions.getOrCreateSession('lead', { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude' }, null, 'default')
        spawnedSessionId.value = created.id
        await engine.spawnSession('machine-1', '/repo', 'claude')
        expect(rpcCalls[0]![6]).toBe(true)
        expect(engine.getSession(created.id)?.permissionMode).toBe('bypassPermissions')

        const plain = store.sessions.getOrCreateSession('plain', { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude' }, null, 'default')
        spawnedSessionId.value = plain.id
        internals.waitForSessionActive = async () => true
        await engine.resumeSession(plain.id, 'default')
        expect(rpcCalls[1]![6]).toBe(true)
    })
})
