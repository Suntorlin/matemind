import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { reportFiles } from '../backup/sources'
import { writeState } from '../backup/state'
import { World } from '../backup/world.test-util'
import { createPublicReportsRoutes } from '../web/routes/publicReports'
import { createReportsRoutes } from '../web/routes/reports'
import { readCleanup, sinceOf, writeCleanup } from './config'
import { bringBack, CleanupKeeper } from './keeper'
import { DAY_MS, runCleanup, type ListFile } from './run'
import { listTrash } from './trash'

const NOW = new Date(2026, 11, 27, 5, 30).getTime(), later = (days: number) => NOW + days * DAY_MS
let w: World
beforeEach(() => {
    w = new World()
    w.db.query('UPDATE reports SET updated_at = ?').run(NOW - 31 * DAY_MS)
    w.db.query('DELETE FROM report_pages').run()
})
afterEach(() => w.end())
const run = (now = NOW, move = true, over: object = {}) => runCleanup({ db: w.db, dataDir: w.places.dataDir, days: 30, since: sinceOf(readCleanup(w.places.dataDir)), kept: readCleanup(w.places.dataDir).kept, move, now, ...over })
const here = (r: string, f = 'a.png') => existsSync(join(w.places.dataDir, 'reports', r, f)), aside = (r: string, f = 'a.png') => existsSync(join(w.places.dataDir, 'reports-trash', r, f))
const rows = (r: string) => (w.db.query('SELECT COUNT(*) AS n FROM report_assets WHERE report_id = ?').get(r) as { n: number }).n
const list = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as ListFile
const link = (report: string, expires: number | null, revoked: number | null = null) => w.db.query("INSERT INTO report_shares (id, report_id, token, created_at, expires_at, revoked_at) VALUES (?, ?, ?, 1, ?, ?)").run(`s-${report}-${expires}`, report, `t-${report}`, expires, revoked)
// Temporary in this world: r-plain, and r-back (its answer was taken back). Useful: r-hand, r-star, r-answer.

describe('which attachments are due', () => {
    it('those of temporary reports that did not change for 30 days; the list moves nothing', () => {
        const last = run(NOW, false)
        expect(last).toMatchObject({ files: 2, reports: 2, aside: 0, deleted: 0, moved: false })
        expect(list(last.list).reports.map((r) => r.report).sort()).toEqual(['r-back', 'r-plain'])
        expect(list(last.list).reports[0]!.names[0]).toMatchObject({ file: 'a.png' })
        expect([here('r-plain'), here('r-back'), existsSync(join(w.places.dataDir, 'reports-trash'))]).toEqual([true, true, false])
        w.db.query("UPDATE reports SET updated_at = ? WHERE id = 'r-plain'").run(NOW - 29 * DAY_MS)
        expect(run(NOW, false).files).toBe(1)
        expect(run(NOW, false, { days: 60 }).files).toBe(0)
    })
    it('the same reports that the backup calls not useful', () => {
        const of = (which: 'useful' | 'all') => new Set(reportFiles(w.db, w.places, which).map((f) => f.path))
        const due = list(run(NOW, false).list).reports.map((r) => `reports/${r.report}/a.png`), useful = of('useful')
        expect([...of('all')].filter((p) => !useful.has(p)).sort()).toEqual(due.sort())
    })
    it('not while a link is open: neither one that ends later nor one that never ends; a revoked or old one does not count', () => {
        link('r-plain', NOW + 1000); link('r-back', NOW - 1000)
        expect(run()).toMatchObject({ files: 1, spared: { linked: 1 } })
        expect([here('r-plain'), here('r-back')]).toEqual([true, false])
        expect(run(NOW + 2000)).toMatchObject({ files: 1, aside: 1 }) // the link ended; the other one is aside already
        expect(here('r-plain')).toBe(false)
    })
    it('not a file that another report shows: in its text, its page, a markdown file of it, by a share link or by its name', () => {
        const id = 'cccccccc-3333-4333-8333-333333333333', onDisk = '1700000000000-0a1b2c3d-clip.mp4', quote = (text: string) => { w.db.query("UPDATE reports SET markdown = ? WHERE id = 'r-star'").run(text); return run(NOW, false).spared.quoted }
        w.db.query("UPDATE report_assets SET id = ?, storage_key = ? WHERE report_id = 'r-plain'").run(id, onDisk)
        w.file(`data/reports/r-plain/${onDisk}`, 'x')
        w.db.query("UPDATE reports SET markdown = ? WHERE id = 'r-plain'").run(`![](asset://${id})`)
        expect(quote('none')).toBe(0) // its own text does not count
        expect([quote(`![x](asset://${id})`), quote(`https://matemind.example.com/share/r/tok/assets/${id}`), quote(`reports/r-plain/${onDisk}`)]).toEqual([1, 1, 1])
        expect(quote('none')).toBe(0)
        w.db.query("INSERT INTO report_pages (report_id, html, updated_at) VALUES ('r-star', ?, 1)").run(`<img src="/share/r/t/assets/${id}">`)
        expect(quote('none')).toBe(1)
        w.db.query('DELETE FROM report_pages').run()
        w.asset('r-star', 'more.md', `see asset://${id}`)
        expect(quote('none')).toBe(1)
    })
})

describe('a start: older reports are never cleaned', () => {
    const START = '2026-11-20T00:00:00+09:00', at = Date.parse(START), made = (r: string, t: number) => w.db.query('UPDATE reports SET created_at = ? WHERE id = ?').run(t, r)
    const set = (over: object) => writeCleanup(w.places.dataDir, { ...readCleanup(w.places.dataDir), ...over })
    it('before it: neither listed nor moved; at it and after it: as ever; without a start: all', () => {
        w.report('r-same', '正好'); w.asset('r-same', 'a.png', 'x'); w.db.query("UPDATE reports SET updated_at = ? WHERE id = 'r-same'").run(NOW - 31 * DAY_MS)
        made('r-plain', at - 1); made('r-same', at); made('r-back', at + 1)
        expect(run(NOW, false)).toMatchObject({ files: 3, since: null })
        set({ since: START })
        const last = run(NOW, false)
        expect([last.since, list(last.list).since]).toEqual([at, new Date(at).toISOString()])
        expect(list(last.list).reports.map((r) => r.report).sort()).toEqual(['r-back', 'r-same'])
        run()
        expect([here('r-plain'), here('r-same'), here('r-back')]).toEqual([true, false, false])
        run(later(400))
        expect([here('r-plain'), rows('r-plain'), rows('r-same')]).toEqual([true, 1, 0])
    })
    it('set later, it brings back what waits in the trash', () => {
        run(); expect(here('r-plain')).toBe(false)
        set({ since: START }); run(later(8))
        expect([here('r-plain'), rows('r-plain')]).toEqual([true, 1])
    })
    it('a broken start stops the cleanup, and is never read as no start', () => {
        const file = join(w.places.dataDir, 'cleanup/config.json')
        set({ on: true })
        for (const since of ['2026-12-27', 'soon', '', 1798300800000, null]) {
            writeFileSync(file, JSON.stringify({ on: true, days: 30, kept: [], since }))
            expect(() => run()).toThrow('内容坏了')
        }
        expect(() => set({ since: 'x' })).toThrow()
        expect(here('r-plain')).toBe(true)
    })
    it('a list from before the start was set does not count for turning it on; the start stays when something else changes', () => {
        const keeper = new CleanupKeeper({ dataDir: w.places.dataDir, db: w.db, start: () => ({ pid: process.pid, ended: Promise.resolve({ code: 0, said: '' }) }) })
        const listed = () => writeState(w.places.dataDir, { fails: 0, last: run(NOW, false) }, 'cleanup')
        listed(); set({ since: START })
        expect(() => keeper.change({ on: true })).toThrow('先出一份')
        listed(); keeper.change({ on: true })
        expect(keeper.view()).toMatchObject({ on: true, since: at })
        expect(readCleanup(w.places.dataDir).since).toBe(START)
    })
})

describe('7 days aside, then gone', () => {
    it('goes aside, waits 7 days, and leaves with an audit row; text and useful reports stay as they are', () => {
        expect(run()).toMatchObject({ aside: 2, deleted: 0 })
        expect([here('r-plain'), aside('r-plain'), rows('r-plain')]).toEqual([false, true, 1])
        expect(run(later(6))).toMatchObject({ aside: 0, deleted: 0 })
        expect(run(later(6), false)).toMatchObject({ files: 0 }) // what is aside is not listed again
        expect(run(later(7))).toMatchObject({ deleted: 2 })
        expect([aside('r-plain'), rows('r-plain'), listTrash(join(w.places.dataDir, 'reports')).length]).toEqual([false, 0, 0])
        expect(w.db.query('SELECT report_id, asset_id, actor, reason FROM report_asset_deletions ORDER BY report_id').all()).toEqual(['r-back', 'r-plain'].map((r) => ({ report_id: r, asset_id: `${r}-a.png`, actor: 'system:cleanup', reason: '临时报告满 30 天，自动清理' })))
        expect((w.db.query("SELECT markdown FROM reports WHERE id = 'r-plain'").get() as { markdown: string }).markdown).toBe('普通报告')
        expect(['r-hand', 'r-star', 'r-answer'].map((r) => here(r))).toEqual([true, true, true])
        expect(run(later(20))).toMatchObject({ files: 0, deleted: 0 })
    })
    it('comes back by itself when the report became useful, changed, got a link, or the days were raised', () => {
        const changes: [string, () => void][] = [
            ['starred', () => w.db.query("INSERT INTO report_gallery (report_id, added_at) VALUES ('r-plain', 1)").run()],
            ['answered', () => w.answer('r-plain', null)],
            ['changed', () => w.db.query("UPDATE reports SET updated_at = ? WHERE id = 'r-plain'").run(later(1))],
            ['linked', () => link('r-plain', later(30))],
        ]
        for (const [why, change] of changes) {
            w.db.exec("DELETE FROM report_gallery WHERE report_id = 'r-plain'; DELETE FROM report_ask_answers WHERE report_id = 'r-plain'; DELETE FROM report_shares")
            w.db.query("UPDATE reports SET updated_at = ? WHERE id = 'r-plain'").run(NOW - 31 * DAY_MS)
            run()
            expect([why, here('r-plain')]).toEqual([why, false])
            change()
            run(later(8)) // on the day it would have gone
            expect([why, here('r-plain'), rows('r-plain')]).toEqual([why, true, 1])
        }
        w.db.exec('DELETE FROM report_shares')
        run(); expect(here('r-plain')).toBe(false)
        run(later(8), true, { days: 90 }); expect(here('r-plain')).toBe(true)
    })
    it('what the user brings back stays; the rest goes on', () => {
        run()
        expect(bringBack(w.places.dataDir, ['r-plain'])).toBe(1)
        expect([here('r-plain'), here('r-back')]).toEqual([true, false])
        expect(run(later(8))).toMatchObject({ aside: 0, deleted: 1, spared: { kept: 1 } })
        expect([here('r-plain'), rows('r-back')]).toEqual([true, 0])
    })
    it('a run that was cut off after the row went cleans up its file; one that has no row and is young waits', () => {
        run()
        w.db.query("DELETE FROM report_assets WHERE report_id = 'r-plain'").run()
        run(later(3)); expect(aside('r-plain')).toBe(true)
        run(later(7)); expect(aside('r-plain')).toBe(false)
    })
    it('touches nothing when the folder is a link to the files of another instance, and nothing outside of it', () => {
        w.db.query("INSERT INTO report_assets (id, report_id, file_name, storage_key, mime_type, size, created_at) VALUES ('evil', 'r-plain', 'x', '../../matemind.db', 'x', 1, 1)").run()
        run(); run(later(8))
        expect(existsSync(w.places.dbPath)).toBe(true)
        const dir = join(w.places.dataDir, 'reports'), other = join(w.root, 'other')
        renameSync(dir, other); symlinkSync(other, dir)
        expect(() => run()).toThrow('不是这个实例自己的')
    })
    it('a new installation has no folder of reports yet: an empty list, and no fault', () => {
        w.db.query('DELETE FROM report_assets').run()
        rmSync(join(w.places.dataDir, 'reports'), { recursive: true })
        expect(run()).toMatchObject({ files: 0, aside: 0, deleted: 0 })
    })
})

describe('in the report', () => {
    const pages = () => {
        const id = 'r-plain-a.png'
        w.db.query("UPDATE reports SET markdown = ? WHERE id = 'r-plain'").run(`![图一](asset://${id})\n\n字还在`)
        run(); link('r-plain', later(3650)) // opened again later: the picture is not back yet
        const store = { reports: w.store.reports, database: w.db } as never, dir = join(w.places.dataDir, 'reports')
        const share = createPublicReportsRoutes({ store, reportsStorageDir: dir })
        return { id, share, dir, store }
    }
    it('says 已清理 where the picture stood, while it waits and after it went; the text stays', async () => {
        const { id, share } = pages()
        for (const gone of [false, true]) {
            if (gone) { w.db.exec('DELETE FROM report_shares'); run(later(7)); link('r-plain', later(3650)); expect(rows('r-plain')).toBe(0) }
            const html = await (await share.request('http://x/share/r/t-r-plain')).text()
            expect(html).toContain('<figure class="cleaned">已清理<figcaption>图一</figcaption></figure>')
            expect(html).toContain('字还在')
            const picture = await share.request(`http://x/share/r/t-r-plain/assets/${id}`)
            expect([picture.status, picture.headers.get('content-type')?.split(';')[0], (await picture.text()).includes('已清理')]).toEqual([200, 'image/svg+xml', true])
        }
        expect((await share.request('http://x/share/r/t-r-plain/assets/other')).status).toBe(404)
    })
    it('the app gets 410', async () => {
        const { id, dir, store } = pages(), { Hono } = await import('hono')
        const app = new Hono<{ Variables: { namespace: string; userId: number } }>(); app.use('*', async (c, next) => { c.set('namespace', 'default'); await next() })
        app.route('/', createReportsRoutes({ store, reportsStorageDir: dir } as never))
        expect((await app.request(`http://x/reports/r-plain/assets/${id}`)).status).toBe(410)
        bringBack(w.places.dataDir, 'all')
        expect((await app.request(`http://x/reports/r-plain/assets/${id}`)).status).toBe(200)
    })
    it('with 全部 the backup takes a file that waits from the trash', () => {
        run()
        expect(reportFiles(w.db, w.places, 'all').find((f) => f.path === 'reports/r-plain/a.png')!.from).toContain('reports-trash')
    })
})

describe('the settings', () => {
    it('is off by itself, and cannot be turned on before there is a list for these days', async () => {
        const started: string[][] = [], keeper = new CleanupKeeper({ dataDir: w.places.dataDir, db: w.db, start: (args) => { started.push(args); return { pid: process.pid, ended: Promise.resolve({ code: 0, said: '' }) } } })
        expect(keeper.view()).toMatchObject({ on: false, days: 30, last: null })
        expect(() => keeper.change({ on: true })).toThrow('先出一份满 30 天的清单')
        keeper.change({ days: 60 })
        expect(started).toEqual([['list']]) // a new number of days: a new list, and nothing moves
        expect(readCleanup(w.places.dataDir)).toMatchObject({ on: false, days: 60 })
    })
    it('the process: off it only lists; on it moves; the way back by command', async () => {
        w.db.query('UPDATE reports SET updated_at = ?').run(Date.now() - 31 * DAY_MS)
        const go = async (...args: string[]) => { const p = Bun.spawn([process.execPath, join(import.meta.dir, 'main.ts'), ...args], { env: { PATH: process.env.PATH!, HOME: w.places.home, MATEMIND_HOME: w.places.dataDir }, stdout: 'pipe', stderr: 'pipe' }); const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]); return { code, out: out + err } }
        expect((await go('run')).out).toContain('只出清单，没有动文件')
        expect(here('r-plain')).toBe(true)
        writeCleanup(w.places.dataDir, { ...readCleanup(w.places.dataDir), on: true })
        expect((await go('list')).out).toContain('只出清单') // also when it is on
        expect(here('r-plain')).toBe(true)
        expect((await go('run')).out).toContain('这次移进回收区 2 个')
        const keeper = new CleanupKeeper({ dataDir: w.places.dataDir, db: w.db })
        expect(keeper.view()).toMatchObject({ on: true, last: { aside: 2 }, aside: { files: 2, reports: [{ files: 1 }, { files: 1 }] } })
        expect((await go('trash')).out).toContain('r-plain  1 个')
        expect((await go('restore', 'r-plain')).out).toContain('放回了 1 个文件，以后不再清理')
        expect(here('r-plain')).toBe(true)
        expect(keeper.restore('all')).toBe(1)
        // Off and on again: first a new list, because the last run moved what it listed.
        writeCleanup(w.places.dataDir, { ...readCleanup(w.places.dataDir), on: false })
        expect(() => keeper.change({ on: true })).toThrow('先出一份')
        await go('list'); keeper.change({ on: true })
        writeFileSync(join(w.places.dataDir, 'cleanup/config.json'), '{broken')
        expect(await go('run')).toMatchObject({ code: 1 }) // no default that moves files
    }, 60_000)
})
