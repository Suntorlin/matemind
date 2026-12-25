/** Id generation. Time-sortable prefix + random tail. */
import { randomBytes } from 'node:crypto'

export function newId(prefix: string, now = Date.now()): string {
    return `${prefix}_${now.toString(36).padStart(9, '0')}${randomBytes(6).toString('hex')}`
}

/** Stable hash of a JSON payload, for line_commands.payload_hash. */
export function payloadHash(payload: unknown): string {
    const hasher = new Bun.CryptoHasher('sha256')
    hasher.update(stableStringify(payload))
    return hasher.digest('hex')
}

export function stableStringify(v: unknown): string {
    if (v === null || typeof v !== 'object') return JSON.stringify(v)
    if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
    const o = v as Record<string, unknown>
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`
}
