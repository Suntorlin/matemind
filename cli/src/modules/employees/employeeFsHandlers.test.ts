import { chmod, mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager'
import { registerEmployeeFsHandlers } from './employeeFsHandlers'

describe('employee file RPCs', () => {
    let vault = ''
    const previous = process.env.MATEMIND_VAULT_ROOT
    const rpc = new RpcHandlerManager({ scopePrefix: 'm', logger: () => {} })
    registerEmployeeFsHandlers(rpc)
    const call = async (method: string, params: object) =>
        JSON.parse(await rpc.handleRequest({ method: `m:${method}`, params: JSON.stringify(params) })) as Record<string, unknown>

    beforeEach(async () => {
        vault = await mkdtemp(join(tmpdir(), 'employee-fs-'))
        process.env.MATEMIND_VAULT_ROOT = vault
        await mkdir(join(vault, 'staff/a'), { recursive: true })
        await writeFile(join(vault, 'staff/a/SOUL.md'), '# soul', 'utf8')
    })
    afterEach(async () => {
        await chmod(join(vault, 'staff/a'), 0o755).catch(() => {})
        await rm(vault, { recursive: true, force: true })
        if (previous === undefined) delete process.env.MATEMIND_VAULT_ROOT
        else process.env.MATEMIND_VAULT_ROOT = previous
    })

    it('reads a file and says a missing one is missing', async () => {
        expect(await call('employee-fs-read', { home: 'staff/a', path: 'SOUL.md' })).toMatchObject({ exists: true, content: '# soul' })
        expect(await call('employee-fs-read', { home: 'staff/a', path: 'AGENTS.md' })).toEqual({ exists: false, content: '', mtimeMs: 0 })
        expect(await call('employee-fs-stat', { home: 'staff/none', path: 'SOUL.md' })).toEqual({ exists: false, mtimeMs: 0 })
        expect(await call('employee-fs-list', { home: 'staff/none', path: '.' })).toEqual({ entries: [] })
    })

    // root ignores file modes, so the check cannot run there.
    it.skipIf(process.getuid?.() === 0)('answers an error, not "missing", for a folder it may not read', async () => {
        await chmod(join(vault, 'staff/a'), 0o000)
        const read = await call('employee-fs-read', { home: 'staff/a', path: 'SOUL.md' })
        expect(read.exists).toBeUndefined()
        expect(String(read.error)).toContain('EACCES')
        expect(String((await call('employee-fs-stat', { home: 'staff/a', path: 'SOUL.md' })).error)).toContain('EACCES')
    })
})
