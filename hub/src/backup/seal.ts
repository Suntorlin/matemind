/**
 * How a backup is packed: compressed with zstd where that helps, then encrypted with age (age-encryption.org/v1, X25519).
 * Both are open formats with tools of their own: `age -d -i key.txt x.zst.age | zstd -d` opens a file without Matemind.
 */
import { createHash, createHmac, hkdfSync } from 'node:crypto'
import { rmSync } from 'node:fs'
import { Decrypter, Encrypter, identityToRecipient } from 'age-encryption'
import { BackupError } from './errors'
import { chunksOf, fileChunks, unzstd, webOf, writeNew, zstd, type Bytes } from './streams'

const CHUNK = 64 * 1024
/** Header of a file for one X25519 recipient, then the nonce of the body. */
const HEAD = 168 + 16
/** The size of `plain` bytes once they are encrypted. A stored file of another size was cut short. */
export const sealedSize = (plain: number): number => HEAD + plain + 16 * Math.max(1, Math.ceil(plain / CHUNK))

export interface Sealed { /** Of the plain bytes, before zstd. */ sha256: string; plain: number; size: number }

export class Sealer {
    private readonly nameKey: Uint8Array
    private constructor(private readonly identity: string, readonly recipient: string) {
        this.nameKey = new Uint8Array(hkdfSync('sha256', identity, '', 'matemind backup object names', 32))
    }

    static async open(identity: string): Promise<Sealer> {
        try { return new Sealer(identity, await identityToRecipient(identity)) } catch { throw new BackupError('key', '加密密钥的内容不对') }
    }

    /** The name a file is stored under: the same content is stored once, and the name says nothing about the content. */
    nameOf(sha256: string): string {
        const h = createHmac('sha256', this.nameKey).update(sha256).digest('hex')
        return `${h.slice(0, 2)}/${h}`
    }

    private encrypter(): Encrypter { const e = new Encrypter(); e.addRecipient(this.recipient); return e }
    private decrypter(): Decrypter { const d = new Decrypter(); d.addIdentity(this.identity); return d }

    seal(bytes: Uint8Array): Promise<Uint8Array> { return this.encrypter().encrypt(bytes) }

    async unseal(bytes: Uint8Array): Promise<Uint8Array> {
        try { return await this.decrypter().decrypt(bytes) } catch { throw cannotOpen() }
    }

    /** Into an encrypted file. It holds a few blocks in memory, whatever the size. */
    async sealTo(source: Bytes, target: string, opts: { zstd?: boolean } = {}): Promise<Sealed> {
        const seen = counted(source), from = webOf(opts.zstd ? zstd(seen.bytes) : seen.bytes)
        try {
            const size = await writeNew(target, chunksOf(await this.encrypter().encrypt(from.stream)))
            return { ...seen.sum(), size }
        } catch (e) { throw from.failed() ?? e }
    }

    /**
     * The way back. The caller compares the hash. A file that is damaged, cut short or for another key ends with that
     * reason; a source that fails (network) with its own.
     */
    async unsealTo(source: Bytes, target: string, opts: { zstd?: boolean } = {}): Promise<{ sha256: string; plain: number }> {
        const from = webOf(source)
        try {
            const opened = chunksOf(await this.decrypter().decrypt(from.stream)), seen = counted(opts.zstd ? unzstd(opened) : opened)
            await writeNew(target, seen.bytes)
            return seen.sum()
        } catch (e) {
            const code = (e as { code?: string } | null)?.code
            if (code === 'EEXIST') throw e
            rmSync(target, { force: true })
            throw from.failed() ?? (e instanceof BackupError || code === 'ENOSPC' ? e : cannotOpen())
        }
    }
}

/** The same bytes, with their number and hash known at the end. */
function counted(from: Bytes): { bytes: Bytes; sum: () => { sha256: string; plain: number } } {
    const hash = createHash('sha256')
    let plain = 0
    return { bytes: (async function* () { for await (const c of from) { hash.update(c); plain += c.length; yield c } })(), sum: () => ({ sha256: hash.digest('hex'), plain }) }
}

const cannotOpen = () => new BackupError('key', '用这把加密密钥打不开这份备份。它是用另一把密钥加密的，或者文件坏了')

export async function hashFile(path: string): Promise<string> {
    const hash = createHash('sha256')
    for await (const c of fileChunks(path)) hash.update(c)
    return hash.digest('hex')
}
export const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
