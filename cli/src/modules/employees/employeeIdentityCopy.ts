import { existsSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/** The identity files the hub sends along when the session runs on a machine without the employee's home folder. */
export type EmployeeIdentityCopy = { soul?: string; agents?: string; memory?: string }

const COPY_FILES: Array<{ key: keyof EmployeeIdentityCopy; file: string }> = [
    { key: 'soul', file: 'SOUL.md' },
    { key: 'agents', file: 'AGENTS.md' },
    { key: 'memory', file: 'MEMORY.md' }
]

export type EmployeeDir = { dir: string; copy: boolean } | { error: string }

/**
 * The folder an employee session reads SOUL, AGENTS and MEMORY from.
 * - The hub sent the files (the session runs away from the home machine): they are written under `copyRoot/<id>`,
 *   replacing the last copy, and the session reads that folder.
 * - The home folder is on this machine: the session reads it, as before.
 * - Neither, but an older copy is here (a clone on another machine that is resumed): the session reads the copy.
 */
export async function resolveEmployeeDir(
    employee: { id: string; home: string; identity?: EmployeeIdentityCopy },
    where: { vaultRoot: string | null; copyRoot: string }
): Promise<EmployeeDir> {
    const copyDir = /^[A-Za-z0-9_-]{1,64}$/.test(employee.id) ? join(where.copyRoot, employee.id) : null
    if (employee.identity) {
        if (!copyDir) return { error: `Employee id "${employee.id}" cannot name a folder` }
        await mkdir(copyDir, { recursive: true })
        for (const { key, file } of COPY_FILES) {
            const content = employee.identity[key]
            if (typeof content === 'string' && content.trim()) await writeFile(join(copyDir, file), content, 'utf8')
            // A file that is gone on the home machine must not live on in the copy.
            else await rm(join(copyDir, file), { force: true })
        }
        return { dir: copyDir, copy: true }
    }
    const home = where.vaultRoot ? resolve(where.vaultRoot, employee.home) : null
    if (home && existsSync(home)) return { dir: home, copy: false }
    if (copyDir && COPY_FILES.some(({ file }) => existsSync(join(copyDir, file)))) return { dir: copyDir, copy: true }
    if (home) return { dir: home, copy: false }
    return { error: 'vaultRoot is not configured on this machine; employee sessions need it' }
}
