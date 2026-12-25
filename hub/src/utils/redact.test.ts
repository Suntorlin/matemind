import { describe, expect, test } from 'bun:test'
import { redactUrlSecrets, tokenHint } from './redact'

describe('redactUrlSecrets', () => {
    test('the value of a secret parameter goes, the rest of the line stays', () => {
        const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ4In0', 'c2lnbmF0dXJl'].join('.')
        expect(redactUrlSecrets(`<-- GET /api/events?token=${jwt}`)).toBe('<-- GET /api/events?token=[redacted]')
        expect(redactUrlSecrets(`--> GET /api/v2/stream?x=1&token=${jwt} 200 1ms`)).toBe('--> GET /api/v2/stream?x=1&token=[redacted] 200 1ms')
        expect(redactUrlSecrets('<-- GET /share/r/abc/assets/f?token=T0K3N&w=2')).toBe('<-- GET /share/r/abc/assets/f?token=[redacted]&w=2')
        expect(redactUrlSecrets('GET /x?api_key=k1&Key=k2&password=p')).toBe('GET /x?api_key=[redacted]&Key=[redacted]&password=[redacted]')
        expect(redactUrlSecrets('<-- GET /api/v2/items?status=active')).toBe('<-- GET /api/v2/items?status=active')
        expect(redactUrlSecrets('<-- GET /monkey=1')).toBe('<-- GET /monkey=1')
    })
    test('tokenHint shows 4 characters and the length', () => {
        expect(tokenHint('abcdefghijklmnop')).toBe('abcd…（16 位）')
        expect(tokenHint('short')).toBe('…')
    })
})
