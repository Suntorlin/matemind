import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { applyV2Migrations } from '../db/migrate'
import { SqlEventLog } from '../kernel/sqlPorts'
import { dailyCount, foldEvents, FOLD_CONSUMER, readCursor, writeCursor } from './fold'
import { archiveRange, runArchive, spawnArchive, EVENT_RETAIN_MS } from './archive'
import { dayBounds, dayOf, lastDays, minuteOfDay } from './day'
import { eventsModule } from './module'
import { eventToHints } from './stream'

const T0 = Date.UTC(2026, 11, 21, 16, 0) // 2026-12-22 00:00 Asia/Shanghai

function setup(dbPath = ':memory:') {
    const db = new Database(dbPath, { create: true, strict: true })
    applyV2Migrations(db)
    const clock = new VirtualClock(T0)
    const log = new SqlEventLog(db, clock, 'default')
    return { db, clock, log }
}

describe('day helpers', () => {
    test('day and minute in Asia/Shanghai', () => {
        expect(dayOf(T0)).toBe('2026-12-22')
        expect(dayOf(T0 - 1)).toBe('2026-12-21')
        expect(minuteOfDay(T0 + 270 * 60_000)).toBe(270)
        expect(dayBounds('2026-12-22')).toEqual({ start: T0, end: T0 + 86_400_000 })
        expect(lastDays(T0, 3)).toEqual(['2026-12-20', '2026-12-21', '2026-12-22'])
    })
})

describe('event log', () => {
    test('dedupe key keeps one row per fact; data over 512 bytes is refused', () => {
        const { db, log } = setup()
        expect(log.append({ type: 'job_run', lineId: null, data: { job: 'x', ok: true, ms: 1 }, actor: 'system:t', dedupeKey: 'k1' })).toBe(1)
        expect(log.append({ type: 'job_run', lineId: null, data: { job: 'x', ok: true, ms: 1 }, actor: 'system:t', dedupeKey: 'k1' })).toBeNull()
        expect(() => log.append({ type: 'job_run', lineId: null, data: { job: 'x'.repeat(600), ok: true, ms: 1 }, actor: 'system:t' })).toThrow()
        expect((db.query('SELECT COUNT(*) AS n FROM line_events').get() as { n: number }).n).toBe(1)
    })
})

describe('fold', () => {
    test('folds incrementally by day × line × type and never twice', () => {
        const { db, clock, log } = setup()
        log.append({ type: 'user_message', lineId: 'L1' as never, data: { messageId: 'm1' }, actor: 'user' })
        log.append({ type: 'user_message', lineId: 'L1' as never, data: { messageId: 'm2' }, actor: 'user' })
        log.append({ type: 'job_run', lineId: null, data: { job: 'j', ok: true, ms: 1 }, actor: 'system:t' })
        expect(foldEvents(db, clock.now())).toBe(3)
        expect(foldEvents(db, clock.now())).toBe(0)
        clock.advance(86_400_000)
        log.append({ type: 'user_message', lineId: 'L1' as never, data: { messageId: 'm3' }, actor: 'user' })
        expect(foldEvents(db, clock.now(), 1)).toBe(1)
        expect(dailyCount(db, 'default', '2026-12-22', 'user_message')).toBe(2)
        expect(dailyCount(db, 'default', '2026-12-23', 'user_message')).toBe(1)
        expect(dailyCount(db, 'default', '2026-12-22', 'job_run')).toBe(1)
        expect(readCursor(db, FOLD_CONSUMER)).toBe(4)
    })
})

describe('archive', () => {
    test('range stops at the slowest cursor and ids keep growing after the table is emptied', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'v2-archive-'))
        const { db, clock, log } = setup(join(dir, 'hub.db'))
        for (let i = 0; i < 5; i++) log.append({ type: 'job_run', lineId: null, data: { job: `j${i}`, ok: true, ms: i }, actor: 'system:t' })
        clock.advance(EVENT_RETAIN_MS + 1000)
        // No consumer has read anything: nothing may go.
        writeCursor(db, 'monitor.guard', 0, clock.now())
        foldEvents(db, clock.now())
        expect(archiveRange(db, clock.now())).toBeNull()
        writeCursor(db, 'monitor.guard', 3, clock.now())
        expect(archiveRange(db, clock.now())).toEqual({ fromId: 1, toId: 3 })
        const r = await runArchive(db, join(dir, 'arch'), clock.now())
        expect(r?.rows).toBe(3)
        const lines = gunzipSync(readFileSync(r!.path)).toString().trim().split('\n')
        expect(lines.map((l) => JSON.parse(l).id)).toEqual([1, 2, 3])
        expect((db.query('SELECT MIN(id) AS a, COUNT(*) AS n FROM line_events').get() as { a: number; n: number })).toEqual({ a: 4, n: 2 })
        writeCursor(db, 'monitor.guard', 5, clock.now())
        await runArchive(db, join(dir, 'arch'), clock.now())
        expect((db.query('SELECT COUNT(*) AS n FROM line_events').get() as { n: number }).n).toBe(0)
        // AUTOINCREMENT: the next id is 6, so cursors at 5 still see it.
        expect(log.append({ type: 'job_run', lineId: null, data: { job: 'after', ok: true, ms: 0 }, actor: 'system:t' })).toBe(6)
        expect((db.query('SELECT COUNT(*) AS n FROM event_archives').get() as { n: number }).n).toBe(2)
    })

    test('the child process archives a file database', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'v2-archive-child-'))
        const path = join(dir, 'hub.db')
        const { db, clock, log } = setup(path)
        log.append({ type: 'job_run', lineId: null, data: { job: 'old', ok: true, ms: 0 }, actor: 'system:t' })
        foldEvents(db, clock.now())
        clock.advance(EVENT_RETAIN_MS + 1)
        const r = await spawnArchive(path, clock.now())
        expect(r.ok).toBe(true)
        expect(existsSync(join(dir, 'event-archives', 'events-1-1.ndjson.gz'))).toBe(true)
        expect((db.query('SELECT COUNT(*) AS n FROM line_events').get() as { n: number }).n).toBe(0)
    })
})

describe('events module', () => {
    test('fold runs on tick once per minute; opsEvents filters by type', async () => {
        const db = new Database(':memory:', { strict: true })
        const clock = new VirtualClock(T0)
        const app = await bootV2({ db, clock, modules: [eventsModule] })
        app.kernel.events.append({ type: 'user_message', lineId: 'L1' as never, data: { messageId: 'm1' }, actor: 'user' })
        app.kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'j', ok: true, ms: 1 }, actor: 'system:t' })
        await app.tick(clock.now())
        expect(readCursor(db, FOLD_CONSUMER)).toBe(2)
        app.kernel.events.append({ type: 'job_run', lineId: null, data: { job: 'j2', ok: true, ms: 1 }, actor: 'system:t' })
        await app.tick(clock.advance(10_000))
        expect(readCursor(db, FOLD_CONSUMER)).toBe(2)
        await app.tick(clock.advance(60_000))
        expect(readCursor(db, FOLD_CONSUMER)).toBe(3)
    })

    test('stream hints', () => {
        const base = { id: 7, namespace: 'default', at: 0, actor: 'user', dedupeKey: null }
        expect(eventToHints({ ...base, type: 'inbox_item', lineId: null, data: { inboxItemId: 'ib1', kind: 'fault' } })).toEqual([{ type: 'inbox', itemId: 'ib1', change: 'created' }])
        expect(eventToHints({ ...base, type: 'heal', lineId: null, data: { ruleKey: 'r', action: 'a', target: 't', ok: true } })).toEqual([{ type: 'ops', eventId: 7 }])
    })
})

describe('outbox dispatcher', () => {
    test('runs the handler, backs off on failure, goes dead after 5 failures, waits for a missing handler', async () => {
        const { dispatchOutbox } = await import('./outboxDispatcher')
        const db = new Database(':memory:', { strict: true })
        const clock = new VirtualClock(T0)
        const app = await bootV2({ db, clock, modules: [eventsModule] })
        const k = app.kernel
        const seen: string[] = []
        k.outboxHandlers.register('ok.topic', async (p, meta) => {
            seen.push(`${(p as { v: number }).v}:${meta.attempt}`)
        })
        k.outboxHandlers.register('bad.topic', async () => {
            throw new Error('boom')
        })
        k.outbox.enqueue('ok.topic', { v: 1 }, { id: 'o1' })
        k.outbox.enqueue('bad.topic', {}, { id: 'o2' })
        k.outbox.enqueue('later.topic', {}, { id: 'o3' })
        await app.tick(clock.now())
        expect(seen).toEqual(['1:1'])
        const st = (id: string) => db.query('SELECT status, attempts FROM outbox WHERE id = ?').get(id)
        expect(st('o1')).toEqual({ status: 'done', attempts: 1 })
        expect(st('o2')).toEqual({ status: 'pending', attempts: 1 })
        expect(st('o3')).toEqual({ status: 'pending', attempts: 0 })
        // Not due yet: no retry inside the 1 s backoff.
        expect((await dispatchOutbox(k, clock.now())).failed).toBe(0)
        for (let i = 0; i < 6; i++) await app.tick(clock.advance(600_000))
        expect(st('o2')).toEqual({ status: 'dead', attempts: 5 })
        expect((db.query("SELECT COUNT(*) AS n FROM line_events WHERE type = 'heal' AND dedupe_key LIKE 'outbox_dead:o2:%'").get() as { n: number }).n).toBe(1)
        k.outboxHandlers.register('later.topic', async () => {})
        await app.tick(clock.advance(1000))
        expect(st('o3')).toEqual({ status: 'done', attempts: 1 })
    })
})

describe('opsEvents order=desc', () => {
    test('reads newest first, pages with before, cursor is the smallest id of the page; asc unchanged', async () => {
        const { Hono } = await import('hono')
        const db = new Database(':memory:', { strict: true })
        const app = await bootV2({ db, clock: new VirtualClock(T0), modules: [eventsModule] })
        for (let i = 1; i <= 5; i++) app.kernel.events.append({ type: 'job_run', lineId: null, data: { job: `j${i}`, ok: true, ms: i }, actor: 'system:t' })
        const web = new Hono()
        app.router.mount(web)
        const get = async (q: string) => (await (await web.request(`/api/v2/ops/events?${q}`)).json()) as { items: { id: number }[]; cursor: number }
        const p1 = await get('order=desc&limit=2')
        expect(p1.items.map((e) => e.id)).toEqual([5, 4])
        expect(p1.cursor).toBe(4)
        const p2 = await get(`order=desc&limit=2&before=${p1.cursor}`)
        expect(p2.items.map((e) => e.id)).toEqual([3, 2])
        const p3 = await get(`order=desc&limit=2&before=${p2.cursor}`)
        expect(p3.items.map((e) => e.id)).toEqual([1])
        const p4 = await get(`order=desc&limit=2&before=${p3.cursor}`)
        expect(p4).toEqual({ items: [], cursor: 1 })
        const asc = await get('after=2&limit=2')
        expect(asc.items.map((e) => e.id)).toEqual([3, 4])
        expect(asc.cursor).toBe(4)
    })
})
