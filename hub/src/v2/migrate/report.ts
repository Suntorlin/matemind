/**
 * Verification report (markdown) and the code grep check.
 */
import { spawnSync } from 'node:child_process'
import type { StepResult } from './fromV1'
import { identityChanges } from './steps/employees'
import { scheduleRewrites } from './steps/work'
import { REMOVED_TOOL_NAMES } from './toolNames'

/** v1 tables deleted in v2 (AD-03, AD-11). Their names must not appear in v2 code outside migrate/. */
export const REMOVED_V1_TABLES = [
    'group_tasks', 'protocol_threads', 'review_loops', 'review_rounds', 'session_tasks', 'task_events',
    'employee_inbox', 'employee_items', 'employee_issues', 'scheduled_tasks', 'scheduled_task_runs',
    'memory_links', 'memory_events', 'memory_vectors', 'xiaoha_notices', 'session_guards',
] as const

/**
 * Migration code is allowed to name v1 tables and tools: this directory, the memory context's
 * v1 importer, and tests that build v1 fixtures.
 */
export const GREP_EXCLUDE = ['hub/src/v2/migrate/**', 'hub/src/v2/memory/legacy.ts', '**/*.test.ts'] as const

export type GrepHit = { name: string; kind: 'tool' | 'table'; file: string; line: number; text: string; comment: boolean }

/**
 * Search v2 code (hub/src/v2, cli/src/v2, shared/src/v2, web/src) for removed tool and table
 * names. The migrate directory is excluded: it is the one place allowed to name them.
 */
export function grepRemovedNames(repoRoot: string): GrepHit[] {
    const dirs = ['hub/src/v2', 'cli/src/v2', 'shared/src/v2']
    // "spawn" is an ordinary verb and a v2 event type; only its mcp__matemind__ form counts.
    const names = [...REMOVED_TOOL_NAMES.filter((n) => n !== 'spawn').map((n) => ({ n, kind: 'tool' as const })), ...REMOVED_V1_TABLES.map((n) => ({ n, kind: 'table' as const }))]
    const pattern = `(^|[^A-Za-z0-9_])(${names.map((x) => x.n).join('|')}|mcp__matemind__spawn)([^A-Za-z0-9_]|$)`
    const res = spawnSync('git', ['-C', repoRoot, 'grep', '-n', '-E', pattern, '--', ...dirs, ...GREP_EXCLUDE.map((g) => `:(exclude)${g}`)], { encoding: 'utf8' })
    if (res.status !== 0 && res.status !== 1) throw new Error(`git grep failed: ${res.stderr}`)
    const hits: GrepHit[] = []
    for (const line of res.stdout.split('\n').filter(Boolean)) {
        const m = /^([^:]+):(\d+):(.*)$/.exec(line)
        if (!m) continue
        const re = new RegExp(pattern)
        const name = re.exec(m[3]!)?.[2] ?? '?'
        const text = m[3]!.trim()
        hits.push({ name, kind: names.find((x) => x.n === name)?.kind ?? 'tool', file: m[1]!, line: Number(m[2]), text: text.slice(0, 160), comment: /^(\/\/|\/?\*)/.test(text) })
    }
    return hits
}

const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '∅' : typeof v === 'string' ? v : JSON.stringify(v)
    const one = s.replace(/\s+/g, ' ').replaceAll('|', '\\|')
    return one.length > 80 ? `${one.slice(0, 77)}…` : one
}

export function renderReport(input: {
    results: StepResult[]
    snapshot: { path: string; takenAt: number | null; source: string | null }
    target: string
    grep: GrepHit[] | null
    runs?: { first: string; second: string } | null
}): string {
    const { results } = input
    const diffTotal = results.reduce((n, r) => n + r.diffs.length, 0)
    const out: string[] = []
    out.push('# v1 → v2 数据迁移校验报告', '')
    out.push(`- 结论：**${diffTotal === 0 ? '零差异' : `${diffTotal} 处差异`}**；有意的差异 ${results.reduce((n, r) => n + r.explained.length, 0)} 条，原因逐条写在下面。`)
    out.push(`- 源：快照 \`${input.snapshot.path}\`（${input.snapshot.takenAt ? new Date(input.snapshot.takenAt).toISOString() : '时间未知'}，取自 \`${input.snapshot.source ?? '?'}\`，只读打开）`)
    out.push(`- 目标：\`${input.target}\``)
    if (input.runs) out.push(`- 幂等：连跑两次，目标库内容指纹 ${input.runs.first === input.runs.second ? '一致' : '不一致'}（${input.runs.first.slice(0, 12)} / ${input.runs.second.slice(0, 12)}）`)
    if (input.grep) out.push(`- 代码检查：v2 代码（迁移代码和测试除外：${GREP_EXCLUDE.join('、')}）里旧工具名、旧表名：代码 **${input.grep.filter((h) => !h.comment).length}** 处，注释 ${input.grep.filter((h) => h.comment).length} 处`)
    out.push('')
    out.push('## 各类对象条数', '', '| 对象 | 读 | 写 | 跳过 | 差异 | 用时 | 说明 |', '|---|---:|---:|---:|---:|---:|---|')
    for (const r of results) out.push(`| ${r.label} | ${r.read} | ${r.written} | ${r.skipped} | ${r.diffs.length} | ${r.ms} ms | ${esc(r.notes.join('；'))} |`)
    out.push('')
    if (diffTotal) {
        out.push('## 差异', '')
        for (const r of results) for (const d of r.diffs) out.push(`- ${r.label}：${d}`)
        out.push('')
    }
    out.push('## 有意的差异和原因', '')
    for (const r of results) for (const e of r.explained) out.push(`- **${r.label}**：${e}`)
    out.push('')
    out.push('## 抽样逐字段比对', '')
    for (const r of results) {
        if (!r.samples.length) continue
        out.push(`### ${r.label}`, '', '| 对象 | id | 字段 | v1 | v2 | 结果 |', '|---|---|---|---|---|---|')
        for (const s of r.samples) for (const f of s.fields) out.push(`| ${s.object} | ${esc(s.id).slice(0, 12)} | ${f.field} | ${esc(f.src)} | ${esc(f.dst)} | ${f.ok ? (f.why ? `✓ ${f.why}` : '✓') : '✗'} |`)
        out.push('')
    }
    const rewrites = [
        ...identityChanges.map((c) => ({ where: `${c.employee}/${c.file}`, ...c })),
        ...scheduleRewrites.map((c) => ({ where: `定时「${c.schedule}」`, ...c })),
    ]
    out.push('## 旧工具名改写', '')
    if (!rewrites.length) out.push('没有需要改写的地方。')
    else {
        const byPair = new Map<string, number>()
        for (const c of rewrites) byPair.set(`${c.old} → ${c.to}`, (byPair.get(`${c.old} → ${c.to}`) ?? 0) + c.count)
        out.push('| 旧 → 新 | 次数 |', '|---|---:|')
        for (const [k, v] of [...byPair].sort((a, b) => b[1] - a[1])) out.push(`| \`${k}\` | ${v} |`)
        out.push('', '<details><summary>逐文件明细</summary>', '', '| 位置 | 旧 | 新 | 次数 |', '|---|---|---|---:|')
        for (const c of rewrites) out.push(`| ${esc(c.where)} | ${c.old} | ${esc(c.to)} | ${c.count} |`)
        out.push('', '</details>')
    }
    out.push('')
    if (input.grep) {
        out.push('## 代码里的旧名字', '')
        if (!input.grep.length) out.push(`v2 代码（hub/src/v2、cli/src/v2、shared/src/v2；迁移代码和测试除外：${GREP_EXCLUDE.join('、')}）里没有已删除的旧工具名或旧表名。`)
        else {
            out.push('| 名字 | 类型 | 位置 | 代码/注释 | 内容 |', '|---|---|---|---|---|')
            for (const h of input.grep) out.push(`| ${h.name} | ${h.kind === 'tool' ? '工具' : '表'} | ${h.file}:${h.line} | ${h.comment ? '注释' : '**代码**'} | ${esc(h.text)} |`)
        }
        out.push('')
    }
    return out.join('\n')
}
