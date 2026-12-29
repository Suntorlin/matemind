/**
 * One backup. In the folder of the storage:
 *   README.txt               what this is, which key opens it, how to open it without Matemind
 *   db/<run>.db.zst.age      the database of one run
 *   memory/<run>.tar.zst.age the memory of one run
 *   files/<ab>/<name>.age    pictures and attachments, each content once; never deleted here
 *   runs/<run>.json.zst.age  the list of one run, written last: a run without it did not end
 * A file that is gone on this machine stays in the list of every later run, so it can still be restored.
 */
import { mkdirSync, readFileSync, rmSync, statfsSync, statSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { z } from 'zod'
import { backupDir, missingFor, readConfig, readCredentials, readKey, type BackupConfig, type Credentials } from './config'
import { BackupError } from './errors'
import { chunksOf, fileChunks, tidyEvery } from './streams'
import { keepDays, keepMemory, RUN, runName } from './retention'
import { hashFile, hashOf, Sealer, sealedSize } from './seal'
import { databaseFiles, openToRead, reportFiles, snapshot, stageMemory, type LocalFile, type Places } from './sources'
import type { BackupStep, LastRun } from './state'
import { RemoteFolder } from './storage'

const partSchema = z.object({ sha256: z.string(), plain: z.number(), size: z.number() })
const fileSchema = z.object({ path: z.string(), size: z.number(), mtime: z.number(), sha256: z.string(), name: z.string(), /** Not on the machine any more, or no longer chosen. */ gone: z.literal(true).optional() })
const listSchema = z.object({ format: z.literal(1), run: z.string(), at: z.number(), host: z.string(), database: partSchema.optional(), memory: partSchema.optional(), files: z.array(fileSchema) })
export type RunList = z.infer<typeof listSchema>
export type StoredFile = z.infer<typeof fileSchema>

export const names = { readme: 'README.txt', database: (r: string) => `db/${r}.db.zst.age`, memory: (r: string) => `memory/${r}.tar.zst.age`, list: (r: string) => `runs/${r}.json.zst.age`, file: (n: string) => `files/${n}.age` }
export const runsIn = (list: Map<string, number>): string[] => [...list.keys()].map((k) => k.slice(k.lastIndexOf('/') + 1).split('.')[0]!).filter((r) => RUN.test(r)).sort()

/** Up to this size a file is encrypted in memory. A larger one goes through a file on the disk. */
const IN_MEMORY = 8 * 1024 * 1024
const AT_ONCE = 3

export interface Setup { config: BackupConfig; credentials: Credentials; identity: string }
/** Everything a run needs, or what is missing. */
export function setupOf(dataDir: string): Setup {
    const config = readConfig(dataDir), credentials = readCredentials(dataDir), identity = readKey(dataDir), missing = missingFor(config, credentials, !!identity)
    if (missing.length || !identity) throw new BackupError('config', `还没填全：${missing.join('，')}`)
    return { config, credentials: credentials as Credentials, identity }
}

export async function readList(remote: RemoteFolder, sealer: Sealer, run: string): Promise<RunList | null> {
    const bytes = await remote.get(names.list(run))
    if (!bytes) return null
    const plain = await sealer.unseal(bytes)
    try { return listSchema.parse(JSON.parse(zstdDecompressSync(plain).toString('utf8'))) } catch { throw new BackupError('damaged', `${run} 那次的清单坏了`) }
}

const readme = (recipient: string) => `Matemind backup (format 1)
recipient: ${recipient}

Everything else in this folder is encrypted with age (https://age-encryption.org) for the recipient above.
To restore with Matemind: "matemind hub backup help", or docs/guide/backup.md in its repository.
Without Matemind, with the key file key.txt:
  age -d -i key.txt db/<run>.db.zst.age | zstd -d > matemind.db
  age -d -i key.txt memory/<run>.tar.zst.age | zstd -d | tar -x
  age -d -i key.txt runs/<run>.json.zst.age | zstd -d      the list: which files/... is which file
Do not change or delete files here by hand.
`

/** The folder belongs to one key. Another Matemind with its own key must not share it: each would delete old runs of the other. */
export async function claimFolder(remote: RemoteFolder, recipient: string, opts: { write: boolean }): Promise<void> {
    const there = await remote.get(names.readme), owner = there && /^recipient: (\S+)$/m.exec(Buffer.from(there).toString('utf8'))?.[1]
    if (owner && owner !== recipient) throw new BackupError('foreign', '这个文件夹里是另一把加密密钥的备份。换一个文件夹名，两边就分开存')
    if (!owner && opts.write) await remote.put(names.readme, Buffer.from(readme(recipient)))
}

export interface RunOptions { places: Places; setup: Setup; now?: Date; /** Rest between tries; for the tests. */ rest?: readonly number[]; onStep?: (step: BackupStep, done?: number, total?: number) => void }

export async function runBackup(o: RunOptions): Promise<LastRun> {
    const { places, setup: { config, credentials, identity } } = o, started = o.now ?? new Date(), run = runName(started), step = o.onStep ?? (() => {})
    const remote = new RemoteFolder(config, credentials, o.rest), sealer = await Sealer.open(identity)
    const tmp = join(backupDir(places.dataDir), 'tmp'), work = join(tmp, run)
    // The caller holds the lock, so what lies here is from a run that was cut off.
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(work, { recursive: true, mode: 0o700 })
    let sent = 0, sentFiles = 0, unread = 0
    try {
        step('check')
        await claimFolder(remote, sealer.recipient, { write: true })
        const have = await remote.list('files/'), runs = await remote.list('runs/')
        const before = runsIn(runs).at(-1), old = before ? await readList(remote, sealer, before) : null
        if (before && before >= run) throw new BackupError('storage', '存储里有更新的备份。这台机器的时间可能不准', true)
        const list: RunList = { format: 1, run, at: started.getTime(), host: hostname(), files: [] }

        const wantsDb = config.database, copy = join(work, 'matemind.db')
        let dbToRead = places.dbPath
        if (wantsDb) {
            step('database')
            const size = statSync(places.dbPath).size, disk = statfsSync(work), need = size * 1.5 + 200 * 1024 * 1024
            if (disk.bavail * disk.bsize < need) throw new BackupError('disk', `硬盘空间不够。复制数据库要空出 ${Math.ceil(need / 1e9)} GB`, true)
            snapshot(places.dbPath, copy)
            dbToRead = copy
            const packed = join(work, 'db.age')
            list.database = await sealer.sealTo(fileChunks(copy), packed, { zstd: true })
            await remote.putFile(names.database(run), packed, list.database.size)
            rmSync(packed)
            await whole(remote, names.database(run), list.database.size)
            sent += list.database.size
        }

        const db = openToRead(dbToRead)
        try {
            step('files', 0)
            const wanted: LocalFile[] = [...(wantsDb ? databaseFiles(places) : []), ...reportFiles(db, places, config.attachments)]
            const known = new Map((old?.files ?? []).map((f) => [f.path, f])), files = new Map<string, StoredFile>()
            const tidy = tidyEvery()
            let done = 0, large = 0
            const one = async (f: LocalFile) => {
                let at
                try { at = statSync(f.from) } catch { return } // gone here: the entry of an older run stays, see below
                const was = known.get(f.path), mtime = Math.floor(at.mtimeMs), stored = (e: { name: string; size: number }) => have.get(names.file(e.name)) === sealedSize(e.size)
                // Not changed since the last run, and still whole in the storage.
                if (was && was.size === at.size && was.mtime === mtime && stored(was)) { files.set(f.path, { path: f.path, size: was.size, mtime, sha256: was.sha256, name: was.name }); return }
                const keep = (sha256: string, size: number) => { const e = { path: f.path, size, mtime, sha256, name: sealer.nameOf(sha256) }; files.set(f.path, e); return e }
                try {
                    if (at.size <= IN_MEMORY) {
                        const bytes = readFileSync(f.from), e = keep(hashOf(bytes), bytes.length)
                        if (stored(e)) return
                        const body = await sealer.seal(bytes)
                        note(e, body.length)
                        await remote.put(names.file(e.name), body)
                        tidy(2 * body.length)
                    } else {
                        if (stored(keep(await hashFile(f.from), at.size))) return
                        const packed = join(work, `file-${large += 1}.age`), s = await sealer.sealTo(fileChunks(f.from), packed), e = keep(s.sha256, s.plain)
                        note(e, s.size)
                        await remote.putFile(names.file(e.name), packed, s.size)
                        rmSync(packed)
                    }
                } catch (e) {
                    if (e instanceof BackupError || (e as { code?: string }).code === 'ENOSPC') throw e
                    files.delete(f.path) // it cannot be read, or it went this moment
                }
            }
            // Before it is sent, so that the same content is not sent twice at once. When it cannot be sent, the run ends without a list.
            const note = (e: { name: string }, size: number) => { have.set(names.file(e.name), size); sent += size; sentFiles += 1 }
            await each(wanted, AT_ONCE, async (f) => { await one(f); done += 1; step('files', done, wanted.length) })
            // What an older run stored stays findable, as long as it is there.
            for (const e of known.values()) if (!files.has(e.path) && have.has(names.file(e.name))) files.set(e.path, { ...e, gone: true })
            unread += wanted.filter((f) => !files.has(f.path)).length
            list.files = [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1))

            if (config.memory) {
                step('memory')
                const stage = join(work, 'memory'), packed = join(work, 'memory.age')
                mkdirSync(stage, { mode: 0o700 })
                unread += stageMemory(db, places, stage).unread
                const tar = Bun.spawn(['tar', '-cf', '-', '-C', stage, '.'], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, COPYFILE_DISABLE: '1' } })
                list.memory = await sealer.sealTo(chunksOf(tar.stdout), packed, { zstd: true })
                if (await tar.exited !== 0) throw new BackupError('other', '记忆没打成包', true)
                await remote.putFile(names.memory(run), packed, list.memory.size)
                await whole(remote, names.memory(run), list.memory.size)
                sent += list.memory.size
            }
        } finally { db.close() }

        step('finish')
        const body = await sealer.seal(zstdCompressSync(Buffer.from(JSON.stringify(list))))
        await remote.put(names.list(run), body)
        await whole(remote, names.list(run), body.length)
        sent += body.length
        const rest = await prune(remote, config, run)
        let stored = rest
        for (const size of have.values()) stored += size
        return { run, startedAt: started.getTime(), endedAt: o.now ? o.now.getTime() : Date.now(), sent, sentFiles, stored, unread }
    } finally { rmSync(tmp, { recursive: true, force: true }) }
}

async function whole(remote: RemoteFolder, name: string, size: number): Promise<void> {
    if (await remote.sizeOf(name) !== size) throw new BackupError('storage', '传上去的和本机的大小不一样', true)
}

/** Deletes old databases, old memory and lists that have neither. Never a file. Returns the bytes that are left of the three. */
async function prune(remote: RemoteFolder, config: BackupConfig, now: string): Promise<number> {
    const lists = await remote.list('runs/'), ended = new Set(runsIn(lists)), dbs = await remote.list('db/'), memory = await remote.list('memory/')
    const whole = (l: Map<string, number>) => runsIn(l).filter((r) => ended.has(r))
    const keepDb = keepDays(whole(dbs), config.keepDatabaseDays), keepMem = keepMemory(whole(memory), config.keepMemoryDays)
    let left = 0
    for (const [group, keep] of [[dbs, keepDb], [memory, keepMem], [lists, new Set([...keepDb, ...keepMem, now])]] as const) {
        for (const [name, size] of group) {
            const run = runsIn(new Map([[name, size]]))[0]
            if (run && !keep.has(run)) await remote.remove(name); else left += size
        }
    }
    return left
}

async function each<T>(all: readonly T[], atOnce: number, run: (x: T) => Promise<void>): Promise<void> {
    let next = 0, stop = false
    await Promise.all(Array.from({ length: atOnce }, async () => {
        while (!stop && next < all.length) { try { await run(all[next++]!) } catch (e) { stop = true; throw e } }
    }))
}
