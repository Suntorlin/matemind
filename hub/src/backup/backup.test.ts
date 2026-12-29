import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openToRead } from './sources'
import { makeKey, readKey } from './config'
import { FakeS3 } from './fakeS3.test-util'
import { Restorer } from './restore'
import { names, readList, runBackup, setupOf, type Setup } from './run'
import { keepDays, keepMemory } from './retention'
import { Sealer, sealedSize } from './seal'
import { readState } from './state'
import { RemoteFolder } from './storage'
import { World } from './world.test-util'

const NO_REST = [1, 1]
let w: World, s3: FakeS3
beforeEach(() => { w = new World(); s3 = new FakeS3() })
afterEach(() => { s3.stop(); w.end() })
const day = (d: number, h = 4) => new Date(2026, 11, d, h, 30)
const back = (setup: Setup, now: Date) => runBackup({ places: w.places, setup, now, rest: NO_REST })
const restorer = async (setup: Setup) => new Restorer(new RemoteFolder(setup.config, setup.credentials, NO_REST), await Sealer.open(setup.identity))
const listOf = async (setup: Setup, run: string) => (await readList(new RemoteFolder(setup.config, setup.credentials, NO_REST), await Sealer.open(setup.identity), run))!

describe('a backup and the way back', () => {
    it('brings back every byte: database, pictures, useful attachments, memory', async () => {
        const setup = await w.settings(s3), big = Buffer.alloc(9_500_000, 'v')
        w.asset('r-hand', 'film.mp4', big)
        const last = await back(setup, day(27))
        expect(last).toMatchObject({ run: '20261227-043000', unread: 0 })
        const list = await listOf(setup, last.run)
        // useful: handed over, starred, answered. Not the plain one, and not the one whose answer was taken back.
        expect([...new Set(list.files.filter((f) => f.path.startsWith('reports/')).map((f) => f.path.split('/')[1]))].sort()).toEqual(['r-answer', 'r-hand', 'r-star'])
        expect(last.stored).toBe([...s3.objects].filter(([k]) => !k.endsWith('README.txt')).reduce((n, [, b]) => n + b.length, 0))

        const to = join(w.root, 'new'), r = await (await restorer(setup)).restore({ kind: 'all' }, to, undefined, w.places.dataDir)
        expect(r).toMatchObject({ bad: [], notes: [] })
        const got = World.tree(to), was = World.tree(w.places.dataDir)
        for (const p of [...was.keys()].filter((p) => p.startsWith('v2-attachments/') || /^reports\/r-(hand|star|answer)\//.test(p) || p.startsWith('vault/Matemind/'))) expect([p, got.get(p) === was.get(p)]).toEqual([p, true])
        expect(got.get('reports/r-hand/film.mp4')).toBe(big.toString('base64'))
        const rows = (path: string) => { const db = openToRead(path); try { return ['reports', 'report_pages', 'report_assets', 'memory_entries'].map((t) => db.query(`SELECT * FROM ${t}`).all()) } finally { db.close() } }
        expect(rows(join(to, 'matemind.db'))).toEqual(rows(w.places.dbPath))
        const text = (p: string) => readFileSync(join(to, 'memory', p), 'utf8')
        expect([text('projects/default/-w-x/memory/MEMORY.md'), text('projects/account-1/-w/memory/note.md'), text('rules/claude/CLAUDE.md'), text('rules/codex/AGENTS.md')]).toEqual(['项目笔记', '账号里的笔记', '全局规则', 'codex 规则'])
        expect(JSON.parse(text('tables/memory_entries.jsonl'))).toMatchObject({ id: 'm1', text: '用户喜欢短句' })
        // The vault can be all notes of the user: only the homes of the employees are taken. And no login, no dialogue.
        expect([...got.keys()].filter((p) => /私人日记|oauth|session\.jsonl/.test(p))).toEqual([])
    })

    it('stores nothing that can be read without the key: no name, no text', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(27))
        const all = [...s3.objects].map(([k, b]) => `${k}\n${Buffer.from(b).toString('latin1')}`).join('\n')
        for (const word of ['r-hand', 'a.png', 'SOUL', 'picture of', 'CREATE TABLE', setup.identity, setup.credentials.secretAccessKey]) expect([word, all.includes(word)]).toEqual([word, false])
        expect(existsSync(join(w.places.dataDir, 'backup/tmp'))).toBe(false)
    })

    it('all attachments when the user wants all', async () => {
        const setup = await w.settings(s3, { attachments: 'all' }), last = await back(setup, day(27))
        expect((await listOf(setup, last.run)).files.filter((f) => f.path.startsWith('reports/'))).toHaveLength(5)
    })
    it('memory alone, and the database alone', async () => {
        let setup = await w.settings(s3, { database: false })
        await back(setup, day(26))
        expect([s3.keys('matemind/db/').length, s3.keys('matemind/memory/').length]).toEqual([0, 1])
        setup = await w.settings(s3, { memory: false })
        await back(setup, day(27))
        expect([s3.keys('matemind/db/').length, s3.keys('matemind/memory/').length]).toEqual([1, 1])
        expect((await (await restorer(setup)).restore({ kind: 'memory' }, join(w.root, 'm'))).run).toBe('20261226-043000')
    })
    it('one report: text, page with its picture, attachments', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(27))
        const to = join(w.root, 'one'), r = await (await restorer(setup)).restore({ kind: 'report', id: 'r-hand' }, to)
        expect(r.bad).toEqual([])
        expect([...World.tree(to).keys()].sort()).toEqual(['attachments/a.png', 'page.html', 'report.json', 'report.md'])
        expect(readFileSync(join(to, 'report.md'), 'utf8')).toBe('交接报告')
        expect(readFileSync(join(to, 'page.html'), 'utf8')).toContain(`;base64,${w.picture.toString('base64')}`)
        const plain = await (await restorer(setup)).restore({ kind: 'report', id: 'r-plain' }, join(w.root, 'two'))
        expect(plain.notes.join()).toContain('1 个附件没有备份过')
        await expect((await restorer(setup)).restore({ kind: 'report', id: 'nope' }, join(w.root, 'three'))).rejects.toThrow('没有报告 nope')
    })
})

describe('the next day', () => {
    it('sends only what is new or changed', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(26))
        s3.log.length = 0
        expect((await back(setup, day(27))).sentFiles).toBe(0)
        expect(s3.count(/PUT .*files\//)).toBe(0)
        w.asset('r-star', 'b.png', 'new one')
        w.file('data/reports/r-hand/a.png', 'another text, longer')
        const last = await back(setup, day(28))
        expect(last.sentFiles).toBe(2)
        const list = await listOf(setup, last.run), f = list.files.find((x) => x.path === 'reports/r-hand/a.png')!
        expect(f.size).toBe('another text, longer'.length)
    })
    it('a changed file of the same size is seen by its time', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(26))
        const p = w.file('data/reports/r-hand/a.png', 'PICTURE of r-hand')
        utimesSync(p, new Date(), new Date(Date.now() + 5000))
        expect((await back(setup, day(27))).sentFiles).toBe(1)
    })
    it('what is deleted here stays there, and can still be restored', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(26))
        rmSync(join(w.places.dataDir, 'reports/r-hand/a.png'))
        w.db.query("DELETE FROM report_assets WHERE report_id = 'r-hand'").run()
        for (const d of [27, 28]) await back(setup, day(d))
        const list = await listOf(setup, '20261228-043000')
        expect(list.files.find((f) => f.path === 'reports/r-hand/a.png')?.gone).toBe(true)
        const to = join(w.root, 'x')
        await (await restorer(setup)).restore({ kind: 'report', id: 'r-hand' }, to)
        expect(readFileSync(join(to, 'attachments/a.png'), 'utf8')).toBe('picture of r-hand')
    })
    it('a file that the storage lost, or has only half of, is sent again', async () => {
        const setup = await w.settings(s3), first = await back(setup, day(26)), list = await listOf(setup, first.run)
        const key = (p: string) => `matemind/${names.file(list.files.find((f) => f.path === p)!.name)}`
        s3.objects.delete(key('reports/r-hand/a.png'))
        s3.objects.set(key('reports/r-star/a.png'), s3.objects.get(key('reports/r-star/a.png'))!.slice(0, 50))
        expect((await back(setup, day(27))).sentFiles).toBe(2)
        expect((await (await restorer(setup)).restore({ kind: 'all' }, join(w.root, 'x'))).bad).toEqual([])
    })
    it('a file the database names and the disk does not have is counted', async () => {
        const setup = await w.settings(s3)
        rmSync(join(w.places.dataDir, 'reports/r-hand/a.png'))
        expect((await back(setup, day(27))).unread).toBe(1)
    })
    it('old databases and memory go, files never do', async () => {
        const setup = await w.settings(s3, { keepDatabaseDays: 2, keepMemoryDays: 3 })
        for (const d of [22, 23, 24, 25, 26]) await back(setup, day(d))
        await back(setup, day(26, 9)) // twice on one day: the later one counts
        const runs = (p: string) => s3.keys(`matemind/${p}/`).map((k) => k.split('/')[2]!.split('.')[0])
        expect(runs('db')).toEqual(['20261225-043000', '20261226-093000'])
        // 3 days, and the first one of the month
        expect(runs('memory')).toEqual(['20261222-043000', '20261224-043000', '20261225-043000', '20261226-093000'])
        expect(runs('runs')).toEqual(runs('memory'))
        expect(s3.count(/DELETE .*files\//)).toBe(0)
        await expect((await restorer(setup)).restore({ kind: 'database' }, join(w.root, 'x'), '2026-12-22')).rejects.toThrow('2026-12-22 没有数据库的备份。有的日子：2026-12-26，2026-12-25')
        expect((await (await restorer(setup)).restore({ kind: 'memory' }, join(w.root, 'y'), '2026-12-22')).run).toBe('20261222-043000')
    })
    it('keeps the first memory of each month for a year', () => {
        const runs = ['20251101-043000', '20251201-043000', '20260103-043000', '20260115-043000', '20261130-043000', '20261201-043000', '20261202-043000']
        expect([...keepMemory(runs, 1)].sort()).toEqual(['20260103-043000', '20261130-043000', '20261201-043000', '20261202-043000'])
        expect([...keepDays(runs, 2)]).toEqual(['20261202-043000', '20261201-043000'])
    })
})

describe('when something is wrong', () => {
    it('a short failure is tried again', async () => {
        const setup = await w.settings(s3)
        s3.faults.push({ match: /PUT .*files\//, status: 500, times: 2 }, { match: /PUT .*db\//, status: 503, code: 'SlowDown', times: 1 })
        await back(setup, day(27))
        expect((await (await restorer(setup)).restore({ kind: 'all' }, join(w.root, 'x'))).bad).toEqual([])
    })
    it('a large file goes up in parts, also when parts fail; and with no network it ends with the reason', async () => {
        const setup = await w.settings(s3), remote = new RemoteFolder(setup.config, setup.credentials, NO_REST), big = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256)), path = w.file('big.bin', Buffer.concat(Array.from({ length: 20_000 }, () => big)))
        s3.faults.push({ match: /PUT .*big/, status: 500, times: 4 })
        await remote.putFile('big', path, 20_000_000)
        expect(Buffer.compare(s3.objects.get('matemind/big')!, readFileSync(path))).toBe(0)
        expect(s3.count(/POST .*big/)).toBeGreaterThan(1)
        s3.faults.push({ match: /PUT .*big/, status: 403, code: 'AccessDenied', times: 99 })
        await expect(remote.putFile('big2', path, 20_000_000)).rejects.toMatchObject({ code: 'permission' })
        s3.offline()
        await expect(remote.putFile('big3', path, 20_000_000)).rejects.toMatchObject({ code: 'offline' })
    }, 30_000)
    it('no network: it ends with the reason, and the next run goes on where it stopped', async () => {
        const setup = await w.settings(s3)
        s3.offline()
        await expect(back(setup, day(26))).rejects.toMatchObject({ code: 'offline', again: true })
        s3.online()
        // Cut off in the middle: no list, so it does not count as a backup.
        s3.faults.push({ match: /PUT .*memory\//, status: 500, times: 9 })
        await expect(back(setup, day(27))).rejects.toMatchObject({ code: 'storage' })
        expect(s3.keys('matemind/runs/')).toEqual([])
        s3.faults.length = 0
        const last = await back(setup, day(27, 5))
        expect(last.sentFiles).toBe(0) // the files were there already
        expect(s3.keys('matemind/db/')).toEqual(['matemind/db/20261227-053000.db.zst.age']) // the one of the cut run is gone
    })
    it('a wrong access key, bucket or right fails at once and says which', async () => {
        const setup = await w.settings(s3), bad = (over: object) => back({ ...setup, ...over }, day(27))
        await expect(bad({ credentials: { ...setup.credentials, accessKeyId: 'nope' } })).rejects.toMatchObject({ code: 'login', again: false })
        await expect(bad({ credentials: { ...setup.credentials, secretAccessKey: 'nope' } })).rejects.toMatchObject({ code: 'login' })
        await expect(bad({ config: { ...setup.config, storage: { ...setup.config.storage, bucket: 'other' } } })).rejects.toMatchObject({ code: 'bucket' })
        s3.readOnly = true
        await expect(bad({})).rejects.toMatchObject({ code: 'permission' })
        expect(s3.objects.size).toBe(0)
    })
    it('another encryption key: it does not write into that folder, and opens nothing', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(26))
        const kept = [...s3.objects.keys()], other = join(w.root, 'other')
        const { identity } = await makeKey(other)
        await expect(back({ ...setup, identity }, day(27))).rejects.toMatchObject({ code: 'foreign' })
        expect([...s3.objects.keys()]).toEqual(kept)
        await expect((await restorer({ ...setup, identity })).restore({ kind: 'database' }, join(w.root, 'x'))).rejects.toThrow('打不开')
    })
    it('a damaged file is named and not written', async () => {
        const setup = await w.settings(s3), last = await back(setup, day(27)), f = (await listOf(setup, last.run)).files.find((x) => x.path === 'reports/r-star/a.png')!
        const key = `matemind/${names.file(f.name)}`, body = s3.objects.get(key)!.slice()
        body[body.length - 1]! ^= 1
        s3.objects.set(key, body)
        const r = await (await restorer(setup)).restore({ kind: 'all' }, join(w.root, 'x'))
        expect(r.bad).toEqual(['reports/r-star/a.png'])
        expect(existsSync(join(w.root, 'x/reports/r-star/a.png'))).toBe(false)
    })
    it('a damaged or cut database ends with the reason, at any place in it, and leaves no database behind', async () => {
        for (let i = 0; i < 40; i += 1) w.report(`r-${i}`, randomBytes(30_000).toString('base64'))
        const setup = await w.settings(s3)
        await back(setup, day(27))
        const key = s3.keys('matemind/db/')[0]!, good = s3.objects.get(key)!
        expect(good.length).toBeGreaterThan(300_000)
        const flipped = (at: number) => { const b = good.slice(); b[at]! ^= 1; return b }
        let n = 0
        for (const [what, body] of [['start', flipped(300)], ['middle', flipped(good.length >> 1)], ['end', flipped(good.length - 3)], ['header', flipped(60)], ['cut', good.slice(0, good.length >> 1)], ['cut at a chunk', good.slice(0, 184 + 2 * 65_552)], ['nothing', new Uint8Array(0)]] as const) {
            s3.objects.set(key, body)
            const to = join(w.root, `d${n += 1}`), r = await (await restorer(setup)).restore({ kind: 'database' }, to).then(() => 'restored', (e: Error) => e.message)
            expect([what, r]).toEqual([what, expect.stringMatching(/打不开|坏了|不一样/)])
            expect([what, existsSync(join(to, 'matemind.db'))]).toEqual([what, false])
        }
        s3.objects.set(key, good)
        // The line breaks in the middle of the download, once: it starts over.
        s3.faults.push({ match: /GET matemind\/db\//, status: 0, times: 1 })
        expect((await (await restorer(setup)).restore({ kind: 'database' }, join(w.root, 'good'))).bad).toEqual([])
        expect(s3.faults[0]!.times).toBe(0)
    }, 60_000)
    it('never restores over data: not into the live folder, around it, or into a folder with something in it', async () => {
        const setup = await w.settings(s3)
        await back(setup, day(27))
        const r = await restorer(setup), full = join(w.root, 'full')
        mkdirSync(full); writeFileSync(join(full, 'x'), '1')
        for (const to of [w.places.dataDir, join(w.places.dataDir, 'new'), w.root]) await expect(r.restore({ kind: 'database' }, to, undefined, w.places.dataDir)).rejects.toThrow('不能恢复到正在用的数据里')
        await expect(r.restore({ kind: 'database' }, full, undefined, w.places.dataDir)).rejects.toThrow('已经有东西')
    })
    it('the test writes, reads, lists and deletes, and says what is missing', async () => {
        const setup = await w.settings(s3), remote = new RemoteFolder(setup.config, setup.credentials, NO_REST)
        await remote.probe()
        expect([...s3.objects.keys()]).toEqual([])
        expect(s3.log.map((l) => l.split(' ')[0])).toEqual(['PUT', 'GET', 'GET', 'DELETE'])
        s3.faults.push({ match: /^DELETE/, status: 403, code: 'AccessDenied', times: 1 })
        await expect(remote.probe()).rejects.toThrow('能写，但删不掉')
    })
})

describe('the process', () => {
    const run = async (args: string[], env: Record<string, string> = {}) => {
        const p = Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts'), ...args], { env: { PATH: process.env.PATH!, HOME: w.places.home, MATEMIND_HOME: w.places.dataDir, ...env }, stdout: 'pipe', stderr: 'pipe' })
        const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
        return { code, out: out + err }
    }
    it('runs, lists and restores by command; also on an empty machine, with the key file and the environment', async () => {
        const setup = await w.settings(s3)
        const first = await run(['run'])
        expect(first).toMatchObject({ code: 0 })
        expect(readState(w.places.dataDir)).toMatchObject({ fails: 0, last: { unread: 0 } })
        expect(readState(w.places.dataDir).running).toBeUndefined()
        expect((await run(['list'])).out).toMatch(/\d{4}-\d\d-\d\d {2}\d{8}-\d{6}/)
        const key = join(w.root, 'key.txt')
        writeFileSync(key, readFileSync(join(w.places.dataDir, 'backup/key.txt')))
        const env = { MATEMIND_HOME: join(w.root, 'empty'), MATEMIND_BACKUP_ENDPOINT: s3.endpoint, MATEMIND_BACKUP_BUCKET: s3.bucket, MATEMIND_BACKUP_FOLDER: 'matemind', MATEMIND_BACKUP_ACCESS_KEY_ID: s3.accessKeyId, MATEMIND_BACKUP_SECRET_ACCESS_KEY: s3.secretAccessKey }
        const all = await run(['restore', 'all', '--to', join(w.root, 'fresh'), '--key-file', key], env)
        expect(all.out).toContain('每个文件都和备份时的一样')
        expect(all.code).toBe(0)
        expect(existsSync(join(w.root, 'fresh/matemind.db'))).toBe(true)
        // No secret in anything it says.
        for (const o of [first.out, all.out]) for (const x of [setup.identity, s3.secretAccessKey, s3.accessKeyId]) expect(o).not.toContain(x)
    }, 60_000)
    it('a failure is written down with its reason, and a second run at the same time is refused', async () => {
        await w.settings(s3)
        writeFileSync(join(w.places.dataDir, 'backup/run.lock'), String(process.pid))
        expect(await run(['run'])).toMatchObject({ code: 1, out: '没办成：已经有一次备份在做了\n' })
        rmSync(join(w.places.dataDir, 'backup/run.lock'))
        await w.settings(s3, { storage: { ...setupOf(w.places.dataDir).config.storage, bucket: 'other' } })
        expect((await run(['run'])).out).toBe('没办成：没有这个桶。看看桶名和账号 ID\n')
        expect(readState(w.places.dataDir)).toMatchObject({ fails: 1, fail: { code: 'bucket', again: false } })
        expect(existsSync(join(w.places.dataDir, 'backup/run.lock'))).toBe(false)
    }, 60_000)
})

describe('the secrets', () => {
    it('lie in files that only the owner reads', async () => {
        await w.settings(s3)
        for (const f of ['config.json', 'credentials.json', 'key.txt']) expect([f, World.mode(join(w.places.dataDir, 'backup', f))]).toEqual([f, '600'])
        expect(World.mode(join(w.places.dataDir, 'backup'))).toBe('700')
        expect(readFileSync(join(w.places.dataDir, 'backup/config.json'), 'utf8')).not.toContain(s3.secretAccessKey)
    })
    it('the key is made once and never replaced', async () => {
        const dir = join(w.root, 'k'), [a, b] = await Promise.all([makeKey(dir), makeKey(dir)])
        expect(a.identity).toBe(b.identity)
        expect([a.created, b.created].filter(Boolean)).toHaveLength(1)
        expect(readKey(dir)).toBe(a.identity)
    })
    it('the size of an encrypted file is known before', async () => {
        const s = await Sealer.open((await makeKey(join(w.root, 'k'))).identity)
        for (const n of [0, 1, 65_536, 65_537, 200_000]) expect((await s.seal(new Uint8Array(n))).length).toBe(sealedSize(n))
        expect(statSync(w.places.dbPath).size).toBeGreaterThan(0)
    })
})
