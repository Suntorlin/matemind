/**
 * File-backed round ledger (injection protocol §4.2, invariant X2). One JSON file per session.
 * "received" is written to disk (write + rename) BEFORE the CLI acts on a round, so a CLI that
 * crashes and restarts answers a repeated roundId with its state and never runs it twice.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { InjectRound, RoundLedgerState } from '@matemind/protocol/v2'
import { ROUND_LEDGER_TTL_MS, type RoundLedger } from './ledger'

interface Entry {
    state: Exclude<RoundLedgerState, 'unknown'>
    bindingVersion: number
    at: number
}

export class FileRoundLedger implements RoundLedger {
    private entries: Record<string, Entry>
    private readonly file: string
    private readonly unsettled: Set<string>
    /**
     * The file existed but could not be read. The ledger then fails closed: every round is answered
     * failed and never run, because a repeat cannot be told from a new round. The bad file is kept as
     * <file>.corrupt-<time>. A new session (new ledger file) recovers the line.
     */
    readonly broken: boolean

    constructor(dir: string, sessionId: string) {
        mkdirSync(dir, { recursive: true })
        this.file = join(dir, `${sessionId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
        // A ledger that was found unreadable once stays broken across restarts: the .corrupt marker is on disk.
        const marker = `${this.file}.broken`
        const loaded = existsSync(marker) ? null : this.load()
        if (loaded === null && !existsSync(marker)) writeFileSync(marker, String(Date.now()))
        this.broken = loaded === null
        this.entries = loaded ?? {}
        this.unsettled = new Set(Object.entries(this.entries).filter(([, e]) => e.state === 'received' || e.state === 'running').map(([id]) => id))
    }

    /** null = the file exists but is unreadable; it is moved aside and the ledger is broken. */
    private load(): Record<string, Entry> | null {
        if (!existsSync(this.file)) return {}
        try {
            const v = JSON.parse(readFileSync(this.file, 'utf8')) as unknown
            if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object')
            return v as Record<string, Entry>
        } catch (e) {
            const aside = `${this.file}.corrupt-${Date.now()}`
            try {
                renameSync(this.file, aside)
            } catch {}
            console.error(`[rounds] ledger ${this.file} unreadable (${(e as Error).message}); kept as ${aside}; this session refuses rounds`)
            return null
        }
    }

    /** write + fsync + rename: "received" is on disk before the CLI acts. */
    private save(): void {
        if (this.broken) return
        const tmp = `${this.file}.tmp`
        const fd = openSync(tmp, 'w')
        try {
            writeSync(fd, JSON.stringify(this.entries))
            fsyncSync(fd)
        } finally {
            closeSync(fd)
        }
        renameSync(tmp, this.file)
    }

    receive(round: InjectRound, now: number): RoundLedgerState | null {
        if (this.broken) return 'failed'
        const prev = this.entries[round.roundId]
        if (prev) return prev.state
        this.entries[round.roundId] = { state: 'received', bindingVersion: round.bindingVersion, at: now }
        this.save()
        return null
    }

    mark(roundId: string, state: 'running' | 'done' | 'failed', now: number): void {
        const prev = this.entries[roundId]
        if (!prev) return
        this.unsettled.delete(roundId)
        if (prev.state === 'done' || prev.state === 'failed') return // terminal
        this.entries[roundId] = { ...prev, state, at: now }
        this.save()
    }

    get(roundId: string): RoundLedgerState {
        if (this.broken) return 'failed' // never 'unknown': the hub would read that as "never ran"
        return this.entries[roundId]?.state ?? 'unknown'
    }

    leftOver(roundId: string): boolean {
        return this.unsettled.has(roundId)
    }

    bindingVersion(roundId: string): number | null {
        return this.entries[roundId]?.bindingVersion ?? null
    }

    prune(now: number): number {
        let n = 0
        for (const [id, e] of Object.entries(this.entries)) {
            // An unsettled round (received / running) is kept: it is the only proof the round reached this CLI.
            if (now - e.at > ROUND_LEDGER_TTL_MS && e.state !== 'received' && e.state !== 'running') {
                delete this.entries[id]
                n++
            }
        }
        if (n > 0) this.save()
        return n
    }
}
