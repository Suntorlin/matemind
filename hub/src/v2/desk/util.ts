/** Small shared helpers of the desk. */
import type { Refusal, RefusalCode } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { newId, payloadHash } from '../kernel/ids'

export const refusal = (code: RefusalCode, message: string, next?: string): Refusal => ({ ok: false, code, message, ...(next ? { next } : {}) })

export const isRefusal = (x: unknown): x is Refusal => !!x && typeof x === 'object' && (x as { ok?: unknown }).ok === false

/** Width, case and spacing do not make another text; every sign does (A+ is not A-, $20 is not 20). */
const same = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '').replace(/[?!.。]+$/, '')

/** One question with its options, in any option order. Other words, other options or another number: another key. */
export function questionKey(question: string, options: readonly string[]): string {
    return payloadHash([same(question), ...options.map(same).sort()]).slice(0, 16)
}

class Refused extends Error {
    constructor(readonly refusal: Refusal) { super(refusal.message) }
}

/**
 * Idempotent user command on request_id (line_commands, operation 'update'). The claim, every write of `fn` and the
 * result commit together: a crash in the middle leaves nothing behind, so the same request can simply run again, and
 * a crash after the commit is answered with the kept result. A refusal rolls back and is not kept. `after` sends
 * what the commit left to send; it must be safe to lose (the desk tick sends the rest).
 */
export async function command<T extends object>(kernel: V2Kernel, requestId: string, payload: unknown, fn: () => T | Refusal, after: () => Promise<void> = async () => {}): Promise<T | Refusal> {
    const { db, namespace } = kernel
    const hash = payloadHash(payload)
    const key = `desk:${requestId}`
    let result: T
    try {
        result = db.transaction(() => {
            const hit = db.query("SELECT id, payload_hash, result_json FROM line_commands WHERE namespace = ? AND actor_id = 'user' AND operation = 'update' AND request_id = ?").get(namespace, key) as { id: string; payload_hash: string; result_json: string | null } | null
            if (hit && hit.payload_hash !== hash) throw new Refused(refusal('conflict', '这个请求编号已经用在另一个操作上。', '换一个 requestId 再试。'))
            if (hit?.result_json) return JSON.parse(hit.result_json) as T
            // A claim with no result is the rest of a process that died: take it over.
            const id = hit?.id ?? newId('cmd', kernel.clock.now())
            if (!hit) db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, ?, 'user', 'update', ?, ?, ?)").run(id, namespace, key, hash, kernel.clock.now())
            const out = fn()
            if (isRefusal(out)) throw new Refused(out)
            db.query('UPDATE line_commands SET result_json = ? WHERE id = ?').run(JSON.stringify(out), id)
            return out as T
        }).immediate()
    } catch (error) {
        if (error instanceof Refused) return error.refusal
        throw error
    }
    try {
        await after()
    } catch (error) {
        console.error('[v2 desk] not sent yet, the tick tries again:', error instanceof Error ? error.message : error)
    }
    return result
}

export function tableExists(kernel: V2Kernel, name: string): boolean {
    return kernel.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null
}
