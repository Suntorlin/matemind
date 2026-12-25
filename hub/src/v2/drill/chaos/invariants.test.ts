import { describe, expect, it } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendJsonl, Ledgers } from './lib/ledger'
import { checkInvariants } from './lib/invariants'

function fresh() {
    return new Ledgers(mkdtempSync(join(tmpdir(), 'chaos-inv-')))
}
const ex = (l: Ledgers, ev: string, msg: string, recipient = 'B', sessionId = 's1') =>
    appendJsonl(l.execPath, { t: 0, ev, msg, recipient, sessionId, roundId: 'r', attemptId: 'a' })
const hubOk = { activeRounds: [], openSpawns: [], openQueue: [], uncertainRounds: [], bindings: [{ session_id: 's1' }] }
const runnerOk = { sessions: { s1: { id: 's1', alive: true, archived: false } } }
const byName = (cs: { name: string; ok: boolean }[], n: string) => cs.find((c) => c.name === n)!.ok

describe('checkInvariants', () => {
    it('passes when a one-way message ended once and an ask got one result', () => {
        const l = fresh()
        l.send({ t: 0, msg: 'm1', recipient: 'B', sender: 'A', kind: 'message', expect: 'exec' })
        l.send({ t: 0, msg: 'm2', recipient: 'B', sender: 'A', kind: 'ask', expect: 'result' })
        ex(l, 'start', 'm1')
        ex(l, 'end', 'm1')
        ex(l, 'start', 'm2')
        l.result({ t: 0, msg: 'm2', recipient: 'B', sender: 'A', kind: 'result', via: 'sA' })
        expect(checkInvariants(l, hubOk, runnerOk).every((c) => c.ok)).toBe(true)
    })
    it('flags a lost message, a double start and a duplicate result', () => {
        const l = fresh()
        l.send({ t: 0, msg: 'm1', recipient: 'B', sender: 'A', kind: 'message', expect: 'exec' })
        l.send({ t: 0, msg: 'm2', recipient: 'B', sender: 'A', kind: 'ask', expect: 'result' })
        ex(l, 'start', 'm2')
        ex(l, 'start', 'm2')
        l.result({ t: 0, msg: 'm2', recipient: 'B', sender: 'A', kind: 'result', via: 'sA' })
        l.result({ t: 0, msg: 'm2', recipient: 'B', sender: 'A', kind: 'result', via: 'sA' })
        const cs = checkInvariants(l, hubOk, runnerOk)
        expect(byName(cs, '不丢')).toBe(false)
        expect(byName(cs, '不重复')).toBe(false)
    })
    it('accepts a whitelisted uncertain message only with a notice', () => {
        const l = fresh()
        l.send({ t: 0, msg: 'm1', recipient: 'B', sender: 'A', kind: 'message', expect: 'exec' })
        ex(l, 'start', 'm1')
        expect(byName(checkInvariants(l, hubOk, runnerOk, { uncertain: ['m1'] }), '不丢')).toBe(false)
        l.result({ t: 0, msg: 'm1', recipient: 'B', sender: 'A', kind: 'notice_uncertain', via: 'sA' })
        expect(byName(checkInvariants(l, hubOk, runnerOk, { uncertain: ['m1'] }), '不丢')).toBe(true)
    })
    it('flags an overlapping round in one session', () => {
        const l = fresh()
        ex(l, 'overlap', 'm9')
        expect(byName(checkInvariants(l, hubOk, runnerOk), '不重复')).toBe(false)
    })
    it('flags stuck rounds, orphan sessions and bindings to dead sessions', () => {
        const l = fresh()
        const hub = { ...hubOk, activeRounds: [{ id: 'r1', status: 'sent' }], bindings: [{ session_id: 'gone' }] }
        const cs = checkInvariants(l, hub, runnerOk)
        const c = cs.find((x) => x.name === '最终一致')!
        expect(c.ok).toBe(false)
        expect(c.detail).toContain('活动轮次')
        expect(c.detail).toContain('孤儿会话 s1')
        expect(c.detail).toContain('已不在的会话 gone')
    })
})
