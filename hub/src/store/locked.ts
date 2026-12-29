/**
 * Another process may write to the database too: the picture move, the daily archive, a script. Then a write waits
 * (busy_timeout), or it fails with "database is locked".
 */
import type { Database } from 'bun:sqlite'

/** SQLITE_BUSY, and SQLITE_BUSY_SNAPSHOT: nothing was written, the same call can work a moment later. */
export const isLocked = (error: unknown): boolean => String((error as { code?: unknown } | null)?.code ?? '').startsWith('SQLITE_BUSY')

/**
 * db.transaction(fn)() takes the write lock at its start and waits for it there. By default SQLite takes it at the first
 * write. When the transaction read before that and somebody else writes, SQLite does not wait: it fails at once, whatever
 * busy_timeout says, for what was read may be old.
 */
export function lockFirst(db: Database): void {
    const transaction = db.transaction.bind(db) as (fn: (...args: never[]) => unknown) => { immediate: (...args: unknown[]) => unknown }
    const own = db as unknown as { transaction: (fn: (...args: never[]) => unknown) => unknown }
    own.transaction = (fn) => {
        const { immediate } = transaction(fn)
        return Object.assign((...args: unknown[]) => immediate(...args), { immediate })
    }
}

/** For what comes again by itself: while the database is locked it is left out this once. Any other error comes out here. */
export function unlessLocked(what: string, write: () => void, otherwise: () => void = () => {}): void {
    try { write() } catch (error) {
        if (!isLocked(error)) throw error
        console.warn(`[store] ${what} left out: the database is locked by another process`)
        otherwise()
    }
}

/** The same for what does not come again: it is tried until it is in. */
export async function untilFree<T>(write: () => T | Promise<T>, everyMs = 200): Promise<T> {
    for (;;) {
        try { return await write() } catch (error) {
            if (!isLocked(error)) throw error
            await new Promise((resolve) => setTimeout(resolve, everyMs))
        }
    }
}

interface Waiting { write: () => unknown; done: (value: unknown) => void }

/**
 * Writes that nobody sends again when they fail, like the messages of a session (the CLI does not ask for an answer). While
 * the database is locked they wait here in their order; what comes after them waits behind them.
 */
export class WriteQueue {
    private waiting: Waiting[] = []
    private timer: ReturnType<typeof setTimeout> | null = null

    constructor(private readonly retryMs = 200) {}

    get size(): number { return this.waiting.length }

    /** Writes now when it can, and calls done before it returns. Any other error than a lock comes out here. */
    run<T>(write: () => T, done: (value: T) => void = () => {}): void {
        if (!this.waiting.length) {
            let value: T
            try { value = write() } catch (error) {
                if (!isLocked(error)) throw error
                console.warn('[store] the database is locked by another process; writes wait')
                this.wait({ write, done: done as Waiting['done'] })
                return
            }
            done(value)
            return
        }
        this.wait({ write, done: done as Waiting['done'] })
    }

    /** What waits, in its order, until the database is locked again. Also called before the hub ends. */
    flush(): void {
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
        const had = this.waiting.length
        while (this.waiting.length) {
            const { write, done } = this.waiting[0]!
            let value: unknown
            try { value = write() } catch (error) {
                if (isLocked(error)) { this.later(); return }
                // Such as: its session was deleted in the meantime. The ones behind it still have to get in.
                console.error('[store] a write that waited failed and is given up:', error)
                this.waiting.shift()
                continue
            }
            // Before done: what done writes may wait again.
            this.waiting.shift()
            try { done(value) } catch (error) { console.error('[store] after a write that waited:', error) }
        }
        if (had) console.warn(`[store] the database is free again; ${had} writes went in`)
    }

    private wait(one: Waiting): void {
        this.waiting.push(one)
        this.later()
    }

    private later(): void {
        this.timer ??= setTimeout(() => this.flush(), this.retryMs)
    }
}
