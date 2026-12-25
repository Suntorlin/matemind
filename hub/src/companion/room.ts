import { lstat } from 'node:fs/promises'
import { z } from 'zod'
import { companionBrainSetup, companionLiveGrant } from '@matemind/protocol'
import { consultInput, type BrainDesk } from './brain'

/**
 * 小哈的大脑房间：Gemini Live 是小脑，Matemind 里的小哈员工会话是大脑。
 * The voice preview service and the main Hub both serve these routes; each host checks its own login first.
 *
 * - GET  /api/voice/room        → { brain }: is the room open (a key and a brain are set)
 * - POST /api/voice/live-token  → a single-use Gemini token, locked to the brain setup. Needs `x-companion-room: brain`.
 * - /api/voice/brain*           → ask, wait, cancel, end: the brain requests of one owner.
 *
 * The Gemini key stays in this process. Browsers only receive single-use, setup-locked tokens.
 */
export type VoiceKey = { key: string; expires: number }

/* Key files */
const trialFile = z.object({ key: z.string().trim().min(1), expires: z.number().int().positive() }).strict()

/** An absolute expiry survives restarts. Reject symlinks and readable-by-others
 * credentials, and never include the file contents in an error. */
export async function readVoiceTrial(file?: string): Promise<VoiceKey | undefined> {
    if (!file) return undefined
    const stats = await lstat(file)
    if (!stats.isFile() || (stats.mode & 0o077)) throw Error('Trial requires a private file')
    const value = trialFile.safeParse(await Bun.file(file).json().catch(() => null))
    if (!value.success || value.data.expires > Date.now() + 86_400_000) throw Error('Invalid or unbounded trial')
    return value.data.expires > Date.now() ? value.data : undefined
}

const keyFile = z.object({ key: z.string().trim().min(20) }).strict()

/**
 * A long-lived Gemini key on a billed project (paid tier: inputs are not used to improve Google products).
 * Same file rules as the trial: a private regular file, never a symlink. The key never leaves this process;
 * browsers only receive single-use, setup-locked tokens. Rotate by replacing the file and restarting.
 */
export async function readVoiceKey(file?: string): Promise<VoiceKey | undefined> {
    if (!file) return undefined
    const stats = await lstat(file)
    if (!stats.isFile() || (stats.mode & 0o077)) throw Error('Key requires a private file')
    const value = keyFile.safeParse(await Bun.file(file).json().catch(() => null))
    if (!value.success) throw Error('Invalid key file')
    return { key: value.data.key, expires: Number.MAX_SAFE_INTEGER }
}

export type BrainRoomConfig = {
    /** A long-lived paid key, or a trial that ends within 24 hours. Read on each request. */
    key: () => VoiceKey | undefined
    /** The brain desk for this owner. */
    desk: (owner: string) => BrainDesk | undefined
    /** Extra response headers (the preview host sets its CSP here). */
    headers?: Record<string, string>
}

/** Live tokens per owner per minute. */
const GRANTS_PER_MINUTE = 3

export function createBrainRoom(config: BrainRoomConfig) {
    const headers = { 'Cache-Control': 'private, no-store', ...config.headers }
    const json = (data: unknown) => Response.json(data, { headers })
    const fail = (status = 404) => new Response(null, { status, headers })
    const grants = new Map<string, number[]>()

    async function liveToken(request: Request, key: VoiceKey, owner: string, now: number) {
        const recent = (grants.get(owner) ?? []).filter(at => at >= now - 60_000)
        if (recent.length >= GRANTS_PER_MINUTE) return fail(429)
        recent.push(now)
        grants.set(owner, recent)
        const grant = companionLiveGrant(companionBrainSetup, now)
        grant.expireTime = new Date(Math.min(key.expires, now + 600_000)).toISOString()
        const result = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', {
            headers: { 'x-goog-api-key': key.key, 'content-type': 'application/json' },
            method: 'POST', redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
            body: JSON.stringify(grant)
        })
        if (!result.ok) return fail(result.status === 429 ? 429 : 502)
        return json(z.object({ name: z.string().startsWith('auth_tokens/') }).parse(await result.json()))
    }

    async function brain(desk: BrainDesk, request: Request, path: string, query: URLSearchParams, owner: string) {
        if (request.method === 'POST' && path === '/api/voice/brain') {
            const parsed = consultInput.safeParse(await request.json().catch(() => null))
            if (!parsed.success) return fail(400)
            const asked = desk.ask(owner, parsed.data)
            return asked === 'busy' ? fail(429) : json(asked)
        }
        if (request.method === 'POST' && path === '/api/voice/brain/end') {
            const parsed = z.object({ callId: z.string().uuid() }).strict().safeParse(await request.json().catch(() => null))
            if (!parsed.success) return fail(400)
            desk.endCall(owner, parsed.data.callId)
            return json({ ok: true })
        }
        const id = /^\/api\/voice\/brain\/([0-9a-f-]{36})$/.exec(path)?.[1]
        if (!id) return fail(404)
        if (request.method === 'DELETE') {
            const view = desk.cancel(owner, id)
            return view ? json(view) : fail(404)
        }
        if (request.method !== 'GET') return fail(405)
        const since = Math.max(0, Number(query.get('since')) || 0)
        const wait = Math.min(25_000, Math.max(0, Number(query.get('wait')) || 0))
        const view = await desk.wait(owner, id, since, wait, request.signal)
        return view ? json(view) : fail(404)
    }

    /** Call only after the host has verified `owner`. Paths outside the room get 403. */
    return async function handle(request: Request, path: string, query: URLSearchParams, owner: string): Promise<Response> {
        const now = Date.now()
        const current = config.key()
        const key = current && current.expires > now + 60_000 ? current : undefined
        const desk = key ? config.desk(owner) : undefined
        if (request.method === 'GET' && path === '/api/voice/room') return json({ brain: Boolean(desk) })
        if (!desk) return fail(410)
        if (request.method === 'POST' && path === '/api/voice/live-token' && request.headers.get('x-companion-room') === 'brain') {
            return await liveToken(request, key!, owner, now)
        }
        if (path === '/api/voice/brain' || path.startsWith('/api/voice/brain/')) return await brain(desk, request, path, query, owner)
        return fail(403)
    }
}
