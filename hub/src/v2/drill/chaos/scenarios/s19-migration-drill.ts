import { join } from 'node:path'
import type { Database } from 'bun:sqlite'
import type { Scenario } from '../lib/scenario'
import { buildV1Fixture } from '../../../migrate/fixtures'
import { createSnapshot, openSnapshot, openTarget } from '../../../migrate/io'
import { runMigration, STEPS, type MigrateOptions, type MigrationStep } from '../../../migrate/fromV1'
import { fingerprint } from '../../../migrate/cli'

/**
 * 19. Data migration drill (plan §14): run the migration on a copy of the old database again
 * and again. Two runs give the same result, the verification report is all green, and a run
 * killed at any step can be run again from the start and reaches the same result.
 * Runs in-process against the v1 fixture; it does not need the hub under test.
 */
export const scenario: Scenario = {
    id: 19,
    title: '数据迁移演练',
    verifies: '旧库副本反复迁移：两次指纹一致、校验全绿、在任一步中途崩溃后从头重跑结果相同',
    status: 'core',
    owner: 'migrate',
    async run(_d, ctx) {
        const fx = buildV1Fixture()
        const open: Database[] = []
        try {
            const src = openSnapshot(createSnapshot(fx.livePath, join(fx.dir, 'snap.db')).path)
            open.push(src)
            const target = (name: string) => {
                const db = openTarget(join(fx.dir, `${name}.db`), src)
                open.push(db)
                return db
            }

            // Run 1: the verification report is all green.
            const first = target('run1')
            const red = runMigration(src, first, fx.opts).filter((r) => !r.ok || r.diffs.length > 0)
            ctx.expect('19 校验全绿', red.length === 0, red.map((r) => `${r.step}: ${r.diffs.join('; ')}`).join(' | '))
            const want = fingerprint(first)

            // Run 2 into a fresh target, and a re-run on top of run 1: same fingerprint.
            const second = target('run2')
            runMigration(src, second, fx.opts)
            ctx.expect('19 两次迁移指纹一致', fingerprint(second) === want)
            runMigration(src, first, fx.opts)
            ctx.expect('19 在已迁移的库上重跑不变', fingerprint(first) === want)

            // Killed inside each step in turn, then run again from the start on the same target.
            for (const victim of STEPS) {
                const dst = target(`crash-${victim.name}`)
                let died = false
                try {
                    runMigration(src, dst, fx.opts, STEPS.map((s) => (s === victim ? dieInside(s) : s)))
                } catch {
                    died = true
                }
                ctx.expect(`19 ${victim.name} 中途崩溃`, died)
                const rerun = runMigration(src, dst, fx.opts)
                ctx.expect(`19 ${victim.name} 崩溃后重跑全绿`, rerun.every((r) => r.ok && r.diffs.length === 0))
                ctx.expect(`19 ${victim.name} 崩溃后重跑指纹一致`, fingerprint(dst) === want)
            }
        } finally {
            for (const db of open.reverse()) db.close()
            fx.cleanup()
        }
    },
}

/** The step does its writes, then the process "dies" before COMMIT: its transaction rolls back. */
function dieInside(step: MigrationStep): MigrationStep {
    return {
        ...step,
        run(src: Database, dst: Database, opts: MigrateOptions) {
            step.run(src, dst, opts)
            throw new Error(`drill: killed inside ${step.name}`)
        },
    }
}
