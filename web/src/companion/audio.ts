/** Local voice I/O only. One bounded recording per turn; no third-party voice SDK. */
export const HOTWORDS = ['会话', '小哈', 'Matemind', 'Mate', '工作区', '工作台', '待办', '草案', '下一件', '验收', '待确认', '进度', '会话列表', '数字员工', '定时任务', '工作日', '机械臂']
export type AudioProblem = 'denied' | 'unsupported' | 'silent' | 'failed' | 'noVoice' | 'tooLong' | 'disconnected' | 'cloudFailed' | 'cloudLimit'
    | 'cloudTimeout' | 'trialExpired'
export class AudioError extends Error {
    constructor(readonly issue: AudioProblem) { super(issue) }
}

export function chineseVoice(voices: SpeechSynthesisVoice[]) {
    const local = voices.filter(v => v.localService && /^zh(?:[-_]|$)/i.test(v.lang))
    return local.find(v => /^(婷婷|Tingting|Ting-Ting)$/i.test(v.name))
        ?? local.find(v => /^zh[-_](CN|Hans)/i.test(v.lang)) ?? local[0]
}

export function speak(text: string, signal: AbortSignal, onStart: () => void): Promise<void> {
    const synth = window.speechSynthesis
    const voice = synth && chineseVoice(synth.getVoices())
    if (!voice || !window.SpeechSynthesisUtterance) return Promise.reject(new AudioError('noVoice'))
    return new Promise((resolve, reject) => {
        signal.throwIfAborted()
        const line = new SpeechSynthesisUtterance(text)
        line.lang = voice.lang
        line.voice = voice
        let timeout = window.setTimeout(fail, 4000)
        function clean() {
            clearTimeout(timeout)
            signal.removeEventListener('abort', stop)
            line.onstart = line.onend = line.onerror = null
        }
        function stop() {
            clean()
            synth.cancel()
            resolve()
        }
        function fail() {
            clean()
            synth.cancel()
            reject(new AudioError('noVoice'))
        }
        line.onstart = () => {
            clearTimeout(timeout)
            timeout = window.setTimeout(fail, 45000)
            onStart()
        }
        line.onend = () => { clean(); resolve() }
        line.onerror = fail
        signal.addEventListener('abort', stop, { once: true })
        try { synth.speak(line) } catch { fail() }
    })
}

/** Leave room for a mid-sentence correction. The continuous path overlaps ASR with this pause. */
export class EndOfTurn {
    private voiced: number
    private lastVoice = 0

    constructor(speechConfirmed = false) {
        this.voiced = speechConfirmed ? 3 : 0
    }

    sample(elapsed: number, level: number): 'listen' | 'finish' | 'silent' {
        if (level > 0.012) {
            this.voiced++
            this.lastVoice = elapsed
        }
        if (this.voiced < 3) return elapsed >= 9000 ? 'silent' : 'listen'
        return elapsed >= 30000 || elapsed - this.lastVoice >= 2000 ? 'finish' : 'listen'
    }
}

// Opt-in interruption only. Look for sustained near-end speech, not one click or the
// first blast of playback. This is energy detection, not speaker recognition.
export class InterruptionGate {
    private streak = 0
    sample(elapsed: number, rms: number) {
        if (elapsed < 300) return false
        this.streak = rms >= 0.024 ? this.streak + 1 : 0
        return this.streak >= 4
    }
}

export async function capture(
    signal: AbortSignal,
    onReady: (finish: () => void) => void,
    onLevel: (level: number) => void,
    monitor?: { armed: () => void }
): Promise<Blob> {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new AudioError('unsupported')
    signal.throwIfAborted()
    let stream: MediaStream
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
    } catch (error) {
        throw new AudioError(error instanceof DOMException && /NotAllowed|Security/.test(error.name) ? 'denied' : 'unsupported')
    }
    let context: AudioContext | undefined
    let timer: number | undefined
    let delayed: MediaStream | undefined
    try {
        signal.throwIfAborted()
        const mimeType = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']
            .find(type => MediaRecorder.isTypeSupported?.(type))
        let analyser: AnalyserNode | undefined
        try {
            context = new AudioContext()
            analyser = context.createAnalyser()
            analyser.fftSize = 1024
            const source = context.createMediaStreamSource(stream)
            source.connect(analyser)
            if (monitor) {
                // Retain only a short, local pre-roll so the first syllable survives detection.
                // No MediaRecorder runs until the gate opens. No loopback to the speakers.
                const delay = context.createDelay(1)
                delay.delayTime.value = 0.36
                const dest = context.createMediaStreamDestination()
                source.connect(delay).connect(dest)
                delayed = dest.stream
            }
            void context.resume().catch(() => {})
        } catch {
            if (monitor) throw new AudioError('unsupported')
            analyser = undefined // Still allow manual finish for an ordinary recording.
        }
        const recorder = new MediaRecorder(delayed ?? stream, mimeType ? { mimeType } : undefined)
        const gate = new InterruptionGate()
        const samples = new Float32Array(1024)
        const detector = new EndOfTurn(Boolean(monitor))
        const parts: Blob[] = []
        return await new Promise<Blob>((resolve, reject) => {
            const finish = () => {
                if (recorder.state !== 'inactive') recorder.stop()
            }
            const cancel = () => {
                finish()
                reject(signal.reason)
            }
            recorder.ondataavailable = e => { if (!signal.aborted && e.data.size) parts.push(e.data) }
            recorder.onerror = () => reject(new AudioError('failed'))
            recorder.onstop = () => {
                signal.removeEventListener('abort', cancel)
                if (!parts.length || signal.aborted) reject(new AudioError('silent'))
                else resolve(new Blob(parts, { type: recorder.mimeType || mimeType || parts[0].type }))
            }
            signal.addEventListener('abort', cancel, { once: true })
            const opened = performance.now()
            let recordingAt = opened
            let recording = false
            const start = () => {
                recording = true
                recordingAt = performance.now()
                try { recorder.start() } catch { reject(new AudioError('failed')); return }
                onReady(finish)
            }
            if (monitor) monitor.armed()
            else start()
            timer = window.setInterval(() => {
                if (signal.aborted) return
                const now = performance.now()
                const elapsed = now - recordingAt
                if (recording && elapsed >= 30000) { finish(); return }
                if (!analyser || context?.state !== 'running') return
                analyser.getFloatTimeDomainData(samples)
                let energy = 0
                for (const s of samples) energy += s * s
                const rms = Math.sqrt(energy / samples.length)
                if (!recording) {
                    if (!gate.sample(now - opened, rms)) return
                    start()
                }
                onLevel(Math.min(1, rms * 10))
                const next = detector.sample(now - recordingAt, rms)
                if (next === 'silent') reject(new AudioError('silent'))
                if (next !== 'listen') finish()
            }, 60)
        })
    } finally {
        clearInterval(timer)
        stream.getTracks().forEach(track => track.stop())
        delayed?.getTracks().forEach(track => track.stop())
        if (context) void context.close().catch(() => {})
    }
}
