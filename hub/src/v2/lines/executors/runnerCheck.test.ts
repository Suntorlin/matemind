/**
 * D: a runner that comes back has its sessions checked against the lines. The v1 executor's listAlive reads the
 * runner's list (RPC list-sessions); the check runs after a delay with snapshotAt; a runner that cannot list its
 * sessions is not checked (an empty list would make every session look gone).
 */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { bootV2 } from '../../boot'
import { VirtualClock } from '../../kernel/clock'
import { getLinesRuntime, linesModule } from '../module'
import { connectLinesToV1, type V1SyncEngineLike } from './connectV1'
import { V1SessionExecutor } from './v1Session'
import { renderRound } from '../render'

async function setup(list: { ids: string[] | null }) {
    const db = new Database(':memory:')
    const v2 = await bootV2({ db, clock: new VirtualClock(Date.UTC(2026, 11, 23)), modules: [linesModule] })
    db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    let back: ((m: string) => void) | null = null
    let sink: { sessionOffline?(sid: string): void } | null = null
    let n = 0
    const engine: V1SyncEngineLike & { runnerSessions(m: string): Promise<string[] | null>; setRunnerBackSink(s: ((m: string) => void) | null): void } = {
        spawnSession: async () => ({ type: 'success', sessionId: `sess-c${++n}` }),
        sendMessage: async () => {},
        roundRpc: async () => ({ state: 'unknown' }),
        archiveSession: async () => {},
        sessionExists: () => true,
        defaultPlacement: () => ({ machineId: 'mac', directory: '/w' }),
        setRoundSink: (x) => (sink = x as never),
        setV2FactSink: () => {},
        setLineIdentity: async () => {},
        v2SessionOwner: () => null,
        v2Employees: () => [],
        isGroupMember: () => false,
        setGroupMentionRouter: () => {},
        addGroupMessage: async () => {},
        runnerSessions: async () => list.ids,
        setRunnerBackSink: (s) => (back = s),
    }
    connectLinesToV1(v2.kernel, engine, { runnerCheckDelayMs: 0 })
    const rt = getLinesRuntime(v2.kernel)
    await rt.usages.ensureEmployeeMain('E', 'sess-e', 'Eve')
    await rt.sessionOnline('sess-e')
    const clone = await rt.usages.spawnClone(rt.scheduler.actorForSession('sess-e')!, { requestId: 'c', task: 'job' })
    await rt.scheduler.drain()
    const cs = rt.scheduler.line(clone.lineId)!.current_session_id!
    const runnerBack = async () => {
        back!('mac')
        await new Promise((r) => setTimeout(r, 10))
        await rt.scheduler.drain()
    }
    const offline = async (sid: string) => {
        sink!.sessionOffline!(sid)
        await new Promise((r) => setTimeout(r, 10))
        await rt.scheduler.drain()
    }
    return { v2, rt, clone, cs, runnerBack, engine, offline }
}

describe('runner reconnect check (D)', () => {
    test('the runner no longer lists a bound session that is offline: the line lets it go', async () => {
        const list = { ids: ['sess-e'] as string[] | null }
        const { rt, clone, cs, runnerBack } = await setup(list)
        expect(cs).toBe('sess-c1')
        rt.sessionOffline(cs)
        ;(rt.scheduler as unknown as { kernel: { clock: { advance(ms: number): void } } }).kernel.clock.advance(1000)
        await runnerBack()
        expect(rt.scheduler.line(clone.lineId)!.current_session_id).not.toBe(cs)
    })

    test('a listed session stays bound; a runner that cannot list its sessions is not checked', async () => {
        const list = { ids: ['sess-e', 'sess-c1'] as string[] | null }
        const { rt, clone, cs, runnerBack } = await setup(list)
        rt.sessionOffline(cs)
        await runnerBack()
        expect(rt.scheduler.line(clone.lineId)!.current_session_id).toBe(cs)
        list.ids = null
        await runnerBack()
        expect(rt.scheduler.line(clone.lineId)!.current_session_id).toBe(cs)
    })

    test('a session that goes silent (kill -9): its runner is asked at once, not after 5 minutes', async () => {
        const list = { ids: ['sess-e', 'sess-c1'] as string[] | null }
        const { rt, clone, cs, offline } = await setup(list)
        await offline(cs) // still listed (a network blip): kept
        expect(rt.scheduler.line(clone.lineId)!.current_session_id).toBe(cs)
        list.ids = ['sess-e'] // the runner lost it
        ;(rt.scheduler as unknown as { kernel: { clock: { advance(ms: number): void } } }).kernel.clock.advance(1000)
        await offline(cs)
        expect(rt.scheduler.line(clone.lineId)!.current_session_id).not.toBe(cs)
    })

    test('listAlive reads the runner list and gives back the operationId of a spawn it ran; null throws', async () => {
        let ids: string[] | null = ['s1']
        const ex = new V1SessionExecutor(
            {
                spawnSession: async () => ({ type: 'success', sessionId: 's1' }),
                sendMessage: async () => {},
                roundRpc: async () => null,
                archiveSession: async () => {},
                sessionExists: () => true,
                defaultPlacement: () => ({ machineId: 'mac', directory: '/w' }),
                runnerSessions: async () => ids,
            },
            renderRound,
        )
        await ex.spawn({ operationId: 'op1', lineId: 'L' as never, attempt: 1, placement: { agent: 'claude', worktree: false }, statusPack: '' })
        expect(await ex.listAlive('mac' as never)).toEqual([{ sessionId: 's1' as never, operationId: 'op1' }])
        ids = null
        await expect(ex.listAlive('mac' as never)).rejects.toThrow('cannot list')
    })
})
