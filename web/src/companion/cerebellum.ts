import { seconds, uplink } from './uplink'
import { companionBrainSetup } from '@matemind/protocol'
import { AudioError } from './audio'
import type { CallEvents } from './call'
import type { CallChannel } from './duplex'

/**
 * 小脑：一直在线的 Gemini Live 连接（MINIMAL 档）。它负责听、接话和转述；Matemind 里的小哈员工会话是大脑。
 *
 * 小脑调用 ask_matemind 时，Gemini 自己先说一句垫话（pre_tool_speech），这里把问题交给大脑，不等结果，
 * 麦克风照常收音（background 执行模式）。大脑每多走几步，用 willContinue + SILENT 把进度悄悄写进上下文；
 * 有结论时用 WHEN_IDLE 交回去，Gemini 等用户说完再转述。
 *
 * 用户插话会让 Gemini 撤销这次工具调用（toolCallCancellation）。大脑那边不停，结论到了以后放进信箱，
 * 等双方都不说话时以「【Matemind 回复】」开头的文字补进对话，由小脑说「刚才你问的那件事……」。
 */

/** What the call controller drives: turn boundaries from the local gate, audio, and stop. */
export type CerebellumConnection = {
    start: (frames: readonly Int16Array[]) => void
    input: (pcm: Int16Array) => void
    commit: () => void
    discard: () => void
    mute: () => void
    /** Hang up: the brain desk stops waiting for this call. */
    close: () => void
    /** Drop only this connection and hand over what the next one needs. */
    detach: () => Carry
    /** A line from this device (e.g. a rest reminder) for the cerebellum to say at the next quiet moment. */
    aside: (text: string) => void
    /** The user typed a line instead of speaking it: a user turn in text. */
    type: (text: string) => void
    /** Silent context from this device (e.g. the camera is still starting). Gemini reads it and does not answer it. */
    note: (text: string) => void
}

/**
 * What survives a reconnect. A Gemini connection lives about 10 minutes and a phone may freeze the page;
 * the call keeps its id, the last six turns, unread conclusions and the brain requests still running.
 */
export type Carry = {
    callId: string
    tail: { q: string; a: string }[]
    mailbox: { question: string; instruction: string }[]
    waiting: { question: string; consult: string; version: number; steps: number }[]
}

export type ConsultStatus = 'pending' | 'delivered' | 'answered' | 'timed_out' | 'failed' | 'cancelled'
export type ConsultView = { id: string; status: ConsultStatus; version: number; instruction?: string; steps: number }
export type BrainClient = {
    ask: (input: { question: string; tail: { q: string; a: string }[]; callId: string }, signal: AbortSignal) => Promise<ConsultView>
    wait: (id: string, since: number, signal: AbortSignal) => Promise<ConsultView>
    cancel: (id: string) => void
    end: (callId: string) => void
    /** A single-use Gemini token from the host's /api/voice/live-token. */
    ticket?: (signal: AbortSignal) => Promise<string>
}
/** How the brain room reaches its host: the same login as the page (main app) or the preview marker. */
export type RoomFetch = (path: string, init: RequestInit) => Promise<Response>
export type BrainProgress = { question: string; status: ConsultStatus | 'asking'; steps: number; startedAt: number }
export type Mark = 'userEnd' | 'firstAudio' | 'toolCall' | 'brainDelivered' | 'brainAnswered' | 'resultSent' | 'resultAudio' | 'mailbox'

// 和 Hub 的 FALLBACK 同义。浏览器自己判定失败时也有话可说，不让用户干等。
const FALLBACK = {
    offline: 'Matemind 那边现在连不上。跟用户说一声你记下了，等 Matemind 恢复再查，不要编结果。',
    timeout: 'Matemind 这次没在规定时间内答完。告诉用户还在处理，结果会留在 Matemind 的小哈会话里，不要编结果。',
    busy: '已经有两件事在等 Matemind 回复。请用户等前面的结果出来再问。'
} as const
/** 比 Hub 的 150 秒长一点：正常情况下由 Hub 给出超时结论。 */
const WATCHDOG_MS = 175_000
/** 进度最多十秒报一次，而且只在等了六秒以上才报。 */
const PROGRESS_AFTER_MS = 6_000
const PROGRESS_EVERY_MS = 10_000

type Packet = {
    setupComplete?: object
    goAway?: object
    error?: { code?: number }
    serverContent?: {
        interrupted?: boolean
        inputTranscription?: { text?: string }
        outputTranscription?: { text?: string }
        modelTurn?: { parts?: { inlineData?: { data?: string; mimeType?: string } }[] }
        turnComplete?: boolean
        generationComplete?: boolean
    }
    toolCall?: { functionCalls?: { id?: string; name?: string; args?: { question?: unknown; minutes?: unknown } }[] }
    toolCallCancellation?: { ids?: string[] }
}

type Pending = {
    fnId: string
    question: string
    startedAt: number
    consult?: string
    version: number
    steps: number
    lastProgress: number
    orphan: boolean
    delivered?: boolean
    done: boolean
    controller: AbortController
}

export type CerebellumEvents = CallEvents & {
    brain?: (progress: BrainProgress[]) => void
    mark?: (mark: Mark, at: number) => void
}

function pcmData(data: string) {
    const raw = atob(data)
    if (raw.length % 2 || raw.length > 480000) throw Error('Invalid audio')
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    return new Int16Array(bytes.buffer)
}

const google = 'generativelanguage.googleapis.com'

// A routing marker for the preview host, NOT a login credential. The preview server authenticates every request.
const personal: RoomFetch = (path, init) => {
    const headers = new Headers(init.headers)
    headers.set('authorization', 'Bearer voice-personal')
    return fetch(path, { ...init, headers, credentials: 'same-origin' })
}

async function brainTicket(signal: AbortSignal, send: RoomFetch = personal) {
    const response = await send('/api/voice/live-token', {
        method: 'POST', signal, redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-companion-room': 'brain' },
        body: '{}'
    })
    if (response.status === 410) throw new AudioError('trialExpired')
    if (response.status === 429) throw new AudioError('cloudLimit')
    if (!response.ok) throw new AudioError('cloudFailed')
    const { name } = await response.json()
    if (typeof name !== 'string' || !name.startsWith('auth_tokens/') || name.length > 8192) throw new AudioError('cloudFailed')
    return name
}

export async function connectCerebellum(
    channel: CallChannel, events: CerebellumEvents, signal: AbortSignal, brain: BrainClient,
    options: {
        ticket?: (signal: AbortSignal) => Promise<string>; now?: () => number; socket?: (url: string) => WebSocket
        /** Resume a call after a reconnect. */
        carry?: Carry
        /** Called instead of a fatal fault when a live connection drops or retires; the caller reconnects. */
        onLost?: (carry: Carry, quota: boolean) => void
        /** Retire the connection before Google's limit. Default 9.5 minutes. */
        lifetimeMs?: number
    } = {}
): Promise<CerebellumConnection> {
    const now = options.now ?? (() => performance.now())
    const name = await (options.ticket ?? brain.ticket ?? brainTicket)(signal)
    signal.throwIfAborted()
    const url = 'wss://' + google + '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained'
    const socket = options.socket ? options.socket(url + '?access_token=' + encodeURIComponent(name))
        : new WebSocket(url + '?access_token=' + encodeURIComponent(name))
    socket.binaryType = 'arraybuffer'
    const callId = options.carry?.callId ?? crypto.randomUUID()
    const decoder = new TextDecoder()
    const pending = new Map<string, Pending>()
    const mailbox: Carry['mailbox'] = [...options.carry?.mailbox ?? []]
    const asides: string[] = []
    const tail: Carry['tail'] = [...options.carry?.tail ?? []]
    let live = false
    let closed = false
    let userTalking = false
    let modelTalking = false
    let muted = false
    let heard = ''
    // A late brain result has no user turn of its own: the screen shows the question it answers.
    let about = ''
    let response = ''
    let firstAudio = false
    // 结论交回去以后，下一段声音就是小脑在转述它。只用来打点。
    let relaying = false
    // 结论交回时小脑还在说别的：等这一轮说完，下一轮的声音才是转述。
    let relayAfterTurn = false
    let settle: ReturnType<typeof setTimeout> | undefined
    let retiring = false
    let lifetime: ReturnType<typeof setTimeout> | undefined

    const mark = (what: Mark) => events.mark?.(what, now())
    const progress = () => events.brain?.([...pending.values()].filter(p => !p.done).map(p => ({
        question: p.question, status: p.consult ? (p.steps ? 'delivered' : 'pending') : 'asking', steps: p.steps, startedAt: p.startedAt
    })))

    return new Promise<CerebellumConnection>((resolve, reject) => {
        function send(message: object) {
            if (closed) return
            if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 128000) { failure(); return }
            try { socket.send(JSON.stringify(message)) } catch { failure() }
        }
        function shutdown(end: boolean): Carry {
            const waiting = [...pending.values()].filter(p => !p.done && p.consult)
                .map(p => ({ question: p.question, consult: p.consult!, version: p.version, steps: p.steps }))
            const carry: Carry = { callId, tail: [...tail], mailbox: [...mailbox], waiting }
            if (closed) return carry
            closed = true
            live = false
            clearTimeout(lifetime)
            clearTimeout(settle)
            signal.removeEventListener('abort', close)
            for (const p of pending.values()) p.controller.abort()
            pending.clear()
            if (end) brain.end(callId)
            socket.onmessage = socket.onclose = socket.onerror = socket.onopen = null
            socket.close()
            reject(new AudioError('cloudFailed'))
            return carry
        }
        function close() { shutdown(true) }
        function failure(quota = false) {
            if (closed) return
            if (live && options.onLost) {
                options.onLost(shutdown(false), quota)
                return
            }
            if (live) events.fault(quota ? 'cloudLimit' : 'disconnected', true)
            else reject(new AudioError(quota ? 'cloudLimit' : 'cloudFailed'))
            close()
        }
        /** Hand over to a fresh connection at a quiet moment, at most 30 seconds late. */
        function retire(deadline = now() + 30_000) {
            if (closed) return
            retiring = true
            if (!idle() && now() < deadline) { setTimeout(() => retire(deadline), 500); return }
            failure()
        }
        signal.addEventListener('abort', close, { once: true })

        function input(samples: Int16Array) {
            if (!closed) uplink.sent += seconds(samples)
            const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength)
            let binary = ''
            for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
            send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: btoa(binary) } } })
        }

        /** 双方都不说话，而且声音放完了，才把信箱里迟到的结论补进对话。 */
        function idle() { return !userTalking && !modelTalking && channel.remaining() <= 0 }
        function flush() {
            clearTimeout(settle)
            if (closed || !(mailbox.length || asides.length)) return
            if (!idle()) { settle = setTimeout(flush, 400); return }
            const letter = mailbox.shift()
            if (letter) { mark('mailbox'); relaying = true }
            about = letter?.question ?? ''
            send({ realtimeInput: { activityStart: {} } })
            send({ realtimeInput: { text: letter ? `【Matemind 回复】刚才问的「${letter.question}」：${letter.instruction}` : asides.shift()! } })
            send({ realtimeInput: { activityEnd: {} } })
            modelTalking = true
            if (mailbox.length || asides.length) settle = setTimeout(flush, 400)
        }

        function reply(p: Pending, result: { status: string; instruction?: string; steps?: number }, final: boolean) {
            if (closed || p.done) return
            if (final) {
                p.done = true
                p.controller.abort()
                pending.delete(p.fnId)
                mark('brainAnswered')
                events.consulted?.({ question: p.question, status: result.status, ms: Math.round(now() - p.startedAt), steps: p.steps })
            }
            if (p.orphan) {
                if (final && result.instruction) { mailbox.push({ question: p.question, instruction: result.instruction }); flush() }
                progress()
                return
            }
            if (final) {
                about = p.question
                mark('resultSent')
                if (modelTalking) relayAfterTurn = true
                else relaying = true
            }
            send({ toolResponse: { functionResponses: [{
                id: p.fnId, name: 'ask_matemind',
                response: result,
                willContinue: !final,
                scheduling: final ? 'WHEN_IDLE' : 'SILENT'
            }] } })
            progress()
        }

        async function consult(p: Pending) {
            const watchdog = setTimeout(() => reply(p, { status: 'timed_out', instruction: FALLBACK.timeout }, true),
                Math.max(1000, WATCHDOG_MS - (now() - p.startedAt)))
            try {
                // A carried request is already on the brain desk: only keep waiting for it.
                const asked: ConsultView = p.consult ? { id: p.consult, status: 'delivered', version: p.version, steps: p.steps }
                    : await brain.ask({ question: p.question, tail: tail.slice(-6), callId }, p.controller.signal)
                p.consult = asked.id
                p.version = asked.version
                progress()
                let view = asked
                while (!p.done && !['answered', 'timed_out', 'failed', 'cancelled'].includes(view.status)) {
                    view = await brain.wait(asked.id, p.version, p.controller.signal)
                    if (p.done) return
                    if (view.status === 'delivered' && !p.delivered) { p.delivered = true; mark('brainDelivered') }
                    p.version = view.version
                    if (view.steps !== p.steps) {
                        p.steps = view.steps
                        progress()
                        const t = now()
                        if (t - p.startedAt >= PROGRESS_AFTER_MS && t - p.lastProgress >= PROGRESS_EVERY_MS) {
                            p.lastProgress = t
                            reply(p, { status: 'working', steps: p.steps }, false)
                        }
                    }
                }
                if (view.status === 'cancelled') return
                reply(p, { status: view.status, instruction: view.instruction }, true)
            } catch (error) {
                if (p.done || closed) return
                const busy = error instanceof Error && error.message === 'busy'
                reply(p, { status: 'failed', instruction: busy ? FALLBACK.busy : FALLBACK.offline }, true)
            } finally { clearTimeout(watchdog) }
        }

        function toolCall(fn: { id?: string; name?: string; args?: { question?: unknown; minutes?: unknown } }) {
            if (!fn.id || pending.has(fn.id)) return
            // Device-side tools answer at once and never reach the brain.
            if (fn.name === 'look_at_user' || fn.name === 'pause_reminders') {
                const args = fn.args ?? {}
                let response: Record<string, string | number>
                if (fn.name === 'look_at_user') response = events.look?.() ?? { status: 'camera_off', instruction: '摄像头没开，看不到用户。' }
                else {
                    const minutes = Math.max(10, Math.min(240, Math.round(Number(args.minutes) || 60)))
                    events.pause?.(minutes)
                    response = { status: 'ok', instruction: `好的，${minutes} 分钟内不再提醒休息。` }
                }
                send({ toolResponse: { functionResponses: [{ id: fn.id, name: fn.name, response, scheduling: 'WHEN_IDLE' }] } })
                return
            }
            mark('toolCall')
            const question = typeof fn.args?.question === 'string' ? fn.args.question.trim().slice(0, 500) : ''
            if (fn.name !== 'ask_matemind' || !question) {
                send({ toolResponse: { functionResponses: [{ id: fn.id, name: fn.name, response: { status: 'failed', instruction: '没听清要问 Matemind 什么，请用户再说一遍。' }, scheduling: 'WHEN_IDLE' }] } })
                return
            }
            const t = now()
            const p: Pending = { fnId: fn.id, question, startedAt: t, version: 0, steps: 0, lastProgress: -Infinity, orphan: false, done: false, controller: new AbortController() }
            pending.set(fn.id, p)
            progress()
            void consult(p)
        }

        function finishTurn() {
            const q = heard.trim() || about
            const a = response.trim()
            if (q || a) {
                tail.push({ q: q.slice(0, 500), a: a.slice(0, 600) })
                while (tail.length > 6) tail.shift()
            }
            if (a) events.answered(q, a, true)
            heard = ''
            response = ''
            modelTalking = false
            muted = false
            if (relayAfterTurn) { relayAfterTurn = false; relaying = true }
            flush()
        }

        // Requests from before the reconnect: their tool calls belonged to the old connection,
        // so their conclusions go through the mailbox.
        for (const w of options.carry?.waiting ?? []) {
            const p: Pending = { fnId: 'carried:' + w.consult, question: w.question, startedAt: now(), consult: w.consult,
                version: w.version, steps: w.steps, lastProgress: -Infinity, orphan: true, done: false, controller: new AbortController() }
            pending.set(p.fnId, p)
            void consult(p)
        }

        lifetime = setTimeout(() => retire(), options.lifetimeMs ?? 570_000)
        socket.onopen = () => send({ setup: companionBrainSetup })
        socket.onerror = () => failure()
        socket.onclose = event => failure(event.code === 1013)
        socket.onmessage = message => {
            try {
                const packet: Packet = JSON.parse(typeof message.data === 'string' ? message.data : decoder.decode(message.data))
                if (packet.error) return failure(packet.error.code === 429)
                // Google will close soon: move to a new connection at the next quiet moment.
                if (packet.goAway) { if (!retiring) retire(now() + 5_000); return }
                if (packet.setupComplete && !live) {
                    live = true
                    resolve(connection)
                    const state = events.context?.()
                    if (state) connection.note(state)
                    progress()
                    if (mailbox.length) flush()
                }
                for (const id of packet.toolCallCancellation?.ids ?? []) {
                    const p = pending.get(id)
                    // 用户打断了小脑，不等于不要结论了。大脑照常做完，结论改走信箱。
                    if (p) p.orphan = true
                }
                for (const fn of packet.toolCall?.functionCalls ?? []) toolCall(fn)
                const content = packet.serverContent
                if (!content) return
                const said = content.inputTranscription?.text
                if (typeof said === 'string') {
                    heard = (heard + said).slice(-500)
                    if (userTalking) events.caption?.(heard)
                }
                if (content.interrupted) {
                    channel.silence()
                    response = ''
                    modelTalking = false
                    return
                }
                const text = content.outputTranscription?.text
                if (typeof text === 'string') response = (response + text).slice(0, 1600)
                let audio = false
                for (const part of content.modelTurn?.parts ?? []) {
                    const binary = part.inlineData
                    if (!binary?.data || !binary.mimeType?.startsWith('audio/pcm') || muted) continue
                    channel.enqueue(pcmData(binary.data), 24000)
                    audio = true
                }
                if (audio) {
                    modelTalking = true
                    if (!firstAudio) { firstAudio = true; mark('firstAudio') }
                    if (relaying) { relaying = false; mark('resultAudio') }
                    if (response.trim()) events.answered(heard.trim() || about, response.trim(), false)
                }
                if (content.turnComplete) {
                    // 等声音放完再算这一轮结束，信箱才不会抢话。
                    const wait = 120 + channel.remaining() * 1000
                    clearTimeout(settle)
                    settle = setTimeout(finishTurn, wait)
                }
            } catch { failure() }
        }

        const connection: CerebellumConnection = {
            start(frames) {
                // 用户开口：停掉正在放的声音，但不撤销任何大脑请求。
                userTalking = true
                muted = false
                firstAudio = false
                channel.silence()
                modelTalking = false
                clearTimeout(settle)
                heard = ''
                about = ''
                send({ realtimeInput: { activityStart: {} } })
                for (const frame of frames) input(frame)
            },
            input,
            commit() {
                userTalking = false
                mark('userEnd')
                send({ realtimeInput: { activityEnd: {} } })
                events.heard(heard.trim())
            },
            discard() {
                userTalking = false
                send({ realtimeInput: { activityEnd: {} } })
                flush()
            },
            mute() {
                muted = true
                channel.silence()
            },
            close,
            detach: () => shutdown(false),
            aside(text) {
                if (closed || !text.trim()) return
                asides.push(text.slice(0, 500))
                flush()
            },
            note(text) {
                if (closed || !text.trim()) return
                send({ clientContent: { turns: [{ role: 'user', parts: [{ text: '【设备状态】' + text.slice(0, 300) }] }], turnComplete: false } })
            },
            type(text) {
                const line = text.trim().slice(0, 500)
                if (closed || !line) return
                muted = false
                firstAudio = false
                channel.silence()
                modelTalking = false
                clearTimeout(settle)
                heard = line
                send({ realtimeInput: { activityStart: {} } })
                send({ realtimeInput: { text: line } })
                send({ realtimeInput: { activityEnd: {} } })
                mark('userEnd')
                events.heard(line)
            }
        }
    })
}

/** 大脑房间的客户端：只走本人个人区，长轮询每次最多 20 秒。`send` 带上宿主的登录。 */
export function roomBrain(send: RoomFetch): BrainClient {
    const headers = { 'content-type': 'application/json' }
    const read = async (response: Response) => {
        if (response.status === 429) throw Error('busy')
        if (!response.ok) throw Error('unavailable')
        return await response.json() as ConsultView
    }
    return {
        ask: async (input, signal) => read(await send('/api/voice/brain', {
            method: 'POST', headers, body: JSON.stringify(input), signal, redirect: 'error', cache: 'no-store'
        })),
        wait: async (id, since, signal) => read(await send(`/api/voice/brain/${encodeURIComponent(id)}?since=${since}&wait=20000`, {
            headers, signal, redirect: 'error', cache: 'no-store'
        })),
        cancel: id => { void send(`/api/voice/brain/${encodeURIComponent(id)}`, { method: 'DELETE', headers, keepalive: true }).catch(() => {}) },
        end: callId => {
            void send('/api/voice/brain/end', { method: 'POST', headers, body: JSON.stringify({ callId }), keepalive: true }).catch(() => {})
        },
        ticket: signal => brainTicket(signal, send)
    }
}

/** 预览页用的大脑客户端：语音预览服务按 Cloudflare Access 登录认人。 */
export function previewBrain(): BrainClient {
    return roomBrain(personal)
}
