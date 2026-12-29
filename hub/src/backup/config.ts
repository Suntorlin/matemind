/**
 * What the user set for the backup (设置 › 备份), and the two secrets it needs. Everything lies in <MATEMIND_HOME>/backup:
 *   config.json       the settings, nothing secret
 *   credentials.json  the access key of the storage, the token of GitHub (0600; never in the database, a log, a report or an answer)
 *   key.txt           the age identity all backups are for   (0600; shown to the user on request only)
 *   state.json        how the last runs went (state.ts)
 *   github/           our copy of the repository for the text of the reports (github.ts)
 * One writer at a time: the hub. The backup process only reads these files.
 */
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateX25519Identity, identityToRecipient } from 'age-encryption'
import { z } from 'zod'
import { BackupError } from './errors'

export const DEFAULT_FOLDER = 'matemind'
const day = z.number().int().min(1).max(3650)

export const storageSchema = z.object({
    /** r2: the address comes from the account id. s3: any other S3-compatible storage, by its address. */
    kind: z.enum(['r2', 's3']),
    accountId: z.string().trim().max(200),
    endpoint: z.string().trim().max(500),
    region: z.string().trim().max(60),
    bucket: z.string().trim().max(200),
    folder: z.string().trim().max(200),
})
export type Storage = z.infer<typeof storageSchema>

export const githubSchema = z.object({
    /** Off until the user turns it on: the text goes there in the clear. */ enabled: z.boolean().default(false),
    armedAt: z.number().default(0),
    /** owner/name, as the user typed it. */ repo: z.string().trim().max(300).default(''),
    /** token: the one the user gave. git: the login that git has on this machine. */ login: z.enum(['token', 'git']).default('token'),
})
export type GithubConfig = z.infer<typeof githubSchema>

export const configSchema = z.object({
    enabled: z.boolean().default(false),
    /** From when the daily time counts. Turning it on at 15:00 does not start the run of 04:30. */
    armedAt: z.number().default(0),
    storage: storageSchema.default({ kind: 'r2', accountId: '', endpoint: '', region: '', bucket: '', folder: DEFAULT_FOLDER }),
    /** HH:MM on the clock of this machine. */
    at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('04:30'),
    attachments: z.enum(['useful', 'all']).default('useful'),
    database: z.boolean().default(true),
    memory: z.boolean().default(true),
    keepDatabaseDays: day.default(7),
    keepMemoryDays: day.default(30),
    /** The user said that the encryption key is in a safe place. Without it nothing is uploaded: a backup nobody can open. */
    keySavedAt: z.number().optional(),
    github: githubSchema.default({ enabled: false, armedAt: 0, repo: '', login: 'token' }),
})
export type BackupConfig = z.infer<typeof configSchema>
export interface Credentials { accessKeyId: string; secretAccessKey: string; githubToken?: string }

export const backupDir = (dataDir: string): string => join(dataDir, 'backup')
const paths = (dataDir: string) => { const d = backupDir(dataDir); return { dir: d, config: join(d, 'config.json'), credentials: join(d, 'credentials.json'), key: join(d, 'key.txt') } }

/** Only the owner reads it, from the first byte on: the file has its mode before it has its name. */
export function writePrivate(path: string, text: string, opts: { keepOld?: boolean } = {}): void {
    const tmp = `${path}.${randomUUID()}.tmp`
    try {
        writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' })
        chmodSync(tmp, 0o600)
        // link() fails when the name is taken, rename() replaces it.
        if (opts.keepOld) linkSync(tmp, path); else renameSync(tmp, path)
    } finally { rmSync(tmp, { force: true }) }
}

function ensureDir(dir: string): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
}

const readJson = (path: string): unknown => {
    if (!existsSync(path)) return undefined
    try { return JSON.parse(readFileSync(path, 'utf8')) } catch { throw new BackupError('config', `${path} 读不了，内容坏了`) }
}

export function readConfig(dataDir: string): BackupConfig {
    const r = configSchema.safeParse(readJson(paths(dataDir).config) ?? {})
    if (!r.success) throw new BackupError('config', `${paths(dataDir).config} 里有不认识的值：${r.error.issues.map((i) => i.path.join('.')).join('，')}`)
    return r.data
}

export function writeConfig(dataDir: string, config: BackupConfig): void {
    const p = paths(dataDir)
    ensureDir(p.dir)
    writePrivate(p.config, `${JSON.stringify(configSchema.parse(config), null, 2)}\n`)
}

export function readCredentials(dataDir: string): Partial<Credentials> {
    const raw = (readJson(paths(dataDir).credentials) ?? {}) as Record<string, unknown>
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    return { accessKeyId: text(raw.accessKeyId), secretAccessKey: text(raw.secretAccessKey), githubToken: text(raw.githubToken) }
}

export function writeCredentials(dataDir: string, patch: Partial<Credentials>): void {
    const p = paths(dataDir)
    ensureDir(p.dir)
    writePrivate(p.credentials, `${JSON.stringify({ ...readCredentials(dataDir), ...patch }, null, 2)}\n`)
}

/** The identity line of an age key file ("AGE-SECRET-KEY-1..."), as `age-keygen` and this module write it. */
export function identityIn(text: string): string {
    const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'))
    if (!line || !/^AGE-SECRET-KEY-1[0-9A-Z]+$/.test(line)) throw new BackupError('key', '加密密钥的内容不对。它是 AGE-SECRET-KEY-1 开头的一行')
    return line
}

export function readKey(dataDir: string): string | null {
    const { key } = paths(dataDir)
    return existsSync(key) ? identityIn(readFileSync(key, 'utf8')) : null
}

/** Makes the key once. A key that is there is never replaced: every backup so far needs it. */
export async function makeKey(dataDir: string): Promise<{ identity: string; created: boolean }> {
    const old = readKey(dataDir)
    if (old) return { identity: old, created: false }
    const p = paths(dataDir), identity = await generateX25519Identity()
    ensureDir(p.dir)
    try {
        writePrivate(p.key, `# Matemind backup key. Whoever has it can read the backups; without it nobody can.\n# public key: ${await identityToRecipient(identity)}\n${identity}\n`, { keepOld: true })
    } catch (error) {
        // Two clicks at once: the first one made it.
        const first = readKey(dataDir)
        if (first) return { identity: first, created: false }
        throw error
    }
    return { identity, created: true }
}

/** The address of the storage, or null while something is missing. */
export function endpointOf(s: Storage): string | null {
    if (s.kind === 'r2') return s.accountId ? `https://${s.accountId}.r2.cloudflarestorage.com` : null
    return s.endpoint || null
}

/**
 * What the user typed, in its own form. For R2 the whole address from the Cloudflare page also works: the account id is
 * taken out of it. An address with a place in it (…eu.r2…) stays an address.
 */
export function tidyStorage(s: Storage): Storage {
    const next = { ...s, folder: s.folder.replace(/^\/+|\/+$/g, '') || DEFAULT_FOLDER, endpoint: s.endpoint.replace(/\/+$/, '') }
    if (next.kind === 'r2') {
        const host = /^(?:https?:\/\/)?([0-9a-z.-]+)\.r2\.cloudflarestorage\.com(?:\/(.*))?$/i.exec(next.accountId)
        if (host) { next.accountId = host[1]!; if (host[2] && !next.bucket) next.bucket = host[2].replace(/\/+$/, '') }
        if (next.accountId && !/^[0-9a-f]{32}(\.[a-z]+)?$/i.test(next.accountId)) throw new BackupError('config', '账号 ID 是 32 位的字母和数字，在 Cloudflare 的 R2 页面右侧')
    } else if (next.endpoint) {
        let url: URL
        try { url = new URL(next.endpoint) } catch { throw new BackupError('config', '网址要写全，比如 https://s3.example.com') }
        if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new BackupError('config', '网址只写 https:// 和域名，不带账号和参数')
    }
    if (next.bucket && !/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/i.test(next.bucket)) throw new BackupError('config', '桶名只有字母、数字、点和横线，3 到 63 个字')
    if (!/^[\w.-]+(\/[\w.-]+)*$/.test(next.folder) || next.folder.split('/').some((p) => /^\.+$/.test(p))) throw new BackupError('config', '文件夹名只用字母、数字、点、横线和下划线')
    return next
}

/** What is still missing before a backup can run, in the order the page asks for it. */
export function missingFor(config: BackupConfig, credentials: Partial<Credentials>, hasKey: boolean): string[] {
    const s = config.storage
    return [
        endpointOf(s) ? '' : s.kind === 'r2' ? '账号 ID' : '网址', s.bucket ? '' : '桶名',
        credentials.accessKeyId ? '' : '访问密钥 ID', credentials.secretAccessKey ? '' : '访问密钥',
        hasKey && config.keySavedAt ? '' : '加密密钥',
    ].filter(Boolean)
}
