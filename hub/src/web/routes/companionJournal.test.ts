import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { SignJWT } from 'jose'

import { Store } from '../../store'
import { createAuthMiddleware, type WebAppEnv } from '../middleware/auth'
import { createCompanionJournalRoutes } from './companionJournal'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 16, 2, 0, 0)

function setup() {
    const secret = new TextEncoder().encode('companion-journal-test-secret')
    const store = new Store(':memory:')
    const app = new Hono<WebAppEnv>()
    app.use('/api/*', createAuthMiddleware(secret))
    app.route('/api', createCompanionJournalRoutes(store, () => NOW))
    const token = (ns: string, uid = 1) => new SignJWT({ uid, ns }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('15m').sign(secret)
    const call = async (ns: string | null, method: string, path: string, body?: unknown) => {
        const headers: Record<string, string> = { 'content-type': 'application/json' }
        if (ns) headers.authorization = `Bearer ${await token(ns)}`
        const response = await app.request(`http://localhost/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
        return { status: response.status, json: await response.json() as any }
    }
    return { store, call }
}

const mood = (id: string, t: number) => ({ id, t, k: 'mood', m: 'calm', p: 1 })

describe('companion journal routes', () => {
    it('returns 401 without a token', async () => {
        const { call } = setup()
        expect((await call(null, 'GET', '/companion/journal')).status).toBe(401)
        expect((await call(null, 'POST', '/companion/journal', { entries: [] })).status).toBe(401)
        expect((await call(null, 'DELETE', '/companion/journal')).status).toBe(401)
    })

    it('keeps two accounts apart', async () => {
        const { call } = setup()
        expect((await call('alice', 'POST', '/companion/journal', { entries: [mood('a1', NOW - 60_000)] })).json).toEqual({ saved: 1 })
        expect((await call('bob', 'POST', '/companion/journal', { entries: [mood('b1', NOW - 30_000), mood('a1', NOW - 10_000)] })).json).toEqual({ saved: 2 })
        const alice = (await call('alice', 'GET', '/companion/journal')).json.entries
        const bob = (await call('bob', 'GET', '/companion/journal')).json.entries
        expect(alice).toEqual([mood('a1', NOW - 60_000)])
        expect(bob.map((e: { id: string }) => e.id)).toEqual(['b1', 'a1'])
    })

    it('returns points in the range, oldest first', async () => {
        const { call } = setup()
        await call('alice', 'POST', '/companion/journal', { entries: [
            { id: 'c', t: NOW - 1000, k: 'call', a: 'end' },
            { id: 'a', t: NOW - 3000, k: 'call', a: 'start' },
            { id: 'b', t: NOW - 2000, k: 'reconnect' }
        ] })
        const all = (await call('alice', 'GET', '/companion/journal')).json.entries
        expect(all.map((e: { id: string }) => e.id)).toEqual(['a', 'b', 'c'])
        const some = (await call('alice', 'GET', `/companion/journal?from=${NOW - 2500}&to=${NOW - 1000}`)).json.entries
        expect(some.map((e: { id: string }) => e.id)).toEqual(['b'])
    })

    it('drops points older than 14 days or more than a day ahead', async () => {
        const { call } = setup()
        const res = await call('alice', 'POST', '/companion/journal', { entries: [
            mood('old', NOW - 15 * DAY),
            mood('future', NOW + 2 * DAY),
            mood('ok', NOW - 13 * DAY)
        ] })
        expect(res.json).toEqual({ saved: 1 })
        const ids = (await call('alice', 'GET', '/companion/journal?from=0')).json.entries.map((e: { id: string }) => e.id)
        expect(ids).toEqual(['ok'])
    })

    it('deletes expired rows on the next write', async () => {
        const { store, call } = setup()
        // A row written 15 days ago, stored before it expired.
        store.companionJournal.add('alice', [mood('stale', NOW - 15 * DAY) as never], NOW - 15 * DAY)
        expect(store.companionJournal.list('alice', 0, NOW + DAY)).toHaveLength(1)
        await call('bob', 'POST', '/companion/journal', { entries: [mood('x', NOW)] })
        expect(store.companionJournal.list('alice', 0, NOW + DAY)).toHaveLength(0)
    })

    it('stores the same id once', async () => {
        const { call } = setup()
        const body = { entries: [mood('same', NOW - 5000)] }
        expect((await call('alice', 'POST', '/companion/journal', body)).json).toEqual({ saved: 1 })
        expect((await call('alice', 'POST', '/companion/journal', body)).json).toEqual({ saved: 0 })
        expect((await call('alice', 'GET', '/companion/journal')).json.entries).toHaveLength(1)
    })

    it('cuts the question to 80 characters and drops unknown kinds and fields', async () => {
        const { call } = setup()
        const q = '问'.repeat(120)
        const res = await call('alice', 'POST', '/companion/journal', { entries: [
            { id: 'q', t: NOW, k: 'consult', q, s: 'answered', ms: 8000, steps: 3, secret: 'x' },
            { id: 'u', t: NOW, k: 'location', lat: 1 },
            { id: 'bad-mood', t: NOW, k: 'mood', m: 'angry', p: 1 }
        ] })
        expect(res.json).toEqual({ saved: 1 })
        const [entry] = (await call('alice', 'GET', '/companion/journal')).json.entries
        expect(entry).toEqual({ id: 'q', t: NOW, k: 'consult', q: '问'.repeat(80), s: 'answered', ms: 8000, steps: 3 })
    })

    it('refuses a bad body and more than 2000 points', async () => {
        const { call } = setup()
        expect((await call('alice', 'POST', '/companion/journal', { nope: 1 })).status).toBe(400)
        const many = Array.from({ length: 2001 }, (_, i) => mood(`m${i}`, NOW - i))
        expect((await call('alice', 'POST', '/companion/journal', { entries: many })).status).toBe(400)
        const max = Array.from({ length: 2000 }, (_, i) => mood(`m${i}`, NOW - i))
        expect((await call('alice', 'POST', '/companion/journal', { entries: max })).json).toEqual({ saved: 2000 })
    })

    it('DELETE clears only the caller\'s points', async () => {
        const { call } = setup()
        await call('alice', 'POST', '/companion/journal', { entries: [mood('a1', NOW), mood('a2', NOW - 1)] })
        await call('bob', 'POST', '/companion/journal', { entries: [mood('b1', NOW)] })
        expect((await call('alice', 'DELETE', '/companion/journal')).json).toEqual({ deleted: 2 })
        expect((await call('alice', 'GET', '/companion/journal')).json.entries).toEqual([])
        expect((await call('bob', 'GET', '/companion/journal')).json.entries).toHaveLength(1)
    })
})
