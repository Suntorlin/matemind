import { afterEach, describe, expect, it, vi } from 'vitest'
import { setWords } from '@/i18n/runtime'
import { createHubSource } from '../api/hub'
import { SourceError } from '../api/source'
import { orAgain, plain, why } from './words'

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
    it('a thing that is not there: what the server says of it stays; its codes become a sentence that names the thing', () => {
        const no = (m: string) => why(new SourceError(m, 'not_found'))
        expect(no('小设 18:57 更新了报告，里面没有这道题了，你的选择没记下。')).toBe('小设 18:57 更新了报告，里面没有这道题了，你的选择没记下')
        for (const raw of ['HTTP 404', 'no such memory', 'Line 17231f59 not found.', '']) expect(no(raw)).toBe('服务器上没有这个内容，可能已经删掉了')
        expect(orAgain(new SourceError('x', 'not_found'), '再试', () => {})).toEqual([])
        expect(orAgain(new SourceError('服务器没响应'), '再试', () => {})).toHaveLength(1)
    })
    it('what the server says in words stays, numbers in it too', () => {
        expect(why(new SourceError('员工都在忙。'))).toBe('员工都在忙')
        expect(why(new SourceError('最多写 200 个字'))).toBe('最多写 200 个字')
        expect(why(new SourceError('hub 还没做好这一块（501）'))).toBe('服务器还没有这个功能')
    })
})

it('a short phrase in English has twice the room and ends with a whole word; Chinese is cut as before', () => {
    setWords({ x: 'x' })
    expect([plain('Ask the landlord about the lease', 16), plain('Switch the Cloudy home page to the new one?', 16), plain('冬季橱窗的三张海报，推荐第二张', 6)]).toEqual(['Ask the landlord about the lease', 'Switch the Cloudy home page to…', '冬季橱窗的三…'])
    setWords(null)
    expect(plain('Ask the landlord about the lease', 16)).toBe('Ask the landlord…')
})
