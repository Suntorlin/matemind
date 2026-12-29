import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ApiClient } from '@/api/client'
import { madeWith, usePushNotifications } from './usePushNotifications'

const NEW = 'AQID' // 1 2 3
const sub = (key: number[], endpoint: string) => ({ options: { applicationServerKey: new Uint8Array(key).buffer }, unsubscribe: vi.fn(async () => true), toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }) })

function device(existing: ReturnType<typeof sub> | null) {
    const subscribe = vi.fn(async () => sub([1, 2, 3], 'https://push/new'))
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => existing, subscribe } }) } })
    vi.stubGlobal('PushManager', class {})
    vi.stubGlobal('Notification', { permission: 'granted' })
    const sent = vi.fn(async () => undefined)
    const api = { getPushVapidPublicKey: async () => ({ publicKey: NEW }), subscribePushNotifications: sent } as unknown as ApiClient
    return { subscribe, sent, api }
}
afterEach(() => { vi.unstubAllGlobals(); delete (navigator as { serviceWorker?: unknown }).serviceWorker })

describe('push on a device that knew another server at this address', () => {
    it('a subscription of the old server is replaced', async () => {
        const old = sub([9, 9, 9], 'https://push/old'), d = device(old), { result } = renderHook(() => usePushNotifications(d.api))
        await act(async () => { expect(await result.current.subscribe()).toBe(true) })
        expect(old.unsubscribe).toHaveBeenCalled()
        expect(d.subscribe).toHaveBeenCalledTimes(1)
        expect(d.sent).toHaveBeenCalledWith({ endpoint: 'https://push/new', keys: { p256dh: 'p', auth: 'a' } })
    })
    it('its own subscription stays', async () => {
        const own = sub([1, 2, 3], 'https://push/own'), d = device(own), { result } = renderHook(() => usePushNotifications(d.api))
        await act(async () => { await result.current.subscribe() })
        expect(own.unsubscribe).not.toHaveBeenCalled()
        expect(d.sent).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'https://push/own' }))
    })
    it('a browser that does not tell the key keeps what it has', () => {
        expect(madeWith({ options: {} } as PushSubscription, new Uint8Array([1]))).toBe(true)
    })
})
