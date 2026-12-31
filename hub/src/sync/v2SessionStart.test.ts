import { describe, expect, test } from 'bun:test'
import type { Server } from 'socket.io'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SSEManager } from '../sse/sseManager'
import { Store } from '../store'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from './syncEngine'

const event = { role: 'agent', content: { id: 'e', type: 'event', data: { type: 'message', message: '账号已核验' } } }

function world() {
    const store = new Store(':memory:')
    const engine = new SyncEngine(store, {} as Server, new RpcRegistry(), new SSEManager(0, new VisibilityTracker()))
    const id = store.sessions.getOrCreateSession('tag', { path: '/w', host: 'vm', machineId: 'vm-1', hostPid: 4242, startedBy: 'runner' }, {}, 'default').id
    engine.handleSessionAlive({ sid: id, time: Date.now() })
    return { engine, id, say: (content: unknown) => store.messages.addMessage(id, content) }
}

describe('v2SessionStart', () => {
    test('says which process a session is; the notes on its account are no work', () => {
        const w = world()
        w.say(event); w.say(event)
        expect(w.engine.v2SessionStart(w.id)).toMatchObject({ machineId: 'vm-1', pid: 4242, byRunner: true, empty: true })
        expect(w.engine.v2SessionStart('nobody')).toBeNull()
        w.engine.stop()
    })
    test.each([
        ['words of the user', { role: 'user', content: { type: 'text', text: '在吗' } }],
        ['an answer', { role: 'agent', content: { type: 'output', data: { type: 'assistant' } } }],
        ['something unknown', { hello: 1 }],
    ])('%s: not empty', (_name, content) => {
        const w = world()
        w.say(event); w.say(content)
        expect(w.engine.v2SessionStart(w.id)?.empty).toBe(false)
        w.engine.stop()
    })
})

test('v2SaidSince: only what the user typed after that time, oldest first, however much came between', async () => {
    const w = world(), words = (text: string) => w.say({ role: 'user', content: { type: 'text', text }, meta: { sentFrom: 'webapp' } })
    const first = words('先')
    await new Promise((resolve) => setTimeout(resolve, 5))
    words('再')
    for (let i = 0; i < 450; i++) w.say(event)
    words('后')
    expect(w.engine.v2SaidSince(w.id, first.createdAt).map((s) => s.text)).toEqual(['再', '后'])
    expect(w.engine.v2SaidSince(w.id, 0).map((s) => s.text)).toEqual(['先', '再', '后'])
    w.engine.stop()
})
