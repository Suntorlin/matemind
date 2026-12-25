/** MATEMIND_PUBLIC_SHARES_DISABLED=1 (trial instance): the report API gives tools no public address. */
import { afterEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../store'
import { createReportsRoutes } from './reports'

const saved = process.env.MATEMIND_PUBLIC_SHARES_DISABLED
afterEach(() => {
    if (saved === undefined) delete process.env.MATEMIND_PUBLIC_SHARES_DISABLED
    else process.env.MATEMIND_PUBLIC_SHARES_DISABLED = saved
})

function app() {
    const dir = mkdtempSync(join(tmpdir(), 'reports-shares-'))
    const hono = new Hono<{ Variables: { namespace: string; userId: number } }>()
    hono.use('/api/*', async (c, next) => { c.set('namespace', 'default'); c.set('userId', 1); await next() })
    hono.route('/api', createReportsRoutes({
        store: new Store(':memory:'), reportsStorageDir: dir, dataDir: dir, fallbackPublicUrl: 'https://matemind.example.com',
        getReportPublicBaseUrl: () => ({ value: 'https://matemind.example.com' }) as never, setReportPublicBaseUrl: () => {},
    }) as never)
    const call = async (method: string, path: string, body?: unknown) => {
        const res = await hono.request(`/api${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json()) as Record<string, any> }
    }
    return { call }
}

describe('report API and public shares', () => {
    it('public shares on: the public address, as before', async () => {
        delete process.env.MATEMIND_PUBLIC_SHARES_DISABLED
        const { call } = app()
        const r = await call('POST', '/reports', { title: 't', markdown: 'x', createShare: true })
        expect(String(r.body.report.publicShareUrl)).toContain('/share/r/')
        expect(r.body.report.publicShares).toBeUndefined()
    })

    it('public shares off: no address on create, read and share; the flag says why', async () => {
        process.env.MATEMIND_PUBLIC_SHARES_DISABLED = '1'
        const { call } = app()
        const r = await call('POST', '/reports', { title: 't', markdown: 'x', createShare: true })
        expect(r.body.report.publicShareUrl).toBeNull()
        expect(r.body.report.publicShares).toBe('disabled')
        const id = r.body.report.id as string
        const read = await call('GET', `/reports/${id}`)
        expect(read.body.report.publicShareUrl).toBeNull()
        expect(read.body.report.publicShares).toBe('disabled')
        const share = await call('POST', `/reports/${id}/shares`, {})
        expect(share.status).toBe(201)
        expect(share.body.publicShares).toBe('disabled')
    })
})
