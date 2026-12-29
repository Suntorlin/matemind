import { describe, expect, test } from 'bun:test'
import { SyncEngine } from './syncEngine'

/** archiveOrStop on a stand-in engine: what is done when the process of a session does not answer. */
function engine(o: { answers?: boolean; listed?: string[] | null; machineId?: string }) {
    const stopped: string[] = [], ended: string[] = []
    const self = {
        // A process that hangs sends no sign of life, so the hub shows it as offline.
        getSession: () => ({ active: false, metadata: { machineId: 'machineId' in o ? o.machineId : 'm1' } }),
        archiveSession: async () => { if (!o.answers) throw new Error('operation has timed out') },
        v2RunnerSessions: async () => o.listed ?? null,
        rpcGateway: { stopRunnerSession: async (_: string, id: string) => { stopped.push(id) } },
        handleSessionEnd: (e: { sid: string }) => { ended.push(e.sid) },
    }
    return { stopped, ended, go: () => SyncEngine.prototype.archiveOrStop.call(self as never, 's1') }
}

describe('archiveOrStop', () => {
    test('it answers: nothing more is done', async () => {
        const e = engine({ answers: true, listed: ['s1'] })
        await e.go()
        expect([e.stopped, e.ended]).toEqual([[], []])
    })
    test('it hangs: its runner ends the process', async () => {
        const e = engine({ listed: ['s1', 's2'] })
        await e.go()
        expect([e.stopped, e.ended]).toEqual([['s1'], ['s1']])
    })
    test('the runner does not have it: it is over already', async () => {
        const e = engine({ listed: ['s2'] })
        await e.go()
        expect([e.stopped, e.ended]).toEqual([[], ['s1']])
    })
    test('nobody can say: it fails, and is tried again', async () => {
        await expect(engine({ listed: null }).go()).rejects.toThrow('timed out')
        await expect(engine({ listed: ['s1'], machineId: undefined }).go()).rejects.toThrow('timed out')
    })
})
