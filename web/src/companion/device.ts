import { DEVICE_PROTOCOL, DeviceInbound, type DeviceButton, type DeviceHello, type DeviceOutboundMessage } from '@matemind/protocol'

/** Port for an embodied client. It receives a projection, never text, credentials,
 * a tool name or a microphone track. A receipt for motion cannot confirm a Matemind task. */
export type Mode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'unavailable'
export type DeviceFrame = {
    epoch: string
    turn: number
    seq: number
    mode: Mode
    level: number
    /** Questions still waiting for the Matemind brain. A doll can show a "thinking" light while it talks. */
    waiting: number
    expiresAt: number
}
export type Gesture = 'nod' | 'wave'
export type Motion = Pick<DeviceFrame, 'epoch' | 'turn' | 'seq' | 'expiresAt'> & { gesture: Gesture }
export type MotionReceipt = Pick<Motion, 'epoch' | 'turn' | 'seq'> & { state: 'accepted' | 'finished' | 'rejected' }
export type ArmPort = {
    /** A device-owned allowlist, not free-form model commands or joint coordinates. */
    gestures: readonly Gesture[]
    request: (motion: Motion, signal: AbortSignal) => Promise<MotionReceipt>
}
export type DevicePort = {
    show: (frame: DeviceFrame) => void
    arm?: ArmPort
}

export class Embodiment {
    private seq = 0
    private readonly epoch = crypto.randomUUID()
    private lastMotion = -1
    private currentTurn = 0
    constructor(private readonly port: DevicePort) {}

    project(turn: number, mode: Mode, level: number, waiting = 0) {
        if (turn < this.currentTurn) return
        this.currentTurn = turn
        this.port.show({
            epoch: this.epoch, turn, seq: ++this.seq, mode, expiresAt: Date.now() + 2_000,
            level: mode === 'listening' && Number.isFinite(level) ? Math.max(0, Math.min(level, 1)) : 0,
            waiting: Math.max(0, Math.min(9, Math.floor(waiting) || 0))
        })
    }

    /** Only the paired controller can call this. No model-to-arm dispatch in the web client.
     * A timeout means unknown, not "didn't move". Never retry an unacknowledged motion. */
    async gesture(turn: number, gesture: Gesture, signal: AbortSignal): Promise<MotionReceipt['state'] | 'unavailable' | 'unknown'> {
        const arm = this.port.arm
        if (turn !== this.currentTurn || turn <= this.lastMotion || !arm?.gestures.includes(gesture) || signal.aborted) return 'unavailable'
        this.lastMotion = turn
        const motion: Motion = { epoch: this.epoch, turn, seq: ++this.seq, gesture, expiresAt: Date.now() + 2_000 }
        const timer = new AbortController()
        const deadline = setTimeout(() => timer.abort(), 2_000)
        const stop = AbortSignal.any([signal, timer.signal])
        let abort!: () => void
        try {
            const interrupted = new Promise<undefined>(resolve => {
                abort = () => resolve(undefined)
                stop.addEventListener('abort', abort, { once: true })
            })
            const ack = await Promise.race([arm.request(motion, stop), interrupted])
            if (!ack || stop.aborted || this.currentTurn !== turn || Date.now() >= motion.expiresAt ||
                ack.epoch !== this.epoch || ack.seq !== motion.seq || ack.turn !== turn) return 'unknown'
            return ['accepted', 'finished', 'rejected'].includes(ack.state) ? ack.state : 'unknown'
        } catch { return 'unknown' }
        finally {
            clearTimeout(deadline)
            stop.removeEventListener('abort', abort)
        }
    }
}

/** Any byte pipe to a device: WebSocket, Web Bluetooth, Web Serial, or another tab. JSON in, JSON out. */
export type DeviceTransport = {
    send: (message: DeviceOutboundMessage) => void
    listen: (receive: (message: unknown) => void) => () => void
    close: () => void
}

/**
 * Pairs one device over a transport. Waits for its hello, then exposes a DevicePort whose gestures
 * are only those the device reported. Unknown or malformed messages are dropped.
 * Level-only frames are thinned to 15 per second; mode changes always go out at once.
 */
export async function pairDevice(transport: DeviceTransport, options: {
    signal: AbortSignal; helloMs?: number; onButton?: (name: DeviceButton) => void
}): Promise<{ hello: DeviceHello; port: DevicePort; close: () => void }> {
    const receipts = new Map<number, (receipt: MotionReceipt) => void>()
    let hello: DeviceHello | undefined
    let resolveHello!: (h: DeviceHello) => void
    const greeted = new Promise<DeviceHello>(resolve => { resolveHello = resolve })
    const stop = transport.listen(raw => {
        const parsed = DeviceInbound.safeParse(raw)
        if (!parsed.success) return
        const message = parsed.data
        if (message.type === 'hello') { hello ??= message; resolveHello(message) }
        else if (message.type === 'receipt') receipts.get(message.seq)?.({ epoch: message.epoch, turn: message.turn, seq: message.seq, state: message.state })
        else if (message.type === 'button' && hello?.capabilities.buttons.includes(message.name)) options.onButton?.(message.name)
    })
    const close = () => { stop(); receipts.clear(); transport.close() }
    options.signal.addEventListener('abort', close, { once: true })
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(Error('No device hello')), options.helloMs ?? 3_000))
    try {
        await Promise.race([greeted, timeout])
    } catch (error) { close(); throw error }
    const info = hello!
    let lastMode: Mode | undefined
    let lastSent = 0
    const port: DevicePort = {
        show(frame) {
            const now = Date.now()
            if (frame.mode === lastMode && now - lastSent < 66) return
            lastMode = frame.mode
            lastSent = now
            transport.send({ type: 'frame', v: DEVICE_PROTOCOL, ...frame })
        },
        arm: info.capabilities.gestures.some(g => g === 'nod' || g === 'wave') ? {
            gestures: info.capabilities.gestures.filter((g): g is Gesture => g === 'nod' || g === 'wave'),
            request: (motion, signal) => new Promise<MotionReceipt>((resolve, reject) => {
                const done = () => { receipts.delete(motion.seq); signal.removeEventListener('abort', abort) }
                const abort = () => { done(); reject(Error('aborted')) }
                signal.addEventListener('abort', abort, { once: true })
                receipts.set(motion.seq, receipt => { done(); resolve(receipt) })
                transport.send({ type: 'motion', v: DEVICE_PROTOCOL, ...motion })
            })
        } : undefined
    }
    return { hello: info, port, close }
}

/** A virtual device in another tab or window of the same origin. For development without hardware. */
export function broadcastTransport(name = 'xiaoha-device'): DeviceTransport {
    const channel = new BroadcastChannel(name)
    return {
        send: message => channel.postMessage(message),
        listen: receive => {
            const handler = (event: MessageEvent) => receive(event.data)
            channel.addEventListener('message', handler)
            return () => channel.removeEventListener('message', handler)
        },
        close: () => channel.close()
    }
}

/** Show the same frames on several outputs, e.g. the on-screen H01 and a paired doll. Motion goes to the first arm. */
export function fanout(...ports: DevicePort[]): DevicePort {
    return {
        show: frame => { for (const port of ports) { try { port.show(frame) } catch { /* One broken output never stops the rest. */ } } },
        arm: ports.find(port => port.arm)?.arm
    }
}
