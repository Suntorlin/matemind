import { createHash, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { z } from 'zod'
import type { BrainDesk } from './brain'
import { createBrainRoom, type VoiceKey } from './room'

type Login = (request: Request) => Promise<string | undefined>
type Hub = (path: string, init: RequestInit) => Promise<Response>
/**
 * The voice page has one room: Gemini Live is the cerebellum, the Matemind 小哈 session is the brain.
 * Only the verified owner can open it. The Gemini key and Hub credentials never reach the browser.
 */
type Config = {
    login: Login
    site: string
    origin: string
    /** A long-lived paid key, or a trial that ends within 24 hours. */
    trial?: VoiceKey
    brain?: BrainDesk
}

const digest = (value: string) => createHash('sha256').update(value).digest()

export { readVoiceKey, readVoiceTrial } from './room'

/** Pin the team, the application audience and the individual account. Edge access
 * by itself (including a service token) never grants access to work records. */
export function previewLogin(
    issuer: string, audience: string, owner: string,
    test?: { identity: string; proof: string; expires: number },
    verify?: JWTVerifyGetKey
): Login {
    if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer) ||
        !audience || !owner.includes('@') || (test && (!test.identity || test.proof.length < 40))) {
        throw new Error('Invalid preview access policy')
    }
    const key = verify ?? createRemoteJWKSet(new URL(issuer + '/cdn-cgi/access/certs'), { timeoutDuration: 5000 })
    return async req => {
        const token = req.headers.get('cf-access-jwt-assertion')
        if (!token) return
        try {
            const { payload } = await jwtVerify(token, key, { issuer, audience, algorithms: ['RS256'], requiredClaims: ['exp', 'iat'] })
            if (payload.type !== 'app') return
            if (payload.sub && typeof payload.email === 'string' &&
                payload.email.toLowerCase() === owner.toLowerCase() && !payload.common_name) {
                return digest('user:' + payload.sub).toString('hex')
            }
            if (test && Date.now() < test.expires && payload.common_name === test.identity &&
                timingSafeEqual(digest(req.headers.get('x-preview-test') ?? ''), digest(test.proof))) {
                return digest('test:' + test.identity).toString('hex')
            }
        } catch { return }
        return undefined
    }
}

/** Only talk to a fixed loopback Hub. Neither auth credential is ever sent to a browser. */
export function previewHub(port: number, loadCredential: () => Promise<string>): Hub {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid port')
    const base = 'http://127.0.0.1:' + port
    let token: Promise<string> | undefined
    let expires = 0
    async function login() {
        const response = await fetch(base + '/api/auth', {
            redirect: 'error', method: 'POST', signal: AbortSignal.timeout(5000),
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ accessToken: await loadCredential() })
        })
        if (!response.ok) throw Error('Login unavailable')
        return z.object({ token: z.string().min(1) }).parse(await response.json()).token
    }
    return async (path, init) => {
        if (!path.startsWith('/api/') || path.includes('..') || path.includes('\\')) throw Error('Bad route')
        if (!token || Date.now() >= expires) {
            expires = Date.now() + 12 * 60_000
            token = login().catch(error => { token = undefined; throw error })
        }
        const headers = new Headers(init.headers)
        headers.set('authorization', 'Bearer ' + await token)
        const result = await fetch(base + path, { ...init, headers, redirect: 'error' })
        if (result.status === 401) token = undefined // Never retry a submission.
        return result
    }
}

const permissions = {
    'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    // The camera is for 「看着我」: frames are analysed on the device and never sent.
    'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=()',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
}
const json = (data: unknown) => Response.json(data, { headers: permissions })
const fail = (status = 404) => new Response(null, { status, headers: permissions })

// Old Matemind builds send /companion navigations to their cached /index.html,
// even for an online device. /share/ is a network-only route in those builds.
// Only the dedicated preview host serves this retirement script.
const retireWorker = [
    'self.addEventListener("install", e => e.waitUntil(self.skipWaiting()))',
    'self.addEventListener("activate", e => e.waitUntil(self.clients.claim().then(() => self.registration.unregister())))'
].join(';\n')
// Old entries (live, lab, companion) all open the same page, which then shows the one room.
const entry = /^\/(?:share\/voice\/live|(?:share\/voice|companion)(?:\/lab)?)\/?$/

export function createPreview(config: Config) {
    const room = createBrainRoom({
        key: () => config.trial,
        desk: () => config.brain,
        headers: permissions
    })
    async function api(request: Request, path: string, query: URLSearchParams) {
        if (request.headers.get('origin') && request.headers.get('origin') !== config.origin) return fail(403)
        if (request.headers.get('sec-fetch-site') === 'cross-site') return fail(403)
        const who = await config.login(request)
        if (!who) return fail(401)
        if (request.headers.get('authorization') !== 'Bearer voice-personal') return fail(403)
        return await room(request, path, query, 'personal:' + who)
    }
    return async function serve(req: Request): Promise<Response> {
        try {
            const { pathname, searchParams } = new URL(req.url)
            if (pathname.startsWith('/api/')) return await api(req, pathname, searchParams)
            if (!['GET', 'HEAD'].includes(req.method)) return fail(405)
            if (pathname === '/sw.js') return new Response(retireWorker, {
                headers: { ...permissions, 'Content-Type': 'text/javascript; charset=utf-8' }
            })
            if (pathname === '/') return new Response(null, { status: 302, headers: { ...permissions, location: '/share/voice' } })
            const file = entry.test(pathname) ? 'companion.html'
                : /^\/(?:icon\.svg|assets\/[\w.-]+\.(?:js|css|woff2?|svg|png)|assets\/face\/[\w.-]+\.(?:js|wasm|task))$/.test(pathname) ? pathname.slice(1) : null
            if (!file) return fail()
            const asset = Bun.file(join(config.site, file))
            if (!await asset.exists()) return fail()
            return new Response(asset, { headers: { ...permissions, 'Content-Type': asset.type } })
        } catch { return fail(502) }
    }
}
