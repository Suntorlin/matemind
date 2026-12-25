/**
 * v2 sessions start with the employee's own settings : the owner employee's folder and
 * model fill what the line's placement leaves open; the global default comes last. MATEMIND_ALLOWED_WORKDIRS refuses a
 * folder outside the roots — never a silent fallback to the global folder.
 */
import { DEFAULT_MODEL } from '@matemind/protocol/v2'
import { describe, expect, test } from 'bun:test'
import { linesHarness } from './testkit'
import { workdirRefusal } from './scheduler'

async function withEmployee(row: { directory?: string; model?: string }, options = {}) {
    const h = await linesHarness(options)
    h.db.query('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, directory TEXT NOT NULL, model TEXT, timezone TEXT NOT NULL)').run()
    h.db.query('INSERT INTO employees (id, directory, model, timezone) VALUES (?, ?, ?, ?)').run('E', row.directory ?? '', row.model ?? null, 'Asia/Tokyo')
    return h
}

async function mainWithWork(h: Awaited<ReturnType<typeof linesHarness>>) {
    await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
    const id = h.s.store.slotLine('default', 'E', 'main')!
    await h.s.post({ kind: 'user' }, { requestId: 'u', to: [id], kind: 'message', text: 'hello', workLineId: id })
    await h.s.tick()
    await h.s.drain()
    return id
}

describe('sessions start with the employee settings', () => {
    test('a new main line: the employee folder and model', async () => {
        const h = await withEmployee({ directory: '/work/e', model: 'opus-x' })
        await mainWithWork(h)
        expect(h.runner.spawns).toHaveLength(1)
        expect(h.runner.spawns[0]!.placement).toMatchObject({ directory: '/work/e', model: 'opus-x' })
    })

    test('no employee setting: the default folder of the executor, and the default model by its name', async () => {
        const h = await withEmployee({})
        await mainWithWork(h)
        expect(h.runner.spawns[0]!.placement.directory).toBeUndefined()
        expect(h.runner.spawns[0]!.placement.model).toBe(DEFAULT_MODEL)
    })

    test('a clone of the main line: the same folder and model (child follows its root owner)', async () => {
        const h = await withEmployee({ directory: '/work/e', model: 'opus-x' })
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        await h.u.spawnClone(h.s.actorForSession(main.id)!, { requestId: 'c', task: 'job' })
        await h.s.drain()
        expect(h.runner.spawns.at(-1)!.placement).toMatchObject({ directory: '/work/e', model: 'opus-x' })
    })

    test('a folder the line names itself wins over the employee setting', async () => {
        const h = await withEmployee({ directory: '/work/e', model: 'opus-x' })
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        await h.s.open(M, { kind: 'clone', requestId: 'o', parentId: h.s.store.lineBySession(main.id)!.id, employeeId: 'E', brief: 'x', message: { text: 'x' }, placement: { directory: '/work/other' } } as never)
        await h.s.drain()
        expect(h.runner.spawns.at(-1)!.placement).toMatchObject({ directory: '/work/other', model: 'opus-x' })
    })

    test('revive reads the setting again: a changed model counts for the next session', async () => {
        const h = await withEmployee({ directory: '/work/e', model: 'opus-x' })
        const id = await mainWithWork(h)
        const cs = h.s.line(id)!.current_session_id!
        h.db.query(`UPDATE employees SET model = 'opus-y' WHERE id = 'E'`).run()
        h.runner.session(cs).presence = 'offline'
        await h.s.reviveLine(id)
        await h.s.drain()
        expect(h.runner.spawns.at(-1)!.placement).toMatchObject({ model: 'opus-y' })
    })
})

describe('thinking level (employee_settings)', () => {
    test("the employee's think_effort fills Placement.effort; an empty folder ('') counts as not set", async () => {
        const h = await withEmployee({ directory: '', model: 'opus-x' })
        h.db.query(`INSERT INTO employee_settings (namespace, employee_id, think_effort, updated_at) VALUES ('default', 'E', 'xhigh', 0)`).run()
        await mainWithWork(h)
        expect(h.runner.spawns[0]!.placement).toMatchObject({ effort: 'xhigh', model: 'opus-x' })
        expect(h.runner.spawns[0]!.placement.directory).toBeUndefined()
    })

    test('a level the line sets itself wins', async () => {
        const h = await withEmployee({ directory: '/work/e' })
        h.db.query(`INSERT INTO employee_settings (namespace, employee_id, think_effort, updated_at) VALUES ('default', 'E', 'xhigh', 0)`).run()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        await h.s.open(M, { kind: 'clone', requestId: 'o', parentId: h.s.store.lineBySession(main.id)!.id, employeeId: 'E', brief: 'x', message: { text: 'x' }, placement: { effort: 'low' } } as never)
        await h.s.drain()
        expect(h.runner.spawns.at(-1)!.placement.effort).toBe('low')
    })
})

describe('MATEMIND_ALLOWED_WORKDIRS: refused, never the global folder', () => {
    test('the refusal names the folder and the roots', () => {
        expect(workdirRefusal('/srv/app', ['/trial'])).toContain('/srv/app')
        expect(workdirRefusal('/srv/app', ['/trial'])).toContain('/trial')
        expect(workdirRefusal('/trial/x', ['/trial'])).toBeNull()
        expect(workdirRefusal('/trialx', ['/trial'])).not.toBeNull()
        expect(workdirRefusal('/anything', null)).toBeNull()
    })

    test('a user opens work for an employee whose folder is outside: invalid_input, nothing written', async () => {
        const h = await withEmployee({ directory: '/srv/real-repo' }, { allowedWorkdirs: ['/trial'] })
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        const main = h.s.store.slotLine('default', 'E', 'main')!
        const before = h.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM work_lines').get()!.n
        let err: { code?: string; message?: string } = {}
        try {
            await h.s.open({ kind: 'user' }, { kind: 'task', requestId: 't', parentId: main, upstream: 'user', employeeId: 'E', title: 'x', brief: 'x', message: { text: 'x' } } as never)
        } catch (e) {
            err = e as typeof err
        }
        expect(err.code).toBe('invalid_input')
        expect(err.message).toContain('/srv/real-repo')
        expect(err.message).toContain('/trial')
        expect(h.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM work_lines').get()!.n).toBe(before)
    })

    test('itemAssign to an employee whose folder is outside: invalid_input, the item keeps its owner', async () => {
        const h = await withEmployee({ directory: '/srv/real-repo' }, { allowedWorkdirs: ['/trial'] })
        await h.s.ensureEmployeeMainLines([{ id: 'E', createdAt: 1 }])
        const item = await h.s.open({ kind: 'user' }, { kind: 'task', requestId: 't', upstream: 'user', title: 'x', brief: 'x', pauseReason: 'draft', message: { text: 'x' } } as never)
        const before = h.s.store.spec(item.lineId)!.employee_id
        let code = ''
        try {
            await h.s.assignItem({ kind: 'user' }, { requestId: 'a', lineId: item.lineId, employeeId: 'E', mainLineId: h.s.store.slotLine('default', 'E', 'main') })
        } catch (e) {
            code = (e as { code: string }).code
        }
        expect(code).toBe('invalid_input')
        expect(h.s.store.spec(item.lineId)!.employee_id).toBe(before)
        expect(h.s.line(item.lineId)!.parent_id).toBeNull()
    })

    test('the main line (opened by the system) does not start in the global folder: the start fails with the reason', async () => {
        const h = await withEmployee({ directory: '/srv/real-repo' }, { allowedWorkdirs: ['/trial'] })
        const id = await mainWithWork(h)
        expect(h.runner.spawns).toHaveLength(0)
        const op = h.db.query<{ status: string; error: string }, [string]>('SELECT status, error FROM spawn_operations WHERE line_id = ?').get(id)!
        expect(op.status).toBe('failed')
        expect(op.error).toContain('/srv/real-repo')
    })
})

describe('the machine follows the employee, as a pair with the folder (解冻前必修)', () => {
    async function withVmEmployee(options = {}) {
        const h = await linesHarness(options)
        h.db.query('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, machine_id TEXT NOT NULL, directory TEXT NOT NULL, model TEXT, timezone TEXT NOT NULL)').run()
        h.db.query(`INSERT INTO employees (id, machine_id, directory, model, timezone) VALUES ('E', 'vm', '/srv/vm-work', NULL, 'Asia/Tokyo')`).run()
        return h
    }

    test('a main line with placement {}: the employee machine and folder together (not the default machine)', async () => {
        const h = await withVmEmployee()
        const id = await mainWithWork(h)
        expect(h.runner.spawns[0]!.placement).toMatchObject({ machineId: 'vm', directory: '/srv/vm-work' })
        expect(h.db.query<{ machine_id: string }, [string]>('SELECT machine_id FROM spawn_operations WHERE line_id = ?').get(id)!.machine_id).toBe('vm')
    })

    test('a line that names another machine does not take the employee folder', async () => {
        const h = await withVmEmployee()
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        await h.s.open(h.s.actorForSession(main.id)!, { kind: 'clone', requestId: 'o', parentId: h.s.store.lineBySession(main.id)!.id, employeeId: 'E', brief: 'x', message: { text: 'x' }, placement: { machineId: 'mac' } } as never)
        await h.s.drain()
        const p = h.runner.spawns.at(-1)!.placement
        expect(p.machineId as string | undefined).toBe('mac')
        expect(p.directory).toBeUndefined()
    })

    test('the employee machine is offline: the start waits (op requested), never on the default machine; back online → it starts there', async () => {
        const h = await withVmEmployee()
        const online = new Set<string>(['mac'])
        h.s.machineOnlineProbe = (m) => online.has(m)
        const id = await mainWithWork(h)
        for (let i = 0; i < 4; i++) {
            h.clock.advance(3 * 60_000)
            await h.s.tick()
            await h.s.drain()
        }
        expect(h.runner.spawns).toHaveLength(0)
        const ops = h.db.query<{ status: string; machine_id: string }, [string]>('SELECT status, machine_id FROM spawn_operations WHERE line_id = ?').all(id)
        expect(ops).toHaveLength(1)
        expect(ops[0]).toMatchObject({ status: 'requested', machine_id: 'vm' })
        online.add('vm')
        h.clock.advance(3 * 60_000)
        await h.s.tick()
        await h.s.drain()
        expect(h.runner.spawns).toHaveLength(1)
        expect(h.runner.spawns[0]!.placement).toMatchObject({ machineId: 'vm', directory: '/srv/vm-work' })
        expect(h.s.line(id)!.current_session_id).toBeTruthy()
    })
})
