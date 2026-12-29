/** The cleanup as the hub sees it: once a day the process, the settings and what is aside for the page, and the way back. */
import type { Database } from 'bun:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import { DailyJob, type JobHost } from '../backup/daily'
import { BackupError } from '../backup/errors'
import { readCleanup, sinceOf, writeCleanup } from './config'
import { ASIDE_MS, type CleanupLast, type ListedReport, type ListFile } from './run'
import { listTrash, putBack, reportsDirOf } from './trash'

/** After the backup of the default time, so that what goes aside was in it (with 全部). */
const AT = '05:30'
/** Reports the page lists. The file has them all. */
const SHOWN = 100

export interface AsideReport extends ListedReport { /** When the first of its files is deleted. */ goesAt: number }
export interface CleanupView {
    on: boolean; days: number; /** Reports made before this are never cleaned. */ since: number | null
    running: boolean
    next: number | null
    last: CleanupLast | null
    fail: { at: number; message: string } | null
    /** What the last list has, the largest first. Empty after a run that moved them. */ due: ListedReport[]
    aside: { files: number; bytes: number; reports: AsideReport[] }
}
export interface CleanupKeeperOptions extends JobHost { db: Database; tell?: (news: { title: string; detail: string }) => void; settled?: () => void }

/** Files come back from the trash, and their reports are not cleaned again. Returns the number of files. */
export function bringBack(dataDir: string, which: readonly string[] | 'all'): number {
    const dir = reportsDirOf(dataDir), done = new Set<string>()
    let n = 0
    for (const t of listTrash(dir)) if ((which === 'all' || which.includes(t.report)) && putBack(dir, t)) { n += 1; done.add(t.report) }
    if (n) { const c = readCleanup(dataDir); writeCleanup(dataDir, { ...c, kept: [...new Set([...c.kept, ...done])] }) }
    return n
}

export class CleanupKeeper {
    private readonly job: DailyJob<CleanupLast>
    constructor(private readonly o: CleanupKeeperOptions) {
        this.job = new DailyJob(o, {
            name: 'cleanup', noun: '清理', args: ['run'],
            // Also while it is off: then the run makes the list only.
            daily: () => ({ enabled: true, at: AT, armedAt: 0 }), missing: () => [],
            failed: (detail) => o.tell?.({ title: '临时附件没清理成', detail }), settled: () => o.settled?.(),
        })
    }

    view(): CleanupView {
        const { dataDir, db } = this.o, c = readCleanup(dataDir), s = this.job.state(), all = listTrash(reportsDirOf(dataDir)), aside = new Map<string, AsideReport>()
        for (const t of all) {
            const r = aside.get(t.report) ?? { report: t.report, title: '', updatedAt: 0, files: 0, bytes: 0, goesAt: Infinity }
            r.files += 1; r.bytes += t.size; r.goesAt = Math.min(r.goesAt, t.at + ASIDE_MS)
            aside.set(t.report, r)
        }
        for (const r of aside.values()) { const row = db.query('SELECT title, updated_at AS at FROM reports WHERE id = ?').get(r.report) as { title: string; at: number } | null; if (row) { r.title = row.title; r.updatedAt = row.at } }
        return {
            on: c.on, days: c.days, since: sinceOf(c), running: !!s.running, next: this.job.next(), last: s.last ?? null, fail: s.fail ? { at: s.fail.at, message: s.fail.message } : null,
            due: s.last && !s.last.moved ? listed(s.last.list) : [],
            aside: { files: all.length, bytes: all.reduce((n, t) => n + t.size, 0), reports: [...aside.values()].sort((a, b) => a.goesAt - b.goesAt || b.bytes - a.bytes).slice(0, SHOWN) },
        }
    }

    change(p: { on?: boolean; days?: number }): void {
        const { dataDir } = this.o, was = readCleanup(dataDir), next = { ...was, ...p }
        // Somebody has to be able to look before files move.
        const last = this.job.state().last
        if (next.on && !was.on && (last?.days !== next.days || last.moved || (last.since ?? null) !== sinceOf(next))) throw new BackupError('config', `先出一份满 ${next.days} 天的清单，看过再打开`)
        writeCleanup(dataDir, next)
        if (next.days !== was.days || (was.on && !next.on)) this.list()
    }

    /** The list anew. Never moves a file. */
    list(): void { this.job.run(['list']) }
    restore(which: readonly string[] | 'all'): number {
        if (this.job.busy) throw new BackupError('busy', '正在清理，过一会儿再试')
        return bringBack(this.o.dataDir, which)
    }
    tick(now: number): void { this.job.tick(now) }
}

function listed(path: string): ListedReport[] {
    if (!existsSync(path)) return []
    try { return (JSON.parse(readFileSync(path, 'utf8')) as ListFile).reports.slice(0, SHOWN).map(({ names: _names, ...r }) => r) } catch { return [] }
}
