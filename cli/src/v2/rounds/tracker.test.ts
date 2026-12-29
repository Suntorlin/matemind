import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { InjectRound } from '@matemind/protocol/v2'
import { FileRoundLedger } from './fileLedger'
import { RoundTracker, type RoundEvent } from './tracker'

const dirs: string[] = []
afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function setup(dir = mkdtempSync(join(tmpdir(), 'tracker-'))) {
    dirs.push(dir)
    const ledger = new FileRoundLedger(dir, 'sess')
    const events: RoundEvent[] = []
    const tracker = new RoundTracker(() => ledger, (e) => void events.push(e), () => 1000)
    return { dir, ledger, events, tracker }
}

const round = (id: string, v = 2): InjectRound => ({
    roundId: id as never,
    attemptId: 'a',
    bindingVersion: v,
    items: [{ queueId: 'q' as never, workLineId: 'L' as never, kind: 'message', text: 'go' }],
})

describe('RoundTracker (CLI side of the round protocol)', () => {
    it('a message without a round passes and changes nothing', () => {
        const { tracker, events } = setup()
        expect(tracker.accept(undefined)).toBe(true)
        expect(events).toEqual([])
        expect(tracker.readyEvent({ type: 'ready' })).toEqual({ type: 'ready' })
    })

    it('a round: received on disk, ack running, and the first ready carries round id, version and outcome', () => {
        const { tracker, events, ledger } = setup()
        expect(tracker.accept(round('r1'))).toBe(true)
        expect(ledger.get('r1')).toBe('running')
        expect(events).toEqual([{ type: 'round-ack', roundId: 'r1', bindingVersion: 2, state: 'running' }])
        expect(tracker.activeRoundId).toBe('r1')
        expect(tracker.readyEvent({ type: 'ready' })).toEqual({ type: 'ready', roundId: 'r1', bindingVersion: 2, outcome: 'success' })
        expect(ledger.get('r1')).toBe('done')
        // A second ready in the same turn (some launchers send two) carries nothing.
        expect(tracker.readyEvent({ type: 'ready' })).toEqual({ type: 'ready' })
    })

    it('held (the account refused the turn, another one takes over): no ready goes out, and the round ends with the real one', () => {
        const { tracker, ledger } = setup()
        tracker.accept(round('r1'))
        tracker.hold()
        expect(tracker.readyEvent({ type: 'ready' })).toBeNull()
        expect(tracker.readyEvent({ type: 'ready' })).toBeNull()
        expect([tracker.activeRoundId, ledger.get('r1')]).toEqual(['r1', 'running'])
        expect([tracker.release(), tracker.release()]).toEqual([true, false])
        expect(tracker.readyEvent({ type: 'ready' })).toEqual({ type: 'ready', roundId: 'r1', bindingVersion: 2, outcome: 'success' })
    })

    it('nobody can take over: failed, with when the quota is back; the ledger never says done', () => {
        const { tracker, ledger } = setup()
        tracker.accept(round('r1'))
        expect(tracker.readyEvent({ type: 'ready', outcome: 'failed', quota: { resetsAt: 5 } })).toEqual({ type: 'ready', roundId: 'r1', bindingVersion: 2, outcome: 'failed', quota: { resetsAt: 5 } })
        expect(ledger.get('r1')).toBe('failed')
    })

    it('a repeated roundId (resend) is not run again: it only answers its state; a CLI restart keeps that', () => {
        const { tracker, events, dir } = setup()
        tracker.accept(round('r1'))
        expect(tracker.accept(round('r1'))).toBe(false)
        expect(events.at(-1)).toEqual({ type: 'round-ack', roundId: 'r1', bindingVersion: 2, state: 'running' })
        tracker.readyEvent({ type: 'ready' })
        // Restarted CLI, same session folder.
        const again = setup(dir)
        expect(again.tracker.accept(round('r1'))).toBe(false)
        expect(again.events).toEqual([{ type: 'round-ack', roundId: 'r1', bindingVersion: 2, state: 'done' }])
        expect(again.tracker.query('r1')).toBe('done')
        expect(again.tracker.query('nope')).toBe('unknown')
    })

    it('abort matches round id and version only (a late abort does not stop the next round)', () => {
        const { tracker } = setup()
        tracker.accept(round('r1', 3))
        expect(tracker.abort('r0', 3)).toBe(false)
        expect(tracker.abort('r1', 2)).toBe(false)
        expect(tracker.abort('r1', 3)).toBe(true)
        expect(tracker.readyEvent({ type: 'ready' })).toEqual({ type: 'ready', roundId: 'r1', bindingVersion: 3, outcome: 'aborted' })
        expect(tracker.bindingVersion).toBe(3)
    })

    it('a stopped round without a ready is seen as such; a finished one and the next round are not', () => {
        const { tracker, ledger } = setup()
        tracker.accept(round('r1', 3))
        expect(tracker.stoppedWithoutReady()).toBe(false)
        tracker.abort('r1', 3)
        expect(tracker.stoppedWithoutReady()).toBe(true)
        expect(tracker.readyEvent({ type: 'ready' })).toMatchObject({ roundId: 'r1', outcome: 'aborted' })
        expect(ledger.get('r1')).toBe('failed')
        expect(tracker.stoppedWithoutReady()).toBe(false)
        // The next round came in before the old process was gone: it must not be ended.
        tracker.accept(round('r2', 3))
        expect(tracker.stoppedWithoutReady()).toBe(false)
        expect(tracker.activeRoundId).toBe('r2')
    })

    it('R4: an earlier process wrote received and died before acting → the resend runs it once', () => {
        const { dir, ledger } = setup()
        ledger.receive(round('r4'), 1000) // crash here: on disk "received", never acted
        const again = setup(dir)
        expect(again.tracker.accept(round('r4'))).toBe(true)
        expect(again.events).toEqual([{ type: 'round-ack', roundId: 'r4', bindingVersion: 2, state: 'running' }])
        expect(again.tracker.accept(round('r4'))).toBe(false) // a second resend in the same process is not run again
    })

    it('R4: an earlier process left the round running (tools may have run) → answer failed, never rerun', () => {
        const { dir, tracker } = setup()
        tracker.accept(round('r5')) // crash while running
        const again = setup(dir)
        expect(again.tracker.accept(round('r5'))).toBe(false)
        expect(again.events).toEqual([{ type: 'ready', roundId: 'r5', bindingVersion: 2, outcome: 'failed' }])
        expect(again.tracker.query('r5')).toBe('failed')
    })

    it('S1: an aborted turn is recorded failed, never done (a lost ready cannot read back as success)', () => {
        const { tracker, ledger } = setup()
        tracker.accept(round('a1'))
        expect(tracker.abort('a1', 2)).toBe(true)
        tracker.readyEvent({ type: 'ready' })
        expect(ledger.get('a1')).toBe('failed')
        expect(tracker.query('a1')).toBe('failed')
    })

    it('S2: query answers failed for a round an earlier process left running', () => {
        const { dir, tracker } = setup()
        tracker.accept(round('q1')) // crash while running
        const again = setup(dir)
        expect(again.tracker.query('q1')).toBe('failed')
        expect(again.ledger.get('q1')).toBe('failed')
    })

    it('round 3: a turn that ends failed is recorded failed even without an abort', () => {
        const { tracker, ledger } = setup()
        tracker.accept(round('f1'))
        expect(tracker.readyEvent({ type: 'ready', outcome: 'failed' })).toMatchObject({ roundId: 'f1', outcome: 'failed' })
        expect(ledger.get('f1')).toBe('failed')
    })
})
