import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { gateIsShut, watchGateLogin } from './gate-login'
import worker from '../sw.ts?raw'

const unregister = vi.fn(async () => true), reload = vi.fn()
let stop: () => void = () => undefined, controller: object | null
const answer = (type: string) => vi.stubGlobal('fetch', vi.fn(async () => ({ type })))

beforeEach(() => {
    controller = {}
    sessionStorage.clear()
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { get controller() { return controller }, getRegistrations: async () => [{ unregister }] } })
    vi.stubGlobal('location', { ...window.location, reload })
})
afterEach(() => { stop(); vi.unstubAllGlobals(); vi.clearAllMocks(); delete (navigator as { serviceWorker?: unknown }).serviceWorker })

describe('the login in front of the server ran out', () => {
    it('drops the worker and loads the page from the network, once', async () => {
        answer('opaqueredirect')
        const qc = new QueryClient()
        stop = watchGateLogin(qc, 0)
        await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
        expect(unregister).toHaveBeenCalledTimes(1)
        document.dispatchEvent(new Event('visibilitychange'))
        await new Promise((r) => setTimeout(r, 20))
        expect(reload).toHaveBeenCalledTimes(1)
    })
    it('looks again when a read fails', async () => {
        answer('basic')
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
        stop = watchGateLogin(qc, 0)
        await new Promise((r) => setTimeout(r, 10))
        expect(reload).not.toHaveBeenCalled()
        answer('opaqueredirect')
        await qc.fetchQuery({ queryKey: ['x'], queryFn: async () => { throw new TypeError('Failed to fetch') } }).catch(() => undefined)
        await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    })
    it('leaves the page alone when the server answers, is down, or no worker is there', async () => {
        answer('basic')
        stop = watchGateLogin(new QueryClient(), 0); await new Promise((r) => setTimeout(r, 10)); stop()
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
        expect(await gateIsShut()).toBe(false)
        controller = null; answer('opaqueredirect')
        stop = watchGateLogin(new QueryClient(), 0); await new Promise((r) => setTimeout(r, 10))
        expect(reload).not.toHaveBeenCalled()
        expect(unregister).not.toHaveBeenCalled()
    })
    it('the worker leaves the way back from the login to the network', () => {
        const list = /denylist: \[(.*)\]/.exec(worker)?.[1] ?? ''
        expect(list).toContain('/^\\/cdn-cgi\\//')
    })
})
