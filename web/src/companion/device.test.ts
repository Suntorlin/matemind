import { describe, expect, it, vi } from 'vitest'
import { Embodiment, fanout, pairDevice, type DeviceFrame, type MotionReceipt, type Motion } from './device'

describe('embodied output', () => {
    it('projects only expiring display cues and discards stale turns', () => {
        const frames: DeviceFrame[] = []
        const body = new Embodiment({ show: f => frames.push(f) })
        body.project(7, 'listening', 1.3)
        body.project(8, 'thinking', 1)
        body.project(7, 'speaking', 1)
        expect(frames.map(f => [f.turn, f.seq, f.mode, f.level])).toEqual([
            [7, 1, 'listening', 1], [8, 2, 'thinking', 0]
        ])
        expect(frames[0].epoch).toBe(frames[1].epoch)
        expect(Object.keys(frames[0]).sort()).toEqual(['epoch', 'expiresAt', 'level', 'mode', 'seq', 'turn', 'waiting'])
        expect(frames[0].expiresAt).toBeGreaterThan(Date.now())
    })

    it('refuses unpaired or unavailable motion and does not equate acceptance with completion', async () => {
        const signal = new AbortController().signal
        const detached = new Embodiment({ show: vi.fn() })
        expect(await detached.gesture(0, 'nod', signal)).toBe('unavailable')
        const request = vi.fn(async (m: Motion): Promise<MotionReceipt> => ({ ...m, state: 'accepted' }))
        const body = new Embodiment({ show: vi.fn(), arm: { gestures: ['nod'], request } })
        body.project(2, 'idle', 0)
        expect(await body.gesture(2, 'wave', signal)).toBe('unavailable')
        expect(await body.gesture(2, 'nod', signal)).toBe('accepted')
        expect(await body.gesture(2, 'nod', signal)).toBe('unavailable')
        expect(request).toHaveBeenCalledOnce()
    })

    it('never interprets a delayed, mismatched or aborted acknowledgement as motion', async () => {
        let next!: () => void
        const request = vi.fn(async (m: Motion): Promise<MotionReceipt> => ({ ...m, state: 'finished' }))
        const body = new Embodiment({ show: vi.fn(), arm: { gestures: ['nod'], request } })
        const controller = new AbortController()
        const run = (n: number) => {
            body.project(n, 'idle', 0)
            return body.gesture(n, 'nod', controller.signal)
        }
        expect(await run(1)).toBe('finished')
        request.mockImplementationOnce(async m => ({ ...m, epoch: 'wrong', state: 'finished' }))
        expect(await run(2)).toBe('unknown')
        request.mockImplementationOnce(m => new Promise(resolve => { next = () => resolve({ ...m, state: 'finished' }) }))
        const delayed = run(3)
        body.project(4, 'idle', 0)
        next()
        expect(await delayed).toBe('unknown')
        request.mockImplementationOnce(async () => new Promise(() => {}))
        const stopped = run(5)
        controller.abort()
        expect(await stopped).toBe('unknown')
    })
})

describe('paired device over a transport', () => {
    function pipe() {
        let toHost: ((m: unknown) => void) | undefined
        const sent: unknown[] = []
        const transport = {
            send: (m: unknown) => { sent.push(m) },
            listen: (receive: (m: unknown) => void) => { toHost = receive; return () => { toHost = undefined } },
            close: vi.fn()
        }
        return { transport, sent, device: (m: unknown) => toHost?.(m) }
    }
    const hello = {
        type: 'hello', v: 1, deviceId: 'doll-1', model: 'StackChan',
        capabilities: { gestures: ['nod', 'look'], speaker: true, microphone: false, buttons: ['talk'] }
    }

    it('waits for hello, offers only reported gestures, sends frames and matches receipts by seq', async () => {
        const { transport, sent, device } = pipe()
        const buttons: string[] = []
        const pairing = pairDevice(transport, { signal: new AbortController().signal, onButton: b => buttons.push(b) })
        device({ type: 'hello', v: 1, deviceId: 'x' }) // malformed: ignored
        device(hello)
        const { port } = await pairing
        expect(port.arm?.gestures).toEqual(['nod'])
        const body = new Embodiment(port)
        body.project(3, 'thinking', 0, 2)
        expect(sent[0]).toMatchObject({ type: 'frame', v: 1, mode: 'thinking', waiting: 2, turn: 3 })
        const pending = body.gesture(3, 'nod', new AbortController().signal)
        const motion = sent.at(-1) as Motion
        expect(motion).toMatchObject({ type: 'motion', gesture: 'nod' })
        device({ type: 'receipt', v: 1, epoch: motion.epoch, turn: 3, seq: motion.seq, state: 'finished' })
        expect(await pending).toBe('finished')
        device({ type: 'button', v: 1, name: 'talk' })
        device({ type: 'button', v: 1, name: 'mute' }) // not in its capabilities
        expect(buttons).toEqual(['talk'])
    })

    it('fails when the device never says hello, and closes the transport', async () => {
        const { transport } = pipe()
        await expect(pairDevice(transport, { signal: new AbortController().signal, helloMs: 10 })).rejects.toThrow('No device hello')
        expect(transport.close).toHaveBeenCalled()
    })

    it('thins level-only frames but always sends a mode change', async () => {
        const { transport, sent, device } = pipe()
        const pairing = pairDevice(transport, { signal: new AbortController().signal })
        device(hello)
        const { port } = await pairing
        const body = new Embodiment(port)
        for (let i = 0; i < 5; i++) body.project(1, 'listening', i / 10)
        body.project(1, 'speaking', 0)
        expect(sent.map(m => (m as DeviceFrame).mode)).toEqual(['listening', 'speaking'])
    })

    it('fanout keeps showing on the other outputs when one breaks', () => {
        const good = vi.fn()
        const port = fanout({ show: () => { throw Error('unplugged') } }, { show: good })
        new Embodiment(port).project(1, 'idle', 0)
        expect(good).toHaveBeenCalledOnce()
    })
})
