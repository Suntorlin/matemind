/**
 * How much microphone audio leaves this device. Counted where frames are sent to Gemini (`sent`)
 * and where the microphone hands them over (`heard`), so a standby period shows what the local gate saves.
 * `window.__xiaohaUplink` exposes the same numbers for a test page or the console.
 */
export const FRAME_RATE = 16000

export type Uplink = {
    /** Seconds of audio sent to Gemini. */
    sent: number
    /** Seconds the microphone produced while a call was open: what continuous streaming would send. */
    heard: number
    /** Sentences the gate let through. */
    sentences: number
    /** performance.now() of the last reset. */
    since: number
}

export const uplink: Uplink & { reset: () => void } = {
    sent: 0, heard: 0, sentences: 0, since: 0,
    reset() { this.sent = this.heard = this.sentences = 0; this.since = performance.now() }
}

if (typeof window !== 'undefined') (window as { __xiaohaUplink?: typeof uplink }).__xiaohaUplink = uplink

export const seconds = (samples: { length: number }) => samples.length / FRAME_RATE

/** One line per finished sentence, so a long standby can be read back from the console. */
export function logSentence() {
    uplink.sentences++
    const ratio = uplink.heard ? uplink.sent / uplink.heard : 0
    console.info(`[xiaoha] uplink sent ${uplink.sent.toFixed(1)}s of ${uplink.heard.toFixed(1)}s heard (${(ratio * 100).toFixed(1)}%), ${uplink.sentences} sentences`)
}
