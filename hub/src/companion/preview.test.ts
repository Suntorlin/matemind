import { describe, expect, it } from 'bun:test'
import { chmod, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPair, SignJWT } from 'jose'
import { type companionLiveGrant, companionBrainSetup } from '@matemind/protocol'
import { createPreview, previewLogin, readVoiceKey, readVoiceTrial } from './preview'
import { BrainDesk } from './brain'

const origin = 'https://matemind.example.com'
const example = '/api/voice/room'
const callId = '00000000-0000-4000-8000-000000000001'
function request(path: string, input?: unknown, extra?: Record<string, string>, mode = 'personal') {
    return new Request(origin + path, {
        headers: { 'content-type': 'application/json', authorization: 'Bearer voice-' + mode, origin, ...extra },
        method: input === undefined ? 'GET' : 'POST', body: JSON.stringify(input)
    })
}
function rig(trial: { key: string; expires: number } | null = { key: 'private-example', expires: Date.now() + 180_000 }) {
    const woke: string[] = []
    const desk = new BrainDesk({
        wake: async text => { woke.push(text); return { sessionId: 's1' } },
        messages: async () => []
    })
    const serve = createPreview({ origin, site: '.', login: async r => r.headers.has('denied') ? undefined : 'user', trial: trial ?? undefined, brain: desk })
    return { serve, woke }
}

describe('voice page: one brain room', () => {
    it('serves the page on every old entry without opening anything else', async () => {
        const site = await mkdtemp(join(tmpdir(), 'voice-test-'))
        try {
            await Bun.write(join(site, 'companion.html'), '<title>Voice</title>')
            const serve = createPreview({ origin, site, login: async () => undefined })
            for (const path of ['/share/voice', '/share/voice/live', '/share/voice/lab', '/share/voice/lab/', '/companion', '/companion/lab']) {
                const page = await serve(request(path))
                expect(await page.text()).toBe('<title>Voice</title>')
                expect(page.headers.get('cache-control')).toContain('no-store')
            }
            const update = await serve(request('/sw.js'))
            expect(await update.text()).toContain('unregister()')
            expect((await serve(request('/share/voice/api/sessions'))).status).toBe(404)
            expect((await serve(request(example))).status).toBe(401)
        } finally { await rm(site, { recursive: true, force: true }) }
    })
    it('pins app, issuer, expiry and owner; a service token also requires a timed second proof', async () => {
        const keys = await generateKeyPair('RS256')
        const team = 'https://example.cloudflareaccess.com'
        const email = 'person@example.com'
        const proof = 'a'.repeat(48)
        const login = previewLogin(team, 'voice-aud', email,
            { identity: 'test', proof, expires: Date.now() + 60000 }, async () => keys.publicKey)
        async function verify(data: object, audience = 'voice-aud', age = '5m', provided = '') {
            const jwt = await new SignJWT({ type: 'app', ...data }).setProtectedHeader({ alg: 'RS256' })
                .setIssuedAt().setIssuer(team).setAudience(audience).setExpirationTime(age).sign(keys.privateKey)
            return login(request(example, undefined, { 'cf-access-jwt-assertion': jwt, 'x-preview-test': provided }))
        }
        const person = { sub: 'person', email }
        expect(await verify(person)).toBeTruthy()
        expect(await login(request(example, undefined, { 'cf-access-authenticated-user-email': email }))).toBeUndefined()
        expect(await verify({ ...person, email: 'other@example.com' })).toBeUndefined()
        expect(await verify(person, 'unrelated')).toBeUndefined()
        expect(await verify(person, 'voice-aud', '-1m')).toBeUndefined()
        expect(await verify({ type: 'org', ...person })).toBeUndefined()
        expect(await verify({ common_name: 'test' })).toBeUndefined()
        expect(await verify({ common_name: 'test' }, 'voice-aud', '5m', proof)).toBeTruthy()
        expect(await verify({ common_name: 'other' }, 'voice-aud', '5m', proof)).toBeUndefined()
    })
    it('only the owner, only the personal marker, only the three brain routes', async () => {
        const { serve, woke } = rig()
        expect((await serve(request(example, undefined, { denied: 'yes' }))).status).toBe(401)
        expect((await serve(request(example, undefined, { origin: 'https://other.example.com' }))).status).toBe(403)
        for (const mode of ['trial', 'lab']) expect((await serve(request(example, undefined, {}, mode))).status).toBe(403)
        expect(await (await serve(request(example))).json()).toEqual({ brain: true })
        for (const path of ['/api/auth', '/api/sessions', '/api/voice/companion', '/api/voice/transcribe', '/api/voice/speech', '/api/employees']) {
            expect((await serve(request(path, {}))).status).toBe(403)
        }
        expect((await serve(request('/api/voice/brain', { question: '', callId }))).status).toBe(400)
        const asked = await (await serve(request('/api/voice/brain', { question: '有什么等我处理', callId }))).json() as { id: string }
        expect(woke[0]).toContain(`rid=${asked.id}]`)
        expect(await (await serve(request(`/api/voice/brain/${asked.id}?since=0&wait=0`))).json()).toMatchObject({ id: asked.id })
        const cancel = await serve(new Request(origin + `/api/voice/brain/${asked.id}`, {
            method: 'DELETE', headers: { authorization: 'Bearer voice-personal', origin }
        }))
        expect(await cancel.json()).toMatchObject({ status: 'cancelled' })
        expect((await serve(request('/api/voice/brain/end', { callId }))).status).toBe(200)
    })
    it('is off without a key, or in the last minute before a trial ends', async () => {
        for (const trial of [null, { key: 'private-example', expires: Date.now() + 30_000 }]) {
            const { serve, woke } = rig(trial)
            expect(await (await serve(request(example))).json()).toEqual({ brain: false })
            expect((await serve(request('/api/voice/brain', { question: 'q', callId }))).status).toBe(410)
            expect(woke).toHaveLength(0)
        }
    })
    it('issues only one-use, bounded grants locked to the MINIMAL brain setup; limits rapid retries', async () => {
        const { serve } = rig()
        const saved = globalThis.fetch
        const calls: Request[] = []
        try {
            globalThis.fetch = (async (url: string, init: RequestInit) => {
                calls.push(new Request(url, init))
                return Response.json({ name: 'auth_tokens/example', secret: 'never forwarded' })
            }) as typeof fetch
            const issue = (room = 'brain') => serve(request('/api/voice/live-token', {}, { 'x-companion-room': room }))
            expect((await issue('trial')).status).toBe(403)
            for (let i = 0; i < 3; i++) expect(await (await issue()).json()).toEqual({ name: 'auth_tokens/example' })
            expect((await issue()).status).toBe(429)
            expect(calls).toHaveLength(3)
            expect(calls[0].headers.get('x-goog-api-key')).toBe('private-example')
            const grant = await calls[0].json() as ReturnType<typeof companionLiveGrant>
            expect(grant.uses).toBe(1)
            expect(grant.bidiGenerateContentSetup).toEqual(companionBrainSetup)
            expect(Date.parse(grant.newSessionExpireTime)).toBeLessThanOrEqual(Date.now() + 60000)
        } finally { globalThis.fetch = saved }
    })
    it('requires a private trial file, expires across restarts and rejects an unbounded window', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'voice-trial-'))
        const file = join(dir, 'trial.json')
        const config = { key: 'example', expires: Date.now() + 360000 }
        try {
            await Bun.write(file, JSON.stringify(config))
            await chmod(file, 0o644)
            await expect(readVoiceTrial(file)).rejects.toThrow('private file')
            await chmod(file, 0o600)
            expect(await readVoiceTrial(file)).toEqual(config)
            await symlink(file, file + '-link')
            await expect(readVoiceTrial(file + '-link')).rejects.toThrow('private file')
            await Bun.write(file, JSON.stringify({ ...config, expires: Date.now() - 1 }))
            expect(await readVoiceTrial(file)).toBeUndefined()
            await Bun.write(file, JSON.stringify({ ...config, expires: Date.now() + 100_000_000 }))
            await expect(readVoiceTrial(file)).rejects.toThrow('unbounded')
        } finally { await rm(dir, { recursive: true, force: true }) }
    })
    it('reads a long-lived key only from a private file, without an expiry', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'voice-key-'))
        const file = join(dir, 'key.json')
        try {
            expect(await readVoiceKey(undefined)).toBeUndefined()
            await Bun.write(file, JSON.stringify({ key: 'example-key-with-enough-length' }))
            await chmod(file, 0o644)
            await expect(readVoiceKey(file)).rejects.toThrow('private file')
            await chmod(file, 0o600)
            expect(await readVoiceKey(file)).toEqual({ key: 'example-key-with-enough-length', expires: Number.MAX_SAFE_INTEGER })
            await Bun.write(file, JSON.stringify({ key: 'short' }))
            await expect(readVoiceKey(file)).rejects.toThrow('Invalid key file')
        } finally { await rm(dir, { recursive: true, force: true }) }
    })
})
