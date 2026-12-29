/**
 * The storage: S3-compatible, by the client that Bun brings. All keys are under the folder the user named.
 * Each step is tried again when the reason can pass (network, 5xx); a wrong key or bucket fails at once.
 */
import { randomBytes } from 'node:crypto'
import { endpointOf, type BackupConfig, type Credentials } from './config'
import { BackupError } from './errors'
import { chunksOf, fileChunks, type Bytes } from './streams'

/** Rest before each new try. */
export const TRY_AGAIN_MS: readonly number[] = [1_000, 4_000, 15_000, 40_000]
/** Larger files go up in parts of this size, one after the other. */
const PART = 8 * 1024 * 1024
/** A step that gives no answer: 2 minutes, and for a large body the time it takes at 50 KB a second. */
const limitFor = (bytes: number) => 120_000 + (bytes / 50_000) * 1000

const CODES: Record<string, () => BackupError> = {
    InvalidAccessKeyId: () => new BackupError('login', '访问密钥 ID 不对，存储那边不认识它'),
    SignatureDoesNotMatch: () => new BackupError('login', '访问密钥不对，和访问密钥 ID 对不上'),
    Unauthorized: () => new BackupError('login', '访问密钥不对，或者已经被删了'),
    InvalidArgument: () => new BackupError('login', '存储不接受这组设置。看看访问密钥 ID 是不是填成了别的'),
    AccessDenied: () => new BackupError('permission', '这把访问密钥不能用这个桶。要给它这个桶的读和写权限'),
    NoSuchBucket: () => new BackupError('bucket', '没有这个桶。看看桶名和账号 ID'),
    InvalidBucketName: () => new BackupError('bucket', '桶名写得不对'),
    InternalError: () => new BackupError('storage', '存储那边出错了，过一会儿再试', true),
    ServiceUnavailable: () => new BackupError('storage', '存储那边忙，过一会儿再试', true),
    SlowDown: () => new BackupError('storage', '存储那边忙，过一会儿再试', true),
    RequestTimeTooSkewed: () => new BackupError('storage', '这台机器的时间不准，存储不接受。先校准时间', true),
}
const OFFLINE = new Set(['ConnectionRefused', 'ConnectionClosed', 'ConnectionReset', 'FailedToOpenSocket', 'Timeout', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'UnableToConnect'])

function said(e: unknown): BackupError {
    if (e instanceof BackupError) return e
    // Only the code: the message of a storage can repeat parts of the request.
    const code = String((e as { code?: unknown } | null)?.code ?? '')
    if (CODES[code]) return CODES[code]()
    if (OFFLINE.has(code)) return new BackupError('offline', '连不上存储。看看网络，和账号 ID 或网址', true)
    if (/certificate|CERT|TLS|SSL/i.test(code)) return new BackupError('offline', '存储的网址证书不对', true)
    return new BackupError('storage', /^[\w.-]{1,60}$/.test(code) ? `存储不接受：${code}` : '存储出错了', true)
}
const isMissing = (e: unknown) => (e as { code?: string } | null)?.code === 'NoSuchKey'

export class RemoteFolder {
    private readonly client: Bun.S3Client
    constructor(config: Pick<BackupConfig, 'storage'>, credentials: Credentials, private readonly rest: readonly number[] = TRY_AGAIN_MS) {
        const s = config.storage
        this.folder = s.folder
        this.client = new Bun.S3Client({
            endpoint: endpointOf(s)!, bucket: s.bucket, region: s.region || (s.kind === 'r2' ? 'auto' : 'us-east-1'),
            accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey, retry: 0,
        })
    }
    readonly folder: string
    private at(name: string): string { return `${this.folder}/${name}` }

    private async step<T>(run: () => Promise<T>, bytes = 0): Promise<T> {
        for (let n = 0; ; n += 1) {
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
                const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new BackupError('offline', '存储太久没有回应', true)), limitFor(bytes)) })
                return await Promise.race([run(), late])
            } catch (e) {
                if (isMissing(e)) throw e
                const err = said(e)
                if (!err.again || n >= this.rest.length) throw err
                await Bun.sleep(this.rest[n]!)
            } finally { clearTimeout(timer) }
        }
    }

    put(name: string, bytes: Uint8Array): Promise<void> {
        return this.step(async () => { await this.client.write(this.at(name), bytes) }, bytes.length)
    }
    /** From a file on the disk, in parts when it is large. */
    putFile(name: string, path: string, size: number): Promise<void> {
        if (size <= PART) return this.step(async () => { await this.client.write(this.at(name), await Bun.file(path).bytes()) }, size)
        // Part by part by hand: given the file itself, the client reads all of it into memory.
        return this.step(async () => {
            const to = this.client.file(this.at(name)).writer({ partSize: PART, queueSize: 1, retry: 2 })
            try {
                for await (const chunk of fileChunks(path, PART)) { to.write(chunk); await to.flush() }
            } catch (e) { await Promise.resolve(to.end(e as Error)).catch(() => undefined); throw e }
            await to.end()
        }, size)
    }
    /** null: there is no such file. size: what it must have; a shorter answer was cut off and is asked for again. */
    async get(name: string, size?: number): Promise<Uint8Array | null> {
        try {
            return await this.step(async () => {
                // Not arrayBuffer(): Bun 1.3.9 never frees what that gives (3,000 files of 200 KB: 700 MB).
                const parts: Uint8Array[] = []
                for await (const c of chunksOf(this.client.file(this.at(name)).stream())) parts.push(c)
                const bytes = new Uint8Array(Buffer.concat(parts))
                if (size !== undefined && bytes.length !== size) throw new BackupError('damaged', '取回来的大小不对', true)
                return bytes
            })
        } catch (e) { if (isMissing(e)) return null; throw e }
    }
    /** For a large file, as a stream. When it breaks off, `use` starts over from the beginning. null: there is no such file. */
    async read<T>(name: string, use: (from: Bytes) => Promise<T>): Promise<T | null> {
        const size = await this.sizeOf(name)
        if (size === null) return null
        const whole = async function* (from: ReadableStream<Uint8Array>) {
            let n = 0
            for await (const c of chunksOf(from)) { n += c.length; yield c }
            // A line that breaks can look like the end of the file.
            if (n !== size) throw new BackupError('offline', '下载到一半断了', true)
        }
        return this.step(() => use(whole(this.client.file(this.at(name)).stream())), size)
    }
    remove(name: string): Promise<void> { return this.step(async () => { await this.client.delete(this.at(name)) }) }

    /** Names (without the folder) and sizes of everything that starts so. */
    async list(prefix: string): Promise<Map<string, number>> {
        const out = new Map<string, number>()
        let next: string | undefined
        do {
            const page = await this.step(() => this.client.list({ prefix: this.at(prefix), maxKeys: 1000, ...(next ? { continuationToken: next } : {}) }))
            for (const o of page.contents ?? []) out.set(o.key.slice(this.folder.length + 1), o.size ?? 0)
            next = page.isTruncated ? page.nextContinuationToken : undefined
        } while (next)
        return out
    }
    async sizeOf(name: string): Promise<number | null> { return (await this.list(name)).get(name) ?? null }

    /** 测试连接: writes, reads, lists and deletes one small file, as a run does. Says which of them does not work. */
    async probe(): Promise<void> {
        const name = `test-${Date.now()}-${randomBytes(4).toString('hex')}`, bytes = new Uint8Array(randomBytes(64))
        await this.put(name, bytes)
        const step = async (what: string, run: () => Promise<boolean>): Promise<BackupError | null> => {
            try { if (await run()) return null } catch (e) { const err = said(e); if (err.code !== 'permission') return err }
            return new BackupError('permission', `能写，但${what}。访问密钥要有这个桶的读和写权限`)
        }
        const bad = await step('读不回来', async () => { const back = await this.get(name); return !!back && Buffer.compare(back, bytes) === 0 })
            ?? await step('列不出来', async () => (await this.sizeOf(name)) === bytes.length)
        // The file goes in any case; what failed first is what the user hears.
        const left = await step('删不掉', async () => { await this.remove(name); return true })
        if (bad ?? left) throw (bad ?? left)!
    }
}
