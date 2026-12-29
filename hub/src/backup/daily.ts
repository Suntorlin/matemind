/** A job that runs once a day in a process of its own: when it is due, the process, the tries, and the word to the user. */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isBunCompiled } from '../utils/bunCompiled'
import { BackupError } from './errors'
import { alive, LONGEST_MS, readState, writeState, type AnyLast, type JobName, type JobState } from './state'

/** Rest before the second and the third try of a day. After the third the user hears of it. */
export const RETRY_MS = [10 * 60_000, 30 * 60_000]
const LOOK_EVERY_MS = 30_000

/** The newest moment at or before `now` when the clock of this machine showed `at`. */
export function slotBefore(now: number, at: string): number {
    const [h, m] = at.split(':').map(Number), d = new Date(now)
    d.setHours(h!, m!, 0, 0)
    if (d.getTime() > now) { d.setDate(d.getDate() - 1); d.setHours(h!, m!, 0, 0) }
    return d.getTime()
}
export function slotAfter(now: number, at: string): number {
    const d = new Date(slotBefore(now, at)), [h, m] = at.split(':').map(Number)
    d.setDate(d.getDate() + 1); d.setHours(h!, m!, 0, 0)
    return d.getTime()
}

export interface Daily { enabled: boolean; at: string; /** From when the time counts. */ armedAt: number }

/** When the next run starts, or null when none will. A time in the past: now. */
export function nextRun(c: Daily, s: JobState<AnyLast>, now: number): number | null {
    if (!c.enabled) return null
    const slot = slotBefore(now, c.at), after = slotAfter(now, c.at)
    if (slot <= c.armedAt || (s.last && s.last.startedAt >= slot)) return after
    // Not tried since the time of today: the machine may have been off then.
    if (!s.triedAt || s.triedAt < slot) return slot
    // Tried and failed.
    if (!s.fail || !s.fail.again || s.fails > RETRY_MS.length) return after
    return Math.min(s.fail.at + RETRY_MS[Math.max(0, s.fails - 1)]!, after)
}

export interface JobHost {
    dataDir: string
    /** Starts the process and gives how it ended. Set by the tests. */
    start?: (args: string[]) => { pid: number; ended: Promise<{ code: number; said: string }> }
    kill?: (pid: number) => void
    now?: () => number
    /** Off: a copy of an instance must not write into the storage of the first one. */ mayRun?: boolean
}
export interface JobSpec {
    name: JobName
    /** What it does, in a word for the user. */ noun: '备份' | '清理'
    /** Arguments of its process. */ args: string[]
    daily: () => Daily
    /** What is still missing before it can run. */ missing: () => string[]
    /** It failed, and no further try comes today. */ failed: (why: string) => void
    settled: () => void
}

export class DailyJob<L extends AnyLast> {
    private looked = 0
    private child: number | null = null
    private readonly now: () => number
    constructor(private readonly host: JobHost, private readonly spec: JobSpec) { this.now = host.now ?? Date.now }

    get busy(): boolean { return this.child !== null || !!this.state().running }
    next(): number | null { return this.host.mayRun === false ? null : nextRun(this.spec.daily(), this.state(), this.now()) }

    /** Starts a run and does not wait for it. */
    run(args = this.spec.args): void {
        const { dataDir } = this.host, { name, noun } = this.spec
        if (this.host.mayRun === false) throw new BackupError('config', `这个实例关着对外发送，不${noun}`)
        const missing = this.spec.missing()
        if (missing.length) throw new BackupError('config', `还没填全：${missing.join('，')}`)
        if (this.busy) throw new BackupError('busy', `已经有一次${noun}在做了`)
        const { pid, ended } = this.start(args)
        this.child = pid
        // Until the process writes for itself; so the page shows it at once.
        writeState(dataDir, { ...readState<L>(dataDir, name), triedAt: this.now(), running: { pid, startedAt: this.now(), step: 'check' } }, name)
        void ended.then(() => { this.child = null; this.report() }).catch((e: unknown) => { this.child = null; console.error(`[${name}]`, e instanceof Error ? e.message : e) })
    }

    /** Called with every tick of the hub. clear: false while another job runs; then this one waits for it. */
    tick(now: number, clear: () => boolean = () => true): void {
        const { dataDir } = this.host, { name } = this.spec
        if (now - this.looked < LOOK_EVERY_MS || this.host.mayRun === false) return
        this.looked = now
        try {
            if (this.child) {
                // It hangs: ended here, it counts as cut off, and the user hears of it like of any other failure.
                const r = readState(dataDir, name).running
                if (r && now - r.startedAt > LONGEST_MS) (this.host.kill ?? ((pid: number) => process.kill(pid, 'SIGKILL')))(this.child)
                return
            }
            const c = this.spec.daily()
            if (!c.enabled) return
            const s = this.state(), next = nextRun(c, s, now)
            if (s.running || next === null || next > now) return
            if (!clear()) { this.looked = 0; return }
            // The tries are counted for each day.
            if (s.fails && (s.triedAt ?? 0) < slotBefore(now, c.at)) writeState(dataDir, { ...s, fails: 0 }, name)
            this.run()
        } catch (e) { console.error(`[${name}]`, e instanceof Error ? e.message : e) }
    }

    /** The state, with a run that was cut off (the hub was started again, the machine went off) told as such. */
    state(): JobState<L> {
        const { dataDir } = this.host, { name } = this.spec, s = readState<L>(dataDir, name)
        if (!s.running || s.running.pid === this.child || (alive(s.running.pid) && this.now() - s.running.startedAt < LONGEST_MS)) return s
        const { running, ...rest } = s
        const next: JobState<L> = { ...rest, fails: s.fails + 1, triedAt: running.startedAt, fail: { at: this.now(), code: 'interrupted', message: `${this.spec.noun}做到一半停了，可能是后台重启过`, again: true } }
        writeState(dataDir, next, name)
        return next
    }

    /** Another place: what was said about the old one is not true there. */
    forget(): void { if (!this.state().running) writeState(this.host.dataDir, { fails: 0 }, this.spec.name) }

    /** After a run: the user hears of a failure when no further try comes today, and the notice goes when a run ends well. */
    private report(): void {
        const s = this.state()
        if (!s.fail) { this.spec.settled(); return }
        const c = this.spec.daily(), now = this.now(), next = nextRun(c, s, now)
        if (c.enabled && next !== null && next < slotAfter(now, c.at)) return
        const last = s.last ? `上次成功是 ${new Date(s.last.endedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : '还没有成功过'
        this.spec.failed(`${s.fail.message}。${s.fails > 1 ? `试了 ${s.fails} 次。` : ''}${last}`)
    }

    start(args: string[]) { return (this.host.start ?? startJob(this.host.dataDir, this.spec.name === 'cleanup' ? 'cleanup' : 'backup'))(args) }
}

/** The process of a job: this program again, with "backup" or "cleanup". The keys are not among its arguments; it reads them from their files. */
const startJob = (dataDir: string, kind: 'backup' | 'cleanup') => (args: string[]) => {
    const command = isBunCompiled() ? [process.execPath, 'hub', kind, ...args] : [process.execPath, join(import.meta.dir, '..', kind, 'main.ts'), ...args]
    // AWS_… and S3_… of the shell would be taken by the S3 client for what is not set.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(AWS|S3|MATEMIND_BACKUP)_/.test(k)))
    const p = Bun.spawn(command, { env: { ...env, HOME: env.HOME ?? homedir(), MATEMIND_HOME: dataDir }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
    const ended = Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]).then(([code, , err]) => ({ code, said: err.trim().split('\n')[0]!.replace(/^没办成：/, '').slice(0, 300) }))
    return { pid: p.pid, ended }
}
