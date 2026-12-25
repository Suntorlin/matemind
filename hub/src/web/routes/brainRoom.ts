import { Hono, type Context } from 'hono'
import { SignJWT } from 'jose'
import { BrainDesk, hubBrainPort } from '../../companion/brain'
import { createBrainRoom, readVoiceKey, readVoiceTrial, type VoiceKey } from '../../companion/room'
import type { WebAppEnv } from '../middleware/auth'

/**
 * 主站的大脑房间：和语音预览服务同一套接口（/api/voice/room、live-token、brain*），登录用主站自己的 JWT。
 *
 * Settings (environment):
 * - MATEMIND_VOICE_GEMINI_KEY_FILE   a private JSON file {"key": "..."} (paid key), or
 * - MATEMIND_VOICE_GEMINI_TRIAL_FILE a private JSON file {"key": "...", "expires": <ms>} (trial, ends within 24 h)
 * - MATEMIND_VOICE_BRAIN_EMPLOYEE    the 小哈 brain employee id
 * Without a key or an employee the room is closed: GET /api/voice/room answers { brain: false }.
 */
export type BrainRoomOptions = {
    jwtSecret: Uint8Array
    /** The Hub's own routes, for the brain port (wake the employee, read its session). */
    dispatch: (path: string, init: RequestInit) => Promise<Response>
    keyFile?: string
    trialFile?: string
    employee?: string
    /** Tests inject a key here. */
    key?: VoiceKey
}

export function brainRoomOptionsFromEnv(): Pick<BrainRoomOptions, 'keyFile' | 'trialFile' | 'employee'> {
    return {
        keyFile: process.env.MATEMIND_VOICE_GEMINI_KEY_FILE || undefined,
        trialFile: process.env.MATEMIND_VOICE_GEMINI_TRIAL_FILE || undefined,
        employee: process.env.MATEMIND_VOICE_BRAIN_EMPLOYEE || undefined
    }
}

export function createBrainRoomRoutes(options: BrainRoomOptions): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    let key: VoiceKey | undefined = options.key
    let loaded: Promise<void> | undefined
    // Read the key file once, at the first request. A bad file closes the room; it never crashes the Hub.
    const load = () => loaded ??= (async () => {
        if (key) return
        if (options.keyFile && options.trialFile) throw Error('Set either a key file or a trial file, not both')
        key = await readVoiceKey(options.keyFile) ?? await readVoiceTrial(options.trialFile)
    })().catch(error => {
        console.error('[Voice] Brain room closed:', error instanceof Error ? error.message : 'key file')
    })

    const desks = new Map<string, BrainDesk>()
    const users = new Map<string, { uid: number; ns: string }>()
    function desk(owner: string) {
        const user = users.get(owner)
        if (!options.employee || !user) return undefined
        const known = desks.get(owner)
        if (known) return known
        // The brain acts as the signed-in user. Mint a short token per call; the web token may expire mid-request.
        const sign = () => new SignJWT({ uid: user.uid, ns: user.ns })
            .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('5m').sign(options.jwtSecret)
        const made = new BrainDesk(hubBrainPort(options.employee, async (path, init) => {
            const headers = new Headers(init.headers)
            headers.set('authorization', 'Bearer ' + await sign())
            return options.dispatch(path, { ...init, headers })
        }))
        desks.set(owner, made)
        return made
    }

    const room = createBrainRoom({ key: () => key, desk })

    const serve = async (c: Context<WebAppEnv>) => {
        if (c.req.header('sec-fetch-site') === 'cross-site') return c.body(null, 403)
        await load()
        const user = { uid: c.get('userId'), ns: c.get('namespace') }
        const owner = `user:${user.ns}:${user.uid}`
        users.set(owner, user)
        const url = new URL(c.req.url)
        return await room(c.req.raw, url.pathname, url.searchParams, owner)
    }
    app.get('/voice/room', serve)
    app.post('/voice/live-token', serve)
    app.post('/voice/brain', serve)
    app.post('/voice/brain/end', serve)
    app.on(['GET', 'DELETE'], '/voice/brain/:id', serve)
    return app
}
