/** The backup as the hub sees it: the daily time, the process that does the work, the settings for the page, and the word to the user. */
import { identityToRecipient } from 'age-encryption'
import { endpointOf, makeKey, missingFor, readConfig, readCredentials, readKey, tidyStorage, writeConfig, writeCredentials, type BackupConfig, type Credentials, type GithubConfig, type Storage } from './config'
import { BackupError } from './errors'
import { DailyJob, type JobHost } from './daily'
import { mustBePrivate, repoOf, type GithubLast, type GithubPlace } from './github'
import type { AnyLast, JobState, LastRun } from './state'

/** How a job stands, for the page. */
export interface JobView<L extends AnyLast> {
    next: number | null
    running: { startedAt: number; step: string; done?: number; total?: number } | null
    last: L | null
    fail: { at: number; message: string } | null
}
/** What the page shows. No secret in it: of the access key and the token only the last 4. */
export interface BackupView extends JobView<LastRun> {
    enabled: boolean; storage: Storage; at: string; timeZone: string
    attachments: BackupConfig['attachments']; database: boolean; memory: boolean; keepDatabaseDays: number; keepMemoryDays: number
    accessKeyId: string | null; secretAccessKey: string | null
    key: { made: boolean; savedAt: number | null; publicKey: string | null }
    missing: string[]
    github: JobView<GithubLast> & Pick<GithubConfig, 'enabled' | 'repo' | 'login'> & { token: string | null; missing: string[] }
}
export interface BackupPatch extends Partial<Omit<BackupConfig, 'storage' | 'armedAt' | 'keySavedAt' | 'github'>> {
    storage?: Partial<Storage>; accessKeyId?: string; secretAccessKey?: string; keySaved?: true
    github?: Partial<Pick<GithubConfig, 'enabled' | 'repo' | 'login'>>; githubToken?: string
}

const viewOf = <L extends AnyLast>(s: JobState<L>, next: number | null): JobView<L> => ({
    next, last: s.last ?? null, fail: s.fail ? { at: s.fail.at, message: s.fail.message } : null,
    running: s.running ? { startedAt: s.running.startedAt, step: s.running.step, ...(s.running.total ? { done: s.running.done, total: s.running.total } : {}) } : null,
})
const missingForGithub = (g: GithubConfig, k: Partial<Credentials>): string[] => [g.repo ? '' : '仓库', g.login === 'git' || k.githubToken ? '' : 'GitHub 令牌'].filter(Boolean)

const tail = (v?: string) => (v ? v.slice(-4) : null)

export type News = { job: 'backup' | 'github'; title: string; detail: string }
export interface KeeperOptions extends JobHost {
    tell?: (news: News) => void
    settled?: (job: News['job']) => void
    /** For the tests. */ github?: GithubPlace
}

export class BackupKeeper {
    private readonly now: () => number
    private readonly main: DailyJob<LastRun>
    private readonly text: DailyJob<GithubLast>
    constructor(private readonly o: KeeperOptions) {
        this.now = o.now ?? Date.now
        const dir = o.dataDir, config = () => readConfig(dir)
        const news = (job: News['job'], title: string) => ({ failed: (detail: string) => o.tell?.({ job, title, detail }), settled: () => o.settled?.(job) })
        this.main = new DailyJob(o, { name: 'backup', noun: '备份', args: ['run'], daily: config, missing: () => missingFor(config(), readCredentials(dir), !!readKey(dir)), ...news('backup', '备份没做成') })
        this.text = new DailyJob(o, { name: 'github', noun: '备份', args: ['github'], daily: () => ({ ...config().github, at: config().at }), missing: () => missingForGithub(config().github, readCredentials(dir)), ...news('github', '报告正文没推到 GitHub') })
    }

    async view(): Promise<BackupView> {
        const { dataDir } = this.o, c = readConfig(dataDir), k = readCredentials(dataDir), key = readKey(dataDir), g = c.github
        return {
            enabled: c.enabled, storage: c.storage, at: c.at, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            attachments: c.attachments, database: c.database, memory: c.memory, keepDatabaseDays: c.keepDatabaseDays, keepMemoryDays: c.keepMemoryDays,
            accessKeyId: tail(k.accessKeyId), secretAccessKey: tail(k.secretAccessKey),
            key: { made: !!key, savedAt: (key && c.keySavedAt) || null, publicKey: key ? await identityToRecipient(key) : null },
            missing: missingFor(c, k, !!key),
            ...viewOf(this.main.state(), this.main.next()),
            github: { enabled: g.enabled, repo: g.repo, login: g.login, token: tail(k.githubToken), missing: missingForGithub(g, k), ...viewOf(this.text.state(), this.text.next()) },
        }
    }

    async change(p: BackupPatch): Promise<void> {
        const { dataDir } = this.o, was = readConfig(dataDir), { accessKeyId, secretAccessKey, githubToken, keySaved, storage, github, ...rest } = p
        const next: BackupConfig = { ...was, ...rest, storage: tidyStorage({ ...was.storage, ...storage }), github: { ...was.github, ...github } }
        if (keySaved) { if (!readKey(dataDir)) throw new BackupError('config', '还没有加密密钥'); next.keySavedAt = this.now() }
        if (!next.database && !next.memory && next.enabled) throw new BackupError('config', '数据库和记忆至少备一样')
        const place = (s: Storage) => [endpointOf(s), s.bucket, s.folder].join(' '), moved = place(next.storage) !== place(was.storage), now = this.now()
        if ((p.enabled && !was.enabled) || next.at !== was.at || moved) next.armedAt = now
        const g = next.github, otherRepo = g.repo !== was.github.repo
        if (otherRepo && g.repo) repoOf(g.repo)
        if ((g.enabled && !was.github.enabled) || next.at !== was.at || otherRepo) g.armedAt = now
        const secret: Partial<Credentials> = { ...(accessKeyId ? { accessKeyId: accessKeyId.trim() } : {}), ...(secretAccessKey ? { secretAccessKey: secretAccessKey.trim() } : {}), ...(githubToken ? { githubToken: githubToken.trim() } : {}) }
        const all = { ...readCredentials(dataDir), ...secret }
        if (next.enabled) {
            const missing = missingFor(next, all, !!readKey(dataDir))
            if (missing.length) throw new BackupError('config', `还没填全：${missing.join('，')}`)
        }
        if (g.enabled && (github || githubToken)) {
            const missing = missingForGithub(g, all)
            if (missing.length) throw new BackupError('config', `还没填全：${missing.join('，')}`)
            // The text goes there in the clear: a repository that others can read is refused before it is turned on.
            await mustBePrivate(g, all.githubToken, this.o.github)
        }
        if (Object.keys(secret).length) writeCredentials(dataDir, secret)
        writeConfig(dataDir, next)
        if (moved) this.main.forget()
        if (otherRepo) this.text.forget()
    }

    /** Starts a run and does not wait for it. */
    run(job: News['job'] = 'backup'): void {
        if (this.main.busy || this.text.busy) throw new BackupError('busy', '已经有一次备份在做了')
        ;(job === 'github' ? this.text : this.main).run()
    }

    /** Called with every tick of the hub. Never two at once. */
    tick(now: number): void {
        this.main.tick(now, () => !this.text.busy)
        this.text.tick(now, () => !this.main.busy)
    }

    /** The key in full. The first time it is made; after that only when the user confirmed. */
    async key(confirmed: boolean): Promise<{ key: string; created: boolean }> {
        if (readKey(this.o.dataDir) && !confirmed) throw new BackupError('config', '要先确认，才能再看一次')
        const { identity, created } = await makeKey(this.o.dataDir)
        return { key: identity, created }
    }

    async test(): Promise<void> {
        const missing = missingFor(readConfig(this.o.dataDir), readCredentials(this.o.dataDir), true).filter((m) => m !== '加密密钥')
        if (missing.length) throw new BackupError('config', `还没填全：${missing.join('，')}`)
        const { code, said } = await this.start(['test']).ended
        if (code !== 0) throw new BackupError('storage', said || '没试成')
    }

    private start(args: string[]) { return this.main.start(args) }
}
