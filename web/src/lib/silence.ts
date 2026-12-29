/**
 * How long nothing may come of an answer before the request is broken off, for each try. A tunnel can hold an answer that the
 * hub gave at once: the browser waits for such an answer without end, everybody who asks for the same thing joins it
 * (v2/api/reads.ts), and the page stays on its grey lines. It counts from the last part that came, so a large report on a slow line is not cut.
 * A read is asked again at once: of what a page puts together, some parts may be missing, and it would show without them.
 * The slowest reads take about 11 seconds.
 */
export const READ_MS = [5_000, 10_000]
/** A write is not sent again by itself: it may have been done. The slowest took 2 seconds; one that asks a model may take 20. */
export const WRITE_MS = [30_000]

/** The server was silent for the whole of the time, at each try. */
export class Silent extends Error { constructor() { super('No answer in time') } }

/** Breaks a request off when nothing came for so long. */
class Silence {
    private readonly stop = new AbortController()
    private timer: ReturnType<typeof setTimeout> | undefined
    readonly signal = this.stop.signal
    constructor(private readonly ms: number) { this.heard() }
    private heard() { clearTimeout(this.timer); this.timer = setTimeout(() => this.stop.abort(), this.ms) }
    over() { clearTimeout(this.timer) }
    /** The answer once all of it is here. */
    async whole(res: Response): Promise<Response> {
        this.heard()
        if (!res.body) return res
        const parts: Uint8Array[] = [], from = res.body.getReader()
        let size = 0
        for (let part = await from.read(); !part.done; part = await from.read()) { this.heard(); parts.push(part.value); size += part.value.byteLength }
        const all = new Uint8Array(size)
        let at = 0
        for (const part of parts) { all.set(part, at); at += part.byteLength }
        return new Response(all, { status: res.status, statusText: res.statusText, headers: res.headers })
    }
}

/** One try for each of the times. Only silence is worth the next one here: what fails at once is for the page to try again. */
export async function answered(ask: (signal: AbortSignal) => Promise<Response>, times: number[]): Promise<Response> {
    for (const [n, ms] of times.entries()) {
        const watch = new Silence(ms)
        try { return await watch.whole(await ask(watch.signal)) } catch (e) {
            if (!watch.signal.aborted) throw e
            if (n === times.length - 1) throw new Silent()
        } finally { watch.over() }
    }
    throw new Silent()
}
