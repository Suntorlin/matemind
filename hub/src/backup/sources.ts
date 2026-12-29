/** What is backed up, read from this machine. Nothing here changes or deletes a file of the user. */
import { Database } from 'bun:sqlite'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import { isHash, TRASH_FOLDER } from '../blobs/blobStore'
import { placeIn, trashOf } from '../cleanup/trash'
import { usefulReports } from '../store/reportUse'
import type { BackupConfig } from './config'
import { BackupError } from './errors'

export interface Places {
    /** MATEMIND_HOME. */ dataDir: string
    dbPath: string
    /** Pictures and files of messages; they belong to the database. */ attachmentsDir: string
    /** Folder of the employees' homes, or null. */ vaultDir: string | null
    /** The home of the user: ~/.claude and ~/.codex. */ home: string
}
export function placesOf(env: Record<string, string | undefined>, home: string): Places {
    const dataDir = env.MATEMIND_HOME ? env.MATEMIND_HOME.replace(/^~(?=\/|$)/, home) : join(home, '.matemind')
    return {
        dataDir, home, dbPath: env.DB_PATH ? env.DB_PATH.replace(/^~(?=\/|$)/, home) : join(dataDir, 'matemind.db'),
        attachmentsDir: env.MATEMIND_V2_ATTACHMENTS_DIR ?? join(dataDir, 'v2-attachments'),
        vaultDir: env.MATEMIND_VAULT_DIR?.trim() || (existsSync(join(dataDir, 'vault')) ? join(dataDir, 'vault') : null),
    }
}

/** Folders of a backup, as they lie under MATEMIND_HOME after a restore. */
export const ATTACHMENTS = 'v2-attachments', ARCHIVES = 'event-archives', REPORTS = 'reports'

const has = (db: Database, table: string) => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)

/** Reads only. Not `readonly`: SQLite cannot open the database of a stopped hub that way (no -shm file). */
export function openToRead(path: string): Database {
    const db = new Database(path, { readwrite: true, create: false })
    db.exec('PRAGMA busy_timeout = 30000')
    db.exec('PRAGMA query_only = ON')
    return db
}

/** One moment of the database, in one pass over a read snapshot. The hub goes on writing meanwhile. */
export function snapshot(dbPath: string, target: string): void {
    const db = new Database(dbPath, { readwrite: true, create: false })
    try {
        db.exec('PRAGMA busy_timeout = 30000')
        db.query('VACUUM INTO ?').run(target)
    } catch (e) { throw new BackupError('database', `数据库没复制成：${(e as Error).message}`, true) } finally { db.close() }
    const copy = openToRead(target)
    try {
        const r = copy.query('PRAGMA quick_check(1)').get() as Record<string, string>
        if (Object.values(r)[0] !== 'ok') throw new BackupError('database', '数据库的副本检查不过，这次不传', true)
    } finally { copy.close() }
}

export interface LocalFile { /** Its place in the backup. */ path: string; from: string }
const slashes = (p: string) => p.split(sep).join('/')

function* walk(dir: string, skip: (name: string) => boolean): Generator<string> {
    let names
    try { names = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const n of names) {
        if (skip(n.name)) continue
        const p = join(dir, n.name)
        if (n.isDirectory()) yield* walk(p, skip)
        else if (n.isFile()) yield p
    }
}

/** The files that a restored database needs. A picture is written before the row that names it, so: first the snapshot, then this list. */
export function databaseFiles(places: Places): LocalFile[] {
    const out = new Map<string, string>(), hidden = (n: string) => n.startsWith('.')
    for (const p of walk(places.attachmentsDir, hidden)) out.set(`${ATTACHMENTS}/${slashes(relative(places.attachmentsDir, p))}`, p)
    // Put aside by the sweep, but a row may name it again (blobStore.find).
    const trash = join(places.attachmentsDir, 'blobs', TRASH_FOLDER)
    for (const p of walk(trash, hidden)) {
        const hash = basename(p), path = `${ATTACHMENTS}/blobs/${hash.slice(0, 2)}/${hash}`
        if (isHash(hash) && !out.has(path)) out.set(path, p)
    }
    const archives = join(dirname(places.dbPath), ARCHIVES)
    for (const p of walk(archives, hidden)) out.set(`${ARCHIVES}/${slashes(relative(archives, p))}`, p)
    return [...out].map(([path, from]) => ({ path, from }))
}

/**
 * Attachments of reports, of the useful ones (store/reportUse.ts) or of all. One that the cleanup put aside is taken from there.
 */
export function reportFiles(db: Database, places: Places, which: BackupConfig['attachments']): LocalFile[] {
    if (!has(db, 'report_assets')) return []
    const rows = db.query(`SELECT report_id AS r, storage_key AS k FROM report_assets${which === 'useful' ? ` WHERE report_id IN (${usefulReports(db)})` : ''} ORDER BY created_at DESC, id`).all() as { r: string; k: string }[]
    const root = resolve(places.dataDir, REPORTS)
    return rows.flatMap(({ r, k }) => {
        const from = resolve(root, r, k)
        if (!from.startsWith(root + sep)) return []
        const aside = placeIn(trashOf(root), r, k)
        return [{ path: posix.join(REPORTS, r, k), from: aside && !existsSync(from) && existsSync(aside) ? aside : from }]
    })
}

/** Tables a person may want to read without a database. No vectors: they can be made again. */
const MEMORY_TABLES = ['memory_entries', 'memory_entry_tags', 'memory_edges', 'memories', 'memory_tags', 'memory_links']

/**
 * The memory of one day as a folder:
 *   vault/…      homes of the employees, at the place they have under the vault
 *   projects/…   notes that Claude keeps for a project, <account>/<project>/memory (default: ~/.claude)
 *   rules/…      the rules for every session: ~/.claude/CLAUDE.md, ~/.codex/AGENTS.md, MEMORY.md of Matemind
 *   tables/…     the memories of the database, one JSON object a line
 */
export function stageMemory(db: Database, places: Places, stage: string): { files: number; unread: number } {
    let files = 0, unread = 0
    const copy = (from: string, to: string) => {
        try {
            const at = lstatSync(from)
            mkdirSync(dirname(to), { recursive: true })
            if (at.isSymbolicLink()) symlinkSync(readlinkSync(from), to); else copyFileSync(from, to)
            files += 1
        } catch { unread += 1 }
    }
    const tree = (from: string, to: string) => {
        let names
        try { names = readdirSync(from, { withFileTypes: true }) } catch { unread += 1; return }
        mkdirSync(to, { recursive: true })
        for (const n of names) {
            if (n.name === '.DS_Store' || n.name === 'node_modules') continue
            if (n.isDirectory()) tree(join(from, n.name), join(to, n.name))
            else if (n.isFile() || n.isSymbolicLink()) copy(join(from, n.name), join(to, n.name))
        }
    }
    if (places.vaultDir && has(db, 'employees')) {
        const cols = (db.query("SELECT name FROM pragma_table_info('employees')").all() as { name: string }[]).map((c) => c.name)
        const homes = cols.includes('home_path') ? (db.query('SELECT DISTINCT home_path AS h FROM employees WHERE home_path IS NOT NULL').all() as { h: string }[]).map((x) => posix.normalize(x.h.replace(/^\/+|\/+$/g, ''))).filter((h) => h && h !== '.' && !h.startsWith('..')) : []
        // The folder around the homes: it also holds those of employees who left. Never the vault itself: that can be all notes of the user.
        const tops = new Set(homes.map((h) => (posix.dirname(h) === '.' ? h : posix.dirname(h))))
        for (const top of [...tops].filter((t) => ![...tops].some((o) => o !== t && t.startsWith(`${o}/`)))) if (existsSync(join(places.vaultDir, top))) tree(join(places.vaultDir, top), join(stage, 'vault', top))
    }
    const accounts: [string, string][] = [['default', join(places.home, '.claude')]], pool = join(places.dataDir, 'claude-accounts')
    if (existsSync(pool)) for (const a of readdirSync(pool)) accounts.push([a, join(pool, a)])
    const seen = new Set<string>()
    for (const [name, dir] of accounts) {
        const projects = join(dir, 'projects')
        if (!existsSync(projects)) continue
        for (const p of readdirSync(projects)) {
            const memory = join(projects, p, 'memory')
            if (!existsSync(memory) || !statSync(memory).isDirectory()) continue
            // Accounts can share one folder by a link.
            const real = realpathSync(memory)
            if (!seen.has(real)) { seen.add(real); tree(memory, join(stage, 'projects', name, p, 'memory')) }
        }
    }
    for (const [from, to] of [[join(places.home, '.claude', 'CLAUDE.md'), 'claude/CLAUDE.md'], [join(places.home, '.codex', 'AGENTS.md'), 'codex/AGENTS.md'], [join(places.dataDir, 'MEMORY.md'), 'matemind/MEMORY.md']] as const) {
        if (!existsSync(from)) continue
        // The text itself, also when the file is a link.
        try { const to_ = join(stage, 'rules', to); mkdirSync(dirname(to_), { recursive: true }); copyFileSync(realpathSync(from), to_); files += 1 } catch { unread += 1 }
    }
    mkdirSync(join(stage, 'tables'), { recursive: true })
    for (const t of MEMORY_TABLES.filter((x) => has(db, x))) {
        const lines: string[] = []
        for (const row of db.query(`SELECT * FROM ${t}`).iterate() as Iterable<Record<string, unknown>>) lines.push(JSON.stringify(row, (_k, v: unknown) => (v instanceof Uint8Array ? undefined : v)))
        writeFileSync(join(stage, 'tables', `${t}.jsonl`), lines.length ? `${lines.join('\n')}\n` : '')
        files += 1
    }
    return { files, unread }
}
