import { describe, expect, it } from 'vitest'
import { AxiosError } from 'axios'
import { redactLogLine, safeJson } from './logger'

// Fake secrets, put together at run time so that the secret scan of the repo does not take them for real ones.
const fake = (...p: string[]) => p.join('')

describe('log lines carry no secret', () => {
    it('an AxiosError with its request headers (the CLI token in 413 lines)', () => {
        const token = fake('Zq9', 'xY7wV6uT5sR4qP3oN2mL1kJ0')
        const err = new AxiosError('timeout of 15000ms exceeded', 'ECONNABORTED', { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } as never, url: `http://h/x?token=${token}` } as never)
        const line = redactLogLine(`[API] Backfill failed ${safeJson(err)}`)
        expect(line).not.toContain(token)
        expect(line).toContain('timeout of 15000ms exceeded')
        expect(line).toContain('application/json')
    })
    it('keys, bearer tokens, URL tokens and Claude tokens in any text', () => {
        expect(safeJson({ cliApiToken: 'abc', nested: { password: 'p', ok: 1 } })).toBe('{"cliApiToken":"[redacted]","nested":{"password":"[redacted]","ok":1}}')
        expect(redactLogLine(`curl -H "Authorization: Bearer ${fake('abcd', 'efgh1234')}"`)).toBe('curl -H "Authorization: Bearer [redacted]"')
        expect(redactLogLine('GET /sessions?token=T0K3N&x=1')).toBe('GET /sessions?token=[redacted]&x=1')
        expect(redactLogLine(`the token is ${fake('sk-ant-', 'oat01-', 'A'.repeat(30))}`)).toBe('the token is sk-ant-[redacted]')
        expect(redactLogLine('凭据类型是 sk-ant-oat01 长期令牌')).toBe('凭据类型是 sk-ant-oat01 长期令牌')
    })
})
