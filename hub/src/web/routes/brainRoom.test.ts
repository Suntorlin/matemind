import { describe, expect, it } from 'bun:test'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { jwtVerify, SignJWT } from 'jose'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createBrainRoomRoutes, type BrainRoomOptions } from './brainRoom'

const secret = new TextEncoder().encode('brain-room-test-secret-0123456789abcdef')
const callId = '00000000-0000-4000-8000-000000000001'

async function login(uid = 7, ns = 'default') {
    return 'Bearer ' + await new SignJWT({ uid, ns }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('15m').sign(secret)
}

function rig(options: Partial<BrainRoomOptions> = {}) {
    const dispatched: { path: string; authorization: string | null }[] = []
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', createAuthMiddleware(secret))
    app.route('/api', createBrainRoomRoutes({
        jwtSecret: secret,
        employee: 'brain-1',
        key: { key: 'paid-key-example-0123456789', expires: Number.MAX_SAFE_INTEGER },
        dispatch: async (path, init) => {
            dispatched.push({ path, authorization: new Headers(init.headers).get('authorization') })
            if (path.endsWith('/wake')) return Response.json({ sessionId: 's1' })
            return Response.json({ messages: [] })
        },
        ...options
    }))
    const call = async (path: string, init: RequestInit = {}, auth?: string) => app.request(path, {
        ...init, headers: { 'content-type': 'application/json', authorization: auth ?? await login(), ...init.headers }
    })
    return { call, dispatched }
}

describe('main Hub: brain room', () => {
    it('needs the Hub login', async () => {
        const { call } = rig()
        expect((await call('/api/voice/room', {}, 'Bearer voice-personal')).status).toBe(401)
        expect((await call('/api/voice/room', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403)
    })

    it('opens the room and issues a single-use token; the key never leaves the Hub', async () => {
        const { call } = rig()
        const saved = globalThis.fetch
        const sent: Request[] = []
        try {
            globalThis.fetch = (async (url: string, init: RequestInit) => {
                sent.push(new Request(url, init))
                return Response.json({ name: 'auth_tokens/example', secret: 'never forwarded' })
            }) as typeof fetch
            expect(await (await call('/api/voice/room')).json()).toEqual({ brain: true })
            expect((await call('/api/voice/live-token', { method: 'POST', body: '{}' })).status).toBe(403)
            const token = await call('/api/voice/live-token', { method: 'POST', body: '{}', headers: { 'x-companion-room': 'brain' } })
            expect(token.status).toBe(200)
            const text = await token.text()
            expect(JSON.parse(text)).toEqual({ name: 'auth_tokens/example' })
            expect(text).not.toContain('paid-key')
            expect(token.headers.get('cache-control')).toContain('no-store')
            expect(sent).toHaveLength(1)
            expect(sent[0].headers.get('x-goog-api-key')).toBe('paid-key-example-0123456789')
            // Limits are per signed-in user.
            for (let i = 0; i < 2; i++) await call('/api/voice/live-token', { method: 'POST', body: '{}', headers: { 'x-companion-room': 'brain' } })
            expect((await call('/api/voice/live-token', { method: 'POST', body: '{}', headers: { 'x-companion-room': 'brain' } })).status).toBe(429)
            const other = await call('/api/voice/live-token', { method: 'POST', body: '{}', headers: { 'x-companion-room': 'brain' } }, await login(8))
            expect(other.status).toBe(200)
        } finally { globalThis.fetch = saved }
    })

    it('stays closed without a key or a brain employee', async () => {
        for (const options of [{ key: undefined }, { employee: undefined }]) {
            const { call } = rig(options)
            expect(await (await call('/api/voice/room')).json()).toEqual({ brain: false })
            expect((await call('/api/voice/live-token', { method: 'POST', body: '{}', headers: { 'x-companion-room': 'brain' } })).status).toBe(410)
        }
    })

    it('reads the key from a private file only', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'brain-room-'))
        const file = join(dir, 'gemini.key')
        try {
            await Bun.write(file, JSON.stringify({ key: 'paid-key-example-0123456789' }))
            await chmod(file, 0o644)
            const open = rig({ key: undefined, keyFile: file })
            expect(await (await open.call('/api/voice/room')).json()).toEqual({ brain: false })
            await chmod(file, 0o600)
            const ok = rig({ key: undefined, keyFile: file })
            expect(await (await ok.call('/api/voice/room')).json()).toEqual({ brain: true })
        } finally { await rm(dir, { recursive: true, force: true }) }
    })

    it('asks the brain employee as the signed-in user, and keeps each user to their own requests', async () => {
        const { call, dispatched } = rig()
        const asked = await call('/api/voice/brain', { method: 'POST', body: JSON.stringify({ question: '今天有几个任务', callId }) })
        expect(asked.status).toBe(200)
        const view = await asked.json() as { id: string; status: string }
        expect(view.status).toBe('pending')
        await Bun.sleep(20)
        expect(dispatched[0].path).toBe('/api/employees/brain-1/wake')
        const token = dispatched[0].authorization!.slice('Bearer '.length)
        const { payload } = await jwtVerify(token, secret)
        expect(payload).toMatchObject({ uid: 7, ns: 'default' })
        expect((await call(`/api/voice/brain/${view.id}`, {}, await login(8))).status).toBe(404)
        expect((await call(`/api/voice/brain/${view.id}`)).status).toBe(200)
        expect((await call(`/api/voice/brain/${view.id}`, { method: 'DELETE' })).status).toBe(200)
        expect((await call('/api/voice/brain/end', { method: 'POST', body: JSON.stringify({ callId }) })).status).toBe(200)
    })
})
