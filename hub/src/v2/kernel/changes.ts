/**
 * Answers that are kept until a table they were read from changes.
 *
 * Every statement of the hub's connection goes through here. A write moves the counter of its table; `cached` notes which
 * tables were read while an answer was made, and gives the same answer again while none of their counters moved. Nobody
 * lists tables by hand, so a query that is added later cannot be forgotten.
 *
 * An answer is dropped when
 *  - a table it was read from was written, by any statement of this connection, also one that is rolled back later;
 *  - a row was deleted or replaced in a table and a foreign key passes that on to a table it was read from;
 *  - its time is over (`until`), or the clock went back;
 *  - a write came past this file, or from another connection: total_changes and data_version show that, and all goes;
 *  - the schema changed: all goes.
 * An answer made inside a transaction is not kept, for the transaction may be rolled back.
 *
 * What does not come from the database is not seen. A maker that reads the clock or a file says how long that holds
 * (`until`); for what lies in memory there are `reads` and `wrote`.
 */
import { Database } from 'bun:sqlite'

interface Frame { reads: Map<string, number>; until: number }
interface Kept { value: unknown; reads: Map<string, number>; until: number; madeAt: number; all: number; size: number }
interface Use { reads: string[]; writes: string[] | 'all' | null }
type Call = (...params: unknown[]) => unknown

/** bun keeps 20 statements and compiles every other one anew on each call: that was half of the time of the hub. */
const STATEMENTS = 1000
/** Whoever was asked for last stays. A large answer is not kept at all (api/router.ts), so one page of a report does not push out the lists. */
const KEEP = { entries: 300, bytes: 32 * 1024 * 1024 }

const WRITE = /^\s*(?:WITH\b[\s\S]*?\b)?(INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:main\.)?["`[]?(\w+)/i
const HARMLESS = /^\s*(?:SELECT|PRAGMA|EXPLAIN|BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ANALYZE|VALUES)\b/i

/** Counts the writes that change or delete rows of a table; its own counter counts the new ones too. */
export const rewritten = (table: string) => `${table}, old rows`

export class Changes {
    private readonly counters = new Map<string, number>()
    /** Moves when nobody can tell which table changed. */
    private all = 0
    private frames: Frame[] = []
    private readonly kept = new Map<string, Kept>()
    private bytes = 0
    private tables = new Set<string>()
    /** Table → the tables whose rows go or change when one of its rows is deleted. */
    private readonly passesOn = new Map<string, Set<string>>()
    private readonly uses = new Map<string, Use>()
    private readonly memories = new Map<string, { stamp: string; map: Map<string, unknown> }>()
    private readonly wrapped = new WeakSet<object>()
    private readonly total: () => number
    private readonly foreign: () => number
    private expected: number
    private theirs: number
    readonly stats = { hits: 0, made: 0, lost: 0 }

    constructor(private readonly db: Database) {
        const bun = Database as unknown as { MAX_QUERY_CACHE_SIZE: number } // not in the types
        bun.MAX_QUERY_CACHE_SIZE = Math.max(bun.MAX_QUERY_CACHE_SIZE, STATEMENTS)
        const total = db.prepare('SELECT total_changes() AS n'), foreign = db.prepare('PRAGMA data_version')
        this.total = () => (total.get() as { n: number }).n
        this.foreign = () => (foreign.get() as { data_version: number }).data_version
        this.readSchema()
        this.expected = this.total()
        this.theirs = this.foreign()
        const { prepare, query, run } = db
        const own = db as unknown as Record<'prepare' | 'query' | 'run' | 'exec', Call>
        // The v1 stores compile a statement for every call (20 a second only for the signs of life of the sessions): they get the kept
        // one too. That is safe because each call reads all its rows at once; nobody here iterates or finalizes. bun's own query()
        // comes in with more arguments.
        own.prepare = (sql, ...rest) => (rest.length ? this.wrap((prepare as Call).call(db, sql, ...rest) as object, sql as string) : own.query(sql))
        // Also the statements that were compiled before this was here.
        own.query = (sql) => this.wrap(query.call(db, sql as string), sql as string)
        own.run = own.exec = (sql, ...params) => this.watch(this.useOf(sql as string, true), () => (run as Call).call(db, sql, ...params), null)
    }

    /** The answer kept under this key, or a new one. `now` is the clock of the caller (a drill has its own). */
    cached<T>(key: string, now: number, make: () => T, sizeOf: (value: T) => number = () => 0): T {
        this.look()
        const had = this.kept.get(key)
        if (had && had.all === this.all && now >= had.madeAt && now < had.until && this.same(had.reads)) {
            this.stats.hits++
            // The oldest goes first, so this one goes to the end.
            this.kept.delete(key)
            this.kept.set(key, had)
            for (const [table, n] of had.reads) this.note(table, n)
            this.until(had.until)
            return had.value as T
        }
        this.stats.made++
        const frame: Frame = { reads: new Map(), until: Infinity }, all = this.all
        this.frames.push(frame)
        let value: T
        try { value = make() } finally {
            this.frames.pop()
            for (const [table, n] of frame.reads) this.note(table, n)
            this.until(frame.until)
        }
        this.drop(key)
        if (!this.db.inTransaction && frame.until > now) this.keep(key, { value, reads: frame.reads, until: frame.until, madeAt: now, all, size: sizeOf(value) })
        return value
    }

    /** Moves when one of these tables may have changed: for who looks again and again, and mostly finds nothing. */
    version(...tables: string[]): string {
        this.look()
        return [this.all, ...tables.map((table) => this.writes(table))].join()
    }

    /** The answer that is being made holds only up to this time. */
    until(at: number): void {
        const top = this.frames.at(-1)
        if (top && at < top.until) top.until = at
    }

    /** Everything is made anew (tests). */
    forget(): void { this.kept.clear(); this.bytes = 0 }

    /**
     * What was worked out from rows that stay as they are once they are written, like the messages of a round that is over: it
     * outlives new rows of that table. It is empty again when a row of it was changed or deleted, and when somebody outside wrote
     * (hub/scripts/v2-blobs.ts changes old messages in a process of its own while the hub runs). Ask for it anew each time.
     */
    memory<T>(name: string, table: string, max: number): Map<string, T> {
        this.look()
        this.note(rewritten(table))
        const stamp = `${this.all} ${this.writes(rewritten(table))}`
        let had = this.memories.get(name)
        if (had?.stamp !== stamp || had.map.size >= max) this.memories.set(name, had = { stamp, map: new Map() })
        return had.map as Map<string, T>
    }

    /** For an answer that also reads something in memory: `reads` where it is read, `wrote` where it changes. */
    reads(what: string): void { this.note(what) }
    writes(what: string): number { return this.counters.get(what) ?? 0 }
    wrote(what: string): void { this.counters.set(what, (this.counters.get(what) ?? 0) + 1) }

    private keep(key: string, entry: Kept): void {
        this.kept.set(key, entry)
        this.bytes += entry.size
        for (const oldest of this.kept.keys()) {
            if (this.kept.size <= KEEP.entries && this.bytes <= KEEP.bytes) break
            this.drop(oldest)
        }
    }

    private drop(key: string): void {
        this.bytes -= this.kept.get(key)?.size ?? 0
        this.kept.delete(key)
    }

    private same(reads: Map<string, number>): boolean {
        for (const [table, n] of reads) if ((this.counters.get(table) ?? 0) !== n) return false
        return true
    }

    /** The counter of the first look counts: a maker that writes afterwards made an answer that is old already. */
    private note(table: string, n = this.counters.get(table) ?? 0): void {
        const reads = this.frames.at(-1)?.reads
        if (reads && !reads.has(table)) reads.set(table, n)
    }

    /** Did anything change that no statement here told of? */
    private look(): void {
        const total = this.total(), version = this.foreign()
        if (total === this.expected && version === this.theirs) return
        if (version !== this.theirs) this.readSchema()
        this.stats.lost++
        this.all++
        this.expected = total
        this.theirs = version
    }

    private wrap<S extends object>(statement: S, sql: string): S {
        if (this.wrapped.has(statement)) return statement
        this.wrapped.add(statement)
        const use = this.useOf(sql, false), own = statement as unknown as Record<string, Call>
        for (const name of ['get', 'all', 'values', 'raw', 'iterate', 'run']) {
            const call = own[name]
            if (typeof call !== 'function') continue
            own[name] = use.writes === null
                ? (...params) => { if (this.frames.length) for (const table of use.reads) this.note(table); return call.apply(statement, params) }
                : (...params) => this.watch(use, () => call.apply(statement, params), name)
        }
        return statement
    }

    private watch(use: Use, call: () => unknown, name: string | null): unknown {
        if (this.frames.length) for (const table of use.reads) this.note(table)
        if (use.writes === null) return call()
        // run() says how many rows changed. For the others the difference is taken here.
        const before = name === 'run' ? null : this.total()
        try {
            const result = call()
            this.expected += before === null ? (result as { changes: number }).changes : this.total() - before
            return result
        } finally {
            if (use.writes === 'all') { this.all++; this.readSchema() }
            else use.writes.forEach((table) => this.wrote(table))
        }
    }

    private useOf(sql: string, script: boolean): Use {
        const key = script ? `;${sql}` : sql, had = this.uses.get(key)
        if (had) return had
        const use = this.readUse(sql, script)
        if (this.uses.size >= 2 * STATEMENTS) this.uses.clear()
        this.uses.set(key, use)
        return use
    }

    /** script: run() and exec() take several statements in one string, so only a plain one is read. */
    private readUse(sql: string, script: boolean): Use {
        const reads = [...new Set(sql.match(/\w+/g) ?? [])].filter((word) => this.tables.has(word))
        const several = script && /;\s*\S/.test(sql)
        if (!several && HARMLESS.test(sql)) return { reads, writes: null }
        const found = several ? null : WRITE.exec(sql)
        if (!found || !this.tables.has(found[2]!)) return /^\s*WITH\b/i.test(sql) && !found && !several ? { reads, writes: null } : { reads, writes: 'all' }
        const table = found[2]!, deletes = /^(?:DELETE|REPLACE|INSERT\s+OR\s+REPLACE|UPDATE\s+OR\s+REPLACE)/i.test(found[1]!)
        const changed = deletes ? this.reached(table) : [table]
        // Not only new rows: what is kept from the old ones (memory) goes too.
        return { reads, writes: /^INSERT\s+INTO/i.test(found[1]!) && !/\bDO\s+UPDATE\b/i.test(sql) ? changed : [...changed, ...changed.map(rewritten)] }
    }

    private reached(table: string): string[] {
        const out = new Set([table])
        for (const at of out) for (const next of this.passesOn.get(at) ?? []) out.add(next)
        return [...out]
    }

    private readSchema(): void {
        this.tables = new Set((this.db.prepare(`SELECT name FROM sqlite_master WHERE type IN ('table','view')`).all() as { name: string }[]).map((r) => r.name))
        this.passesOn.clear()
        this.uses.clear()
        const keys = this.db.prepare(`SELECT m.name AS child, k."table" AS parent FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) k WHERE m.type = 'table'`).all() as { child: string; parent: string }[]
        for (const { child, parent } of keys) this.passesOn.set(parent, (this.passesOn.get(parent) ?? new Set()).add(child))
    }
}

const watched = new WeakMap<Database, Changes>()

/** For the v1 stores, whose database may not be watched (tests, tools). */
export const tellChange = (db: Database, what: string): void => watched.get(db)?.wrote(what)

/** The same for what they read: kept while the database is watched, else made each time. */
export function keptIn<T>(db: Database, key: string, make: () => T): T {
    const changes = watched.get(db)
    return changes ? changes.cached(key, Date.now(), make) : make()
}

/** One per connection; the first call starts to watch it. bootV2 does that after the migrations. */
export function changesOf(db: Database): Changes {
    let changes = watched.get(db)
    if (!changes) watched.set(db, changes = new Changes(db))
    return changes
}
