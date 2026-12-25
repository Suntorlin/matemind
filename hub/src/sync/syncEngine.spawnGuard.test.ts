/**
 * v2 trial freeze for the old (v1) ways to start a session: wake, the new-session form and resume
 * go through spawnSession / resumeSession and are refused while frozen, except an employee in MATEMIND_TRIAL_FROZEN_EXCEPT.
 * The v2 lines start sessions through spawnPooledSession, which the v2 scheduler already checked.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import type { Server } from 'socket.io'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from './syncEngine'
import { FROZEN_MESSAGE, v1SpawnGuard } from '../v2/kernel/v1SpawnGuard'
import { Hono } from 'hono'
import { createEmployeeRoutes } from '../web/routes/employees'

const cleanups: Array<() => void> = []
afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.()
})

function harness(frozen: boolean, except: string[] = []) {
    const store = new Store(':memory:')
    const sseManager = new SSEManager(0, new VisibilityTracker())
    const engine = new SyncEngine(store, {} as Server, new RpcRegistry(), sseManager)
    cleanups.push(() => {
        engine.stop()
        sseManager.stop()
    })
    const internals = engine as unknown as Record<string, unknown>
    const calls: unknown[][] = []
    ;(internals.rpcGateway as { spawnSession: (...args: unknown[]) => Promise<unknown> }).spawnSession = async (...args) => {
        calls.push(args)
        return { type: 'success', sessionId: 's-new' }
    }
    ;(internals.rpcGateway as { claudeAccounts?: unknown }).claudeAccounts = async () => ({ pool: { initialAccount: 'acc-a', autoSwitch: false, profiles: [{ id: 'acc-a', email: 'a@example.com', trustGroup: 'g', enabled: true }] } })
    engine.setSpawnGuard(v1SpawnGuard(() => frozen, except))
    return { engine, calls, internals, store }
}

/** POST /api/employees/:id/wake through the real routes and employee service. */
async function wake(h: ReturnType<typeof harness>, name: string, except?: string[]) {
    const e = h.store.employees.insert({
        namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'm1',
        directory: '/tmp', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'UTC',
        dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null,
    })
    except?.push(e.id)
    const app = new Hono<{ Variables: { namespace: string } }>()
    app.use('/api/*', async (c, next) => { c.set('namespace', 'default'); await next() })
    app.route('/api', createEmployeeRoutes((() => h.engine) as never))
    const res = await app.request(`/api/employees/${e.id}/wake`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    return { id: e.id, status: res.status, body: (await res.json()) as Record<string, unknown> }
}

const employee = (id: string) => ({ id, name: id, home: `Matemind/员工/${id}` })

describe('v1 spawn guard (trial freeze)', () => {
    it('frozen: a v1 spawn (wake, new-session form) is refused and no RPC goes out', async () => {
        const { engine, calls } = harness(true)
        const r = await engine.spawnSession('m1', '/w', 'claude', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, employee('e1'))
        expect(r).toEqual({ type: 'error', message: FROZEN_MESSAGE })
        expect(calls).toHaveLength(0)
    })

    it('frozen: the excepted employee may start; others may not', async () => {
        const { engine, calls } = harness(true, ['tester'])
        expect((await engine.spawnSession('m1', '/w', 'claude', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, employee('tester'))).type).toBe('success')
        expect((await engine.spawnSession('m1', '/w', 'claude', undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, employee('other'))).type).toBe('error')
        expect(calls).toHaveLength(1)
    })

    it('frozen: waking an employee answers 409 paused with the reason, like v2, not 502 "failed to start"', async () => {
        const h = harness(true)
        const r = await wake(h, 'e-frozen')
        expect(r.status).toBe(409)
        expect(r.body).toMatchObject({ ok: false, code: 'paused', message: FROZEN_MESSAGE, error: FROZEN_MESSAGE }) // error: what the v1 web client shows
        expect(String(r.body.message)).not.toContain('启动失败')
        expect(h.calls).toHaveLength(0)
    })

    it('frozen: the excepted employee is not refused by the freeze when woken', async () => {
        const except: string[] = []
        const h = harness(true, except)
        const r = await wake(h, 'e-tester', except)
        expect(r.body.code).not.toBe('paused') // goes on (here: no machine online, 503)
        expect(r.status).not.toBe(409)
    })

    it('frozen: resume is refused', async () => {
        const { engine } = harness(true)
        const r = await engine.resumeSession('any', 'default')
        expect(r).toMatchObject({ type: 'error', code: 'frozen' })
    })

    it('not frozen: v1 spawns go out as before', async () => {
        const { engine, calls } = harness(false)
        expect((await engine.spawnSession('m1', '/w')).type).toBe('success')
        expect(calls).toHaveLength(1)
    })

    it('frozen: the v2 path (spawnPooledSession) is not stopped here; the v2 scheduler decided already', async () => {
        const { engine, calls, internals } = harness(true)
        ;(internals as { claudeAccounts: unknown }).claudeAccounts = async () => ({ pool: { initialAccount: 'acc-a', autoSwitch: false, profiles: [{ id: 'acc-a', email: 'a@example.com', trustGroup: 'g', enabled: true }] } })
        const r = await engine.spawnPooledSession('m1', '/w', 'codex' as never, undefined, null, undefined)
        expect(r.type).toBe('success')
        expect(calls).toHaveLength(1)
    })
})

describe('a change of account while frozen (refused after the old process was stopped)', () => {
    const change = async (owner: string | null) => {
        const { engine, calls, internals, store } = harness(true, ['tester'])
        engine.setSpawnGuard(v1SpawnGuard(() => true, ['tester'], () => owner))
        const killed: string[] = []
        ;(internals.rpcGateway as { killSession: (id: string) => Promise<void> }).killSession = async (id) => { killed.push(id); active = false }
        ;(internals.machineCache as { getOnlineMachinesByNamespace: () => unknown[] }).getOnlineMachinesByNamespace = () => [{ id: 'm1', metadata: {} }]
        internals.waitForSessionActive = async () => true
        internals.mergeSessions = async () => {}
        // A session of a v2 line: it does not name its employee.
        const s = store.sessions.getOrCreateSession('line-session', { path: '/w', host: 'h', machineId: 'm1', flavor: 'claude', claudeSessionId: 'n', claudeAccount: { id: 'acc-a', email: 'a@example.com', automatic: false, status: 'active', updatedAt: 1 } }, null, 'default')
        let active = true
        const cache = internals.sessionCache as { resolveSessionAccess: () => unknown }
        cache.resolveSessionAccess = () => ({ ok: true, sessionId: s.id, session: { ...s, active: true, thinking: false } })
        internals.getSession = () => ({ ...s, active })
        const result = await engine.switchClaudeAccount(s.id, 'default', { accountId: 'acc-b', automatic: false })
        return { result, killed, spawned: calls.length }
    }
    it('the session of an item whose employee may work goes on with the other account', async () => {
        expect(await change('tester')).toEqual({ result: { type: 'success', sessionId: 's-new' }, killed: [expect.any(String)], spawned: 1 })
    })
    it('refused: the old process keeps running', async () => {
        for (const owner of ['other', null]) expect(await change(owner)).toEqual({ result: { type: 'error', message: FROZEN_MESSAGE }, killed: [], spawned: 0 })
    })
})
