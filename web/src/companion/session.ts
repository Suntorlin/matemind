import { companionArea, type CompanionContext, type CompanionDecision } from '@matemind/protocol'
import type { ApiClient } from '@/api/client'
import { AudioError, capture, HOTWORDS, speak, type AudioProblem } from './audio'
import { spoken } from './proactive'
import { arithmeticReply, converse, explainSource, FRESH_MS, normalizeSpeech, present, type Exchange, type Scope, type Topic, type Turn } from './dialogue'
import { readWork, type ReadPort } from './matemind'
import { Embodiment, type DevicePort, type Mode } from './device'
import { VoiceCall, type CallOptions } from './call'
import type { BrainProgress, Mark } from './cerebellum'
import type { FaceWatch } from './face'
import { describe as describeLook, type Wellbeing } from './wellbeing'
import { journal, type Journal } from './journal'

export type VoicePort = ReadPort & Pick<ApiClient, 'getDictationStatus' | 'transcribeAudio' | 'askCompanion' | 'resolveCompanion' | 'voiceRoomFetch'>
export type MediaPort = {
    capture: typeof capture
    speak: typeof speak
    visible: () => boolean
}
type Issue = AudioProblem | 'timeout' | 'stale' | 'noModel' | 'uncertain'
type Stage = 'idle' | 'starting' | 'listening' | 'transcribing' | 'checking' | 'chatting' | 'speaking' | 'submitting'
type State = {
    calling?: boolean
    stage: Stage
    mode: Mode
    level: number
    voicing: boolean
    transcript: string
    turn?: Turn
    issue?: Issue
    loop: boolean
    barge: boolean
    armed: boolean
    readAloud: boolean
    /** 大脑房间：还在等 Matemind 回复的问题。 */
    brain?: BrainProgress[]
    /** The call lost its connection or microphone and is getting them back. */
    reconnecting?: boolean
    /** 「看着我」 is on: the front camera is analysed on this device. */
    watching?: boolean
    /** Coarse on-device reading of the user's face. Never leaves the browser except as one line. */
    wellbeing?: Wellbeing
    cameraIssue?: 'denied' | 'failed'
    /** 「看着我」 was turned on and the camera or the face model is still loading (about 10 s). */
    cameraStarting?: boolean
    /** The call ended because nobody spoke for a long time. The orb closes its eyes; one tap reopens it. */
    asleep?: boolean
    /** The phone went to the background or locked: standby is paused (no microphone, no Gemini) until the page is back. */
    paused?: boolean
}
/** look_at_user while 「看着我」 is loading. Spoken through Gemini, so it is an instruction, not the line itself. */
export const CAMERA_STARTING = '摄像头正在打开，还要几秒才能看到。只对用户说：「摄像头正在打开，等我一下。」不要说摄像头没开。'
/** Silent context lines for Gemini about 「看着我」, so a question like 「你看得到我吗」 gets the right answer. */
export const CAMERA_NOTE = {
    starting: '用户刚打开了「看着我」，摄像头正在打开，大约十秒后才能看到。这时用户问能不能看到他，只说「摄像头正在打开，等我一下」，不要说摄像头没开。不用回答这条。',
    on: '「看着我」已经打开，现在能看到用户。用户问能不能看到他、看起来怎么样时调用 look_at_user。不用回答这条。',
    off: '用户关掉了「看着我」，现在看不到用户。不用回答这条。'
} as const
const initial: State = { stage: 'idle', mode: 'idle', voicing: false, level: 0, transcript: '', loop: false, barge: false, armed: false, readAloud: true }
const browser: MediaPort = { capture, speak, visible: () => !document.hidden }

/** One owner per window. Only the current turn may publish audio, UI changes or device cues.
 * Interrupt cancels media and inference, not an external write that may already have reached Matemind. */
export class CompanionSession {
    private state: State = initial
    private readonly listeners = new Set<() => void>()
    private readonly body: Embodiment
    private serial = 0
    private current?: AbortController
    private monitoring?: AbortController
    private finish?: () => void
    private topic: Topic | null = null
    private history: Exchange[] = []
    private lastChat = 0
    private spokenProposal = false
    private expiry?: ReturnType<typeof setTimeout>
    private deadline?: ReturnType<typeof setTimeout>
    private call?: VoiceCall
    private lastVolume = 0

    constructor(private readonly api: VoicePort, private readonly home: Scope, private readonly media: MediaPort = browser, external?: DevicePort) {
        this.body = new Embodiment({
            arm: external?.arm,
            show: frame => {
                this.state = { ...this.state, mode: frame.mode, level: frame.level }
                try { external?.show(frame) } catch { /* A disconnected display never takes down a turn. */ }
            }
        })
    }

    snapshot = () => this.state
    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
    get scope() { return this.topic?.scope ?? this.home }
    finishSpeaking = () => this.finish?.()

    private set(patch: Partial<State>) {
        this.state = { ...this.state, ...patch }
        const { stage, level, issue, voicing, calling } = this.state
        const mode = stage === 'listening' || (calling && stage === 'idle') ? 'listening' : voicing ? 'speaking'
            : stage !== 'idle' ? 'thinking' : issue ? 'unavailable' : 'idle'
        this.body.project(this.serial, mode, level, this.state.brain?.length ?? 0)
        for (const listener of this.listeners) listener()
    }

    /** Trusted device controller only, never called from an answer, transcript or tool. */
    gesture(kind: 'nod' | 'wave', signal: AbortSignal) {
        return this.body.gesture(this.serial, kind, signal)
    }

    setBarge(value: boolean) {
        if (!value) {
            this.monitoring?.abort()
            this.monitoring = undefined
        }
        this.set({ barge: value && this.state.loop, armed: value && this.state.armed })
    }

    setLoop(value: boolean) {
        if (!value) this.setBarge(false)
        this.set({ loop: value && this.state.readAloud })
    }
    setSound(value: boolean) {
        if (!value) this.setBarge(false)
        this.set({ readAloud: value, loop: value && this.state.loop })
        if (!value && (this.state.voicing || this.state.stage === 'speaking')) this.interrupt()
    }

    interrupt = () => {
        this.serial++
        clearTimeout(this.deadline)
        this.current?.abort()
        this.current = undefined
        this.finish = undefined
        const unknown = this.state.stage === 'submitting'
        this.set({ stage: 'idle', level: 0, armed: false, voicing: false, transcript: '', ...(unknown && { issue: 'uncertain' as const }) })
    }

    reset = (offline = false) => {
        const uncertain = this.state.stage === 'submitting'
        this.endCall()
        this.discard()
        clearTimeout(this.expiry)
        this.topic = null
        this.history = []
        this.set({ turn: undefined, barge: false, loop: false, issue: uncertain ? 'uncertain' : offline ? 'failed' : undefined })
    }

    private face?: FaceWatch
    private faceStart?: AbortController
    private reminders?: ReturnType<typeof setInterval>
    private moodClock?: ReturnType<typeof setInterval>
    private lastLook = 0
    private spokeAt?: number
    /** Where the status page reads from. Tests pass their own. */
    log: Journal = journal

    /** Turn 「看着我」 on or off. It works with or without a call, and hanging up stops it. */
    toggleCamera = async () => {
        if (this.state.watching || this.faceStart) { this.stopCamera(); return }
        const start = this.faceStart = new AbortController()
        this.set({ cameraIssue: undefined, cameraStarting: true })
        this.call?.note(CAMERA_NOTE.starting)
        try {
            const { watchFace } = await import('./face')
            const face = await watchFace(w => {
                // Repaint at most twice a second; the mood itself changes far more slowly.
                const now = Date.now()
                if (now - this.lastLook < 500 && w.mood === this.state.wellbeing?.mood) return
                this.lastLook = now
                this.set({ wellbeing: w })
            }, start.signal)
            if (start.signal.aborted) { face.stop(); return }
            this.face = face
            this.faceStart = undefined
            this.set({ watching: true, cameraStarting: undefined })
            this.call?.note(CAMERA_NOTE.on)
            this.log.add({ t: Date.now(), k: 'camera', a: 'on' })
            this.reminders = setInterval(() => {
                const line = this.face?.tracker.reminder(Date.now(), new Date().getHours())
                if (!line) return
                this.call?.aside(line)
                this.log.add({ t: Date.now(), k: 'remind', why: line.includes('深夜') ? 'night' : line.includes('累') ? 'tired' : 'seated' })
            }, 30_000)
            // One mood point a minute: the status page draws the day from these.
            this.moodClock = setInterval(() => {
                const w = this.face?.state()
                if (w) this.log.add({ t: Date.now(), k: 'mood', m: w.mood, p: w.present ? 1 : 0 })
            }, 60_000)
        } catch (error) {
            const denied = error instanceof DOMException && /NotAllowed|Security/.test(error.name)
            if (this.faceStart === start) this.faceStart = undefined
            if (!start.signal.aborted) this.set({ cameraIssue: denied ? 'denied' : 'failed', cameraStarting: undefined })
        }
    }

    cameraStream() { return this.face?.stream }

    private stopCamera() {
        const was = Boolean(this.face || this.faceStart)
        this.faceStart?.abort()
        this.faceStart = undefined
        clearInterval(this.reminders)
        clearInterval(this.moodClock)
        if (this.face) this.log.add({ t: Date.now(), k: 'camera', a: 'off' })
        if (was) this.call?.note(CAMERA_NOTE.off)
        this.face?.stop()
        this.face = undefined
        if (this.state.watching || this.state.wellbeing || this.state.cameraStarting) this.set({ watching: false, wellbeing: undefined, cameraStarting: undefined })
    }

    /** What look_at_user answers. While the camera is still starting, 小哈 must not say it is off. */
    look(): Record<string, string | number> {
        if (!this.face && this.faceStart) return { status: 'camera_starting', instruction: CAMERA_STARTING }
        return describeLook(this.face?.state())
    }

    /** A line typed during a call: Gemini answers it like a spoken sentence. */
    type = (text: string) => {
        if (!this.call || !text.trim()) return
        this.interrupt()
        this.call.type(text)
    }

    /**
     * 主动开口的一句话。通话中交给小脑，等双方都不说话时说；没在通话时用本机语音说（没有中文语音就不出声）。
     * 免打扰由调用方（proactive.ts）挡住，这里不判断。
     */
    announce = (text: string) => {
        if (!text.trim()) return
        if (this.call) { this.call.aside(spoken(text)); return }
        this.announcing?.abort()
        const stop = this.announcing = new AbortController()
        void this.media.speak(text, stop.signal, () => {}).catch(() => {})
    }
    private announcing?: AbortController

    /** Loudness of the voice playing now, for the avatar's mouth. */
    voiceLevel = () => this.call?.outputLevel() ?? 0

    endCall = () => {
        this.stopCamera()
        if (this.call) this.log.add({ t: Date.now(), k: 'call', a: 'end' })
        const old = this.call
        this.call = undefined
        old?.close()
        this.interrupt()
        this.announcing?.abort()
        if (this.state.calling || this.state.brain || this.state.paused) this.set({ calling: false, brain: undefined, reconnecting: undefined, paused: undefined })
    }

    /** 手机切到后台或锁屏：暂停待命。 */
    pauseCall = () => {
        if (!this.call || this.call.isPaused) return
        this.call.pause()
        this.interrupt()
        this.set({ paused: true })
    }

    /** 回到页面：自动接着待命。 */
    resumeCall = async () => {
        const call = this.call
        if (!call?.isPaused) return
        this.set({ paused: undefined })
        await call.resume()
    }

    quiet = () => {
        this.call?.mute()
        this.interrupt()
    }

    async startCall(options: CallOptions) {
        if (this.call || this.state.stage === 'submitting' || this.state.turn?.receipt?.confirmation) return
        this.interrupt()
        // A duplex call owns playback and its microphone. Do not inherit a
        // muted, single-turn session or lose the last list's live reference.
        this.set({ calling: true, asleep: undefined, stage: 'starting', issue: undefined, readAloud: true, loop: false, barge: false })
        const current = () => this.call === call
        const failed = (issue: AudioProblem, fatal: boolean) => {
            if (!current()) return
            // A long silence puts the microphone to sleep; that is not a fault and must not light the amber 「要留意」.
            if (issue !== 'silent') this.log.add({ t: Date.now(), k: 'fault', issue })
            if (fatal) this.endCall()
            else this.interrupt()
            // A long silence is not a fault: the microphone goes to sleep until the user taps 小哈.
            this.set({ issue, asleep: issue === 'silent' && fatal ? true : undefined })
        }
        const call: VoiceCall = new VoiceCall(options, {
            listening: () => { if (current()) this.set({ stage: 'idle' }) },
            level: value => {
                if (!current() || Math.abs(this.lastVolume - value) < .035) return
                this.lastVolume = value
                this.set({ level: value })
            },
            began: () => {
                if (!current()) return
                this.interrupt()
                this.set({ stage: 'listening', issue: undefined })
            },
            speaking: () => this.state.voicing,
            caption: transcript => {
                // A tentative caption must not consume the last receipt or cursor.
                if (current() && this.state.stage === 'listening') this.set({ transcript })
            },
            question: async words => {
                if (current()) await this.run(undefined, undefined, undefined, words)
            },
            heard: transcript => {
                if (current()) this.set({ transcript, stage: 'checking', voicing: false, turn: undefined })
            },
            answered: (question, text, finished) => {
                if (!current()) return
                this.set({ stage: finished ? 'idle' : 'speaking', voicing: !finished, transcript: '' })
                if (text.trim()) this.show({ ...present(question, { text }), cloud: true })
            },
            fault: failed,
            brain: progress => { if (current()) this.set({ brain: progress.length ? progress : undefined }) },
            reconnecting: active => {
                if (!current()) return
                if (active && !this.state.reconnecting) this.log.add({ t: Date.now(), k: 'reconnect' })
                this.set({ reconnecting: active || undefined })
            },
            consulted: result => this.log.add({ t: Date.now(), k: 'consult', q: result.question.slice(0, 80), s: result.status, ms: result.ms, steps: result.steps }),
            look: () => this.look(),
            context: () => this.face ? CAMERA_NOTE.on : this.state.cameraStarting ? CAMERA_NOTE.starting : undefined,
            pause: minutes => this.face?.tracker.snooze(Date.now(), minutes * 60_000),
            // 只有测试页预先放了收集数组才记录。只记事件名和时间，不记内容。
            mark: (what: Mark, at: number) => {
                (window as { __xiaohaMarks?: { mark: Mark; at: number }[] }).__xiaohaMarks?.push({ mark: what, at })
                // How fast 小哈 answers out loud: from the end of the user's sentence to the first sound.
                if (what === 'userEnd') this.spokeAt = at
                else if (what === 'firstAudio' && this.spokeAt !== undefined) {
                    this.log.add({ t: Date.now(), k: 'turn', ms: Math.round(at - this.spokeAt) })
                    this.spokeAt = undefined
                }
            }
        })
        this.call = call
        this.log.add({ t: Date.now(), k: 'call', a: 'start' })
        try { await call.open() }
        catch (error) {
            failed(error instanceof AudioError ? error.issue : 'cloudFailed', true)
        }
    }

    private discard() {
        const confirmation = this.state.turn?.receipt?.confirmation
        if (confirmation) {
            void this.api.resolveCompanion({ confirmation, decision: 'cancel' }, AbortSignal.timeout(2500)).catch(() => {})
        }
    }

    private show(turn: Turn) {
        clearTimeout(this.expiry)
        this.set({ turn })
        const lifespan = turn.chat ? 300_000 : turn.checked ? Math.max(0, turn.checked + FRESH_MS - Date.now()) : FRESH_MS
        this.expiry = setTimeout(() => {
            if (this.state.turn !== turn) return
            this.topic = null
            this.history = []
            this.set({ turn: undefined, issue: !this.current && turn.checked ? 'stale' : undefined })
        }, lifespan)
    }

    private begin(stage: Stage) {
        this.interrupt()
        this.current = new AbortController()
        this.set({ issue: undefined, stage })
        return this.current.signal
    }

    private guard(signal: AbortSignal, stage: Stage, ms: number) {
        signal.throwIfAborted()
        this.set({ stage })
        clearTimeout(this.deadline)
        this.deadline = setTimeout(() => {
            if (signal.aborted) return
            this.interrupt()
            this.set({ issue: stage === 'submitting' ? 'uncertain' : 'timeout' })
        }, ms)
    }

    /** Only a reviewed, still-visible proposal has this control. Speech and model output have no path to it. */
    async decide(decision: CompanionDecision['decision']) {
        const turn = this.state.turn
        const confirmation = turn?.receipt?.confirmation
        if (!turn || !confirmation || !turn.checked || Date.now() >= turn.checked + FRESH_MS || !this.media.visible()) return
        const signal = this.begin('submitting')
        this.guard(signal, 'submitting', 25_000)
        this.set({ turn: undefined, transcript: turn.question })
        try {
            const reply = await this.api.resolveCompanion({ confirmation, decision }, signal)
            signal.throwIfAborted()
            if (!reply.receipt) throw Error('Missing receipt')
            clearTimeout(this.deadline)
            this.set({ stage: 'checking' })
            this.show(present(turn.question, reply))
            if (this.spokenProposal && this.state.readAloud && this.media.visible()) {
                await this.play(reply.text, signal, false).catch(() => {
                    if (!signal.aborted) this.set({ issue: 'noVoice' })
                })
            }
        } catch {
            if (!signal.aborted) this.set({ stage: 'checking', issue: decision === 'apply' ? 'uncertain' : 'failed' })
        } finally {
            if (!signal.aborted) this.interrupt()
        }
    }

    private async hear(signal: AbortSignal) {
        this.guard(signal, 'starting', 15_000)
        if (!(await this.api.getDictationStatus()).available) throw new AudioError('unsupported')
        signal.throwIfAborted()
        const blob = await this.media.capture(signal, done => {
            if (signal.aborted) return
            this.finish = done
            this.guard(signal, 'listening', 33_000)
        }, level => { if (!signal.aborted) this.set({ level }) })
        return this.transcribe(blob, signal)
    }

    private async transcribe(blob: Blob, signal: AbortSignal) {
        signal.throwIfAborted()
        this.finish = undefined
        this.guard(signal, 'transcribing', 20_000)
        const data = await this.api.transcribeAudio(blob, { hotwords: HOTWORDS, signal })
        signal.throwIfAborted()
        const question = normalizeSpeech(data.text)
        if (!question) throw new AudioError('silent')
        return question
    }

    /** When enabled, a fresh capture opens only after actual playout. A second controller
     * can cut the speaker without cancelling the new recording or submitting a proposal. */
    private async play(text: string, signal: AbortSignal, allowInterruption: boolean): Promise<Blob | undefined> {
        const output = new AbortController()
        const monitor = new AbortController()
        let interrupted = false
        let recording: Promise<Blob | undefined> | undefined
        const playback = AbortSignal.any([signal, output.signal])
        const input = AbortSignal.any([signal, monitor.signal])
        try {
            this.set({ stage: 'speaking' })
            await this.media.speak(text, playback, () => {
                if (playback.aborted) return
                this.set({ voicing: true })
                if (!allowInterruption || !this.state.barge || !this.media.visible()) return
                this.monitoring = monitor
                recording = this.media.capture(input, finish => {
                    if (input.aborted || playback.aborted || !this.state.barge) return
                    interrupted = true
                    this.monitoring = undefined
                    this.finish = finish
                    output.abort()
                    this.set({ voicing: false, armed: false, transcript: '' })
                    this.guard(signal, 'listening', 33_000)
                }, level => { if (interrupted && !input.aborted) this.set({ level }) }, {
                    armed: () => { if (!input.aborted) this.set({ armed: true }) }
                }).catch(() => {
                    if (!input.aborted) this.setBarge(false)
                    return undefined
                })
            })
            signal.throwIfAborted()
            if (!interrupted) return
            const blob = await recording
            signal.throwIfAborted()
            if (!blob) throw new AudioError('silent')
            return blob
        } finally {
            monitor.abort()
            if (this.monitoring === monitor) this.monitoring = undefined
        }
    }

    private remember(turn: Turn) {
        if (!turn.chat || turn !== this.state.turn) return
        this.history = [...this.history, { question: turn.question, reply: turn.answer.text }].slice(-4)
        this.lastChat = Date.now()
    }

    async run(typed?: string, replay?: Turn, captured?: Blob, spokenText?: string) {
        if (this.state.stage === 'submitting') return
        const signal = this.begin(typed || replay ? 'checking' : 'starting')
        let again = false
        let interruption: Blob | undefined
        try {
            let result = replay
            if (!result) {
                const previous = this.state.turn
                const prior = previous?.receipt
                if (prior?.confirmation) {
                    this.discard()
                    this.set({ turn: undefined })
                }
                const question = typed?.trim() || spokenText || await (captured ? this.transcribe(captured, signal) : this.hear(signal))
                signal.throwIfAborted()
                this.set({ turn: undefined, transcript: question })
                this.guard(signal, 'checking', 10_000)
                const source = explainSource(question, previous) ?? arithmeticReply(question, previous)
                const { turn, topic } = source ? { turn: source, topic: this.topic } : await converse(this.home, this.topic, question, s => readWork(this.api, s),
                    signal, Date.now, async q => {
                        const area = companionArea(q)
                        this.guard(signal, area || prior?.cursor ? 'checking' : 'chatting', 26_000)
                        if (Date.now() - this.lastChat > 300_000) this.history = []
                        const audio = !this.state.readAloud ? 'muted' : typed === undefined ? 'voice' : 'text'
                        const context: CompanionContext = {}
                        if (prior?.cursor && !prior.confirmation) context.cursor = prior.cursor
                        const scope = this.scope
                        if (scope.kind === 'session') context.sessionId = scope.id
                        if (area === 'schedules' || prior?.area === 'schedules') context.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
                        const args = [q, this.history, signal, audio] as const
                        return Object.keys(context).length ? this.api.askCompanion(...args, context) : this.api.askCompanion(...args)
                    }, prior?.cursor && !prior.confirmation ? prior.area : undefined)
                signal.throwIfAborted()
                this.topic = topic
                if (!turn) return
                result = turn
                if (!turn.chat) this.history = []
                this.spokenProposal = typed === undefined && Boolean(turn.receipt?.confirmation)
                this.show(turn)
                // An open microphone never accepts a decision. Stop it before displaying a proposal.
                if (turn.receipt?.confirmation && this.call) {
                    this.endCall()
                    return
                }
                if (typed !== undefined || !this.state.readAloud) this.remember(turn)
            }
            clearTimeout(this.deadline)
            if (result.checked !== undefined && Date.now() >= result.checked + FRESH_MS) {
                this.set({ turn: undefined, issue: 'stale' })
                return
            }
            if (replay || (typed === undefined && this.state.readAloud)) {
                const interactive = !replay && Boolean(result.chat || result.checked &&
                    (!result.receipt || ['read', 'catalog', 'clarify'].includes(result.receipt.outcome)))
                interruption = await this.play(result.answer.text, signal, interactive)
                signal.throwIfAborted()
                // The browser cannot reliably tell us how many words were heard.
                // Never teach the next turn that an interrupted answer was played in full.
                if (!replay && !interruption) this.remember(result)
                again = !this.call && interactive && this.state.loop && this.media.visible()
            }
        } catch (error) {
            if (!signal.aborted) this.set({ issue: error instanceof AudioError ? error.issue : this.state.stage === 'chatting' ? 'noModel' : 'failed' })
        } finally {
            if (!signal.aborted) {
                this.interrupt()
                if (again) void this.run(undefined, undefined, interruption)
            }
        }
    }
}
