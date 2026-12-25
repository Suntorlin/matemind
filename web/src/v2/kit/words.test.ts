import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHubSource } from '../api/hub'
import { SourceError } from '../api/source'
import { why } from './words'

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const failing = async (fetch: () => Promise<Response>) => {
    vi.stubGlobal('fetch', fetch)
    return createHubSource({ url: (p) => `http://hub${p}`, token: () => null }).asks().then(() => null, (e: unknown) => why(e))
}

describe('why it failed', () => {
    it('no network, no server and a server error are three things', async () => {
        expect(await failing(async () => { throw new TypeError('Failed to fetch') })).toBe('连不上服务器')
        expect(await failing(async () => new Response('Bad gateway', { status: 502 }))).toBe('连不上服务器')
        expect(await failing(async () => new Response('', { status: 500 }))).toBe('服务器出错了')
        expect(await failing(async () => new Response(JSON.stringify({ ok: false, code: 'internal', message: 'SQLITE_BUSY' }), { status: 500 }))).toBe('服务器出错了')
        vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
        expect(await failing(async () => { throw new TypeError('Failed to fetch') })).toBe('现在没有网络')
    })
    it('what the server says in words stays, numbers in it too', () => {
        expect(why(new SourceError('员工都在忙。'))).toBe('员工都在忙')
        expect(why(new SourceError('最多写 200 个字'))).toBe('最多写 200 个字')
        expect(why(new SourceError('hub 还没做好这一块（501）'))).toBe('服务器还没有这个功能')
    })
})
