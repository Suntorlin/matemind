/**
 * AD-35 in the migration: positions (小哈 = overseer, a new 主管 = supervisor) and an owner on every
 * line. The position writes go through the identity module (identity/roles.ts).
 */
import type { Database } from 'bun:sqlite'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ensureSupervisor, positions, setPosition, SUPERVISOR_NAME, supervisorId } from '../../identity/roles'
import { field, stats, type MigrationStep, type SampleCheck } from '../context'
import { count, NS } from '../util'
import { ensureMainLine } from './employees'

/** The v1 overseer. v1 marks it by name only. */
export const OVERSEER_NAME = '小哈'

function overseerId(dst: Database): string | null {
    return (dst.query('SELECT id FROM employees WHERE namespace = ? AND name = ? ORDER BY created_at LIMIT 1').get(NS, OVERSEER_NAME) as { id: string } | null)?.id ?? null
}

export const rolesStep: MigrationStep = {
    name: 'roles',
    label: '职位（主管、小哈）',
    run(_src, dst, opts) {
        const notes: string[] = []
        const ov = overseerId(dst)
        if (ov) setPosition(dst, NS, ov, 'overseer', opts.now)
        else notes.push(`没有名为「${OVERSEER_NAME}」的员工，overseer 空着`)
        const sup = ensureSupervisor(dst, NS, { now: opts.now, vaultDir: opts.vaultDst, workRoot: opts.workRoot ?? null })
        if (!sup) return stats(1, 0, 1, [...notes, '没有员工也没有机器，主管没建'])
        // Main line like every other employee's. No hold here: the deploy seeds put the trial hold on every
        // main and key line alike (a hold only on this line made it behave unlike the others, s20 / F7).
        ensureMainLine(dst, sup.id, opts.now, opts.now, null)
        notes.push(sup.created ? '新建主管（含主线）' : '主管已存在')
        return stats(1, sup.created ? 1 : 0, sup.created ? 0 : 1, notes)
    },
    verify(_src, dst, opts) {
        const diffs: string[] = []
        const pos = positions(dst, NS)
        const sups = [...pos].filter(([, p]) => p === 'supervisor').map(([id]) => id)
        const ovs = [...pos].filter(([, p]) => p === 'overseer').map(([id]) => id)
        if (sups.length !== 1) diffs.push(`supervisor 应为 1 位，实际 ${sups.length}`)
        const sup = sups[0] ?? supervisorId(NS)
        const row = dst.query('SELECT name, status, home_path, machine_id, directory FROM employees WHERE id = ?').get(sup) as Record<string, string> | null
        if (!row) diffs.push('主管没有员工记录')
        if (!dst.query("SELECT 1 FROM line_slots WHERE employee_id = ? AND slot_key = 'main'").get(sup)) diffs.push('主管没有主线')
        const ov = overseerId(dst)
        if (ov && (ovs.length !== 1 || ovs[0] !== ov)) diffs.push(`overseer 应为 ${OVERSEER_NAME}（${ov}），实际 ${ovs.join(',') || '无'}`)
        if (opts.vaultDst && row) for (const f of ['SOUL.md', 'AGENTS.md']) if (!existsSync(join(opts.vaultDst, row.home_path, f))) diffs.push(`主管缺 ${f}`)
        const samples: SampleCheck[] = row ? [{ object: '主管', id: sup, fields: [
            field('name', SUPERVISOR_NAME, row.name), field('status', 'active', row.status),
            field('position', 'supervisor', pos.get(sup)), field('小哈 position', ov ? 'overseer' : null, ov ? pos.get(ov) : null),
        ] }] : []
        return {
            ok: diffs.length === 0, diffs, samples,
            explained: [
                `新建员工「${SUPERVISOR_NAME}」（AD-35）：没指定员工的事项归它；id 由 namespace 派生，重复跑不会多建；SOUL、AGENTS 已存在时不覆盖`,
                '主管的机器、agent、账号组沿用小哈的；工作目录放在多数员工共用的目录下',
                `${OVERSEER_NAME}记为 overseer；其余员工没有行，即 staff`,
            ],
        }
    },
}

export const ownersStep: MigrationStep = {
    name: 'owners',
    label: '线的负责员工（owner）',
    run(_src, dst) {
        const sup = (dst.query("SELECT employee_id FROM employee_roles WHERE namespace = ? AND position = 'supervisor'").get(NS) as { employee_id: string } | null)?.employee_id
        if (!sup) return stats(0, 0, 0, ['没有主管，跳过'])
        const roots = dst.query(`UPDATE line_specs SET employee_id = ? WHERE employee_id IS NULL
            AND line_id IN (SELECT id FROM work_lines WHERE parent_id IS NULL)`).run(sup).changes
        // Children inherit the owner of their root line.
        const kids = dst.query(`UPDATE line_specs SET employee_id = (
                SELECT rs.employee_id FROM work_lines w JOIN line_specs rs ON rs.line_id = w.root_id WHERE w.id = line_specs.line_id)
            WHERE employee_id IS NULL`).run().changes
        return stats(roots + kids, roots + kids, 0, [`根线补给主管 ${roots} 条，子线按根线补 ${kids} 条`])
    },
    verify(_src, dst) {
        const diffs: string[] = []
        const empty = count(dst, 'SELECT count(*) FROM line_specs WHERE employee_id IS NULL')
        if (empty) diffs.push(`${empty} 条线没有负责员工`)
        const mismatch = count(dst, `SELECT count(*) FROM work_lines w JOIN line_specs s ON s.line_id = w.id JOIN line_specs rs ON rs.line_id = w.root_id
            WHERE w.parent_id IS NOT NULL AND s.employee_id IS NOT rs.employee_id AND w.kind NOT IN ('ask','tell')`)
        if (mismatch) diffs.push(`${mismatch} 条子线的负责员工和根线不同`)
        return { ok: diffs.length === 0, diffs, samples: [], explained: ['没选员工的根线归主管；子线继承根线的负责员工（L10）'] }
    },
}
