import worklet from './frames.worklet.js?url'
import { AudioError } from './audio'

/** One call owns one input track and output clock. All buffers die with the call. */
export type CallChannel = {
    listen: (frame: (samples: Int16Array) => void) => void
    enqueue: (pcm: Int16Array, rate: number) => void
    silence: () => void
    remaining: () => number
    /** Loudness of the audio playing now, 0–1. */
    output: () => number
    close: () => void
}

// Convert one 20 ms frame. Averaging over sample windows also attenuates frequencies
// above the target band. The input devices normally run at 44.1 kHz or 48 kHz.
export function downsample(samples: Float32Array, rate: number) {
    const ratio = rate / 16000
    const out = new Int16Array(Math.round(samples.length / ratio))
    for (let i = 0; i < out.length; i++) {
        const from = Math.floor(i * ratio)
        const to = Math.min(samples.length, Math.max(from + 1, Math.floor((i + 1) * ratio)))
        let total = 0
        for (let j = from; j < to; j++) total += samples[j]
        out[i] = Math.round(Math.max(-1, Math.min(1, total / (to - from))) * 32767)
    }
    return out
}

export async function openChannel(signal: AbortSignal): Promise<CallChannel> {
    if (!window.AudioContext || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
        throw new AudioError('unsupported')
    }
    signal.throwIfAborted()
    // Resume synchronously on the user's tap, before waiting on any network operation.
    const context = new AudioContext({ latencyHint: 'interactive' })
    const resumed = context.resume().catch(() => undefined)
    let stream: MediaStream | undefined
    let sink: AudioWorkletNode | undefined
    let closed = false
    let tail = 0
    const playing = new Set<AudioBufferSourceNode>()
    // Measures what the speaker plays, so the avatar's mouth follows the real voice.
    const meter = context.createAnalyser()
    meter.fftSize = 512
    meter.connect(context.destination)
    const samples = new Float32Array(meter.fftSize)
    function silence() {
        for (const source of playing) {
            try { source.stop() } catch { /* Already ended. */ }
            source.disconnect()
        }
        playing.clear()
        tail = 0
    }
    function close() {
        stream?.getTracks().forEach(track => track.stop())
        if (closed) return
        closed = true
        signal.removeEventListener('abort', close)
        silence()
        if (sink) {
            sink.port.onmessage = null
            sink.port.close()
            sink.disconnect()
        }
        void context.close().catch(() => {})
    }
    signal.addEventListener('abort', close, { once: true })
    function schedule(buffer: AudioBuffer, done?: () => void) {
        if (closed) return
        const node = context.createBufferSource()
        node.buffer = buffer
        node.connect(meter)
        node.onended = () => {
            playing.delete(node)
            node.disconnect()
            done?.()
        }
        playing.add(node)
        const start = Math.max(tail, context.currentTime + .008)
        node.start(start)
        tail = start + buffer.duration
    }
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        })
        signal.throwIfAborted()
        await Promise.all([resumed, context.audioWorklet.addModule(worklet)])
        signal.throwIfAborted()
        if (context.state !== 'running') throw new AudioError('unsupported')
        sink = new AudioWorkletNode(context, 'voice-frames', { numberOfInputs: 1, numberOfOutputs: 1 })
        const input = context.createMediaStreamSource(stream)
        input.connect(sink)
        // The processor writes silence. Keeping a graph to the destination prevents
        // suspended background processing on browsers that prune unused nodes.
        sink.connect(context.destination)
        return {
            listen(frame) {
                if (!sink || closed) return
                sink.port.onmessage = event => {
                    if (!closed && event.data instanceof Float32Array) frame(downsample(event.data, context.sampleRate))
                }
            },
            enqueue(pcm, rate) {
                if (closed || !pcm.length) return
                const buffer = context.createBuffer(1, pcm.length, rate)
                const samples = buffer.getChannelData(0)
                for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 32768
                schedule(buffer)
            },
            remaining: () => Math.max(0, tail - context.currentTime),
            output() {
                if (closed || !playing.size) return 0
                meter.getFloatTimeDomainData(samples)
                let sum = 0
                for (const v of samples) sum += v * v
                return Math.min(1, Math.sqrt(sum / samples.length) * 4)
            },
            silence, close
        }
    } catch (error) {
        close()
        if (error instanceof DOMException && /NotAllowed|Security/.test(error.name)) throw new AudioError('denied')
        throw error instanceof AudioError ? error : new AudioError('unsupported')
    }
}

export function volume(samples: Int16Array) {
    let squares = 0
    for (const sample of samples) squares += sample * sample
    return Math.sqrt(squares / Math.max(1, samples.length)) / 32768
}

type ListenActions = {
    began: (onset: readonly Int16Array[]) => void
    audio: (frame: Int16Array) => void
    commit: () => void
    failed: (long: boolean) => void
}

/**
 * Local turn detection for the streamed room. Gemini hears every frame of the sentence; this gate only
 * decides where a turn starts (sustained voice, stricter while the device is playing) and where it ends
 * (half a second of quiet, so pauses between clauses do not cut the speaker off). 20 ms per frame.
 */
export class SentenceGate {
    private roll: Int16Array[] = []
    private sentence?: Int16Array[]
    private streak = 0
    private quiet = 0
    private closed = false
    private ambient = .003

    constructor(private readonly actions: ListenActions) {}

    private reset() {
        this.sentence = undefined
        this.streak = this.quiet = 0
        this.roll = []
    }

    close() { this.closed = true; this.reset() }

    push(frame: Int16Array, playing: boolean) {
        if (this.closed) return
        const level = volume(frame)
        const voiced = level > Math.max(playing ? .026 : .011, this.ambient * (playing ? 4.5 : 3.0))
        if (!this.sentence) {
            if (!voiced) this.ambient = Math.min(.022, .975 * this.ambient + .025 * level)
            this.roll.push(frame)
            if (this.roll.length > 22) this.roll.shift()
            this.streak = voiced ? this.streak + 1 : 0
            if (this.streak < (playing ? 8 : 4)) return
            this.sentence = this.roll
            this.roll = []
            this.streak = this.quiet = 0
            this.actions.began(this.sentence)
            return
        }
        this.sentence.push(frame)
        this.actions.audio(frame)
        if (this.sentence.length >= 1500) {
            this.reset()
            this.actions.failed(true)
            return
        }
        if (voiced) { this.quiet = 0; return }
        // Keep half a second for pauses between clauses.
        if (++this.quiet >= 25) {
            this.reset()
            this.actions.commit()
        }
    }
}
