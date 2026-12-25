import { describe, expect, test } from 'bun:test'
import { SyncEngine } from './syncEngine'

/** v2SessionEnded on a stand-in engine: presence lives in memory, the table keeps active=0 (deploy note 03:30). */
function ended(session: Record<string, unknown> | null, upForMs: number): boolean {
    const engine = { getSession: () => session, v2StartedAt: Date.now() - upForMs }
    return SyncEngine.prototype.v2SessionEnded.call(engine as never, 's1')
}

describe('v2SessionEnded: a bound session counts as ended only on real evidence', () => {
    const MIN = 60_000
    test('right after a hub start every session looks inactive: not ended (unless archived)', () => {
        expect(ended({ active: false, activeAt: 0, metadata: {} }, 30_000)).toBe(false)
        expect(ended({ active: false, activeAt: 0, metadata: { lifecycleState: 'archived' } }, 30_000)).toBe(true)
    })
    test('after 5 min up: never seen alive by this hub → ended; reconnected and alive → not ended', () => {
        expect(ended({ active: false, activeAt: Date.now() - 20 * MIN, metadata: {} }, 6 * MIN)).toBe(true)
        expect(ended({ active: true, activeAt: Date.now(), metadata: {} }, 6 * MIN)).toBe(false)
    })
    test('seen alive by this hub, silent for more than 5 min → ended; for a minute → not yet', () => {
        expect(ended({ active: false, activeAt: Date.now() - 6 * MIN, metadata: {} }, 20 * MIN)).toBe(true)
        expect(ended({ active: false, activeAt: Date.now() - MIN, metadata: {} }, 20 * MIN)).toBe(false)
    })
})
