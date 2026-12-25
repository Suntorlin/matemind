import { describe, expect, it, vi } from 'vitest'

let ready: ((face: unknown) => void) | undefined
vi.mock('./face', () => ({ watchFace: vi.fn(() => new Promise(resolve => { ready = resolve })) }))

const { CompanionSession, CAMERA_STARTING } = await import('./session')

const api = {} as ConstructorParameters<typeof CompanionSession>[0]
const log = { add: vi.fn(), all: () => [], subscribe: () => () => {}, snapshot: () => 0, clear: vi.fn() }

describe('看着我 without a call', () => {
    it('starts with no call; until the camera is ready 小哈 says it is opening, never that it is off', async () => {
        const room = new CompanionSession(api, { kind: 'overview' })
        room.log = log as never
        expect(room.look().status).toBe('camera_off')
        const started = room.toggleCamera()
        expect(room.snapshot().cameraStarting).toBe(true)
        expect(room.look()).toEqual({ status: 'camera_starting', instruction: CAMERA_STARTING })
        await vi.waitFor(() => expect(ready).toBeDefined())
        expect(room.look().status).toBe('camera_starting')
        expect(CAMERA_STARTING).toContain('摄像头正在打开，等我一下')
        ready!({ stop: vi.fn(), state: () => ({ mood: 'calm', present: true, seatedMinutes: 0, yawns: 0 }), tracker: { reminder: () => undefined } })
        await started
        expect(room.snapshot()).toMatchObject({ watching: true, cameraStarting: undefined })
        expect(room.look().status).toBe('ok')
        room.endCall()
        expect(room.snapshot().watching).toBe(false)
    })
})
