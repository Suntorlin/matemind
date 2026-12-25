/**
 * Employees, their identity folders, their main lines and their issues.
 */
import type { Database } from 'bun:sqlite'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { field, sampleIds, stats, type MigrationStep, type SampleCheck } from '../context'
import { findOldToolNames, rewriteToolNames } from '../toolNames'
import { columns, copySameTable, count, legacyRef, NS, quoteIdent, upsert } from '../util'
import { supervisorId } from '../../identity/roles'

export function mainLineId(employeeId: string): string {
    return `line-main-${employeeId}`
}

/** An employee's resident main line (slot main), no session yet. Idempotent. */
/** legacy: legacy_ref of the line; null for employees that have no v1 row (主管). */
export function ensureMainLine(dst: Database, employeeId: string, createdAt: number, now: number, legacy: string | null = legacyRef('employees.main', employeeId)): string {
    const id = mainLineId(employeeId)
    upsert(dst, 'work_lines', {
        id, namespace: NS, kind: 'main', parent_id: null, root_id: id, depth: 0, upstream: 'system',
        current_session_id: null, status: 'opening', status_version: 0, expected_delivery: 'none',
        created_at: createdAt, updated_at: now, closed_at: null,
    }, ['id'])
    upsert(dst, 'line_specs', {
        line_id: id, namespace: NS, employee_id: employeeId, title: null, brief: null, goal: null, acceptance: null,
        lifetime: 'resident', placement: '{}', coordinates: JSON.stringify({ employee: employeeId }),
        group_id: null, legacy_ref: legacy,
    }, ['line_id'])
    upsert(dst, 'line_slots', { namespace: NS, employee_id: employeeId, slot_key: 'main', line_id: id, claimed_at: createdAt }, ['namespace', 'employee_id', 'slot_key'])
    return id
}

/** Columns that point at old-instance sessions; a fresh instance starts without them. */
const EMPLOYEE_RESET = { main_session_id: null, main_session_started_at: null, main_session_compactions: 0 } as const

export const employeesStep: MigrationStep = {
    name: 'employees',
    label: '员工',
    run(src, dst, opts) {
        const n = copySameTable(src, dst, 'employees', ['id'], (r) => ({ ...r, ...EMPLOYEE_RESET }))
        const emps = src.query('SELECT id, created_at FROM employees').all() as { id: string; created_at: number }[]
        for (const e of emps) ensureMainLine(dst, e.id, e.created_at, opts.now)
        return stats(n, n, 0, [`${emps.length} 条员工主线（opening，无会话，由新实例按需启动）`])
    },
    verify(src, dst) {
        const diffs: string[] = []
        const explained: string[] = []
        const a = count(src, 'SELECT count(*) FROM employees')
        // The supervisor (主管) is created by the roles step; it has no v1 row.
        const sup = supervisorId(NS)
        const b = count(dst, 'SELECT count(*) FROM employees WHERE id <> ?', sup)
        if (a !== b) diffs.push(`员工条数 ${a} → ${b}`)
        const lines = count(dst, "SELECT count(*) FROM line_slots WHERE slot_key = 'main' AND employee_id <> ?", sup)
        if (lines !== a) diffs.push(`主线 ${lines}，应为 ${a}`)
        explained.push('main_session_id / main_session_started_at / main_session_compactions 置空：旧会话不迁，新实例重新开主会话')
        const cols = columns(dst, 'employees').filter((c) => columns(src, 'employees').includes(c))
        const samples: SampleCheck[] = []
        for (const id of sampleIds((src.query('SELECT id FROM employees').all() as { id: string }[]).map((r) => r.id), 5)) {
            const s = src.query('SELECT * FROM employees WHERE id = ?').get(id) as Record<string, unknown>
            const d = dst.query('SELECT * FROM employees WHERE id = ?').get(id) as Record<string, unknown> | null
            if (!d) { diffs.push(`员工 ${id} 缺失`); continue }
            samples.push({
                object: '员工', id,
                fields: cols.map((c) => field(c, s[c], d[c], c in EMPLOYEE_RESET ? '旧会话字段，按规则置空' : undefined)),
            })
        }
        for (const sc of samples) for (const f of sc.fields) if (!f.ok) diffs.push(`员工 ${sc.id}.${f.field}: ${JSON.stringify(f.src)} ≠ ${JSON.stringify(f.dst)}`)
        return { ok: diffs.length === 0, diffs, explained, samples }
    },
}

/** Files under an employee folder that v2 generates itself and must not be copied. */
const GENERATED = new Set(['MEMORY.md'])
/** Instruction files whose old tool names are rewritten. */
const REWRITE = /(^|\/)(AGENTS|SOUL|README)\.md$|(^|\/)skills\/.+\.md$/

function walk(dir: string): string[] {
    const out: string[] = []
    for (const name of readdirSync(dir)) {
        if (name.startsWith('.')) continue
        const p = join(dir, name)
        const st = statSync(p)
        if (st.isDirectory()) out.push(...walk(p))
        else if (st.isFile()) out.push(p)
    }
    return out
}

export type IdentityChange = { employee: string; file: string; old: string; to: string; count: number }
export const identityChanges: IdentityChange[] = []

export const identityStep: MigrationStep = {
    name: 'identity',
    label: '员工身份文件',
    run(src, _dst, opts) {
        identityChanges.length = 0
        if (!opts.vaultSrc || !opts.vaultDst) return stats(0, 0, 0, ['未给 --vault-src / --vault-dst，跳过身份文件'])
        const emps = src.query('SELECT id, name, home_path FROM employees').all() as { id: string; name: string; home_path: string }[]
        let read = 0, written = 0, skipped = 0
        const notes: string[] = []
        for (const e of emps) {
            const from = join(opts.vaultSrc, e.home_path)
            if (!existsSync(from)) { notes.push(`${e.name}: 目录不存在 ${e.home_path}`); skipped++; continue }
            for (const file of walk(from)) {
                const rel = relative(from, file)
                if (GENERATED.has(rel)) { skipped++; continue }
                read++
                const to = join(opts.vaultDst, e.home_path, rel)
                mkdirSync(dirname(to), { recursive: true })
                if (REWRITE.test(rel)) {
                    const r = rewriteToolNames(readFileSync(file, 'utf8'))
                    writeFileSync(to, r.text)
                    for (const c of r.changes) identityChanges.push({ employee: e.name, file: rel, ...c })
                } else {
                    copyFileSync(file, to)
                }
                written++
            }
        }
        return stats(read, written, skipped, notes)
    },
    verify(src, _dst, opts) {
        const diffs: string[] = []
        const explained: string[] = ['MEMORY.md 不复制：v2 由记忆库单向生成']
        const samples: SampleCheck[] = []
        if (!opts.vaultSrc || !opts.vaultDst) return { ok: true, diffs, explained: ['未迁身份文件'], samples }
        const emps = src.query('SELECT id, name, home_path FROM employees').all() as { id: string; name: string; home_path: string }[]
        for (const e of emps) {
            for (const f of ['SOUL.md', 'AGENTS.md']) {
                const a = join(opts.vaultSrc, e.home_path, f)
                const b = join(opts.vaultDst, e.home_path, f)
                if (!existsSync(a)) continue
                if (!existsSync(b)) { diffs.push(`${e.name}/${f} 未复制`); continue }
                const left = findOldToolNames(readFileSync(b, 'utf8'))
                if (left.length) diffs.push(`${e.name}/${f} 仍有旧工具名：${left.join(', ')}`)
                const expect = rewriteToolNames(readFileSync(a, 'utf8')).text
                const got = readFileSync(b, 'utf8')
                samples.push({ object: '身份文件', id: `${e.name}/${f}`, fields: [field('内容（改写工具名后）', `${expect.length} 字`, `${got.length} 字`, expect === got ? undefined : undefined)] })
                if (expect !== got) diffs.push(`${e.name}/${f} 内容与「源文件改写后」不一致`)
            }
        }
        return { ok: diffs.length === 0, diffs, explained, samples: samples.slice(0, 6) }
    },
}

/** employee_issues → issues. Same ids. */
export const issuesStep: MigrationStep = {
    name: 'issues',
    label: '遗留问题',
    run(src, dst) {
        const rows = src.query('SELECT * FROM employee_issues').all() as Record<string, unknown>[]
        for (const r of rows) {
            upsert(dst, 'issues', {
                id: r.id, namespace: r.namespace ?? NS, employee_id: r.employee_id, text: r.text,
                count: r.seen_count, status: mapIssueStatus(r.status as string), source: legacyRef('employee_issues', r.id as string),
                created_at: r.first_seen, updated_at: r.last_seen, closed_at: r.closed_at,
            }, ['id'])
        }
        return stats(rows.length, rows.length)
    },
    verify(src, dst) {
        const diffs: string[] = []
        for (const st of ['open', 'closed', 'expired']) {
            const a = count(src, `SELECT count(*) FROM employee_issues WHERE ${st === 'closed' ? "status NOT IN ('open','expired')" : `status = '${st}'`}`)
            const b = count(dst, "SELECT count(*) FROM issues WHERE status = ? AND source LIKE 'v1:employee_issues:%'", st)
            if (a !== b) diffs.push(`遗留问题 ${st}: ${a} → ${b}`)
        }
        const samples: SampleCheck[] = []
        for (const id of sampleIds((src.query('SELECT id FROM employee_issues').all() as { id: string }[]).map((r) => r.id), 5)) {
            const s = src.query('SELECT * FROM employee_issues WHERE id = ?').get(id) as Record<string, unknown>
            const d = dst.query('SELECT * FROM issues WHERE id = ?').get(id) as Record<string, unknown> | null
            if (!d) { diffs.push(`问题 ${id} 缺失`); continue }
            const sc: SampleCheck = { object: '遗留问题', id, fields: [
                field('employee_id', s.employee_id, d.employee_id), field('text', s.text, d.text),
                field('seen_count→count', s.seen_count, d.count), field('status', mapIssueStatus(s.status as string), d.status),
                field('first_seen→created_at', s.first_seen, d.created_at), field('closed_at', s.closed_at, d.closed_at),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`问题 ${id}.${f.field}`)
        }
        return { ok: diffs.length === 0, diffs, explained: ['escalated_at、close_note 在 v2 issues 表没有对应列，未迁'], samples }
    },
}

export function mapIssueStatus(s: string): 'open' | 'closed' | 'expired' {
    return s === 'open' ? 'open' : s === 'expired' ? 'expired' : 'closed'
}

/** Account pool: copy claude-accounts.json. The config dirs stay where they are (logins are per dir). */
export const accountsStep: MigrationStep = {
    name: 'accounts',
    label: '账号池配置',
    run(_src, _dst, opts) {
        if (!opts.dataSrc || !opts.dataDst) return stats(0, 0, 0, ['未给 --data-src / --data-dst，跳过账号池'])
        const from = join(opts.dataSrc, 'claude-accounts.json')
        if (!existsSync(from)) return stats(0, 0, 1, ['旧实例没有 claude-accounts.json'])
        mkdirSync(opts.dataDst, { recursive: true })
        if (opts.keepAccounts && existsSync(join(opts.dataDst, 'claude-accounts.json'))) return stats(0, 0, 1, ['--keep-accounts：新实例已有账号池，不覆盖'])
        copyFileSync(from, join(opts.dataDst, 'claude-accounts.json'))
        const n = (JSON.parse(readFileSync(from, 'utf8')) as { profiles?: unknown[] }).profiles?.length ?? 0
        return stats(n, n, 0, ['configDir 仍指向旧实例的账号目录：两个实例共用同一份登录'])
    },
    verify(_src, _dst, opts) {
        if (!opts.dataSrc || !opts.dataDst) return { ok: true, diffs: [], explained: ['未迁账号池'], samples: [] }
        if (opts.keepAccounts && existsSync(join(opts.dataDst, 'claude-accounts.json'))) return { ok: true, diffs: [], explained: ['--keep-accounts：保留新实例自己的账号池（按方案只用一个账号、关闭自动换号），不和旧实例比对'], samples: [] }
        const a = readFileSync(join(opts.dataSrc, 'claude-accounts.json'), 'utf8')
        const bPath = join(opts.dataDst, 'claude-accounts.json')
        const b = existsSync(bPath) ? readFileSync(bPath, 'utf8') : ''
        const pa = JSON.parse(a) as { profiles: { id: string; enabled: boolean; trustGroup: string }[] }
        const pb = b ? (JSON.parse(b) as typeof pa) : { profiles: [] }
        const samples: SampleCheck[] = pa.profiles.map((p, i) => ({
            object: '账号', id: p.id,
            fields: [field('enabled', p.enabled, pb.profiles[i]?.enabled), field('trustGroup', p.trustGroup, pb.profiles[i]?.trustGroup)],
        }))
        return { ok: a === b, diffs: a === b ? [] : ['claude-accounts.json 内容不一致'], explained: ['账号目录（含登录凭据）不复制，只复制池配置'], samples }
    },
}

export { quoteIdent }
