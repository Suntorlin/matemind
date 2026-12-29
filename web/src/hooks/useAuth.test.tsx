import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAuth, type AuthSource } from './useAuth'

function createJwt(expiresInMs: number): string {
    const payload = btoa(JSON.stringify({ exp: Math.floor((Date.now() + expiresInMs) / 1000) }))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '')
    return `header.${payload}.signature`
}

function mockJsonResponse(status: number, body: unknown, statusText: string = 'OK'): Response {
    return new Response(JSON.stringify(body), {
        status,
        statusText,
        headers: { 'content-type': 'application/json' }
    })
}

describe('useAuth', () => {
    afterEach(() => {
        // One that stays hears the events of the next test.
        cleanup()
        vi.unstubAllGlobals()
        localStorage.clear()
    })

    it('keeps browser auth source and avoids login redirect on transient auth failure', async () => {
        const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
        vi.stubGlobal('fetch', fetchMock)

        const authSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const { result } = renderHook(() => useAuth(authSource, 'http://localhost:3016'))

        await waitFor(() => expect(result.current.isLoading).toBe(false))

        expect(result.current.token).toBeNull()
        expect(result.current.requiresLogin).toBe(false)
        expect(result.current.error).toContain('Failed to fetch')
    })

    it('requires login again only when access token is rejected', async () => {
        const fetchMock = vi.fn().mockResolvedValue(
            mockJsonResponse(401, { error: 'unauthorized' }, 'Unauthorized')
        )
        vi.stubGlobal('fetch', fetchMock)

        const authSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const { result } = renderHook(() => useAuth(authSource, 'http://localhost:3016'))

        await waitFor(() => expect(result.current.isLoading).toBe(false))

        expect(result.current.token).toBeNull()
        expect(result.current.requiresLogin).toBe(true)
        expect(result.current.error).toContain('HTTP 401 Unauthorized')
    })

    it('says why in one word, and logs in by itself when the server is back', async () => {
        const jwt = createJwt(10 * 60_000), fetchMock = vi.fn().mockResolvedValueOnce(mockJsonResponse(502, {})).mockImplementation(async () => mockJsonResponse(200, { token: jwt, user: { id: 1 } }))
        vi.stubGlobal('fetch', fetchMock)
        const authSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const { result } = renderHook(() => useAuth(authSource, 'http://localhost:3016'))
        await waitFor(() => expect(result.current.fault).toBe('server'))
        await waitFor(() => expect(result.current.token).toBe(jwt), { timeout: 4_000 })
        expect(result.current.fault).toBeNull()
    })

    it('tries at once on 重试 and when the network is back; a rejected token is not tried again', async () => {
        const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
        vi.stubGlobal('fetch', fetchMock)
        const authSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const { result } = renderHook(() => useAuth(authSource, 'http://localhost:3016'))
        await waitFor(() => expect(result.current.fault).toBe('server'))
        act(() => result.current.retry())
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
        fetchMock.mockImplementation(async () => mockJsonResponse(401, { error: 'Invalid access token' }))
        act(() => { window.dispatchEvent(new Event('online')) })
        await waitFor(() => expect([result.current.fault, result.current.requiresLogin]).toEqual(['expired', true]), { timeout: 1_500 })
        const n = fetchMock.mock.calls.length
        await new Promise((r) => setTimeout(r, 2_500))
        expect(fetchMock).toHaveBeenCalledTimes(n)
    })

    describe('a login that is not answered', () => {
        const source: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const held = (init?: RequestInit) => new Promise<Response>((_, no) => init?.signal?.addEventListener('abort', () => no(new Error('aborted'))))
        const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
        afterEach(() => { vi.useRealTimers() })

        it('is asked again, and the page opens', async () => {
            vi.useFakeTimers()
            const jwt = createJwt(10 * 60_000), fetchMock = vi.fn().mockImplementationOnce((_: string, init?: RequestInit) => held(init)).mockImplementation(async () => mockJsonResponse(200, { token: jwt, user: { id: 1 } }))
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useAuth(source, 'http://localhost:3016'))
            await pass(4_900)
            expect(result.current.token).toBeNull()
            await pass(200)
            expect(result.current.token).toBe(jwt)
        })

        it('says that the server does not answer, and goes on trying', async () => {
            vi.useFakeTimers()
            const fetchMock = vi.fn((_: string, init?: RequestInit) => held(init))
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useAuth(source, 'http://localhost:3016'))
            await pass(15_100)
            expect(result.current.fault).toBe('server')
            await pass(3_000)
            expect(fetchMock).toHaveBeenCalledTimes(3)
        })

        it('after a sleep it goes on asking for a token until it has one', async () => {
            vi.useFakeTimers()
            const next = createJwt(8 * 3_600_000), fetchMock = vi.fn().mockImplementationOnce(async () => mockJsonResponse(200, { token: createJwt(15 * 60_000), user: { id: 1 } }))
                .mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementation(async () => mockJsonResponse(200, { token: next, user: { id: 1 } }))
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useAuth(source, 'http://localhost:3016'))
            await pass(100)
            // The clock went on, the timers did not.
            vi.setSystemTime(Date.now() + 3_600_000)
            act(() => { window.dispatchEvent(new Event('focus')) })
            await pass(4_000)
            expect(result.current.token).not.toBe(next)
            await pass(1_500)
            expect(result.current.token).toBe(next)
        })

        describe('after a sleep, when no token comes', () => {
            const rest = (what: Partial<{ hidden: boolean; offline: boolean }>) => {
                vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(what.hidden ? 'hidden' : 'visible')
                vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(!what.offline)
            }
            afterEach(() => { vi.restoreAllMocks() })
            /** Logged in, an hour later, and every login from now on gets this. Gives back how many were asked. */
            const slept = async (answer: () => Promise<Response>) => {
                vi.useFakeTimers()
                const token = createJwt(15 * 60_000), fetchMock = vi.fn(answer).mockImplementationOnce(async () => mockJsonResponse(200, { token, user: { id: 1 } }))
                vi.stubGlobal('fetch', fetchMock)
                const { result } = renderHook(() => useAuth(source, 'http://localhost:3016'))
                await pass(100)
                expect(result.current.token).toBe(token)
                vi.setSystemTime(Date.now() + 3_600_000)
                return { result, asked: () => fetchMock.mock.calls.length - 1 }
            }
            const wake = () => act(() => { window.dispatchEvent(new Event('focus')) })
            const down = () => Promise.reject(new TypeError('Failed to fetch'))

            it('a token that is refused is not asked for again', async () => {
                const { result, asked } = await slept(async () => mockJsonResponse(401, { error: 'Invalid access token' }))
                wake()
                await pass(5 * 60_000)
                expect([asked(), result.current.requiresLogin]).toEqual([1, true])
            })

            it('nor after another refusal', async () => {
                const { asked } = await slept(async () => mockJsonResponse(403, { error: 'no' }))
                wake()
                await pass(5 * 60_000)
                expect(asked()).toBe(1)
            })

            it('a server that is away is asked less and less often', async () => {
                const { asked } = await slept(down)
                wake()
                // At 0, 5, 15, 35, 75 and 135 seconds, and then once a minute.
                await pass(5 * 60_000)
                expect(asked()).toBe(8)
            })

            it('a page out of sight does not ask, and goes on when it is back', async () => {
                const { asked } = await slept(down)
                wake()
                await pass(100)
                rest({ hidden: true })
                await pass(5 * 60_000)
                expect(asked()).toBe(1)
                rest({})
                act(() => { document.dispatchEvent(new Event('visibilitychange')) })
                await pass(100)
                expect(asked()).toBe(2)
            })

            it('without a network it waits for the network', async () => {
                const { asked } = await slept(down)
                rest({ offline: true })
                wake()
                await pass(5 * 60_000)
                expect(asked()).toBe(1)
                rest({})
                act(() => { window.dispatchEvent(new Event('online')) })
                await pass(100)
                expect(asked()).toBe(2)
            })
        })

        it('one that is to bring the next token does not hold up those after it', async () => {
            vi.useFakeTimers()
            const next = createJwt(30 * 60_000), fetchMock = vi.fn().mockImplementationOnce(async () => mockJsonResponse(200, { token: createJwt(3 * 60_000), user: { id: 1 } }))
                .mockImplementationOnce((_: string, init?: RequestInit) => held(init)).mockImplementationOnce((_: string, init?: RequestInit) => held(init)).mockImplementation(async () => mockJsonResponse(200, { token: next, user: { id: 1 } }))
            vi.stubGlobal('fetch', fetchMock)
            const { result } = renderHook(() => useAuth(source, 'http://localhost:3016'))
            // A minute before the first one is over the next is asked for: two tries are silent, and 15 seconds later it is there.
            await pass(100)
            const first = result.current.token
            expect(first).toBeTruthy()
            await pass(2 * 60_000 + 10_000)
            expect(result.current.token).toBe(first)
            await pass(22_000)
            expect(result.current.token).toBe(next)
        })
    })

    it('reuses a cached unexpired token on reload without calling /api/auth', async () => {
        const jwt = createJwt(10 * 60_000)
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            mockJsonResponse(200, { token: jwt, user: { id: 1, firstName: 'Web User' } })
        ))
        const authSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const first = renderHook(() => useAuth(authSource, 'http://localhost:3016'))
        await waitFor(() => expect(first.result.current.token).toBe(jwt))
        first.unmount()

        const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
        vi.stubGlobal('fetch', fetchMock)
        const { result } = renderHook(() => useAuth(authSource, 'http://localhost:3016'))

        await waitFor(() => expect(result.current.token).toBe(jwt))
        expect(result.current.api).not.toBeNull()
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('authenticates again when the cached token belongs to another access token', async () => {
        const cachedJwt = createJwt(10 * 60_000)
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
            mockJsonResponse(200, { token: cachedJwt, user: { id: 1 } })
        ))
        const cachedSource: AuthSource = { type: 'accessToken', token: 'cli-token' }
        const first = renderHook(() => useAuth(cachedSource, 'http://localhost:3016'))
        await waitFor(() => expect(first.result.current.token).toBe(cachedJwt))
        first.unmount()

        const freshJwt = createJwt(15 * 60_000)
        const fetchMock = vi.fn().mockResolvedValue(mockJsonResponse(200, { token: freshJwt, user: { id: 1 } }))
        vi.stubGlobal('fetch', fetchMock)
        const otherSource: AuthSource = { type: 'accessToken', token: 'cli-token:other' }
        const { result } = renderHook(() => useAuth(otherSource, 'http://localhost:3016'))

        await waitFor(() => expect(result.current.token).toBe(freshJwt))
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })
})
