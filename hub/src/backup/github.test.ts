import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { githubSchema, readConfig } from './config'
import { fileOf, mustBePrivate, pushReports, repoOf, type GithubPlace } from './github'
import { BackupKeeper } from './keeper'
import { secretsIn } from './secrets'
import { World } from './world.test-util'

/** A page of GitHub that says what the repository is, and a bare repository on the disk. Nothing leaves this machine. */
class FakeGithub {
    repo: { private: boolean; visibility?: string; permissions?: { push: boolean } } | null = { private: true, visibility: 'private', permissions: { push: true } }
    readonly token = 'github_pat_TEST'
    asked = 0
    /** Called with each question, before it is answered. */ onAsk: () => void = () => {}
    private readonly server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req) => {
        this.asked += 1
        this.onAsk()
        const auth = req.headers.get('authorization')
        if (auth && auth !== `Bearer ${this.token}`) return Response.json({ message: 'Bad credentials' }, { status: 401 })
        return this.repo && new URL(req.url).pathname === '/repos/me/notes' && (auth || !this.repo.private) ? Response.json(this.repo) : Response.json({ message: 'Not Found' }, { status: 404 })
    } })
    readonly place: GithubPlace
    constructor(readonly bare: string) {
        mkdirSync(bare, { recursive: true })
        this.git('init', '-q', '--bare', '-b', 'main')
        this.place = { api: `http://127.0.0.1:${this.server.port}`, remote: () => `file://${bare}` }
    }
    git(...args: string[]): string { const r = spawnSync('git', args, { cwd: this.bare, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout }
    files(): string[] { return this.git('-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'main').trim().split('\n') }
    commits(): string[] { return this.git('log', '--format=%s', 'main').trim().split('\n') }
    stop(): void { this.server.stop(true) }
}

const A = 'aaaaaaaa-1111-4111-8111-111111111111', B = 'bbbbbbbb-2222-4222-8222-222222222222'
let w: World, gh: FakeGithub
beforeEach(() => {
    w = new World(); gh = new FakeGithub(join(w.root, 'bare.git'))
    w.db.query('DELETE FROM reports').run()
    w.report(A, '# 第一份\n正文'); w.report(B, '第二份\n')
    w.db.query("UPDATE reports SET title = '对比：A/B 两版', created_at = ? WHERE id = ?").run(new Date(2026, 11, 5, 9).getTime(), A)
    w.db.query("UPDATE reports SET title = '第二份', created_at = ? WHERE id = ?").run(new Date(2026, 10, 30, 9).getTime(), B)
})
afterEach(() => { gh.stop(); w.end() })
const config = githubSchema.parse({ enabled: true, repo: 'me/notes' })
const push = (day = 27, over: object = {}) => pushReports({ dataDir: w.places.dataDir, dbPath: w.places.dbPath, config, token: gh.token, now: new Date(2026, 11, day, 4, 30), place: gh.place, ...over })
const FILE_A = 'reports/2026-12/2026-12-05-对比：A-B-两版-aaaaaaaa-1111.md', FILE_B = 'reports/2026-11/2026-11-30-第二份-bbbbbbbb-2222.md'

describe('the text of the reports in a private repository', () => {
    it('one file a report, byte for byte, one commit a day, and only the text', async () => {
        expect(await push()).toMatchObject({ added: 2, changed: 0, total: 2, held: [] })
        expect(gh.files().sort()).toEqual([FILE_B, FILE_A].sort())
        expect(gh.git('show', `main:${FILE_A}`)).toBe('# 第一份\n正文')
        expect((await push(28)).commit).toBeNull() // nothing new, no empty commit
        w.db.query('UPDATE reports SET markdown = ? WHERE id = ?').run('改过', B)
        expect(await push(29)).toMatchObject({ added: 0, changed: 1 })
        expect(gh.commits()).toEqual(['Matemind 报告 2026-12-29：新增 0，更新 1', 'Matemind 报告 2026-12-27：新增 2，更新 0'])
    })
    it('another title moves the file; a report deleted here stays there', async () => {
        await push()
        w.db.query("UPDATE reports SET title = '新名字' WHERE id = ?").run(B)
        w.db.query('DELETE FROM reports WHERE id = ?').run(A)
        await push(28)
        expect(gh.files().sort()).toEqual(['reports/2026-11/2026-11-30-新名字-bbbbbbbb-2222.md', FILE_A].sort())
    })
    it('a text with a key in it stays here and is named; its older version there is not touched', async () => {
        await push()
        w.db.query('UPDATE reports SET markdown = ? WHERE id = ?').run(`第二份\n令牌 ghp_${'a1B2'.repeat(10)}`, B)
        const r = await push(28)
        expect(r).toMatchObject({ commit: null, held: [{ id: B, title: '第二份', why: 'GitHub 或 GitLab 的令牌', line: 2 }] })
        expect(gh.git('log', '-p', '--all')).not.toContain('ghp_')
        w.db.query('UPDATE reports SET title = ? WHERE id = ?').run(`钥匙 AKIA${'ABCD1234'.repeat(2)}`, B)
        expect(JSON.stringify(await push(29))).not.toContain('AKIA')
    })
    it('files of others in the repository stay, and a push that came in between is kept', async () => {
        const other = join(w.root, 'other'), run = (...a: string[]) => { const r = spawnSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@example.com', ...a], { cwd: other, encoding: 'utf8' }); if (r.status) throw new Error(r.stderr) }
        mkdirSync(other)
        run('init', '-q', '-b', 'main'); writeFileSync(join(other, 'README.md'), 'mine'); run('add', '.'); run('commit', '-qm', 'mine'); run('push', '-q', gh.bare, 'main')
        let n = 0
        gh.onAsk = () => { if ((n += 1) === 2) { writeFileSync(join(other, 'late.md'), 'late'); run('add', '.'); run('commit', '-qm', 'late'); run('push', '-q', gh.bare, 'main') } }
        expect((await push()).commit).toBeTruthy()
        expect(gh.files().sort()).toEqual(['README.md', 'late.md', FILE_A, FILE_B].sort())
    })
})

describe('private, or nothing is pushed', () => {
    it('refuses a public or company-wide one, a wrong token, and one that may only read', async () => {
        const no = async (repo: FakeGithub['repo'], code: string, words: string, over: object = {}) => { gh.repo = repo; await expect(push(27, over)).rejects.toMatchObject({ code, message: expect.stringContaining(words) }) }
        await no({ private: false, visibility: 'public' }, 'permission', '公开的')
        await no({ private: true, visibility: 'internal' }, 'permission', '公司里的人')
        await no({ private: true, permissions: { push: false } }, 'permission', '只能看')
        await no({ private: true }, 'login', '令牌不对', { token: 'nope' })
        await no(null, 'bucket', '没有这个仓库')
        expect(gh.git('for-each-ref')).toBe('')
    })
    it('asks again right before the push: opened to all in between, nothing goes', async () => {
        let n = 0
        gh.onAsk = () => { if ((n += 1) === 2) gh.repo = { private: false } }
        await expect(push()).rejects.toThrow('公开的')
        expect(gh.git('for-each-ref')).toBe('')
    })
    it('with the login of this machine: seen by nobody without a login means private, seen means public', async () => {
        const own = { ...config, login: 'git' as const }
        await mustBePrivate(own, undefined, gh.place)
        gh.repo = { private: false }
        await expect(mustBePrivate(own, undefined, gh.place)).rejects.toThrow('公开的')
    })
    it('cannot be turned on for a public one; the token never comes out', async () => {
        const keeper = new BackupKeeper({ dataDir: w.places.dataDir, github: gh.place })
        await expect(keeper.change({ github: { enabled: true, repo: 'me/notes' } })).rejects.toThrow('还没填全：GitHub 令牌')
        gh.repo = { private: false }
        await expect(keeper.change({ github: { enabled: true, repo: 'me/notes' }, githubToken: gh.token })).rejects.toThrow('公开的')
        expect(readConfig(w.places.dataDir).github.enabled).toBe(false)
        gh.repo = { private: true }
        await keeper.change({ github: { enabled: true, repo: 'https://github.com/me/notes' }, githubToken: gh.token })
        const v = await keeper.view()
        expect(v.github).toMatchObject({ enabled: true, token: 'TEST', missing: [], last: null })
        expect(v.enabled).toBe(false) // each of the two has its own switch
        expect(JSON.stringify(v)).not.toContain(gh.token)
    })
})

describe('names and keys', () => {
    it('reads the repository in the ways people write it', () => {
        for (const t of ['me/notes', 'https://github.com/me/notes', 'https://github.com/me/notes.git', 'github.com/me/notes'.replace('github.com', 'https://www.github.com')]) expect(repoOf(t)).toEqual({ owner: 'me', name: 'notes', ssh: false })
        expect(repoOf('git@github.com:me/my.notes.git')).toEqual({ owner: 'me', name: 'my.notes', ssh: true })
        for (const t of ['notes', 'https://gitlab.com/me/notes', 'me/../x', '--upload-pack=x/y', 'me/notes/tree/main']) expect(() => repoOf(t)).toThrow('仓库这样写')
        expect(fileOf({ id: A, title: '../../etc: "x"\n', created_at: new Date(2026, 0, 2).getTime() })).toBe('reports/2026-01/2026-01-02-etc-x-aaaaaaaa-1111.md')
    })
    it('finds keys, and lets place holders and names of things pass', () => {
        const kind = (t: string) => secretsIn(t).map((h) => h.kind)
        expect(kind(`-----BEGIN OPENSSH ${'PRIVATE'} KEY-----`)).toEqual(['私钥'])
        expect(kind(`x sk-${'ant-'}api03-${'Ab3'.repeat(10)}`)).toEqual(['模型服务的密钥'])
        expect(kind(`Authorization: Bearer ${'a1b2c3'.repeat(5)}`)).toEqual(['登录令牌'])
        expect(kind('postgres://admin:hunter2pass@dbhost/x')).toEqual(['带密码的网址'])
        expect(kind(`API_${'KEY'}="${'9f8e7d6c'}QwErTy"`)).toEqual(['密码或令牌'])
        expect(kind('密码是 Tr0ub4dor&3x')).toEqual(['密码或令牌'])
        for (const t of ['分支 matemind-task-000000-example-v4', 'API_KEY=your-api-key-1234', 'token: process.env.TOKEN1', 'mongodb://user:pass@localhost:27017', 'https://github.com/a/b/blob/0123456789abcdef0123456789abcdef01234567/x', '密码：没有改', 'tokens = 12,345,678']) expect([t, kind(t)]).toEqual([t, []])
    })
})
