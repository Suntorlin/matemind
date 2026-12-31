import { describe, expect, test } from 'bun:test'
import { NOW, timeout, world } from './comers.testkit'
import { LATE_START_MS, pidOfTimedOutStart, withPidFirst, type SessionStart } from './lateStart'

describe('a session that came after its start was given up', () => {
    test('its line still waits: the line gets it, with its start context and its words; nothing new on the list', async () => {
        const w = await world([{ type: 'error', message: timeout(78) }])
        const line = await w.open(); await w.settle()
        expect(w.ops()).toEqual([{ status: 'started', session_id: null }])
        w.clock.advance(50_000)
        await w.come('late', 78)
        expect(w.s.store.lineBySession('late')?.id).toBe(line)
        expect(w.ops()).toEqual([{ status: 'bound', session_id: 'late' }])
        expect([w.items(), w.ended()]).toEqual([0, []])
        expect(w.sent.at(-1)).toMatchObject({ sessionId: 'late', text: expect.stringContaining('写周报') })
    })

    test('the start was given up already: the line gets it all the same, and a runner that comes back does not have it stopped', async () => {
        const w = await world([{ type: 'error', message: timeout(77) }])
        const line = await w.open(); await w.settle()
        w.db.query(`UPDATE spawn_operations SET status = 'abandoned', error = 'lease expired: ' || error`).run()
        await w.come('late', 77)
        expect(w.s.store.lineBySession('late')?.id).toBe(line)
        await w.s.onRunnerReconnect('vm', [{ sessionId: 'late' }])
        expect([w.s.store.lineBySession('late')?.id, w.items(), w.ended()]).toEqual([line, 0, []])
    })

    test('a later start gave the line a session: the empty one is ended, one that may hold work is left alone; neither is an item', async () => {
        const w = await world([{ type: 'error', message: timeout(77) }])
        const line = await w.open(); await w.settle()
        w.db.query(`UPDATE spawn_operations SET status = 'abandoned'`).run()
        await w.s.attachSession(line, 'second', 'wake')
        await w.come('empty', 77)
        await w.come('busy', 77, { empty: false })
        expect(w.ended()).toEqual(['empty'])
        expect([w.items(), w.s.store.lineBySession('busy'), w.s.store.lineBySession('second')?.id]).toEqual([0, null, line])
    })

    test('two late sessions for one line: the first is taken, the second ended', async () => {
        const w = await world([{ type: 'error', message: timeout(77) }])
        const line = await w.open(); await w.settle()
        await Promise.all([w.come('a', 77), w.come('b', 77)])
        expect([w.s.store.lineBySession('a')?.id, w.s.store.lineBySession('b'), w.ended(), w.items()]).toEqual([line, null, ['b'], 0])
    })

    test('a line that is closed takes none', async () => {
        const w = await world([{ type: 'error', message: timeout(77) }])
        const line = await w.open(); await w.settle()
        w.db.query(`UPDATE work_lines SET status = 'closed', closed_at = 1 WHERE id = ?`).run(line)
        await w.come('late', 77)
        expect([w.ended(), w.items()]).toEqual([['late'], 0])
    })
})

describe('a session the user opened is an item, as before', () => {
    test.each([
        ['another process', 78, {}],
        ['part of the same number', 7, {}],
        ['no process id', null, {}],
        ['started in a terminal', 77, { byRunner: false }],
        ['on another machine', 77, { machineId: 'mac' }],
        ['before that start', 77, { createdAt: NOW - 1 }],
        ['long after it: the number is used again', 77, { createdAt: NOW + LATE_START_MS + 60_000 }],
    ] as [string, number | null, Partial<SessionStart>][])('%s', async (_name, pid, more) => {
        const w = await world([{ type: 'error', message: timeout(77) }])
        await w.open(); await w.settle()
        await w.come('mine', pid, more)
        expect(w.s.store.lineBySession('mine')?.kind).toBe('session')
        expect([w.items(), w.ended()]).toEqual([1, []])
    })
})

describe('the process id in the error', () => {
    test('it stands in front, so that the 200 characters the scheduler keeps have it whole', () => {
        const long = `${'account-1: the whole check of it has timed out; '.repeat(4)}account-2: Session webhook timeout for PID 1234567`
        expect(pidOfTimedOutStart(`Error: ${long}`.slice(0, 200))).not.toBe(1234567)
        expect(pidOfTimedOutStart(`Error: ${withPidFirst(long)}`.slice(0, 200))).toBe(1234567)
        expect(withPidFirst('no usable account')).toBe('no usable account')
        expect(pidOfTimedOutStart('Session process exited before webhook for PID 5')).toBeNull()
    })
})
