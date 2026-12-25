import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { InjectRound } from '@matemind/protocol/v2'
import { FileRoundLedger } from './fileLedger'
import { ROUND_LEDGER_TTL_MS } from './ledger'

const dirs: string[] = []
const tmp = () => {
    const d = mkdtempSync(join(tmpdir(), 'rounds-'))
    dirs.push(d)
    return d
}
afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const round = (id = 'r1'): InjectRound => ({
    roundId: id as never,
    attemptId: 'a1',
    bindingVersion: 2,
    items: [{ queueId: 'q1' as never, workLineId: 'L1' as never, kind: 'message', text: 'hello' }],
})

describe('FileRoundLedger', () => {
    it('records received before acting; a repeat returns the state and is not run again', () => {
        const dir = tmp()
        const l = new FileRoundLedger(dir, 's1')
        expect(l.receive(round(), 1)).toBeNull()
        expect(l.receive(round(), 2)).toBe('received')
        l.mark('r1', 'running', 3)
        expect(l.receive(round(), 4)).toBe('running')
        l.mark('r1', 'done', 5)
        expect(l.get('r1')).toBe('done')
        l.mark('r1', 'failed', 6) // terminal stays
        expect(l.get('r1')).toBe('done')
    })

    it('survives a restart (the state is on disk)', () => {
        const dir = tmp()
        new FileRoundLedger(dir, 's1').receive(round('r9'), 1)
        const again = new FileRoundLedger(dir, 's1')
        expect(again.get('r9')).toBe('received')
        expect(again.receive(round('r9'), 2)).toBe('received')
        expect(again.bindingVersion('r9')).toBe(2)
        expect(new FileRoundLedger(dir, 's2').get('r9')).toBe('unknown')
    })

    it('prunes entries older than the ledger TTL (7 days)', () => {
        const l = new FileRoundLedger(tmp(), 's1')
        l.receive(round('old'), 0)
        l.mark('old', 'done', 0)
        l.receive(round('new'), ROUND_LEDGER_TTL_MS)
        expect(l.prune(ROUND_LEDGER_TTL_MS + 1)).toBe(1)
        expect(l.get('old')).toBe('unknown')
        expect(l.get('new')).toBe('received')
    })

    it('S6: an unreadable ledger file is kept aside and the ledger fails closed', () => {
        const dir = tmp()
        new FileRoundLedger(dir, 's1').receive(round('r1'), 1)
        const file = readdirSync(dir).find((f) => f.endsWith('.json'))!
        writeFileSync(join(dir, file), '{not json')
        const l = new FileRoundLedger(dir, 's1')
        expect(l.broken).toBe(true)
        expect(l.receive(round('r1'), 2)).toBe('failed') // a repeat is never run
        expect(l.receive(round('new'), 2)).toBe('failed') // and a new round cannot be told from a repeat
        expect(readdirSync(dir).some((f) => f.includes('.corrupt-'))).toBe(true)
    })

    it('S6: prune keeps unsettled rounds past the TTL', () => {
        const l = new FileRoundLedger(tmp(), 's1')
        l.receive(round('open'), 0)
        l.receive(round('done'), 0)
        l.mark('done', 'done', 0)
        expect(l.prune(ROUND_LEDGER_TTL_MS + 1)).toBe(1)
        expect(l.get('open')).toBe('received')
        expect(l.get('done')).toBe('unknown')
    })

    it('round 3: a broken ledger stays broken after another restart, and get answers failed', () => {
        const dir = tmp()
        new FileRoundLedger(dir, 's1').receive(round('r1'), 1)
        const file = readdirSync(dir).find((f) => f.endsWith('.json'))!
        writeFileSync(join(dir, file), '{not json')
        expect(new FileRoundLedger(dir, 's1').broken).toBe(true)
        const again = new FileRoundLedger(dir, 's1') // the bad file was moved aside; the marker keeps it broken
        expect(again.broken).toBe(true)
        expect(again.get('r1')).toBe('failed')
        expect(again.receive(round('r1'), 3)).toBe('failed')
    })
})
