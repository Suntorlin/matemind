import { describe, expect, it } from 'vitest'
import { giveOwnMemoryGroup, memoryMaxOf, sessionsGroupBeside, type MemoryGroupHost } from './sessionMemory'

const OLD = '/user.slice/app.slice/matemind-v2-runner.service'
function setup(over: Partial<MemoryGroupHost> = {}, procs: Record<number, string> = { 10: OLD }) {
    const calls: [string, string, string[]][] = []
    const group = new Map(Object.entries(procs).map(([pid, g]) => [Number(pid), g]))
    const h: MemoryGroupHost = {
        platform: 'linux', memoryMax: '16G',
        systemd: async (method, signature, args) => {
            calls.push([method, signature, args])
            const pids = method === 'StartTransientUnit' ? [10] : args.slice(3).map(Number)
            for (const p of pids) group.set(p, `/matemind.slice/matemind-sessions.slice/${args[0]}`)
        },
        tree: () => [...group.keys()],
        groupOf: async (pid) => group.get(pid) ?? null,
        wait: async () => {},
        ...over
    }
    return { h, calls, group }
}

describe('a session in a memory group of its own', () => {
    it('moves the session into a scope below the slice of all sessions, with its cap, and lives on when one of its processes is ended', async () => {
        const { h, calls } = setup()
        const scope = await giveOwnMemoryGroup(10, h)
        expect(scope).toMatch(/^matemind-session-10-\w+\.scope$/)
        expect(calls).toHaveLength(1)
        const args = calls[0]![2].join(' ')
        expect(args).toContain('PIDs au 1 10')
        expect(args).toContain('Slice s matemind-sessions.slice')
        expect(args).toContain(`MemoryMax t ${16 * 2 ** 30}`)
        expect(args).toContain('OOMPolicy s continue')
        expect(args).not.toContain('MemoryHigh')
    })

    it('brings along what the session started before the move', async () => {
        const { h, calls, group } = setup({}, { 10: OLD, 11: OLD, 12: OLD })
        const scope = await giveOwnMemoryGroup(10, h)
        expect(calls[1]).toEqual(['AttachProcessesToUnit', 'ssau', [scope, '', '2', '11', '12']])
        expect([...new Set(group.values())]).toEqual([`/matemind.slice/matemind-sessions.slice/${scope}`])
    })

    it('does nothing on a Mac, and nothing where the runner sets no cap', async () => {
        for (const over of [{ platform: 'darwin' }, { memoryMax: undefined }, { memoryMax: '' }, { memoryMax: 'lots' }, { memoryMax: '200M' }]) {
            const { h, calls } = setup(over)
            expect(await giveOwnMemoryGroup(10, h)).toBeNull()
            expect(calls).toEqual([])
        }
    })

    it('never throws: no systemd, a refusal, a move that does not happen, a session that ended meanwhile', async () => {
        const no = async () => { throw new Error('Failed to connect to bus') }
        expect(await giveOwnMemoryGroup(10, setup({ systemd: no }).h)).toBeNull()
        expect(await giveOwnMemoryGroup(10, setup({ systemd: async () => {} }).h)).toBeNull()
        expect(await giveOwnMemoryGroup(10, setup({ systemd: async () => {}, groupOf: async () => null }).h)).toBeNull()
    })

    it('finds the group of all sessions beside the one of the runner', () => {
        const uid = 1000, user = `/user.slice/user-${uid}.slice/user@${uid}.service`
        expect(sessionsGroupBeside(`${user}/app.slice/matemind-v2-runner.service`)).toBe(`${user}/matemind.slice/matemind-sessions.slice`)
        expect(sessionsGroupBeside('/system.slice/runner.service')).toBeNull()
    })

    it('reads sizes', () => {
        expect([memoryMaxOf('16G'), memoryMaxOf('2048M'), memoryMaxOf('1G '), memoryMaxOf('16'), memoryMaxOf('-1G'), memoryMaxOf(undefined)])
            .toEqual([16 * 2 ** 30, 2 ** 31, 2 ** 30, null, null, null])
    })
})
