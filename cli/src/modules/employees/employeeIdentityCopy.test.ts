import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadEmployeeIdentityBlock } from '@/agent/utils/matemindAgentInstructions'
import { resolveEmployeeDir } from './employeeIdentityCopy'

describe('resolveEmployeeDir', () => {
    let root: string
    let vaultRoot: string
    let copyRoot: string
    const saved = { ...process.env }

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'matemind-identity-copy-'))
        vaultRoot = join(root, 'vault')
        copyRoot = join(root, 'employee-identity')
        mkdirSync(vaultRoot, { recursive: true })
    })

    afterEach(() => {
        for (const key of Object.keys(process.env)) if (key.startsWith('MATEMIND_EMPLOYEE_')) delete process.env[key]
        Object.assign(process.env, saved)
        rmSync(root, { recursive: true, force: true })
    })

    it('reads the home folder when it is on this machine', async () => {
        mkdirSync(join(vaultRoot, 'Matemind/员工/Tester'), { recursive: true })
        const result = await resolveEmployeeDir({ id: 'emp-1', home: 'Matemind/员工/Tester' }, { vaultRoot, copyRoot })
        expect(result).toEqual({ dir: join(vaultRoot, 'Matemind/员工/Tester'), copy: false })
    })

    it('writes the identity the hub sent, and a session on another machine reads it as its identity', async () => {
        // The home path is a path of the home machine: it is not on this machine.
        const employee = { id: 'emp-1', home: '/Users/me/Obsidian/Matemind/员工/创意经理' }
        const result = await resolveEmployeeDir(
            { ...employee, identity: { soul: '# 我是创意经理', agents: '# 规程\n\n## 压缩时保留\n- 当前目标', memory: '# 长期记忆\n- 不做动物题材' } },
            { vaultRoot: null, copyRoot }
        )
        expect(result).toEqual({ dir: join(copyRoot, 'emp-1'), copy: true })
        expect(readFileSync(join(copyRoot, 'emp-1', 'SOUL.md'), 'utf8')).toBe('# 我是创意经理')

        // What the runner sets for the child, and what the child then puts in its system prompt.
        process.env.MATEMIND_EMPLOYEE_ID = 'emp-1'
        process.env.MATEMIND_EMPLOYEE_NAME = '创意经理'
        process.env.MATEMIND_EMPLOYEE_ROLE = 'clone'
        process.env.MATEMIND_EMPLOYEE_DIR = join(copyRoot, 'emp-1')
        process.env.MATEMIND_EMPLOYEE_DIR_COPY = '1'
        const block = loadEmployeeIdentityBlock() ?? ''
        expect(block).toContain('You are the digital employee "创意经理" (id emp-1)')
        expect(block).toContain('Your home folder is on another machine')
        expect(block).toContain('<employee-soul')
        expect(block).toContain('# 我是创意经理')
        expect(block).toContain('<employee-agents')
        expect(block).toContain('不做动物题材')
        expect(block).toContain('You are a clone.')

        // The next spawn replaces the copy; a file that is gone at home does not stay.
        await resolveEmployeeDir({ ...employee, identity: { soul: '# 新的人设' } }, { vaultRoot: null, copyRoot })
        expect(readFileSync(join(copyRoot, 'emp-1', 'SOUL.md'), 'utf8')).toBe('# 新的人设')
        expect(existsSync(join(copyRoot, 'emp-1', 'MEMORY.md'))).toBe(false)
    })

    it('a resumed session without a new copy reads the copy from its start', async () => {
        const employee = { id: 'emp-1', home: 'Matemind/员工/不在这台机器' }
        await resolveEmployeeDir({ ...employee, identity: { soul: '# 人设' } }, { vaultRoot, copyRoot })
        expect(await resolveEmployeeDir(employee, { vaultRoot, copyRoot })).toEqual({ dir: join(copyRoot, 'emp-1'), copy: true })
        expect(await resolveEmployeeDir(employee, { vaultRoot: null, copyRoot })).toEqual({ dir: join(copyRoot, 'emp-1'), copy: true })
    })

    it('keeps the old behaviour without a copy: the vault path, or an error without a vault', async () => {
        const employee = { id: 'emp-2', home: 'Matemind/员工/New' }
        expect(await resolveEmployeeDir(employee, { vaultRoot, copyRoot })).toEqual({ dir: join(vaultRoot, 'Matemind/员工/New'), copy: false })
        expect(await resolveEmployeeDir(employee, { vaultRoot: null, copyRoot })).toMatchObject({ error: expect.stringContaining('vaultRoot') })
    })

    it('refuses an employee id that is not a folder name', async () => {
        const result = await resolveEmployeeDir({ id: '../x', home: 'h', identity: { soul: 's' } }, { vaultRoot, copyRoot })
        expect(result).toMatchObject({ error: expect.stringContaining('cannot name a folder') })
        writeFileSync(join(root, 'x'), '')
    })
})
