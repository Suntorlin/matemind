import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { codexShellConfig, guardSessionPath, sessionBinDir } from './sessionBin'

const run = (command: string, env: NodeJS.ProcessEnv) => spawnSync('sh', ['-c', command], { env, encoding: 'utf8' })

describe('matemind in a session', () => {
    it('is the one that says no, also in a script, and everything else is found as before', () => {
        const env: NodeJS.ProcessEnv = { PATH: '/opt/homebrew/bin:/usr/bin:/bin' }
        guardSessionPath(env)
        for (const name of ['matemind', 'matemind']) for (const command of [`${name} runner start-sync`, name, `sh -c '${name} claude'`]) {
            const out = run(command, env)
            expect(out.status).toBe(1)
            expect(out.stderr).toContain('线上执行程序不能从会话里启停')
        }
        expect(run('matemind --version', env).status).toBe(0)
        expect(run('command -v ls', env).stdout.trim()).toBe('/bin/ls')
    })

    it('stands in front once, however often it is called', () => {
        const env: NodeJS.ProcessEnv = { PATH: `/usr/bin:${sessionBinDir()}:/bin` }
        guardSessionPath(env)
        guardSessionPath(env)
        expect(env.PATH).toBe(`${sessionBinDir()}:/usr/bin:/bin`)
    })

    it('changes nothing when the folder is not there', () => {
        const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
        guardSessionPath(env, '/no/such/folder')
        expect(env.PATH).toBe('/usr/bin')
    })

    it('Codex starts no login shell there, or the profile of the user would put its folders in front again', () => {
        const env: NodeJS.ProcessEnv = { PATH: '/usr/bin' }
        expect(codexShellConfig(env)).toEqual({})
        guardSessionPath(env)
        expect(codexShellConfig(env)).toEqual({ allow_login_shell: false })
    })
})
