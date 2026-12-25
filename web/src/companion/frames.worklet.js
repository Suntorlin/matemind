// Run off the rendering thread; never connect microphone samples to the speakers.
class VoiceFrames extends AudioWorkletProcessor {
    constructor() {
        super()
        this.frame = new Float32Array(Math.round(sampleRate * .02))
        this.used = 0
    }
    process(inputs) {
        const input = inputs[0]?.[0]
        if (!input) return true
        let cursor = 0
        while (cursor < input.length) {
            const n = Math.min(input.length - cursor, this.frame.length - this.used)
            this.frame.set(input.subarray(cursor, cursor + n), this.used)
            this.used += n
            cursor += n
            if (this.used === this.frame.length) {
                const frame = this.frame
                this.port.postMessage(frame, [frame.buffer])
                this.frame = new Float32Array(Math.round(sampleRate * .02))
                this.used = 0
            }
        }
        return true
    }
}
registerProcessor('voice-frames', VoiceFrames)
