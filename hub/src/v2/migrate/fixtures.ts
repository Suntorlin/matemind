/**
 * Minimal v1 fixture for migration tests and drills: a v1 matemind.db with employees, memories
 * (each mapping branch), schedules, reports, open items and tasks, plus a vault and a data dir
 * with an account pool.
 *
 *   const fx = buildV1Fixture()            // temp dir; fx.cleanup() removes it
 *   createSnapshot(fx.livePath, snap); runMigration(openSnapshot(snap), openTarget(dst, src), fx.opts)
 */
import { Database } from 'bun:sqlite'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MigrateOptions } from './context'

const DAY = 86_400_000
export const FIXTURE_NOW = Date.UTC(2026, 11, 22)

export function seedV1(db: Database, now = FIXTURE_NOW) {
    const NOW = now
    db.exec(readFileSync(join(import.meta.dir, '__fixtures__/v1-ddl.sql'), 'utf8'))
    const t = NOW - 2 * DAY
    db.query(`INSERT INTO employees (id, name, home_path, machine_id, directory, agent, timezone, main_session_id, created_at, updated_at)
        VALUES ('e1', 'Matemind', 'Matemind/员工/Matemind', 'm1', '/tmp', 'claude', 'Asia/Shanghai', 's-main', ?, ?)`).run(t, t)
    db.query(`INSERT INTO employees (id, name, emoji, home_path, machine_id, directory, agent, timezone, created_at, updated_at)
        VALUES ('xh', '小哈', '🐣', 'Matemind/员工/小哈', 'm1', '/work/小哈', 'claude', 'Asia/Shanghai', ?, ?)`).run(t, t)
    db.query(`INSERT INTO machines (id, namespace, created_at, updated_at) VALUES ('m1', 'default', ?, ?)`).run(t, t)
    const mem = db.query(`INSERT INTO memories (id, text, level, scope, status, source, said, support, replaces, version, created_at, updated_at, employee_id, pinned)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?)`)
    mem.run('m-dec', '情境：要不要提交；选项：本地提交一次/只改文件；你选了：本地提交一次', 'experience', 'sandbox', 'active', 'decision', 1, null, t, t, null, 0)
    mem.run('m-emp', '部署用 anchor 重启', 'fact', '', 'active', 'employee_curator', 0, null, t, t, 'e1', 1)
    mem.run('m-said', '标题不用感叹号', 'principle', 'acme', 'pending', 'user_message', 1, null, t, t, null, 0)
    mem.run('m-cand-old', '旧候选', 'experience', 'web-app-wt-motion', 'candidate', 'propose', 0, null, NOW - 40 * DAY, t, null, 0)
    mem.run('m-cand', '新候选', 'experience', '', 'candidate', 'propose', 0, null, t, t, null, 0)
    mem.run('m-old', '旧说法', 'fact', '', 'archived', 'propose', 0, null, t, t, null, 0)
    mem.run('m-new', '新说法', 'fact', '', 'active', 'propose', 0, 'm-old', t, t, null, 0)
    db.query(`INSERT INTO memory_vectors (memory_id, model, text_hash, vector, created_at) VALUES ('m-emp', 'openai/text-embedding-3-small', 'h', '[0.5,0.25]', ?)`).run(t)
    db.query(`INSERT INTO memory_links (from_id, to_id, created_at) VALUES ('m-new', 'm-emp', ?)`).run(t)
    db.query(`INSERT INTO memory_tags (memory_id, tag) VALUES ('m-cand', 'market-room'), ('m-cand', 'pinned')`).run()
    db.query(`INSERT INTO employee_issues (id, employee_id, text, status, first_seen, last_seen, seen_count) VALUES ('i1', 'e1', 'vm 内存不足', 'open', ?, ?, 2)`).run(t, t)
    db.query(`INSERT INTO employee_inbox (id, employee_id, kind, text, status, created_at) VALUES ('ib1', 'e1', 'memory', '打印配置前先过滤密钥', 'new', ?), ('ib2', 'e1', 'issue', 'token 明文', 'new', ?), ('ib3', 'e1', 'memory', '已处理', 'done', ?)`).run(t, t, t)
    db.query(`INSERT INTO employee_items (id, namespace, employee_id, title, status, progress, created_at, updated_at) VALUES ('it1', 'default', 'e1', '修投递', 'open', '进行到一半', ?, ?), ('it2', 'default', 'e1', '已完成', 'done', '', ?, ?)`).run(t, t, t, t)
    db.query(`INSERT INTO groups (id, name, created_at, updated_at, kind, status, goal, acceptance, tag, employee_id) VALUES ('g1', '重构', ?, ?, 'task', 'active', '做完', '测试通过', 'matemind', 'e1'), ('g2', '旧任务', ?, ?, 'task', 'done', NULL, NULL, NULL, NULL), ('g3', '首页布局', ?, ?, 'task', 'active', NULL, NULL, NULL, NULL)`).run(t, t, t, t, t, t)
    db.query(`INSERT INTO employee_sessions (session_id, employee_id, role, title, task, key, created_at) VALUES ('c1', 'e1', 'clone', 'x', 'x', 'shop-ops', ?)`).run(t)
    db.query(`INSERT INTO scheduled_tasks (id, name, prompt, machine_id, directory, agent, spec, timezone, enabled, created_at, updated_at, employee_id, session_target)
        VALUES ('s1', '日报', '做完调 mcp__matemind__scheduled_run_done，学到的用 employee_log 的 memory_add', 'm1', '/tmp', 'claude', '{"kind":"daily","time":"06:30"}', 'Asia/Shanghai', 1, ?, ?, 'e1', 'named:shop-ops')`).run(t, t)
    db.query(`INSERT INTO reports (id, session_id, title, status, markdown, created_at, updated_at) VALUES ('r1', 's-main', '报告', 'done', '# hi', ?, ?)`).run(t, t)
    db.query(`INSERT INTO reports (id, session_id, title, status, markdown, metadata, created_at, updated_at) VALUES ('r2', NULL, '资料', 'done', '# m', '{"kind":"dashboard"}', ?, ?), ('r3', NULL, '双重编码', 'done', '', '"{\\"type\\":\\"x\\"}"', ?, ?)`).run(t, t, t, t)
    db.query(`INSERT INTO report_shares (id, report_id, token, created_at) VALUES ('sh1', 'r1', 'tok1', ?)`).run(t)
    db.query(`INSERT INTO report_assets (id, report_id, file_name, storage_key, mime_type, size, created_at) VALUES ('a1', 'r1', 'a.png', 'k-a.png', 'image/png', 3, ?)`).run(t)
    // History: item it1 filed turns 1 and 3 of s-main (turn 2 belongs to another item); r1 came out of turn 3.
    // Task g1 has a worker session w1 (with report r4) and the employee main session as a plain member.
    const msg = db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)')
    const say = (role: 'user' | 'agent', text: string) => JSON.stringify(role === 'user' ? { role, content: { type: 'text', text } } : { role, content: { type: 'output', data: { type: 'assistant', message: { content: [{ type: 'text', text }] } } } })
    ;[['u1', 'user', '修一下投递'], ['a1', 'agent', '好，开始修'], ['u2', 'user', '别的事'], ['a2', 'agent', '别的回答'], ['u3', 'user', '投递修好了吗'], ['a3', 'agent', '修好了，见报告']]
        .forEach(([id, role, text], i) => msg.run(id!, 's-main', say(role as 'user' | 'agent', text!), t + i * 1000, i + 1))
    msg.run('a3-tool', 's-main', JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'tool_use' } } }), t + 5500, 7)
    msg.run('w-1', 'w1', say('agent', '重构做到第二步'), t + 9000, 1)
    const turn = db.query('INSERT INTO conversation_turns (id, session_id, turn_index, status, user_seq, agent_start_seq, agent_end_seq, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    turn.run('t1', 's-main', 1, 'closed', 1, 2, 2, t, t); turn.run('t2', 's-main', 2, 'closed', 3, 4, 4, t, t); turn.run('t3', 's-main', 3, 'closed', 5, 6, 7, t, t)
    const ev = db.query('INSERT INTO employee_item_events (id, item_id, namespace, session_id, turn_index, kind, note, report_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    ev.run('ev1', 'it1', 'default', 's-main', 1, 'ask', '要修投递', null, t); ev.run('ev3', 'it1', 'default', 's-main', 3, 'report', '修好', 'r1', t + 5000)
    ev.run('ev-missing', 'it1', 'default', 's-main', 9, 'progress', '轮次表里没有', null, t + 6000)
    db.query(`INSERT INTO group_members (group_id, member_type, session_id, role, created_at) VALUES ('g1', 'session', 'w1', 'worker', ?), ('g1', 'session', 's-main', 'member', ?)`).run(t, t)
    db.query(`INSERT INTO sessions (id, namespace, machine_id, created_at, updated_at, metadata, active) VALUES ('w1', 'default', 'm1', ?, ?, '{"tags":["employee:e1"]}', 0)`).run(t, t)
    db.query(`INSERT INTO reports (id, session_id, title, status, markdown, created_at, updated_at) VALUES ('r4', 'w1', '重构进展', 'done', '# r4', ?, ?)`).run(t + 9000, t + 9000)
    db.query(`INSERT INTO sessions (id, namespace, machine_id, created_at, updated_at, metadata, active) VALUES ('s-main', 'default', 'm1', ?, ?, '{"summary":{"text":"主会话"},"tags":["employee:e1"]}', 0)`).run(t, t)
}


export interface V1Fixture {
    dir: string
    livePath: string
    opts: MigrateOptions
    cleanup(): void
}

export function buildV1Fixture(opts: { dir?: string; now?: number } = {}): V1Fixture {
    const now = opts.now ?? FIXTURE_NOW
    const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'v2-migrate-'))
    mkdirSync(dir, { recursive: true })
    const livePath = join(dir, 'live.db')
    rmSync(livePath, { force: true })
    const live = new Database(livePath, { create: true })
    seedV1(live, now)
    live.close()
    const home = join(dir, 'vault-src/Matemind/员工/Matemind')
    mkdirSync(join(home, 'skills'), { recursive: true })
    writeFileSync(join(home, 'AGENTS.md'), '升级用 task_escalate；问题用 employee_log 的 issue_open；记忆用 memory_add。spawn 一个分身。')
    writeFileSync(join(home, 'SOUL.md'), '我是 Matemind')
    writeFileSync(join(home, 'MEMORY.md'), '生成的')
    mkdirSync(join(dir, 'data-src/reports/r1'), { recursive: true })
    writeFileSync(join(dir, 'data-src/reports/r1/k-a.png'), 'png')
    writeFileSync(join(dir, 'data-src/claude-accounts.json'), JSON.stringify({ version: 1, profiles: [{ id: 'a1', email: 'x', trustGroup: 'g', enabled: true, configDir: '/x' }] }))
    return {
        dir, livePath,
        opts: { vaultSrc: join(dir, 'vault-src'), vaultDst: join(dir, 'vault-dst'), dataSrc: join(dir, 'data-src'), dataDst: join(dir, 'data-dst'), legacyBaseUrl: 'https://old.example', now },
        cleanup: () => rmSync(dir, { recursive: true, force: true }),
    }
}
