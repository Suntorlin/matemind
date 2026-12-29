/**
 * How the runs of a job went: <MATEMIND_HOME>/backup/state.json for the backup, another name
 * for another job. Written by the
 * process of the job while it runs, else by the hub.
 */
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { backupDir, writePrivate } from './config'
import { asBackupError, BackupError, type BackupErrorCode } from './errors'

export type BackupStep = 'check' | 'database' | 'files' | 'memory' | 'finish'
/** The jobs that run once a day in a process of their own. */
export type JobName = 'backup' | 'github' | 'cleanup'
export interface LastRun {
    run: string; startedAt: number; endedAt: number
    /** Bytes and files sent by this run, and all that lies in the storage now. */
    sent: number; sentFiles: number; stored: number
    /** Files the database names or a folder holds, and that could not be read here. */ unread: number
}
export interface JobState<Last extends { startedAt: number; endedAt: number }> {
    running?: { pid: number; startedAt: number; step: string; done?: number; total?: number }
    last?: Last
    /** The newest failure. It goes when a run ends well. */
    fail?: { at: number; code: BackupErrorCode; message: string; again: boolean }
    /** Runs that failed one after the other, and the start of the newest try. */
    fails: number
    triedAt?: number
}
export type BackupState = JobState<LastRun>
export type AnyLast = { startedAt: number; endedAt: number }

const dirOf = (dataDir: string, job: JobName) => (job === 'cleanup' ? join(dataDir, 'cleanup') : backupDir(dataDir))
const file = (dataDir: string, job: JobName) => join(dirOf(dataDir, job), job === 'github' ? 'github.json' : 'state.json')
export function readState<L extends AnyLast = LastRun>(dataDir: string, job: JobName = 'backup'): JobState<L> {
    try { return { fails: 0, ...(JSON.parse(readFileSync(file(dataDir, job), 'utf8')) as object) } } catch { return { fails: 0 } }
}
export function writeState<L extends AnyLast = LastRun>(dataDir: string, state: JobState<L>, job: JobName = 'backup'): void {
    mkdirSync(dirOf(dataDir, job), { recursive: true, mode: 0o700 })
    writePrivate(file(dataDir, job), JSON.stringify(state))
}

/** No run takes so long. After it a run counts as hung, and a process with its number as another one. */
export const LONGEST_MS = 12 * 3_600_000

export const alive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true } catch (e) { return (e as { code?: string }).code === 'EPERM' }
}

/** One run at a time, also when one was started by hand in a terminal. A lock whose process is gone does not count. */
export function takeLock(dataDir: string, job: JobName = 'backup'): () => void {
    const lock = join(dirOf(dataDir, job), job === 'github' ? 'github.lock' : 'run.lock'), mine = `${lock}.${process.pid}`
    mkdirSync(dirOf(dataDir, job), { recursive: true, mode: 0o700 })
    writeFileSync(mine, String(process.pid), { mode: 0o600 })
    try {
        for (let n = 0; n < 2; n += 1) {
            try { linkSync(mine, lock); return () => rmSync(lock, { force: true }) } catch (e) { if ((e as { code?: string }).code !== 'EEXIST') throw e }
            const pid = existsSync(lock) && Date.now() - statSync(lock).mtimeMs < LONGEST_MS ? Number(readFileSync(lock, 'utf8')) : 0
            if (pid && pid !== process.pid && alive(pid)) break
            rmSync(lock, { force: true })
        }
    } finally { rmSync(mine, { force: true }) }
    throw new BackupError('busy', `已经有一次${job === 'cleanup' ? '清理' : '备份'}在做了`)
}

/**
 * One run of a job in its own process: the lock, the state that the page reads, and how it ended. `work` gives what the
 * page shows as the last good run.
 */
export async function runJob<L extends AnyLast>(dataDir: string, job: JobName, work: (step: (name: string, done?: number, total?: number) => void) => Promise<L>): Promise<L> {
    const release = takeLock(dataDir, job), startedAt = Date.now(), was = readState<L>(dataDir, job)
    let told = 0, now = ''
    const step = (name: string, done?: number, total?: number) => {
        if (name === now && Date.now() - told < 1000) return
        told = Date.now(); now = name
        writeState<L>(dataDir, { ...was, triedAt: startedAt, running: { pid: process.pid, startedAt, step: name, ...(total ? { done, total } : {}) } }, job)
    }
    try {
        step('check')
        const last = await work(step)
        writeState<L>(dataDir, { last, fails: 0, triedAt: startedAt }, job)
        return last
    } catch (e) {
        const err = asBackupError(e)
        writeState<L>(dataDir, { ...(was.last ? { last: was.last } : {}), fails: was.fails + 1, triedAt: startedAt, fail: { at: Date.now(), code: err.code, message: err.message, again: err.again } }, job)
        throw err
    } finally { release() }
}
