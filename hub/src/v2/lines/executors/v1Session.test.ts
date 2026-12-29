import { describe, expect, test } from 'bun:test'
import { ExecutorGoneError, type InjectRound } from '@matemind/protocol/v2'
import { renderRound } from '../render'
import { V1SessionExecutor, type V1SessionLayer } from './v1Session'

function fakeV1() {
    const calls: { m: string; args: unknown[] }[] = []
    const live = new Set<string>()
    let n = 0
    let matched = true
    const v1: V1SessionLayer = {
        async spawnSession(...args) {
            calls.push({ m: 'spawn', args })
            const id = `s${++n}`
            live.add(id)
            return { type: 'success', sessionId: id }
        },
        async sendMessage(...args) {
            calls.push({ m: 'send', args })
        },
        async roundRpc(sessionId, method, params) {
            calls.push({ m: method, args: [sessionId, params] })
            if (method === 'round-query') return { state: 'running' }
            if (method === 'round-abort') return { matched }
            return null
        },
        async archiveSession(id) {
            calls.push({ m: 'archive', args: [id] })
            live.delete(id)
        },
        sessionExists: (id) => live.has(id),
        defaultPlacement: () => ({ machineId: 'mac', directory: '/w' }),
    }
    return { v1, calls, setMatched: (v: boolean) => (matched = v) }
}

const round: InjectRound = { roundId: 'r1' as never, attemptId: 'a', bindingVersion: 3, items: [{ queueId: 'q' as never, workLineId: 'L' as never, kind: 'message', text: 'do it' }] }

describe('V1SessionExecutor', () => {
    test('spawn is idempotent per operationId and sends the status pack as start context', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const req = { operationId: 'op1', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: 'You are Matemind.' }
        const [a, b] = await Promise.all([ex.spawn(req), ex.spawn(req)])
        expect(a.sessionId).toBe(b.sessionId)
        expect(f.calls.filter((c) => c.m === 'spawn')).toHaveLength(1)
        expect(f.calls.find((c) => c.m === 'spawn')!.args.slice(0, 3)).toEqual(['mac', '/w', 'claude'])
        expect(f.calls.find((c) => c.m === 'send')!.args[1]).toMatchObject({ text: 'You are Matemind.', meta: { source: 'status-pack' } })
    })
    test('a line that had a session: the same conversation when it can, with no start message; else an empty session with the handoff and the reason', async () => {
        const start = async (resume: V1SessionLayer['resumeSession'], agent = 'claude') => {
            const f = fakeV1()
            if (resume) f.v1.resumeSession = resume
            const out = await new V1SessionExecutor(f.v1, renderRound).spawn({ operationId: 'op', lineId: 'L' as never, attempt: 2, placement: { agent, worktree: false }, statusPack: '## 记忆', handoff: '[Matemind 交接] x', resumeFrom: ['old'] as never })
                .catch((e: Error) => e.message)
            return { out, sent: f.calls.filter((c) => c.m === 'send').map((c) => (c.args[1] as { text: string }).text), spawned: f.calls.filter((c) => c.m === 'spawn').length }
        }
        const asked: unknown[][] = []
        expect(await start(async (...a) => { asked.push(a); return { type: 'success', sessionId: 'again' } })).toEqual({ out: { sessionId: 'again' as never, resumed: true }, sent: [], spawned: 0 })
        expect(asked[0]!.slice(0, 3)).toEqual([['old'], 'mac', '/w'])
        expect(await start(async () => ({ type: 'error', message: '换了目录' }))).toEqual({ out: { sessionId: 's1' as never, resumed: false, notResumed: '换了目录' }, sent: ['## 记忆\n\n[Matemind 交接] x'], spawned: 1 })
        expect(await start(async () => ({ type: 'success', sessionId: 'no' }), 'codex')).toMatchObject({ out: { sessionId: 's1', resumed: false }, spawned: 1 })
        // Not now, but soon: no empty session, which would leave the conversation behind for good. The next try asks again.
        expect(await start(async () => ({ type: 'error', message: '原会话的进程还没退出', later: true }))).toEqual({ out: '暂时接不上原来的对话：原会话的进程还没退出', sent: [], spawned: 0 })
        // Nobody knows whether it started: no second session next to it.
        expect(await start(async () => ({ type: 'error', message: 'operation has timed out' }))).toEqual({ out: 'operation has timed out', sent: [], spawned: 0 })
    })
    test('identity and rules go beside the message for Claude, Codex and Gemini, and into the message of the others', async () => {
        const start = async (agent: string, statusPack: string) => {
            const f = fakeV1()
            await new V1SessionExecutor(f.v1, renderRound).spawn({ operationId: 'op', lineId: 'L' as never, attempt: 1, placement: { agent, worktree: false }, statusPack, systemPrompt: '你是测试员' })
            const send = f.calls.find((c) => c.m === 'send')
            return { ...(send?.args[1] as { text: string; meta: Record<string, unknown> }), trusted: send?.args[2] as { systemPrompt?: string } | undefined }
        }
        // The system prompt goes beside the message (trusted), never in its meta: the hub drops meta.appendSystemPrompt.
        const claude = await start('claude', '## 记忆（带上了 3 条）')
        expect(claude).toMatchObject({ text: '## 记忆（带上了 3 条）', meta: { source: 'status-pack' }, trusted: { systemPrompt: '你是测试员' } })
        expect(claude.meta.appendSystemPrompt).toBeUndefined()
        // Nothing to say in the message: it still goes, for the system prompt it carries, in words the page hides.
        expect((await start('claude', '')).text).toMatch(/^## 记忆（带上了 0 条/)
        for (const agent of ['codex', 'gemini']) expect(await start(agent, '## 记忆（带上了 3 条）')).toMatchObject({ text: '## 记忆（带上了 3 条）', trusted: { systemPrompt: '你是测试员' } })
        const other = await start('cursor', '## 记忆（带上了 3 条）')
        expect(other.text).toBe('你是测试员\n\n## 记忆（带上了 3 条）')
        expect(other.meta.appendSystemPrompt).toBeUndefined()
        expect(other.trusted).toBeUndefined()
    })

    test('a round carries the system prompt beside it when the scheduler asks (a session that did not start through spawn)', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const { sessionId } = await ex.spawn({ operationId: 'op', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' })
        const round = { roundId: 'r1', bindingVersion: 1, items: [{ id: 'q1', kind: 'message', text: 'hi', from: null }] } as never
        await ex.inject(sessionId, round, { systemPrompt: '你是测试员' })
        await ex.inject(sessionId, round)
        const sends = f.calls.filter((c) => c.m === 'send')
        expect(sends[0]!.args[2]).toEqual({ systemPrompt: '你是测试员' })
        expect(sends[1]!.args[2]).toBeUndefined()
    })

    test('the default folder is only used on the default machine; another machine without a folder is refused', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const req = (machineId: string, op: string) => ({ operationId: op, lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false, machineId: machineId as never }, statusPack: '' })
        await ex.spawn(req('mac', 'a'))
        expect(f.calls.filter((c) => c.m === 'spawn').at(-1)!.args.slice(0, 2)).toEqual(['mac', '/w'])
        await expect(ex.spawn(req('vm', 'b'))).rejects.toThrow('no folder for the new session on machine vm')
        expect(f.calls.filter((c) => c.m === 'spawn')).toHaveLength(1)
    })

    test('T1: a round-query RPC that fails or answers no state throws (cannot tell); a clear unknown is unknown', async () => {
        const f = fakeV1()
        let answer: () => Promise<unknown> = async () => ({ state: 'unknown' })
        f.v1.roundRpc = async () => answer()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const { sessionId } = await ex.spawn({ operationId: 'o', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' })
        expect(await ex.queryRound(sessionId, 'r1')).toBe('unknown')
        answer = async () => {
            throw new Error('RPC timed out')
        }
        await expect(ex.queryRound(sessionId, 'r1')).rejects.toThrow('timed out')
        answer = async () => ({})
        await expect(ex.queryRound(sessionId, 'r1')).rejects.toThrow('no ledger state')
        answer = async () => null
        await expect(ex.queryRound(sessionId, 'r1')).rejects.toThrow('no ledger state')
    })

    test('the placement effort goes to the v1 spawn', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        await ex.spawn({ operationId: 'op1', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false, model: 'm', effort: 'xhigh' }, statusPack: '' })
        expect(f.calls.find((c) => c.m === 'spawn')!.args.slice(3, 5)).toEqual(['m', 'xhigh'])
    })

    test('T4: a spawn RPC that timed out keeps its operationId: the retry asks v1 for no second session; a definite error frees it', async () => {
        for (const [message, spawns] of [['request timed out', 1], ['login expired', 2]] as const) {
            const f = fakeV1()
            const orig = f.v1.spawnSession
            f.v1.spawnSession = async (...args) => {
                await orig(...args)
                throw new Error(message)
            }
            const ex = new V1SessionExecutor(f.v1, renderRound)
            const req = { operationId: 'op1', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' }
            await expect(ex.spawn(req)).rejects.toThrow(message)
            await Promise.resolve()
            await expect(ex.spawn(req)).rejects.toThrow(message)
            expect(f.calls.filter((c) => c.m === 'spawn')).toHaveLength(spawns)
        }
    })

    test('inject carries the round in meta; a gone session raises ExecutorGoneError', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const { sessionId } = await ex.spawn({ operationId: 'o', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' })
        await ex.inject(sessionId, round)
        expect(f.calls.at(-1)!.args[1]).toMatchObject({ text: 'do it', meta: { round } })
        await expect(ex.inject('nope' as never, round)).rejects.toBeInstanceOf(ExecutorGoneError)
        expect(await ex.queryRound(sessionId, 'r1')).toBe('running')
        // A session the hub does not know cannot be asked — that is not the CLI's 'unknown'.
        await expect(ex.queryRound('nope' as never, 'r1')).rejects.toThrow('cannot be asked')
    })

    test('abortRound stops the turn only when the CLI matched round and version (X3)', async () => {
        const f = fakeV1()
        const ex = new V1SessionExecutor(f.v1, renderRound)
        const { sessionId } = await ex.spawn({ operationId: 'o', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' })
        f.setMatched(false)
        await ex.abortRound(sessionId, 'old', 1)
        expect(f.calls.some((c) => c.m === 'abort')).toBe(false)
        f.setMatched(true)
        await ex.abortRound(sessionId, 'r1', 3)
        expect(f.calls.filter((c) => c.m === 'abort')).toHaveLength(1)
        await ex.archive(sessionId)
        await ex.archive(sessionId) // second archive is a no-op
        expect(f.calls.filter((c) => c.m === 'archive')).toHaveLength(1)
    })
})

describe('renderRound', () => {
    test('a single plain message is its text; batches carry line, thread and reply hints', () => {
        expect(renderRound(round)).toBe('do it')
        const text = renderRound({
            ...round,
            items: [
                { queueId: 'q1' as never, workLineId: 'A' as never, kind: 'ask', thread: 'A', from: 'Bob', text: 'port?' },
                { queueId: 'q2' as never, workLineId: 'G' as never, kind: 'message', replyTarget: 'group:g/msg:1', text: 'hi' },
            ],
        })
        expect(text).toContain('[ask] from Bob line/A thread=A')
        expect(text).toContain('send kind=result thread=A')
        expect(text).toContain('reply=group:g/msg:1')
    })
})
