import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { createPrivateSharesMiddleware, SHARE_COOKIE } from './privateShares'

const secret = new TextEncoder().encode('test-secret-test-secret-test-secret')
const sign = (s = secret) => new SignJWT({ uid: 1, ns: 'default' }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(s)

function app() {
    const a = new Hono()
    a.use('/share/*', createPrivateSharesMiddleware(secret))
    a.get('/share/r/_kit/report.css', (c) => c.text('css'))
    a.get('/share/r/:token', (c) => c.text('report'))
    a.get('/share/r/:token/assets/:id', (c) => c.text('asset'))
    a.get('/api/x', (c) => c.text('api'))
    return a
}

describe('MATEMIND_PUBLIC_SHARES_DISABLED: /share/** needs a login', () => {
    test('no token: report and asset are 404; the kit and other paths stay open', async () => {
        const a = app()
        expect((await a.request('/share/r/abc')).status).toBe(404)
        expect((await a.request('/share/r/abc/assets/1')).status).toBe(404)
        expect((await a.request('/share/r/_kit/report.css')).status).toBe(200)
        expect((await a.request('/api/x')).status).toBe(200)
    })
    test('a bad or foreign token is 404', async () => {
        const a = app()
        expect((await a.request('/share/r/abc?token=nonsense')).status).toBe(404)
        const foreign = await sign(new TextEncoder().encode('another-secret-another-secret-xx'))
        expect((await a.request(`/share/r/abc?token=${foreign}`)).status).toBe(404)
    })
    test('?token= opens the report and sets the share cookie; the cookie then opens assets', async () => {
        const a = app()
        const jwt = await sign()
        const r = await a.request(`/share/r/abc?token=${jwt}&embed=1`)
        expect(r.status).toBe(200)
        const cookie = r.headers.get('set-cookie') ?? ''
        expect(cookie).toContain(`${SHARE_COOKIE}=`)
        expect(cookie).toContain('Path=/share')
        expect(cookie).toContain('HttpOnly')
        const asset = await a.request('/share/r/abc/assets/1', { headers: { cookie: `${SHARE_COOKIE}=${jwt}` } })
        expect(asset.status).toBe(200)
    })
    test('a Bearer header also passes', async () => {
        const a = app()
        const r = await a.request('/share/r/abc', { headers: { authorization: `Bearer ${await sign()}` } })
        expect(r.status).toBe(200)
    })
})
