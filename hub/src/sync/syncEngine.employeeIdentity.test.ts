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
    const spawnedSessionId = { value: '' }
    ;(internals.rpcGateway as { spawnSession: (...args: unknown[]) => Promise<unknown> }).spawnSession = async (...args) => {
        rpcCalls.push(args)
        return { type: 'success', sessionId: spawnedSessionId.value }
    }
    ;(internals.rpcGateway as { killSession: () => Promise<void> }).killSession = async () => {}
    internals.waitForSessionActive = async () => true
    const employee = store.employees.insert({
        id: 'emp-1', namespace: 'default', name: 'Book MKT', emoji: null, status: 'active', homePath: 'Matemind/员工/Book-MKT',
        machineId: 'machine-1', directory: '/repo', agent: 'claude', model: null, permissionMode: null, accountGroup: null,
        timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null
    } as never)
    return { engine, store, rpcCalls, internals, spawnedSessionId, employee }
}

const EMPLOYEE_REF = { id: 'emp-1', name: 'Book MKT', home: 'Matemind/员工/Book-MKT', compactThreshold: 0.75 }

// rpcGateway.spawnSession positional args: resumeSessionId = 9, claudeAccount = 10, employee = 12
describe('SyncEngine employee identity on restart', () => {
    it('keeps the employee identity when a Claude account switch restarts the session', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'clone-session',
            {
                path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id', employeeId: 'emp-1',
                claudeAccount: { id: 'account-a', email: 'a@example.com', automatic: false, status: 'active', updatedAt: 1 }
            },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.getSession = () => ({ ...session, active: false })

        const result = await engine.switchClaudeAccount(session.id, 'default', { accountId: 'account-b', automatic: false })

        expect(result.type).toBe('success')
        expect(rpcCalls).toHaveLength(1)
        expect(rpcCalls[0]![9]).toBe('native-id')
        expect(rpcCalls[0]![12]).toMatchObject(EMPLOYEE_REF)
    })

    it('switches the account of a session without a native transcript by starting it fresh', async () => {
        const { engine, store, rpcCalls, internals, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'lead-without-transcript',
            {
                path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude',
                claudeAccount: { id: 'account-expired', email: 'a@example.com', automatic: false, status: 'active', updatedAt: 1 }
            },
            null,
            'default'
        )
        spawnedSessionId.value = session.id
        internals.getSession = () => ({ ...session, active: false })

        const result = await engine.switchClaudeAccount(session.id, 'default', { accountId: 'account-b', automatic: false })

        expect(result.type).toBe('success')
        expect(rpcCalls[0]![9]).toBeUndefined()
        expect(rpcCalls[0]![10]).toEqual({ accountId: 'account-b', automatic: false })
        expect(rpcCalls[0]![11]).toBeUndefined()
    })

    it('gives a main session that lost employeeId its identity back on resume', async () => {
        const { engine, store, rpcCalls, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'main-session',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id' },
            null,
            'default'
        )
        store.employees.update('emp-1', 'default', { mainSessionId: session.id })
        spawnedSessionId.value = session.id

        const result = await engine.resumeSession(session.id, 'default')

        expect(result.type).toBe('success')
        expect(rpcCalls[0]![12]).toMatchObject({ ...EMPLOYEE_REF, role: 'main' })
    })

    it('leaves a plain session without an employee identity', async () => {
        const { engine, store, rpcCalls, spawnedSessionId } = createHarness()
        const session = store.sessions.getOrCreateSession(
            'plain-session',
            { path: '/repo', host: 'dev', machineId: 'machine-1', flavor: 'claude', claudeSessionId: 'native-id' },
            null,
            'default'
        )
        spawnedSessionId.value = session.id

        await engine.resumeSession(session.id, 'default')

        expect(rpcCalls[0]![12]).toBeUndefined()
    })
})

// A clone sent to another machine: the real host.spawn of the engine, with the two machines' RPC faked.
