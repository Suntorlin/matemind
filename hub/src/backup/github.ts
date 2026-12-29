/**
 * A copy of the text of every report in a private GitHub repository of the user: one markdown file a report, one commit a
 * day. No attachments, pages, database, memory or homes. The text is in the clear there, so before each push the
 * repository must be private, and a text with a key or a password in it stays here and is named to the user.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { backupDir, type GithubConfig } from './config'
import { BackupError } from './errors'
import { secretsIn } from './secrets'
import { openToRead } from './sources'

export interface Held { id: string; title: string; why: string; line: number }
export interface GithubLast {
    startedAt: number; endedAt: number
    /** null: nothing had changed. */ commit: string | null
    added: number; changed: number; /** Reports in the repository. */ total: number
    /** Reports that stay here, because their text looks like it has a key in it. */ held: Held[]
}
export interface Repo { owner: string; name: string; ssh: boolean }

const PART = '[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?'
/** owner/name, the address of its page, or what 「git clone」 takes. Only github.com. */
export function repoOf(text: string): Repo {
    const m = new RegExp(`^(?:(https?://(?:www\\.)?github\\.com/|git@github\\.com:|ssh://git@github\\.com/))?(${PART})/(${PART}?)(?:\\.git)?/?$`).exec(text.trim())
    if (!m) throw new BackupError('config', '仓库这样写：你的名字/仓库名，或者粘贴它在 GitHub 上的网址')
    return { owner: m[2]!, name: m[3]!.replace(/\.git$/, ''), ssh: !!m[1] && !m[1].startsWith('http') }
}

/** Where GitHub is. The tests put a page and a bare repository of their own here. */
export interface GithubPlace { api: string; remote: (r: Repo) => string }
export const GITHUB: GithubPlace = { api: 'https://api.github.com', remote: (r) => (r.ssh ? `git@github.com:${r.owner}/${r.name}.git` : `https://github.com/${r.owner}/${r.name}.git`) }

const PUBLIC = () => new BackupError('permission', '这个仓库是公开的，正文会被所有人看到，所以不推。先在 GitHub 上把它改成私有')

/** Throws unless the repository is private. Asked before each push: a repository can be opened to all at any time. */
export async function mustBePrivate(c: GithubConfig, token: string | undefined, place = GITHUB): Promise<void> {
    const r = repoOf(c.repo), withToken = c.login === 'token'
    if (withToken && !token) throw new BackupError('config', '还没填 GitHub 令牌')
    let res: Response
    try {
        res = await fetch(`${place.api}/repos/${r.owner}/${r.name}`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'matemind-backup', ...(withToken ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(30_000) })
    } catch { throw new BackupError('offline', '连不上 GitHub', true) }
    const body = (await res.json().catch(() => null)) as { private?: unknown; visibility?: unknown; permissions?: { push?: unknown } } | null
    if (res.status === 200 && body) {
        if (body.private !== true) throw PUBLIC()
        if (typeof body.visibility === 'string' && body.visibility !== 'private') throw new BackupError('permission', '这个仓库公司里的人都能看，所以不推。先改成私有')
        if (body.permissions && body.permissions.push !== true) throw new BackupError('permission', '这个令牌只能看，不能推送。要给它这个仓库的内容读写权限')
        return
    }
    if (res.status === 401) throw new BackupError('login', 'GitHub 令牌不对，或者过期了')
    // Without a token: whoever is not signed in does not see it. That it is there at all, the fetch right after shows.
    if (res.status === 404 && !withToken) return
    if (res.status === 404) throw new BackupError('bucket', '没有这个仓库，或者这个令牌看不到它')
    throw new BackupError('storage', `GitHub 没说清这个仓库是不是私有的，这次不推（${res.status}）`, true)
}

type Git = (args: string[], opts?: { ok?: boolean }) => Promise<{ code: number; out: string; err: string }>
/** git for one folder. token: only with it, and not with what this machine has; it goes in by the environment, not by a command line or a file. */
function gitIn(dir: string, c: GithubConfig, token: string | undefined): Git {
    const conf: [string, string][] = [['core.hooksPath', '/dev/null'], ['core.symlinks', 'false'], ['core.quotePath', 'false'], ['commit.gpgSign', 'false'], ['gc.auto', '0'], ['user.name', 'Matemind'], ['user.email', 'noreply@matemind.ai']]
    if (c.login === 'token') conf.push(['credential.helper', ''], ['http.https://github.com/.extraheader', `Authorization: Basic ${Buffer.from(`x-access-token:${token ?? ''}`).toString('base64')}`])
    const env: Record<string, string | undefined> = {
        ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes',
        ...(c.login === 'token' ? { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } : {}),
        GIT_CONFIG_COUNT: String(conf.length), ...Object.fromEntries(conf.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])),
    }
    return async (args, opts = {}) => {
        let p
        try { p = Bun.spawn(['git', ...args], { cwd: dir, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: 20 * 60_000 }) } catch { throw new BackupError('config', '这台机器上没有 git') }
        const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()])
        if (code !== 0 && !opts.ok) throw gitSaid(err)
        return { code, out, err }
    }
}
/** The reason in our words. What git says can repeat an address, so it is not passed on. */
function gitSaid(err: string): BackupError {
    if (/could not resolve host|failed to connect|timed out|connection (?:reset|refused)|unable to access.*(?:SSL|HTTP 5)/i.test(err)) return new BackupError('offline', '连不上 GitHub', true)
    if (/authentication failed|permission denied|could not read username|\b403\b|invalid username/i.test(err)) return new BackupError('login', 'GitHub 不让推送。看看登录方式，和对这个仓库有没有写权限')
    if (/repository .*not found|does not appear to be a git repository|\b404\b/i.test(err)) return new BackupError('bucket', '没有这个仓库，或者现在的登录看不到它')
    if (/protected branch|GH00\d|GH013|rule violations|declined/i.test(err)) return new BackupError('permission', 'GitHub 按这个仓库的规则拒绝了推送。看看它的分支保护')
    return new BackupError('storage', '推送到 GitHub 没成功', true)
}

const FOLDER = 'reports'
/** Enough of the id to tell two reports apart, at the end of the file name. */
const MARK = 13
const markOf = (id: string) => id.replace(/[^\w-]/g, '').slice(0, MARK).padStart(MARK, '0')
export function fileOf(r: { id: string; title: string; created_at: number }): string {
    const d = new Date(r.created_at), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const name = [...r.title.normalize('NFC').replace(/[\\/:*?"<>|#%\p{C}\s]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '')].slice(0, 50).join('')
    return `${FOLDER}/${day.slice(0, 7)}/${[day, name, markOf(r.id)].filter(Boolean).join('-')}.md`
}

export interface PushOptions { dataDir: string; dbPath: string; config: GithubConfig; token?: string; now?: Date; place?: GithubPlace; onStep?: (step: string, done?: number, total?: number) => void }

export async function pushReports(o: PushOptions): Promise<GithubLast> {
    const place = o.place ?? GITHUB, now = o.now ?? new Date(), step = o.onStep ?? (() => {}), repo = repoOf(o.config.repo), remote = place.remote(repo)
    step('check')
    await mustBePrivate(o.config, o.token, place)
    // Our own copy, made from the repository each time. Nobody works in it.
    const dir = join(backupDir(o.dataDir), 'github', `${repo.owner}--${repo.name}`), git = gitIn(dir, o.config, o.token)
    if (!existsSync(join(dir, '.git'))) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true, mode: 0o700 }); await git(['init', '-q']) }
    const head = await git(['ls-remote', '--symref', remote, 'HEAD']), branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(head.out)?.[1] ?? 'main'
    const last: GithubLast = { startedAt: now.getTime(), endedAt: 0, commit: null, added: 0, changed: 0, total: 0, held: [] }

    // Twice at most: somebody else may push in between. Never by force.
    for (let n = 0; ; n += 1) {
        const there = await git(['ls-remote', remote, `refs/heads/${branch}`])
        if (there.out.trim()) {
            await git(['fetch', '-q', '--depth=1', remote, `refs/heads/${branch}`])
            await git(['checkout', '-q', '-f', '-B', 'work', 'FETCH_HEAD'])
            await git(['clean', '-qffdx'])
        } else {
            await git(['checkout', '-q', '-f', '--orphan', `new-${now.getTime()}-${n}`])
            await git(['rm', '-rqf', '--cached', '.'], { ok: true })
            await git(['clean', '-qffdx'])
        }
        Object.assign(last, write(o, dir, step))
        await git(['add', '-A', '--', FOLDER], { ok: last.total === 0 })
        const staged = await git(['diff', '--cached', '--quiet'], { ok: true })
        if (staged.code === 0) break
        const day = now.toLocaleDateString('sv-SE')
        await git(['commit', '-q', '-m', `Matemind 报告 ${day}：新增 ${last.added}，更新 ${last.changed}`])
        step('push')
        // Asked again right before it leaves: writing the files took a while.
        await mustBePrivate(o.config, o.token, place)
        const pushed = await git(['push', '-q', remote, `HEAD:refs/heads/${branch}`], { ok: true })
        if (pushed.code === 0) { last.commit = (await git(['rev-parse', 'HEAD'])).out.trim(); break }
        if (n || !/non-fast-forward|fetch first|stale info|cannot lock ref/i.test(pushed.err)) throw gitSaid(pushed.err)
    }
    return { ...last, endedAt: o.now ? now.getTime() : Date.now() }
}

/** Writes what is new or changed. A report that was deleted here stays in the repository. */
function write(o: PushOptions, dir: string, step: NonNullable<PushOptions['onStep']>): Pick<GithubLast, 'added' | 'changed' | 'total' | 'held'> {
    const have = new Map<string, string>(), root = join(dir, FOLDER)
    if (existsSync(root)) for (const f of readdirSync(root, { recursive: true, withFileTypes: true })) if (f.isFile() && f.name.endsWith('.md')) have.set(f.name.slice(0, -3).slice(-MARK), join(f.parentPath, f.name))
    const held: Held[] = [], db = openToRead(o.dbPath)
    let added = 0, changed = 0, done = 0
    try {
        const all = (db.query('SELECT COUNT(*) AS n FROM reports').get() as { n: number }).n
        for (const r of db.query('SELECT id, title, markdown, created_at FROM reports ORDER BY created_at, id').iterate() as Iterable<{ id: string; title: string; markdown: string; created_at: number }>) {
            step('files', done += 1, all)
            if (!r.markdown.trim()) continue
            // The title is part of the file name.
            const [hit] = secretsIn(`${r.title}\n${r.markdown}`)
            if (hit) { held.push({ id: r.id, title: secretsIn(r.title).length ? '（标题里也有）' : r.title, why: hit.kind, line: Math.max(1, hit.line - 1) }); continue }
            const path = join(dir, fileOf(r)), old = have.get(markOf(r.id)), same = old ? readFileSync(old, 'utf8') === r.markdown : false
            if (old === path && same) continue
            if (old && old !== path) rmSync(old)
            mkdirSync(dirname(path), { recursive: true })
            writeFileSync(path, r.markdown)
            have.set(markOf(r.id), path)
            if (old) changed += 1; else added += 1
        }
    } finally { db.close() }
    return { added, changed, total: have.size, held }
}
