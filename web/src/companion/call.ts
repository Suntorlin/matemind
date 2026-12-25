import { AudioError, type AudioProblem } from './audio'
import { logSentence, seconds, uplink } from './uplink'
import { openChannel, SentenceGate, volume, type CallChannel } from './duplex'
import type { BrainClient, BrainProgress, Carry, CerebellumConnection, Mark } from './cerebellum'

/** The only call room: Gemini Live is the cerebellum, the Matemind 小哈 session is the brain. */
export type CallOptions = { engine: 'brain'; brain: BrainClient }

export type CallEvents = {
    listening: () => void
    level: (value: number) => void
    began: () => void
    caption?: (partial: string) => void
    question: (question: string) => Promise<void>
    heard: (text: string) => void
    answered: (question: string, answer: string, finished: boolean) => void
    fault: (problem: AudioProblem, fatal: boolean) => void
    speaking: () => boolean
    /** Questions still waiting for Matemind and how many steps the brain has taken. */
    brain?: (progress: BrainProgress[]) => void
    /** Per-turn latency marks (performance.now). */
    mark?: (mark: Mark, at: number) => void
    /** The call is reconnecting (true) or back (false). The brain keeps working meanwhile. */
    reconnecting?: (active: boolean) => void
    /** Answer to look_at_user: the on-device camera summary, or camera_off. */
    look?: () => Record<string, string | number>
    /** Device state Gemini should know at the start of each connection (camera starting or on). */
    context?: () => string | undefined
    /** pause_reminders. */
    pause?: (minutes: number) => void
    /** One brain request finished: how it ended, how long it took, how many steps. */
    consulted?: (result: { question: string; status: string; ms: number; steps: number }) => void
}

/** Hang up after this long without anyone speaking, unless the brain is still working. */
export const IDLE_HANGUP_MS = 30 * 60_000
/** Test switch: `localStorage['xiaoha.idleMinutes'] = '1'` turns the microphone off after one quiet minute. */
export const IDLE_KEY = 'xiaoha.idleMinutes'
export function idleHangupMs(read: () => string | null = () => globalThis.localStorage?.getItem(IDLE_KEY) ?? null): number {
    let minutes = NaN
    try { minutes = Number(read()) } catch { /* Storage blocked: use the default. */ }
    return minutes >= 1 && minutes <= 30 ? minutes * 60_000 : IDLE_HANGUP_MS
}
/** Waits between reconnect attempts. After the last one the call ends. */
const BACKOFF_MS = [500, 1500, 4000, 8000, 15000]

/**
 * One call that stays up while the user switches pages. It hangs up only on the hang-up button,
 * on page unload, or after a long silence. A dropped or retired Gemini connection, or a page the
 * phone froze, is reconnected with the same call id, so unfinished brain requests still arrive.
 */
export class VoiceCall {
    readonly controller = new AbortController()
    private channel?: CallChannel
    private gate?: SentenceGate
    private idle?: ReturnType<typeof setTimeout>
    private cloud?: CerebellumConnection
    private watch?: ReturnType<typeof setTimeout>
    private retry?: ReturnType<typeof setTimeout>
    private thinking = 0
    private carry?: Carry
    private attempts = 0
    private lastFrame = 0
    private reopening = false
    /** 手机切到后台或锁屏：麦克风和 Gemini 连接都关着，回到页面再接上。 */
    private paused = false
    /** Lines said while there was no connection (paused or reconnecting): sent once one is up. */
    private asides: string[] = []

    constructor(readonly options: CallOptions, private events: CallEvents,
        private readonly page: { hidden: () => boolean; online: () => boolean } = {
            hidden: () => document.hidden, online: () => navigator.onLine !== false
        }) {}

    private kicked = () => {
        clearTimeout(this.idle)
        // 大脑还在想的时候不算冷场，不挂断。
        this.idle = setTimeout(() => this.thinking ? this.kicked() : this.events.fault('silent', true), idleHangupMs())
    }

    private async connect() {
        const { signal } = this.controller
        const { connectCerebellum } = await import('./cerebellum')
        signal.throwIfAborted()
        this.cloud = await connectCerebellum(this.channel!, {
            ...this.events,
            brain: progress => {
                this.thinking = progress.length
                this.events.brain?.(progress)
            }
        }, signal, this.options.brain, { carry: this.carry, onLost: (carry, quota) => this.lost(carry, quota) })
        this.carry = undefined
        this.attempts = 0
        this.events.reconnecting?.(false)
        for (const text of this.asides.splice(0)) this.cloud.aside(text)
    }

    /** The Gemini connection dropped or retired. Keep the microphone; get a new connection. */
    private lost(carry: Carry, quota: boolean) {
        this.cloud = undefined
        this.carry = carry
        if (this.controller.signal.aborted || this.paused) return
        if (quota || this.attempts >= BACKOFF_MS.length) {
            this.events.fault(quota ? 'cloudLimit' : 'disconnected', true)
            return
        }
        this.events.reconnecting?.(true)
        const delay = BACKOFF_MS[this.attempts++]
        clearTimeout(this.retry)
        this.retry = setTimeout(() => {
            // Offline or frozen in the background: try again when it can work.
            if (!this.page.online()) { this.attempts--; this.lost(this.carry!, false); return }
            void this.connect().catch(() => {
                if (!this.controller.signal.aborted && this.carry) this.lost(this.carry, false)
            })
        }, delay)
    }

    async open() {
        const { signal } = this.controller
        this.watch = setTimeout(() => this.events.fault('disconnected', true), 20_000)
        await this.openChannel()
        await this.connect()
        signal.throwIfAborted()
        clearTimeout(this.watch)
        this.kicked()
        this.watch = setTimeout(this.check, 1500)
        this.events.listening()
    }

    private async openChannel() {
        const { signal } = this.controller
        const channel = this.channel = await openChannel(signal)
        signal.throwIfAborted()
        // Gemini hears the raw audio; the gate only decides where a turn starts and ends.
        const gate = this.gate = new SentenceGate({
            began: frames => {
                this.kicked()
                this.events.began()
                this.cloud?.start(frames)
            },
            audio: frame => this.cloud?.input(frame),
            commit: () => {
                this.kicked()
                this.cloud?.commit()
                logSentence()
            },
            failed: long => {
                this.cloud?.discard()
                this.events.fault(long ? 'tooLong' : 'silent', false)
            }
        })
        let lastLevel = 0
        this.lastFrame = performance.now()
        channel.listen(frame => {
            if (signal.aborted) return
            const now = this.lastFrame = performance.now()
            uplink.heard += seconds(frame)
            // Do not rerender the avatar for every 20 ms packet.
            if (now - lastLevel > 75) {
                lastLevel = now
                this.events.level(Math.min(1, volume(frame) * 10))
            }
            gate.push(frame, this.events.speaking() || channel.remaining() > 0)
        })
    }

    /** The microphone went quiet. In the background that is the phone freezing the page: wait.
     * Back in the foreground, reopen the microphone and the connection with the same call. */
    private check = () => {
        if (this.controller.signal.aborted) return
        const stalled = performance.now() - this.lastFrame > 3500
        if (stalled && !this.page.hidden() && !this.reopening) void this.reopen()
        this.watch = setTimeout(this.check, 1500)
    }

    private async reopen() {
        this.reopening = true
        this.events.reconnecting?.(true)
        try {
            clearTimeout(this.retry)
            // The connection plays into the old speaker channel, so both are replaced together.
            const carry = this.detach()
            if (carry) this.carry = carry
            this.gate?.close()
            this.channel?.close()
            this.channel = undefined
            await this.openChannel()
            await this.connect()
            this.kicked()
        } catch (error) {
            if (!this.controller.signal.aborted) this.events.fault(error instanceof AudioError ? error.issue : 'disconnected', true)
        } finally { this.reopening = false }
    }

    /** Close the Gemini connection without ending the call on the brain desk. */
    private detach(): Carry | undefined {
        const cloud = this.cloud
        this.cloud = undefined
        return cloud?.detach()
    }

    mute() {
        this.cloud?.mute()
        this.channel?.silence()
    }

    /** Silent device state for Gemini; it does not answer it. */
    note(text: string) { this.cloud?.note(text) }

    /** A typed line from the user, sent as a text turn. */
    type(text: string) {
        this.kicked()
        this.cloud?.type(text)
    }

    /** A line from this device for the cerebellum to say when both sides are quiet. Kept until a connection is up. */
    aside(text: string) {
        if (this.cloud) this.cloud.aside(text)
        else this.asides = [...this.asides, text].slice(-3)
    }

    /**
     * 手机切到后台或锁屏：暂停待命。关麦、断开 Gemini，通话 ID、最近几轮和信箱都留着，大脑照常做完。
     * 暂停时不算冷场，不会因为 30 分钟没人说话挂断。
     */
    pause() {
        if (this.paused || this.controller.signal.aborted) return
        this.paused = true
        clearTimeout(this.watch)
        clearTimeout(this.retry)
        clearTimeout(this.idle)
        const carry = this.detach()
        if (carry) this.carry = carry
        this.gate?.close()
        this.gate = undefined
        this.channel?.close()
        this.channel = undefined
    }

    /** 回到页面：重开麦克风和连接，沿用同一个通话。 */
    async resume() {
        if (!this.paused || this.controller.signal.aborted) return
        this.paused = false
        await this.reopen()
        if (this.controller.signal.aborted || this.paused) return
        clearTimeout(this.watch)
        this.watch = setTimeout(this.check, 1500)
        this.events.listening()
    }

    get isPaused() { return this.paused }

    /** Loudness of what is playing now, 0–1, for the avatar's mouth. */
    outputLevel() { return this.channel?.output() ?? 0 }

    close() {
        clearTimeout(this.idle)
        clearTimeout(this.watch)
        clearTimeout(this.retry)
        this.gate?.close()
        this.controller.abort()
        this.cloud?.close()
        // A call that was between connections still owns brain requests: release them.
        if (!this.cloud && this.carry) this.options.brain.end(this.carry.callId)
        this.channel?.close()
    }
}

export { AudioError }
