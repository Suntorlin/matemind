import { describe, expect, test } from 'bun:test'
import type { InjectRound } from '@matemind/protocol/v2'
import { Store } from '../../../store'
import { MessageService } from '../../../sync/messageService'
import { renderRound } from '../render'
import { V1SessionExecutor, type V1SessionLayer } from './v1Session'

/** The real message service, and a CLI as it is: it hears only what is sent while it is connected, drops a seq it has seen, and takes each message for a turn. */
function world() {
    const store = new Store(':memory:')
    const sessionId = store.sessions.getOrCreateSession('tag', { path: '/w', host: 'mac' }, {}, 'default').id
    let on = false, lastSeq = 0
    const turns: { text: string; prompt?: string; round?: string }[] = [], page: string[] = []
    const io = { of: () => ({ to: () => ({ emit: (_: string, u: any) => {
        const m = u.body.message
        if (!on || m.seq <= lastSeq) return
        lastSeq = m.seq
        turns.push({ text: m.content.content.text, prompt: m.content.meta.appendSystemPrompt, round: m.content.meta.round?.roundId })
    } }) }) }
    const service = new MessageService(store, io as never, { emit: (e: any) => page.push(e.message.content.content.text) } as never)
    const v1: V1SessionLayer = {
        spawnSession: async () => ({ type: 'success', sessionId }),
        sendMessage: async (id, p, trusted) => service.sendMessage(id, { ...p, meta: { ...p.meta, ...(trusted?.systemPrompt ? { appendSystemPrompt: trusted.systemPrompt } : {}) } }),
        roundRpc: async () => ({ state: 'unknown' }),
        cliConnection: () => (on ? 'c' : null),
        archiveSession: async () => {},
        sessionExists: () => true,
        defaultPlacement: () => ({ machineId: 'mac', directory: '/w' }),
    }
    const waits = { spawnMs: 60, roundMs: 30, stepMs: 2 }, make = () => new V1SessionExecutor(v1, renderRound, waits)
    return { v1, turns, page, sessionId, service, make, ex: make(), connect: () => { on = true }, drop: () => { on = false }, rows: () => store.messages.getMessages(sessionId, 50).map((m) => (m.content as any).content?.text) }
}
const start = { operationId: 'op', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '## 记忆（带上了 3 条）', handoff: '[Matemind 交接] 上次做到第二步', systemPrompt: '你是测试员' }
const round = (id = 'r1', text = 'do it'): InjectRound => ({ roundId: id as never, attemptId: 'a', bindingVersion: 1, items: [{ queueId: 'q' as never, workLineId: 'L' as never, kind: 'message', text }] })
const PACK = '## 记忆（带上了 3 条）\n\n[Matemind 交接] 上次做到第二步', FIRST = { text: `${PACK}\n\n---\n\ndo it`, prompt: '你是测试员', round: 'r1' }
const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('a session starts with its identity, its rules and its work in one turn', () => {
    test('nothing runs before the first words come, however long that takes; then all of it comes as one', async () => {
        const w = world()
        setTimeout(w.connect, 10)
        const { sessionId } = await w.ex.spawn(start)
        await tick(80)
        expect(w.turns).toEqual([])
        await w.ex.inject(sessionId, round())
        expect(w.turns).toEqual([FIRST])
        await w.ex.inject(sessionId, round('r2', 'and this'))
        expect(w.turns[1]).toEqual({ text: 'and this', prompt: undefined, round: 'r2' })
        // On the page and in the store they are two, as before.
        expect(w.rows()).toEqual([PACK, 'do it', 'and this'])
        expect(w.page).toEqual([PACK, 'do it', 'and this'])
    })
    test('the first round reached nobody: sent again, it has all of it again', async () => {
        const w = world()
        w.connect()
        const { sessionId } = await w.ex.spawn(start)
        w.drop(); await w.ex.inject(sessionId, round()); w.connect()
        expect(w.turns).toEqual([])
        await w.ex.inject(sessionId, round(), { systemPrompt: '你是测试员' })
        expect(w.turns).toEqual([FIRST])
        await w.ex.inject(sessionId, round('r2'))
        expect(w.turns[1]!.text).toBe('do it')
    })
    test('the hub restarts in between: the new one sends it with the first words', async () => {
        const w = world()
        w.connect()
        const { sessionId } = await w.ex.spawn(start)
        await w.make().inject(sessionId, round())
        expect(w.turns).toEqual([FIRST])
        await w.make().inject(sessionId, round('r2', 'more'))
        expect(w.turns[1]!.text).toBe('more')
    })
    test('a CLI that is slow to come: the spawn stands, the round is refused until it listens', async () => {
        const w = world()
        const { sessionId } = await w.ex.spawn(start)
        await expect(w.ex.inject(sessionId, round())).rejects.toThrow('does not listen yet')
        w.connect()
        await w.ex.inject(sessionId, round())
        expect(w.turns).toEqual([FIRST])
    })
    test('newer rules with the first round win over those of the start; words that are no round bring it too', async () => {
        const w = world()
        w.connect()
        const { sessionId } = await w.ex.spawn(start)
        await w.ex.inject(sessionId, round(), { systemPrompt: '新的规矩' })
        expect(w.turns[0]!.prompt).toBe('新的规矩')
        const other = world()
        other.connect()
        await other.ex.spawn(start)
        await other.service.sendMessage(other.sessionId, { text: 'hi' })
        expect(other.turns).toEqual([{ text: `${PACK}\n\n---\n\nhi`, prompt: '你是测试员', round: undefined }])
    })
    test('a session that took up its conversation has no start: its first round waits for the CLI and comes as it is', async () => {
        const w = world()
        w.v1.resumeSession = async () => ({ type: 'success', sessionId: w.sessionId })
        setTimeout(w.connect, 10)
        const { sessionId } = await w.ex.spawn({ ...start, resumeFrom: ['old'] as never })
        await w.ex.inject(sessionId, round(), { systemPrompt: '你是测试员' })
        expect(w.turns).toEqual([{ text: 'do it', prompt: '你是测试员', round: 'r1' }])
    })
})
