/**
 * The cleanup in a process of its own, and for a person in a terminal: `matemind hub cleanup …`, from the source
 * `bun hub/src/cleanup/main.ts …`.
 */
import { Database } from 'bun:sqlite'
import { homedir, setPriority } from 'node:os'
import { asBackupError, BackupError } from '../backup/errors'
import { openToRead, placesOf } from '../backup/sources'
import { runJob } from '../backup/state'
import { readCleanup, sinceOf } from './config'
import { bringBack } from './keeper'
import { runCleanup, type CleanupLast } from './run'
import { listTrash, reportsDirOf, type Trashed } from './trash'

const HELP = `matemind hub cleanup list                       which attachments of temporary reports are due. Moves nothing
matemind hub cleanup run                        as every day: with the cleanup turned on, files that are due go aside for 7 days
matemind hub cleanup trash                      what is aside now
matemind hub cleanup restore <report id> | all  bring files back from there; they are not cleaned again
`
const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`)

export async function cleanupJob(args: string[]): Promise<number> {
    process.umask(0o077)
    try {
        const [command, id] = args, at = placesOf(process.env, homedir())
        if (!command || command === 'help') { console.log(HELP); return 0 }
        if (command === 'trash') {
            const all = listTrash(reportsDirOf(at.dataDir)), of = new Map<string, Trashed[]>()
            for (const t of all) of.set(t.report, [...(of.get(t.report) ?? []), t])
            console.log(all.length ? [...of].map(([r, f]) => `${r}  ${f.length} 个，${gb(f.reduce((n, x) => n + x.size, 0))}，${new Date(Math.min(...f.map((x) => x.at))).toLocaleDateString('sv-SE')} 移来的`).join('\n') : '回收区是空的')
            return 0
        }
        if (command === 'restore') {
            if (!id) throw new BackupError('config', `要写恢复哪份报告，或者 all\n\n${HELP}`)
            const n = bringBack(at.dataDir, id === 'all' ? 'all' : [id])
            console.log(n ? `放回了 ${n} 个文件，以后不再清理` : '回收区里没有它的文件')
            return n ? 0 : 1
        }
        if (command !== 'list' && command !== 'run') throw new BackupError('config', `没有这个命令：${command}\n\n${HELP}`)
        try { setPriority(15) } catch { /* not allowed here */ }
        const c = readCleanup(at.dataDir), move = command === 'run' && c.on
        const last = await runJob<CleanupLast>(at.dataDir, 'cleanup', async () => {
            const db = move ? new Database(at.dbPath, { readwrite: true, create: false }) : openToRead(at.dbPath)
            db.exec('PRAGMA busy_timeout = 30000')
            db.exec('PRAGMA foreign_keys = ON')
            try { return runCleanup({ db, dataDir: at.dataDir, days: c.days, since: sinceOf(c), kept: c.kept, move }) } finally { db.close() }
        })
        console.log([
            `满 ${last.days} 天的临时附件：${last.reports} 份报告，${last.files} 个文件，${gb(last.bytes)}`,
            last.moved ? `这次移进回收区 ${last.aside} 个，删掉 ${last.deleted} 个，放回 ${last.back} 个` : `只出清单，没有动文件${last.back ? `；从回收区放回 ${last.back} 个` : ''}`,
            ...(last.since === null ? [] : [`${new Date(last.since).toLocaleString('sv-SE')} 以前的报告不清理`]),
            `没算进来：链接还开着 ${last.spared.linked} 个，别的报告在用 ${last.spared.quoted} 个，恢复过 ${last.spared.kept} 个，本机没有文件 ${last.spared.missing} 个`, `清单：${last.list}`,
        ].join('\n'))
        return 0
    } catch (e) {
        console.error(`没办成：${asBackupError(e).message}`)
        return 1
    }
}
