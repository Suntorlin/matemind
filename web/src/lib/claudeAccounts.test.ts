import { describe, expect, it } from 'vitest'
import type { ClaudeAccountPool } from '@matemind/protocol/schemas'
import { addAccount, changeAccount, checkedPool, moveAccount, quotaLines, removeAccount } from './claudeAccounts'

const p = (id: string, enabled = true) => ({ id, email: `${id}@example.com`, enabled, trustGroup: 'personal' })
const pool: ClaudeAccountPool = { initialAccount: 'a', autoSwitch: true, profiles: [p('a'), p('b'), p('c', false)] }

describe('the list of accounts', () => {
    it('moves one place and stops at the ends', () => {
        expect(moveAccount(pool, 'b', -1).profiles.map((x) => x.id)).toEqual(['b', 'a', 'c'])
        expect(moveAccount(pool, 'a', -1)).toBe(pool)
    })
    it('the first choice passes on to the next one that is on', () => {
        expect(removeAccount(pool, 'a').initialAccount).toBe('b')
        expect(changeAccount(pool, 'a', { enabled: false }).initialAccount).toBe('b')
        expect(changeAccount(pool, 'b', { enabled: false }).initialAccount).toBe('a')
    })
    it('refuses a wrong or a double address, in plain words', () => {
        expect(() => checkedPool(addAccount(pool, 'nobody'))).toThrow('邮箱写得不对')
        expect(() => checkedPool(addAccount(pool, 'A@example.com'))).toThrow('唯一')
        expect(checkedPool(addAccount(pool, ' d@example.com ')).profiles.at(-1)!.email).toBe('d@example.com')
    })
})

describe('limits', () => {
    it('an unknown one stays unknown: no fake 0', () => {
        expect(quotaLines(undefined)).toEqual([])
        expect(quotaLines({ five_hour: { status: 'allowed', observedAt: 1 } })[0]!.used).toBeUndefined()
    })
    it('reads both shapes', () => {
        expect(quotaLines({ five_hour: { status: 'rejected', utilization: 1, observedAt: 1 } })[0]).toMatchObject({ short: '5 小时', used: 100, limited: true })
        expect(quotaLines({ usageLimits: [{ kind: 'weekly_scoped', label: 'Fable', percent: 40.4, observedAt: 1 }] })[0]).toMatchObject({ label: '一周，Fable', used: 40, limited: false })
    })
})
