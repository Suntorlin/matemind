/** A small Matemind on the disk for the tests: a real database with reports, answers and memory, pictures, homes, notes and rules. */
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { bindBlobs, BlobStore } from '../blobs/blobStore'
import { storePage } from '../blobs/pageMedia'
import { Store } from '../store'
import { applyV2Migrations } from '../v2/db/migrate'
import { configSchema, makeKey, writeConfig, writeCredentials, type BackupConfig } from './config'
import type { FakeS3 } from './fakeS3.test-util'
import { setupOf, type Setup } from './run'
import type { Places } from './sources'

export class World {
    readonly root = realpathSync(mkdtempSync(join(tmpdir(), 'matemind-backup-')))
    readonly places: Places = { dataDir: join(this.root, 'data'), dbPath: join(this.root, 'data/matemind.db'), attachmentsDir: join(this.root, 'data/v2-attachments'), vaultDir: join(this.root, 'data/vault'), home: join(this.root, 'home') }
    readonly store: Store
    readonly db: Database
    readonly blobs: BlobStore

    constructor() {
        mkdirSync(this.places.dataDir, { recursive: true })
        this.store = new Store(this.places.dbPath)
        this.db = this.store.database
        applyV2Migrations(this.db)
        this.blobs = new BlobStore(join(this.places.attachmentsDir, 'blobs'))
        bindBlobs(this.db, this.blobs)
        this.report('r-plain', '普通报告')
        this.report('r-hand', '交接报告', { handoff: { summary: 's' } })
        this.report('r-star', '加星的')
        this.db.query("INSERT INTO report_gallery (report_id, added_at, starred_at) VALUES ('r-star', 1, 1)").run()
        this.report('r-answer', '答过的')
        this.answer('r-answer', null)
        this.report('r-back', '答了又撤回的')
        this.answer('r-back', 5)
        for (const id of ['r-plain', 'r-hand', 'r-star', 'r-answer', 'r-back']) this.asset(id, 'a.png', `picture of ${id}`)
        this.db.query('INSERT INTO report_pages (report_id, html, updated_at) VALUES (?, ?, 1)').run('r-hand', storePage(`<p>页</p><img src="data:image/png;base64,${this.picture.toString('base64')}">`, this.blobs))
        this.file('data/v2-attachments/att_1-说明.txt', '附件')
        this.db.query("INSERT INTO memory_entries (id, namespace, chain_id, text, maturity, origin, valid_from, status, embedding, created_at, updated_at) VALUES ('m1', 'default', 'c1', '用户喜欢短句', 'principle', 'user_said', 1, 'active', x'0102', 1, 1)").run()
        this.employee('e1', 'Matemind/员工/小哈')
        this.file('data/vault/Matemind/员工/小哈/SOUL.md', '我是小哈')
        this.file('data/vault/私人日记.md', '不归 Matemind 管')
        this.file('home/.claude/projects/-w-x/memory/MEMORY.md', '项目笔记')
        this.file('home/.claude/projects/-w-x/session.jsonl', '对话，不备份')
        this.file('home/.claude/CLAUDE.md', '全局规则')
        this.file('home/.codex/AGENTS.md', 'codex 规则')
        this.file('data/claude-accounts/account-1/projects/-w/memory/note.md', '账号里的笔记')
        this.file('data/claude-accounts/account-1/.matemind-oauth-token', 'top-secret-token')
    }

    readonly picture = Buffer.from(Array.from({ length: 20_000 }, (_, i) => (i * 7919) % 251))
    file(path: string, text: string | Uint8Array): string { const p = join(this.root, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); return p }
    report(id: string, markdown: string, metadata: object | null = null): void { this.db.query('INSERT INTO reports (id, title, markdown, metadata, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)').run(id, id, markdown, metadata && JSON.stringify(metadata)) }
    asset(report: string, name: string, body: string | Uint8Array): void {
        this.db.query("INSERT INTO report_assets (id, report_id, file_name, storage_key, mime_type, size, created_at) VALUES (?, ?, ?, ?, 'image/png', ?, 1)").run(`${report}-${name}`, report, name, name, body.length)
        this.file(`data/reports/${report}/${name}`, body)
    }
    answer(report: string, withdrawn: number | null): void { this.db.query("INSERT INTO report_ask_answers (id, namespace, report_id, n, question_key, question, answered_at, withdrawn_at) VALUES (?, 'default', ?, 1, 'q', 'q', 1, ?)").run(`an-${report}`, report, withdrawn) }
    employee(id: string, home: string): void {
        const need = this.db.query("SELECT name, type FROM pragma_table_info('employees') WHERE \"notnull\" = 1 AND dflt_value IS NULL").all() as { name: string; type: string }[]
        const values: Record<string, string | number> = { ...Object.fromEntries(need.map((c) => [c.name, c.type === 'INTEGER' ? 1 : id])), id, home_path: home }, cols = Object.keys(values)
        this.db.query(`INSERT INTO employees (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...Object.values(values))
    }

    async settings(s3: FakeS3, over: Partial<BackupConfig> = {}): Promise<Setup> {
        writeConfig(this.places.dataDir, configSchema.parse({ storage: { kind: 's3', accountId: '', endpoint: s3.endpoint, region: '', bucket: s3.bucket, folder: 'matemind' }, keySavedAt: 1, ...over }))
        writeCredentials(this.places.dataDir, { accessKeyId: s3.accessKeyId, secretAccessKey: s3.secretAccessKey })
        await makeKey(this.places.dataDir)
        return setupOf(this.places.dataDir)
    }
    /** Path → content of every file under a folder. */
    static tree(dir: string): Map<string, string> {
        const out = new Map<string, string>()
        for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) { const p = join(f.parentPath, f.name); out.set(relative(dir, p), readFileSync(p).toString('base64')) }
        return out
    }
    static mode(path: string): string { return (statSync(path).mode & 0o777).toString(8) }
    end(): void { this.db.close(); rmSync(this.root, { recursive: true, force: true }) }
}
