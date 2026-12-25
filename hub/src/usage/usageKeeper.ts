import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { UsageOverview } from './usageScanner'

/** Older than this, the count is made again behind the answer. */
const FRESH_MS = 10 * 60_000

/**
 * The last count of the usage. A count reads every record on the machine and takes 7 to 17 seconds, so it is kept in a
 * file: the page shows the last one at once, also after a restart, and a new count runs behind it.
 */
export class UsageKeeper {
    private last: UsageOverview | null | undefined
    private running: Promise<UsageOverview> | null = null

    constructor(private readonly file: () => string, private readonly scan: () => Promise<UsageOverview>, private readonly now: () => number = Date.now) {}

    /** refresh: the user asked for a new count and waits for it. counting: a newer one is on its way. */
    async get(refresh: boolean): Promise<{ value: UsageOverview; counting: boolean }> {
        const last = this.read()
        if (refresh || !last) return { value: await this.count(), counting: false }
        if (this.now() - last.generatedAt > FRESH_MS) void this.count().catch(() => undefined)
        return { value: last, counting: this.running !== null }
    }

    private count(): Promise<UsageOverview> {
        return this.running ??= this.scan().then((value) => { this.last = value; this.write(value); return value }).finally(() => { this.running = null })
    }

    private read(): UsageOverview | null {
        if (this.last !== undefined) return this.last
        try {
            const x = JSON.parse(readFileSync(this.file(), 'utf8')) as UsageOverview
            this.last = typeof x?.generatedAt === 'number' && x.claude && x.codex ? x : null
        } catch { this.last = null }
        return this.last
    }

    private write(value: UsageOverview) {
        try {
            const file = this.file()
            mkdirSync(dirname(file), { recursive: true })
            writeFileSync(`${file}.new`, JSON.stringify(value))
            renameSync(`${file}.new`, file)
        } catch { /* then it lives as long as the hub runs */ }
    }
}
