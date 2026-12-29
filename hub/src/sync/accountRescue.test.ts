import { describe, expect, it } from 'bun:test'
import type { ClaudeAccountPool } from '@matemind/protocol/schemas'
import { ACCOUNT_DEAD_TTL_MS, ClaudeAccountRescue, QUOTA_GRACE_MS, QUOTA_HOLD_MS, QUOTA_RESCUE_MAX_AGE_MS, readAccountCheck, type AccountCheck, type QuotaSession, type RescueSession } from './accountRescue'

const POOL: ClaudeAccountPool = {
    initialAccount: 'acc-d',
    autoSwitch: true,
    profiles: [
        { id: 'acc-a', email: 'a@example.com', trustGroup: 'personal', enabled: true },
        { id: 'acc-b', email: 'b@example.com', trustGroup: 'personal', enabled: false },
        { id: 'acc-c', email: 'c@example.com', trustGroup: 'personal', enabled: true },
        { id: 'acc-d', email: 'd@example.com', trustGroup: 'personal', enabled: true },
        { id: 'acc-w', email: 'w@example.com', trustGroup: 'work', enabled: true }
    ]
}

function harness(states: Record<string, AccountCheck>) {
    let now = 1_000_000
    const calls: string[] = []
    const rescue = new ClaudeAccountRescue({
        check: async (_m, id) => { calls.push(id); return states[id] ?? 'unknown' },
        pool: async () => POOL,
        now: () => now
    })
    return { rescue, calls, states, advance: (ms: number) => { now += ms } }
}

const session = (id: string, accountId: string): RescueSession => ({ id, machineId: 'm1', accountId, accountEmail: `${accountId}@example.com`, automatic: false })

describe('ClaudeAccountRescue', () => {
    it('reads the machine check: a logout or a wrong identity is dead, a check that did not run is unknown', () => {
        expect(readAccountCheck({ email: 'a@example.com', checkedAt: 1 })).toBe('ok')
        expect(readAccountCheck({ error: '账号 a@example.com 尚未在隔离目录登录，请先执行 …' })).toBe('dead')
        expect(readAccountCheck({ error: '实际登录身份或鉴权方式与账号配置不符，已阻止启动' })).toBe('dead')
        expect(readAccountCheck({ error: '账号检查没跑完：没有拿到完整的回答，机器可能太忙。这不代表登录失效，先不用重新登录' })).toBe('unknown')
        expect(readAccountCheck({ error: '无法确认 Claude 登录状态' })).toBe('unknown')
        expect(readAccountCheck(null)).toBe('unknown')
    })

    it('moves off a dead login to the default account first, within the trust group, skipping disabled and dead ones', async () => {
        const h = harness({ 'acc-a': 'dead', 'acc-c': 'ok', 'acc-d': 'dead', 'acc-w': 'ok' })
        expect((await h.rescue.replacement('m1', 'acc-a'))?.id).toBe('acc-c')
        expect(h.calls).toEqual(['acc-a', 'acc-d', 'acc-c'])
    })

    it('leaves a session alone when its login is fine or cannot be checked', async () => {
        const h = harness({ 'acc-a': 'ok', 'acc-c': 'unknown' })
        expect(await h.rescue.replacement('m1', 'acc-a')).toBeNull()
        expect(await h.rescue.replacement('m1', 'acc-c')).toBeNull()
        // Both results are kept for a while: no second check.
        await h.rescue.replacement('m1', 'acc-a')
        await h.rescue.replacement('m1', 'acc-c')
        expect(h.calls).toEqual(['acc-a', 'acc-c'])
    })

    it('checks a dead login again after a short while, so a fresh login is seen', async () => {
        const h = harness({ 'acc-a': 'dead', 'acc-c': 'dead', 'acc-d': 'dead' })
        expect(await h.rescue.replacement('m1', 'acc-a')).toBeNull()
        h.states['acc-c'] = 'ok'
        expect(await h.rescue.replacement('m1', 'acc-a')).toBeNull()
        h.advance(ACCOUNT_DEAD_TTL_MS + 1)
        expect((await h.rescue.replacement('m1', 'acc-a'))?.id).toBe('acc-c')
    })

    it('a sweep moves each session on a dead login and tells a session with no way out once', async () => {
        const h = harness({ 'acc-a': 'dead', 'acc-c': 'ok', 'acc-d': 'dead', 'acc-w': 'dead' })
        const moves: string[] = []
        const stuck: string[] = []
        const move = async (s: RescueSession, to: { id: string }) => { moves.push(`${s.id}->${to.id}`); return `${s.id}-new` }
        const result = await h.rescue.sweep([session('s1', 'acc-a'), session('s2', 'acc-c'), session('s3', 'acc-w')], move, (s) => stuck.push(s.id))
        expect(moves).toEqual(['s1->acc-c'])
        expect(result).toEqual([{ from: 's1', to: 's1-new', account: 'acc-c' }])
        expect(stuck).toEqual(['s3'])
        // Later passes leave it alone: no notice, no check, no try.
        h.advance(ACCOUNT_DEAD_TTL_MS + 1)
        const before = h.calls.length
        await h.rescue.sweep([session('s3', 'acc-w')], move, (s) => stuck.push(s.id))
        expect(stuck).toEqual(['s3'])
        expect(h.calls.length).toBe(before)
    })

    it('a sweep checks each account and reads each pool once, however many sessions use them', async () => {
        const h = harness({ 'acc-a': 'dead', 'acc-c': 'ok', 'acc-d': 'dead', 'acc-w': 'unknown' })
        let pools = 0
        const rescue = new ClaudeAccountRescue({
            check: async (_m, id) => { h.calls.push(id); return h.states[id] ?? 'unknown' },
            pool: async () => { pools += 1; return POOL },
            now: () => 1_000_000
        })
        const sessions = ['s1', 's2', 's3', 's4'].map((id) => session(id, 'acc-a')).concat([session('s5', 'acc-w'), session('s6', 'acc-w')])
        await rescue.sweep(sessions, async (s) => `${s.id}-new`, () => {})
        expect(h.calls.sort()).toEqual(['acc-a', 'acc-c', 'acc-d', 'acc-w'])
        expect(pools).toBe(1)
    })
})

describe('ClaudeAccountRescue quota', () => {
    const spentSession = (id: string, accountId: string, refusedAt: number): QuotaSession => ({ ...session(id, accountId), refusedAt })

    it('moves a session the CLI left on a spent account, after the CLI had its time, to a logged-in account not spent', async () => {
        const h = harness({ 'acc-a': 'ok', 'acc-c': 'ok', 'acc-d': 'ok', 'acc-w': 'ok' })
        const now = 1_000_000
        const moves: string[] = []
        const move = async (s: QuotaSession, to: { id: string }) => { moves.push(`${s.id}->${to.id}`); return `${s.id}-new` }
        // Within the grace: the CLI may still move it.
        expect(await h.rescue.sweepQuota([spentSession('s1', 'acc-a', now - 30_000)], move, () => {})).toEqual([])
        h.advance(QUOTA_GRACE_MS)
        expect(await h.rescue.sweepQuota([spentSession('s1', 'acc-a', now - 30_000)], move, () => {})).toEqual([{ from: 's1', to: 's1-new', account: 'acc-d' }])
        expect(h.rescue.isSpent('m1', 'acc-a')).toBe(true)
        // The same refusal, seen again on the moved session before its next reply, is not handled twice.
        expect(await h.rescue.sweepQuota([spentSession('s1-new', 'acc-d', now - 30_000)], move, () => {})).toEqual([])
        expect(moves).toEqual(['s1->acc-d'])
    })

    it('skips accounts spent within the hold and other trust groups; tells the session once when none is left', async () => {
        const h = harness({ 'acc-a': 'ok', 'acc-c': 'ok', 'acc-d': 'ok', 'acc-w': 'ok' })
        const now = 1_000_000
        h.rescue.markSpent('m1', 'acc-d', now)
        h.advance(QUOTA_GRACE_MS)
        const told: string[] = []
        const moved = await h.rescue.sweepQuota([spentSession('s1', 'acc-a', now)], async () => 'n1', (s) => told.push(s.id))
        expect(moved).toEqual([{ from: 's1', to: 'n1', account: 'acc-c' }])
        // acc-c refuses too: a, c and d are spent, w is another group, b is off.
        const none = await h.rescue.sweepQuota([spentSession('n1', 'acc-c', now + QUOTA_GRACE_MS)], async () => 'n2', (s) => told.push(s.id))
        h.advance(QUOTA_GRACE_MS)
        const again = await h.rescue.sweepQuota([spentSession('n1', 'acc-c', now + QUOTA_GRACE_MS)], async () => 'n2', (s) => told.push(s.id))
        const third = await h.rescue.sweepQuota([spentSession('n1', 'acc-c', now + QUOTA_GRACE_MS)], async () => 'n2', (s) => told.push(s.id))
        expect([...none, ...again, ...third]).toEqual([])
        expect(told).toEqual(['n1'])
        // After the hold, a spent account is a target again.
        h.advance(QUOTA_HOLD_MS)
        expect(h.rescue.isSpent('m1', 'acc-a')).toBe(false)
        expect((await h.rescue.quotaReplacement('m1', 'acc-c'))?.id).toBe('acc-d')
    })

    it('leaves an old refusal alone, and tries a failed move again next pass', async () => {
        const h = harness({ 'acc-a': 'ok', 'acc-c': 'ok', 'acc-d': 'ok' })
        h.advance(QUOTA_RESCUE_MAX_AGE_MS + 1)
        const stale = spentSession('s1', 'acc-a', 1_000_000)
        expect(await h.rescue.sweepQuota([stale], async () => 'x', () => {})).toEqual([])
        const fresh = spentSession('s2', 'acc-a', 1_000_000 + QUOTA_RESCUE_MAX_AGE_MS + 1 - QUOTA_GRACE_MS)
        let tries = 0
        const flaky = async () => (++tries === 1 ? null : 's2-new')
        expect(await h.rescue.sweepQuota([fresh], flaky, () => {})).toEqual([])
        expect(await h.rescue.sweepQuota([fresh], flaky, () => {})).toEqual([{ from: 's2', to: 's2-new', account: 'acc-d' }])
    })
})
