import { afterEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import type { Server } from 'socket.io'

import { Store } from '../../store'
import { RpcRegistry } from '../../socket/rpcRegistry'
import { SSEManager } from '../../sse/sseManager'
import { SyncEngine } from '../../sync/syncEngine'
import { VisibilityTracker } from '../../visibility/visibilityTracker'
import type { WebAppEnv } from '../middleware/auth'
import { createProtocolRoutes } from './protocol'

const engines: Array<{ engine: SyncEngine; sse: SSEManager }> = []

afterEach(() => {
    for (const { engine, sse } of engines.splice(0)) {
        engine.stop()
        sse.stop()
    }
})

/** The protocol routes on a real engine and an in-memory store, as the hub mounts them. */
function setup() {
    const store = new Store(':memory:')
    const sse = new SSEManager(0, new VisibilityTracker())
    // A socket.io stand-in: delivery emits to the CLI namespace; nothing listens in a test.
    const room = { emit: () => true, to: () => room, in: () => room }
    const io = { of: () => room, to: () => room, emit: () => true } as unknown as Server
    const engine = new SyncEngine(store, io, new RpcRegistry(), sse)
    engines.push({ engine, sse })
    const pushed: Array<{ title: string; body: string }> = []
    engine.setPushNotifier(async (_namespace, notice) => { pushed.push(notice) })
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', 'default')
        await next()
    })
    app.route('/api', createProtocolRoutes(() => engine, store, async (path, init) => app.request(path, init)))
    const session = (tag: string, name: string) => {
        const created = engine.getOrCreateSession(tag, { path: '/repo', host: 'mac', name, machineId: 'm1' }, null, 'default')
        engine.handleSessionAlive({ sid: created.id, time: Date.now() })
        return created.id
    }
    const get = async (path: string) => {
        const response = await app.request(`http://localhost${path}`)
        return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    const post = async (path: string, body: unknown) => {
        const response = await app.request(`http://localhost${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        return { status: response.status, body: await response.json() as Record<string, unknown> }
    }
    return { engine, store, session, get, post, pushed }
}

describe('protocol routes on a real hub', () => {
    it('whoami gives a plain session its role and its short tool list', async () => {
        const { session, get } = setup()
        const id = session('a', '修登录 bug')
        const { status, body } = await get(`/api/protocol/whoami?sessionId=${id}`)
        expect(status).toBe(200)
        expect(body.role).toEqual({ base: 'session', contexts: [] })
        expect(body.tools).toContain('send')
        expect(body.tools).not.toContain('subtask_done')
        expect(String(body.text)).toContain(`Address: session/${id}`)
    })

    it('ask_user reaches the user as a push', async () => {
        const { session, post, pushed } = setup()
        const a = session('a', '部署')
        const asked = await post('/api/protocol/ask_user', { sessionId: a, question: '先部署哪个？', options: ['dev', 'prod'], recommended: 'dev' })
        expect(asked.status).toBe(200)
        expect(pushed.map((notice) => notice.body)).toEqual(['先部署哪个？\n1. dev（推荐）\n2. prod'])
    })

})
