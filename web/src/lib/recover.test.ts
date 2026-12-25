import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { installRecovery, mayWorkAgain } from './recover'

let stop: () => void
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { stop?.(); vi.useRealTimers() })

const watch = (fn: () => Promise<unknown>) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    stop = installRecovery(qc)
    const o = new QueryObserver(qc, { queryKey: ['x'], queryFn: fn }), off = o.subscribe(() => {})
    return { qc, o, off }
}

describe('installRecovery', () => {
    it('reads again what failed while the server was away, until it works', async () => {
        let up = false
        const fn = vi.fn(async () => { if (!up) throw new Error('服务器没响应'); return 'ok' }), { o } = watch(fn)
        await vi.advanceTimersByTimeAsync(10)
        expect(o.getCurrentResult().isError).toBe(true)
        up = true
        await vi.advanceTimersByTimeAsync(3_000)
        expect(o.getCurrentResult().data).toBe('ok')
        const n = fn.mock.calls.length
        await vi.advanceTimersByTimeAsync(120_000)
        expect(fn.mock.calls.length).toBe(n)
    })
    it('the network is back: at once, also when it was away when the page opened', async () => {
        let up = false
        const { o } = watch(async () => { if (!up) throw new TypeError('Failed to fetch'); return 'ok' })
        await vi.advanceTimersByTimeAsync(10)
        up = true
        window.dispatchEvent(new Event('online'))
        await vi.advanceTimersByTimeAsync(600)
        expect(o.getCurrentResult().data).toBe('ok')
    })
    it('leaves alone what the server refused, and what nobody looks at', async () => {
        const no = vi.fn(async () => { throw Object.assign(new Error('没有这条'), { code: 'not_found' }) }), a = watch(no)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(no).toHaveBeenCalledTimes(1)
        a.off(); stop()
        const down = vi.fn(async () => { throw new Error('服务器没响应') }), b = watch(down)
        await vi.advanceTimersByTimeAsync(10)
        b.off()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(down).toHaveBeenCalledTimes(1)
    })
    it('knows a server that does not answer from one that says no', () => {
        expect(['服务器没响应', 'Failed to fetch', 'HTTP 502 Bad Gateway: x', 'hub 出错了（503）'].every((m) => mayWorkAgain(new Error(m)))).toBe(true)
        expect(['HTTP 500 Internal: x', '邮箱写得不对'].some((m) => mayWorkAgain(new Error(m)))).toBe(false)
    })
})
