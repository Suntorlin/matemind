import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { createBackupRoutes } from '../web/routes/backup'
import type { WebAppEnv } from '../web/middleware/auth'
import { FakeS3 } from './fakeS3.test-util'
import { readConfig, tidyStorage, writeConfig } from './config'
import { jobArgs } from './job'
import { nextRun, RETRY_MS, slotAfter, slotBefore } from './daily'
import { BackupKeeper, type KeeperOptions } from './keeper'
import { readState, writeState } from './state'
import { World } from './world.test-util'

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime()
let w: World, s3: FakeS3
beforeEach(() => { w = new World(); s3 = new FakeS3() })
afterEach(() => { s3.stop(); w.end() })

/** A keeper on a clock of the test. The process is played: each start waits for `end`. */
function played(over: Partial<KeeperOptions> = {}) {
    const p = { now: at(27, 12), starts: 0, told: [] as { title: string; detail: string }[], settled: 0, end: async (_s: 'ok' | { code: 'offline' | 'login'; again: boolean }) => {} }
    const dataDir = w.places.dataDir
    const keeper = new BackupKeeper({ dataDir, now: () => p.now, tell: (n) => void p.told.push(n), settled: () => { p.settled += 1 }, start: (args) => {
        if (args[0] !== 'run') throw new Error(`not expected: ${args}`)
        p.starts += 1
        const startedAt = p.now, { promise, resolve } = Promise.withResolvers<{ code: number; said: string }>()
        p.end = async (how) => {
            const was = readState(dataDir)
            writeState(dataDir, how === 'ok' ? { fails: 0, triedAt: startedAt, last: { run: 'x', startedAt, endedAt: p.now, sent: 1, sentFiles: 1, stored: 1, unread: 0 } }
                : { ...(was.last ? { last: was.last } : {}), fails: was.fails + 1, triedAt: startedAt, fail: { at: p.now, message: '连不上存储', ...how } })
            resolve({ code: how === 'ok' ? 0 : 1, said: '' }); await Bun.sleep(1)
        }
        return { pid: process.pid, ended: promise }
    }, ...over })
    const goTo = (t: number) => { p.now = t; keeper.tick(t) }
    return Object.assign(p, { keeper, goTo })
}

describe('the daily time', () => {
    it('knows the times around now', () => {
        expect([slotBefore(at(27, 4, 29), '04:30'), slotBefore(at(27, 4, 30), '04:30'), slotAfter(at(27, 4, 30), '04:30')]).toEqual([at(26, 4, 30), at(27, 4, 30), at(28, 4, 30)])
    })
    it('turned on in the afternoon, it waits for the night; a night that the machine slept through is caught up', async () => {
        await w.settings(s3)
        const p = played()
        await p.keeper.change({ enabled: true })
        p.goTo(at(27, 12, 5)); expect(p.starts).toBe(0)
        expect((await p.keeper.view()).next).toBe(at(28, 4, 30))
        p.goTo(at(28, 4, 29)); expect(p.starts).toBe(0)
        p.goTo(at(28, 9)); expect(p.starts).toBe(1)
        p.goTo(at(28, 9, 5)); expect(p.starts).toBe(1) // it is still at it
        await p.end('ok')
        p.goTo(at(28, 23)); expect(p.starts).toBe(1)
        p.goTo(at(29, 4, 30)); expect(p.starts).toBe(2)
    })
    it('off, or with another time or place: nothing starts by surprise', async () => {
        await w.settings(s3)
        const p = played()
        p.goTo(at(28, 5)); expect(p.starts).toBe(0)
        await p.keeper.change({ enabled: true })
        p.goTo(at(29, 5)); await p.end('ok')
        p.now = at(29, 15); await p.keeper.change({ at: '14:00' }); p.goTo(at(29, 15, 5)); expect(p.starts).toBe(1)
        p.goTo(at(30, 14)); expect(p.starts).toBe(2); await p.end('ok')
        await p.keeper.change({ storage: { folder: 'second' } })
        expect((await p.keeper.view()).last).toBeNull()
        p.goTo(at(30, 14, 5)); expect(p.starts).toBe(2)
    })
})

describe('a failure', () => {
    it('is tried three times a day, then the user hears of it; a good run takes the notice away', async () => {
        await w.settings(s3)
        const p = played(), offline = { code: 'offline', again: true } as const
        await p.keeper.change({ enabled: true })
        let t = at(28, 4, 30)
        p.goTo(t); await p.end(offline)
        for (const rest of RETRY_MS) {
            p.goTo(t + rest - 60_000)
            const n = p.starts
            t += rest; p.goTo(t)
            expect(p.starts).toBe(n + 1); expect(p.told).toEqual([])
            await p.end(offline)
        }
        expect(p.starts).toBe(3)
        expect(p.told).toHaveLength(1)
        expect(p.told[0]!.detail).toBe('连不上存储。试了 3 次。还没有成功过')
        p.goTo(at(28, 20)); expect(p.starts).toBe(3)
        // The next day it has its three tries again.
        p.goTo(at(29, 4, 30)); await p.end(offline); expect(p.told).toHaveLength(1)
        p.goTo(at(29, 4, 41)); await p.end('ok')
        expect(p.settled).toBe(1)
    })
    it('a wrong key is not tried again: the user hears of it at once', async () => {
        await w.settings(s3)
        const p = played()
        await p.keeper.change({ enabled: true })
        p.goTo(at(28, 4, 30)); await p.end({ code: 'login', again: false })
        expect(p.told).toHaveLength(1)
        p.goTo(at(28, 5)); expect(p.starts).toBe(1)
    })
    it('a run that was cut off is told as such and tried again', async () => {
        await w.settings(s3, { enabled: true })
        writeState(w.places.dataDir, { fails: 0, triedAt: at(28, 4, 30), running: { pid: 2 ** 22 + 12345, startedAt: at(28, 4, 30), step: 'files' } })
        const p = played()
        p.now = at(28, 4, 40)
        expect(await p.keeper.view()).toMatchObject({ running: null, fail: { message: '备份做到一半停了，可能是后台重启过' }, next: at(28, 4, 50) })
        p.goTo(at(28, 4, 50)); expect(p.starts).toBe(1)
    })
    it('a run that hangs is ended after 12 hours; a process that only has its old number does not hold the next one up', async () => {
        await w.settings(s3, { enabled: true })
        const killed: number[] = [], p = played({ kill: (pid) => void killed.push(pid) })
        p.goTo(at(28, 4, 30)); p.goTo(at(28, 16)); expect(killed).toEqual([])
        p.goTo(at(28, 16, 31)); expect(killed).toEqual([process.pid])
        writeState(w.places.dataDir, { fails: 0, triedAt: at(28, 4, 30), running: { pid: process.pid, startedAt: at(28, 4, 30), step: 'files' } })
        const again = played(); again.now = at(28, 17)
        expect((await again.keeper.view()).running).toBeNull()
    })
    it('a copy of an instance never writes', async () => {
        await w.settings(s3, { enabled: true })
        const p = played({ mayRun: false })
        p.goTo(at(29, 9)); expect(p.starts).toBe(0)
        expect(() => p.keeper.run()).toThrow('不备份')
        expect((await p.keeper.view()).next).toBeNull()
    })
    it('nextRun waits for tomorrow when the last try of today is over', () => {
        const c = { enabled: true, at: '04:30', armedAt: 0 }, fail = { at: at(28, 6), code: 'offline', message: '', again: true } as const
        expect(nextRun(c, { fails: 3, triedAt: at(28, 6), fail }, at(28, 7))).toBe(at(29, 4, 30))
    })
})

describe('what the user types', () => {
    const s = { kind: 'r2' as const, accountId: '', endpoint: '', region: '', bucket: '', folder: '' }
    it('takes the account id out of the address of Cloudflare, and the bucket with it', () => {
        const id = 'a'.repeat(32)
        expect(tidyStorage({ ...s, accountId: `https://${id}.r2.cloudflarestorage.com/my-backup` })).toMatchObject({ accountId: id, bucket: 'my-backup', folder: 'matemind' })
        expect(tidyStorage({ ...s, accountId: `${id}.eu.r2.cloudflarestorage.com` }).accountId).toBe(`${id}.eu`)
        expect(() => tidyStorage({ ...s, accountId: 'me@example.com' })).toThrow('32 位')
        expect(() => tidyStorage({ ...s, kind: 's3', endpoint: 's3.example.com' })).toThrow('网址要写全')
        expect(() => tidyStorage({ ...s, folder: '../x' })).toThrow('文件夹名')
        expect(() => tidyStorage({ ...s, bucket: 'a/b' })).toThrow('桶名')
    })
    it('finds the command in the arguments of the program', () => {
        expect(jobArgs(['bun', 'index.ts', 'hub', 'backup', 'list'])).toEqual({ job: 'backup', args: ['list'] })
        expect(jobArgs(['bun', 'index.ts', 'cleanup', 'run'])).toEqual({ job: 'cleanup', args: ['run'] })
        expect(jobArgs(['bun', 'index.ts', 'hub', '--port', '3'])).toBeNull()
    })
})

describe('the routes', () => {
    const app = (keeper: BackupKeeper, namespace = 'default') => { const a = new Hono<WebAppEnv>(); a.use('*', async (c, next) => { c.set('namespace', namespace); await next() }); a.route('/api', createBackupRoutes(keeper)); return a }
    const call = async (a: Hono<WebAppEnv>, method: string, path = '', body?: object) => { const r = await a.request(`/api/settings/backup${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, cache: r.headers.get('cache-control'), text: await r.text() } }

    it('the way of a new user: fill in, test, make the key, turn on; no answer has a secret in it', async () => {
        const keeper = new BackupKeeper({ dataDir: w.places.dataDir }), a = app(keeper), said: string[] = []
        const go = async (...x: [string, string?, object?]) => { const r = await call(a, ...x); said.push(r.text); return r }
        expect(JSON.parse((await go('GET')).text).backup).toMatchObject({ enabled: false, missing: ['账号 ID', '桶名', '访问密钥 ID', '访问密钥', '加密密钥'], next: null, key: { made: false } })
        expect((await go('PATCH', '', { enabled: true })).status).toBe(400)
        await go('PATCH', '', { storage: { kind: 's3', endpoint: s3.endpoint, bucket: s3.bucket } })
        await go('PATCH', '', { accessKeyId: s3.accessKeyId, secretAccessKey: 'wrong' })
        expect(await go('POST', '/test')).toMatchObject({ status: 400, text: '{"error":"访问密钥不对，和访问密钥 ID 对不上"}' })
        await go('PATCH', '', { secretAccessKey: s3.secretAccessKey })
        expect((await go('POST', '/test')).status).toBe(200)
        expect((await go('PATCH', '', { enabled: true })).text).toContain('还没填全：加密密钥')
        const made = await call(a, 'POST', '/key'), key = JSON.parse(made.text).key as string
        expect(key).toMatch(/^AGE-SECRET-KEY-1/)
        expect(made.cache).toBe('no-store')
        expect((await go('POST', '/key')).status).toBe(400) // the second time only when confirmed
        expect(JSON.parse((await call(a, 'POST', '/key', { confirmed: true })).text).key).toBe(key)
        await go('PATCH', '', { keySaved: true })
        const on = JSON.parse((await go('PATCH', '', { enabled: true })).text).backup
        expect(on).toMatchObject({ enabled: true, missing: [], accessKeyId: s3.accessKeyId.slice(-4), secretAccessKey: s3.secretAccessKey.slice(-4) })
        for (const x of [s3.accessKeyId, s3.secretAccessKey, key]) expect(said.join()).not.toContain(x)
        // 现在备份一次, with the real process.
        expect((await go('POST', '/run')).status).toBe(200)
        expect((await go('POST', '/run')).text).toContain('已经有一次备份在做了')
        for (let n = 0; n < 200 && (await keeper.view()).running; n += 1) await Bun.sleep(50)
        expect((await keeper.view())).toMatchObject({ fail: null, last: { unread: 0 } })
    }, 60_000)
    it('refuses a value it does not know, and everybody but the owner', async () => {
        const a = app(new BackupKeeper({ dataDir: w.places.dataDir }))
        for (const bad of [{ at: '25:00' }, { keepDatabaseDays: 0 }, { armedAt: 1 }, { attachments: 'some' }]) expect((await call(a, 'PATCH', '', bad)).status).toBe(400)
        const other = app(new BackupKeeper({ dataDir: w.places.dataDir }), 'guest')
        for (const [m, p] of [['GET', ''], ['PATCH', ''], ['POST', '/key'], ['POST', '/run'], ['POST', '/test']] as const) expect((await call(other, m, p, m === 'GET' ? undefined : {})).status).toBe(403)
    })
    it('the user cannot leave nothing to back up', async () => {
        await w.settings(s3, { enabled: true, memory: false })
        await expect(new BackupKeeper({ dataDir: w.places.dataDir }).change({ database: false })).rejects.toThrow('至少备一样')
        writeConfig(w.places.dataDir, { ...readConfig(w.places.dataDir), enabled: false })
    })
})
