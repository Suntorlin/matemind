/**
 * The way back. It only writes into a new or empty folder, never over data in use. What it writes lies as under MATEMIND_HOME,
 * so the folder of `all` can become one: matemind.db, v2-attachments/, reports/, vault/. Every file is compared by its hash.
 */
import { Database } from 'bun:sqlite'
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { BLOBS_FOLDER, BlobStore } from '../blobs/blobStore'
import { usedHashes } from '../blobs/maintain'
import { restorePage } from '../blobs/pageMedia'
import { BackupError } from './errors'
import { dayGiven, dayOfRun, lastOfDays } from './retention'
import { names, readList, runsIn, type RunList, type StoredFile } from './run'
import { hashOf, sealedSize, Sealer } from './seal'
import { ARCHIVES, ATTACHMENTS, openToRead, REPORTS } from './sources'
import { RemoteFolder } from './storage'
import { tidyEvery } from './streams'

export interface DayView { run: string; day: string; database: number | null; memory: number | null }
export type What = { kind: 'database' } | { kind: 'memory' } | { kind: 'all' } | { kind: 'report'; id: string }
export interface Restored { run: string; folder: string; files: number; bytes: number; /** Files of the list that could not be brought back. */ bad: string[]; notes: string[] }

export class Restorer {
    constructor(private readonly remote: RemoteFolder, private readonly sealer: Sealer, private readonly say: (line: string) => void = () => {}) {}

    /** Every run that is there, newest first, with what can still be restored from it. */
    async days(): Promise<DayView[]> {
        const lists = runsIn(await this.remote.list('runs/')), dbs = await this.remote.list('db/'), memory = await this.remote.list('memory/')
        return lists.reverse().map((run) => ({ run, day: dayOfRun(run), database: dbs.get(names.database(run)) ?? null, memory: memory.get(names.memory(run)) ?? null }))
    }

    /** The last run of that day (or of all) that has what is asked for. */
    private async pick(what: What, day?: string): Promise<DayView> {
        const all = await this.days(), needs = (d: DayView) => (what.kind === 'memory' ? d.memory !== null : d.database !== null)
        if (!all.length) throw new BackupError('missing', '这个文件夹里还没有备份')
        const last = new Set(lastOfDays(all.filter(needs).map((d) => d.run)))
        const found = all.find((d) => last.has(d.run) && (!day || d.day === dayGiven(day)))
        if (found) return found
        const name = what.kind === 'memory' ? '记忆' : '数据库', left = all.filter((d) => last.has(d.run)).map((d) => d.day)
        throw new BackupError('missing', `${day ? `${day} 没有${name}的备份` : `没有${name}的备份`}。${left.length ? `有的日子：${left.join('，')}` : ''}`)
    }

    async restore(what: What, to: string, day?: string, live?: string): Promise<Restored> {
        const folder = newFolder(to, live), from = await this.pick(what, day), list = await readList(this.remote, this.sealer, from.run)
        if (!list) throw new BackupError('missing', `${from.run} 那次的清单不见了`)
        this.say(`用 ${from.day} 的备份（${from.run}）`)
        const out: Restored = { run: from.run, folder, files: 0, bytes: 0, bad: [], notes: [] }
        if (what.kind === 'report') { await this.report(list, what.id, out); return out }
        if (what.kind !== 'memory') await this.database(list, out)
        if (what.kind === 'all') await this.files(list.files.filter((f) => f.path.startsWith(`${REPORTS}/`)), out)
        if (what.kind !== 'database') {
            if (list.memory) await this.memory(list, out, what.kind === 'all' ? join(folder, 'memory') : folder)
            else out.notes.push('这一天没有记忆的备份')
        }
        // The homes of the employees go where the hub looks for them.
        if (what.kind === 'all' && existsSync(join(folder, 'memory', 'vault'))) renameSync(join(folder, 'memory', 'vault'), join(folder, 'vault'))
        return out
    }

    private async big(name: string, part: { sha256: string; size: number }, target: string): Promise<void> {
        const got = await this.remote.read(name, async (stream) => { rmSync(target, { force: true }); return this.sealer.unsealTo(stream, target, { zstd: true }) })
        if (!got) throw new BackupError('missing', `存储里没有 ${name}`)
        if (got.sha256 !== part.sha256) { rmSync(target, { force: true }); throw new BackupError('damaged', `${name} 和备份时的不一样，没有用它`) }
    }

    private async database(list: RunList, out: Restored): Promise<void> {
        if (!list.database) throw new BackupError('missing', '这一天没有数据库的备份')
        const target = join(out.folder, 'matemind.db')
        this.say(`取数据库，${mb(list.database.size)}`)
        await this.big(names.database(list.run), list.database, target)
        out.files += 1; out.bytes += list.database.plain
        await this.files(list.files.filter((f) => f.path.startsWith(`${ATTACHMENTS}/`) || f.path.startsWith(`${ARCHIVES}/`)), out)
        const db = openToRead(target)
        try {
            const lost = [...usedHashes(db).keys()].filter((h) => !existsSync(new BlobStore(join(out.folder, ATTACHMENTS, BLOBS_FOLDER)).pathOf(h)))
            if (lost.length) out.notes.push(`数据库里有 ${lost.length} 张图没有文件，备份时本机就没有，或者没取回来`)
        } finally { db.close() }
        for (const s of ['-wal', '-shm']) rmSync(target + s, { force: true })
    }

    private async memory(list: RunList, out: Restored, folder: string): Promise<void> {
        const tar = join(out.folder, '.memory.tar')
        this.say(`取记忆，${mb(list.memory!.size)}`)
        await this.big(names.memory(list.run), list.memory!, tar)
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        const p = Bun.spawn(['tar', '-xf', tar, '-C', folder], { stdout: 'ignore', stderr: 'pipe' })
        if (await p.exited !== 0) throw new BackupError('damaged', '记忆的包解不开')
        rmSync(tar)
        out.files += 1; out.bytes += list.memory!.plain
    }

    private async files(all: StoredFile[], out: Restored): Promise<void> {
        const tidy = tidyEvery()
        let next = 0, done = 0
        if (all.length) this.say(`取 ${all.length} 个文件，${mb(all.reduce((n, f) => n + f.size, 0))}`)
        await Promise.all(Array.from({ length: 4 }, async () => {
            while (next < all.length) {
                const f = all[next++]!, bytes = await this.file(f), target = resolve(out.folder, f.path)
                if (!bytes || !target.startsWith(out.folder + sep)) out.bad.push(f.path)
                else { mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); writeFileSync(target, bytes, { mode: 0o600 }); out.files += 1; out.bytes += bytes.length }
                done += 1
                tidy(2 * f.size)
                if (done % 1000 === 0) this.say(`${done} / ${all.length}`)
            }
        }))
    }

    /** null: not there, or not what was stored. A wrong key or no network is an error of its own. */
    private async file(f: StoredFile): Promise<Uint8Array | null> {
        const sealed = await this.remote.get(names.file(f.name), sealedSize(f.size)).catch((e: unknown) => { if (e instanceof BackupError && e.code === 'damaged') return null; throw e })
        if (!sealed) return null
        try { const plain = await this.sealer.unseal(sealed); return hashOf(plain) === f.sha256 ? plain : null } catch { return null }
    }

    /** One report: its text, its page and its attachments. The text is in the database, which is fetched for it and goes again. */
    private async report(list: RunList, id: string, out: Restored): Promise<void> {
        const work = join(out.folder, '.work')
        mkdirSync(work, { mode: 0o700 })
        try {
            if (!list.database) throw new BackupError('missing', '这一天没有数据库的备份，报告的正文在里面')
            const copy = join(work, 'matemind.db')
            this.say(`报告的正文在数据库里，先取它，${mb(list.database.size)}`)
            await this.big(names.database(list.run), list.database, copy)
            const db = openToRead(copy)
            try {
                const r = db.query('SELECT * FROM reports WHERE id = ?').get(id) as Record<string, unknown> | null
                if (!r) throw new BackupError('missing', `${dayOfRun(list.run)} 的备份里没有报告 ${id}`)
                const put = (name: string, text: string) => { writeFileSync(join(out.folder, name), text, { mode: 0o600 }); out.files += 1; out.bytes += Buffer.byteLength(text) }
                put('report.md', String(r.markdown ?? ''))
                put('report.json', `${JSON.stringify(r, null, 2)}\n`)
                const page = pageOf(db, id)
                if (page) {
                    // The pictures of the page are files of their own; they go back into it.
                    const blobs = new BlobStore(join(work, BLOBS_FOLDER)), at = `${ATTACHMENTS}/${BLOBS_FOLDER}/`
                    for (const hash of new Set([...page.matchAll(/;matemind-blob,sha256:([0-9a-f]{64})/g)].map((m) => m[1]!))) {
                        const f = list.files.find((x) => x.path === `${at}${hash.slice(0, 2)}/${hash}`), bytes = f ? await this.file(f) : null
                        if (bytes) blobs.put(bytes); else out.notes.push('网页里有一张图没有备份')
                    }
                    put('page.html', restorePage(page, blobs))
                }
                const wanted = (db.query("SELECT storage_key AS k FROM report_assets WHERE report_id = ?").all(id) as { k: string }[]).map((x) => `${REPORTS}/${id}/${x.k}`)
                const stored = list.files.filter((f) => f.path.startsWith(`${REPORTS}/${id}/`)), there = new Set(stored.map((f) => f.path)), never = wanted.filter((p) => !there.has(p))
                await this.files(stored.map((f) => ({ ...f, path: join('attachments', basename(f.path)) })), out)
                if (never.length) out.notes.push(`${never.length} 个附件没有备份过：这份报告当时不算有用的，或者本机就没有`)
            } finally { db.close() }
        } finally { rmSync(work, { recursive: true, force: true }) }
    }
}

const pageOf = (db: Database, id: string): string | null => {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'report_pages'").get()) return null
    return (db.query('SELECT html FROM report_pages WHERE report_id = ?').get(id) as { html: string } | null)?.html ?? null
}
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`

/** A folder that is not there yet or is empty, and not inside the data in use (nor around it). */
function newFolder(to: string, live?: string): string {
    const path = resolve(to)
    if (live && existsSync(live)) {
        let up = path
        while (!existsSync(up)) up = dirname(up)
        const real = join(realpathSync(up), path.slice(up.length)), data = realpathSync(live)
        if (real === data || real.startsWith(data + sep) || data.startsWith(real + sep)) throw new BackupError('config', `不能恢复到正在用的数据里：${data}。换一个新文件夹`)
    }
    if (existsSync(path) && readdirSync(path).length) throw new BackupError('config', `${path} 里已经有东西。换一个新的或者空的文件夹`)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    return realpathSync(path)
}
