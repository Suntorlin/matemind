/** 新建和删除员工, through the routes, on the real store and the real v1 employee service; only the machines are fake. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { V2_ROUTES } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { EmployeeService, type EmployeeHost } from '../../sync/employeeService'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags } from '../kernel/flags'
import { getLinesRuntime } from '../lines/runtime'
import { FakeRunner } from '../lines/testkit'
import { connectStaffToV1 } from './connectV1'
import { rootOn } from './staff'

const VAULT = mkdtempSync(join(tmpdir(), 'matemind-staff-'))
const ENV = { MATEMIND_VAULT_DIR: VAULT, MATEMIND_ALLOWED_WORKDIRS: '/Users/me/.matemind/work:/home/me/.matemind/work', MATEMIND_V2_DEFAULT_MACHINE: 'mac' } as const
const before: Record<string, string | undefined> = {}
beforeAll(() => { for (const [k, v] of Object.entries(ENV)) { before[k] = process.env[k]; process.env[k] = v } })
afterAll(() => { for (const k of Object.keys(ENV)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k] } rmSync(VAULT, { recursive: true, force: true }) })

const OLD = [['sup', '主管', 'supervisor'], ['xh', '小哈', 'overseer'], ['a', '小秘书', null], ['b', '设计经理', null]] as const

async function app(env: Record<string, string> = {}, opts: { fresh?: boolean } = {}) {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 23, 1))
    if (!opts.fresh) for (const [id, name] of OLD) store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'mac', directory: `/Users/me/.matemind/work/${name}`, agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock, flags: readInstanceFlags(env) })
    if (!opts.fresh) for (const [id, , position] of OLD) if (position) db.query('INSERT OR REPLACE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES (?, ?, ?, 0)').run('default', id, position)
    if (!opts.fresh) db.query("DELETE FROM employees WHERE id NOT IN ('sup','xh','a','b')").run() // the supervisor boot made; ours holds the role

    const files = new Map<string, string>(), spawned: string[] = []
    const machines = [{ id: 'mac', active: !opts.fresh, host: 'mac-mini', homeDir: '/Users/me' }, { id: 'vm', active: !opts.fresh, host: 'vm-1', homeDir: '/home/me' }, { id: 'far', active: !opts.fresh, host: 'far', homeDir: '/srv/far' }]
    const broken = { fs: false }
    const at = (m: string, home: string, path: string) => `${m}:${home}/${path}`
    const service = new EmployeeService(store, {
        machineOnline: (_ns: string, id: string) => !!machines.find((m) => m.id === id)?.active,
        spawn: async () => { spawned.push('v1'); return { error: 'no' } },
        fs: {
            init: async (m: string, p: { home: string; name: string }) => { if (broken.fs) throw new Error('vaultRoot is not configured'); files.set(at(m, p.home, 'SOUL.md'), files.get(at(m, p.home, 'SOUL.md')) ?? `# ${p.name}\n\n- 我是谁：\n- 我的语气：\n`); files.set(at(m, p.home, 'AGENTS.md'), '# 规程\n') },
            read: async (m: string, p: { home: string; path: string }) => ({ exists: files.has(at(m, p.home, p.path)), content: files.get(at(m, p.home, p.path)) ?? '', mtimeMs: 1 }),
            write: async (m: string, p: { home: string; path: string; content: string }) => { files.set(at(m, p.home, p.path), p.content); return { mtimeMs: 1 } },
            stat: async () => ({ exists: false, mtimeMs: 0 }), list: async () => [],
        },
        changed: () => {}, timezone: () => 'Asia/Tokyo',
    } as unknown as EmployeeHost)
    connectStaffToV1(v2.kernel, { getEmployeeService: () => service, getMachinesByNamespace: () => machines.map((m) => ({ id: m.id, active: m.active, metadata: { host: m.host, homeDir: m.homeDir } })) as never })

    const runner = new FakeRunner(), rt = getLinesRuntime(v2.kernel)
    v2.kernel.executors.register('claude', runner)
    runner.presence = (id: string) => rt.presence.presence(id)
    rt.employeeSource = () => store.employees.listAll().filter((e) => e.status === 'active').map((e) => ({ id: e.id, createdAt: e.createdAt }))
    await rt.scheduler.ensureEmployeeMainLines(rt.employeeSource())
    const hono = new Hono()
    v2.router.mount(hono)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const http = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
        const res = await hono.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: await res.json() }
    }
    let n = 0
    const rid = () => `r${++n}`
    const create = (over: Record<string, unknown> = {}) => http('POST', '/employees', { name: '价格观察员', role: '每周查对手的价格', machineId: 'mac', requestId: rid(), ...over })
    const tick = async (times = 3) => { for (let i = 0; i < times; i++) { clock.advance(60_000); await v2.tick(); await rt.scheduler.drain() } }
    const item = async (title: string, employeeId = 'a') => (await http('POST', '/compose', { text: title, to: { kind: 'new_item', employeeId, title }, requestId: rid() })).body.lineId as string
    const ask = (question: string, lineId: string | null, source = 'line:x') => v2.kernel.inbox.put({ kind: 'decision', title: question, lineId: lineId as never, employeeId: 'a' as never, dedupeKey: null, payload: { question, options: [{ id: 'y', label: '好' }], source } })
    const one = <T,>(sql: string, ...args: string[]) => db.query(sql).get(...args) as T
    const row = (sql: string, ...args: string[]) => one<Record<string, unknown>>(sql, ...args)
    return { store, db, v2, rt, runner, http, create, tick, item, ask, one, row, rid, files, machines, broken, spawned, clock, s: rt.scheduler }
}

const FROZEN = { MATEMIND_TRIAL_FROZEN: '1', MATEMIND_LINES_AUTOSPAWN_DISABLED: '1' }

describe('新建员工', () => {
    test('is complete at once: role, settings, main line, on the wall, takes work and starts on its own machine and folder', async () => {
        const t = await app()
        const { status, body } = await t.create({ model: 'opus', effort: 'high', machineId: 'vm' })
        expect(status).toBe(200)
        expect(V2_ROUTES.employeeCreate.response.safeParse(body).success).toBe(true)
        const id = body.card.id
        expect(body.card).toMatchObject({ name: '价格观察员', role: '每周查对手的价格', machineId: 'vm', position: 'staff', mainLineId: `line-main-${id}`, settings: { model: 'opus', effort: 'high', directory: '/home/me/.matemind/work/价格观察员' } })
        expect(t.files.get('vm:Matemind/员工/价格观察员/SOUL.md')).toContain('- 我是谁：每周查对手的价格')
        expect((await t.http('GET', '/employees')).body.items.map((e: { id: string }) => e.id)).toContain(id)

        const line = await t.item('查一次价格', id)
        await t.tick(1)
        expect(t.runner.spawns).toHaveLength(1)
        expect(t.runner.spawns[0]!.placement).toMatchObject({ machineId: 'vm', directory: '/home/me/.matemind/work/价格观察员', model: 'claude-opus-5-6', effort: 'high' })
        expect(t.s.store.spec(line)!.employee_id).toBe(id)
        expect(t.spawned).toEqual([]) // never a session of the old kind
        // The next ticks open no second main line.
        await t.tick()
        expect(t.one<{ n: number }>("SELECT count(*) AS n FROM work_lines l JOIN line_specs s ON s.line_id = l.id WHERE l.kind = 'main' AND s.employee_id = ?", id).n).toBe(1)
    })

    test('a frozen instance: created, held like everyone else, and nothing starts, whatever the user or a tick does', async () => {
        const t = await app(FROZEN)
        const { body } = await t.create()
        const id = body.card.id as string, main = body.card.mainLineId as string
        expect(body.card).toMatchObject({ state: 'paused', pauseReason: 'trial' })
        expect((await t.http('GET', '/employees')).body.items.map((e: { pauseReason: string }) => e.pauseReason)).toEqual(Array(5).fill('trial'))
        await t.item('先做这件', id)
        await t.http('POST', '/compose', { text: '你好', to: { kind: 'employee', employeeId: id }, requestId: t.rid() })
        expect((await t.http('POST', `/lines/${main}/update`, { op: 'resume', requestId: t.rid() })).status).not.toBe(200)
        await t.tick(5)
        expect(t.runner.spawns).toEqual([])
        expect(t.spawned).toEqual([])
        expect(t.one<{ n: number }>('SELECT count(*) AS n FROM spawn_operations').n).toBe(0)
        expect(t.s.pauseReason(main)).toBe('trial')
    })

    test('machine and folder are a pair; the default machine comes first; a machine with no allowed folder says so', async () => {
        const t = await app()
        const { body } = await t.http('GET', '/employees/machines')
        expect(V2_ROUTES.employeeMachines.response.safeParse(body).success).toBe(true)
        expect(body.items).toEqual([
            { id: 'mac', name: 'mac-mini', online: true, isDefault: true, folder: '/Users/me/.matemind/work' },
            { id: 'far', name: 'far', online: true, isDefault: false, folder: null },
            { id: 'vm', name: 'vm-1', online: true, isDefault: false, folder: '/home/me/.matemind/work' },
        ])
        expect((await t.create({ machineId: 'far' })).body).toMatchObject({ ok: false, message: '「far」上还没有给员工用的文件夹，换一台' })
        // No list of roots: where the others are, else a folder in the home of that machine.
        expect(rootOn('/home/me', null, [])).toBe('/home/me/Matemind')
        expect(rootOn('/home/me', null, ['/data/x/a', '/data/x/b', '/tmp/c'])).toBe('/data/x')
        expect(rootOn('/srv/x', ['/srv/xy'], [])).toBeNull()
    })

    test('says in plain words why not, and leaves nothing behind', async () => {
        const t = await app()
        const count = () => t.one<{ n: number }>('SELECT count(*) AS n FROM employees').n
        t.machines[1]!.active = false
        const off = await t.create({ machineId: 'vm' })
        expect(off).toMatchObject({ status: 503, body: { message: '「vm-1」没连上。员工的文件要放在那台机器上，等它连上，或者换一台' } })
        t.broken.fs = true
        expect((await t.create()).body.message).toBe('没能在「mac-mini」上放好他的文件，什么都没有建')
        t.broken.fs = false
        expect(await t.create({ name: '设计经理' })).toMatchObject({ status: 409, body: { message: '已经有一位叫「设计经理」的员工，换个名字' } })
        expect((await t.create({ name: '../..' })).body.message).toBe('名字里要有字，换一个')
        expect(count()).toBe(4)
        // A name cannot leave the root.
        expect((await t.create({ name: '../../x' })).body.card.settings.directory).toBe('/Users/me/.matemind/work/x')
    })

    test('the same request twice makes one employee; a refused one may try again', async () => {
        const t = await app()
        const [a, b] = await Promise.all([t.create({ requestId: 'same' }), t.create({ requestId: 'same' })])
        expect(b.body.card.id).toBe(a.body.card.id)
        t.broken.fs = true
        expect((await t.create({ name: '二号', requestId: 'again' })).status).toBe(503)
        t.broken.fs = false
        expect((await t.create({ name: '二号', requestId: 'again' })).status).toBe(200)
    })
})

describe('删除员工', () => {
    test('主管 and 小哈 stay; the name must match; open work needs a choice', async () => {
        const t = await app()
        for (const [id, name] of [['sup', '主管'], ['xh', '小哈']]) expect((await t.http('POST', `/employees/${id}/remove`, { name, work: { to: 'close' }, requestId: t.rid() })).body).toMatchObject({ ok: false, message: `${name}不能删除` })
        await t.item('写周报')
        expect((await t.http('POST', '/employees/a/remove', { name: '小书', work: { to: 'close' }, requestId: t.rid() })).body.message).toBe('名字对不上，要输入「小秘书」')
        expect((await t.http('POST', '/employees/a/remove', { name: '小秘书', requestId: t.rid() })).body.message).toBe('小秘书手上还有事，先选交给谁，或者一起关掉')
        for (const employeeId of ['a', 'xh', 'nobody']) expect((await t.http('POST', '/employees/a/remove', { name: '小秘书', work: { to: 'hand', employeeId }, requestId: t.rid() })).status).toBe(409)
        expect(t.store.employees.get('a', 'default')!.status).toBe('active')
    })

    async function busy(env: Record<string, string> = {}) {
        const t = await app(env)
        const going = await t.item('写周报')
        const note = (await t.http('POST', '/items', { title: '以后再说', text: '', employeeId: 'a', start: false, requestId: t.rid() })).body.item.line.id as string
        await t.tick(1)
        const sched = (await t.http('POST', '/schedules', { employeeId: 'a', name: '晨报', cron: '0 8 * * *', prompt: '发晨报', mode: 'main', enabled: true, requestId: t.rid() })).body.item.id as string
        const q1 = t.ask('周报发给谁？', going), q2 = t.ask('要不要改名？', 'line-main-a')
        t.db.query("INSERT INTO reports (id, namespace, title, status, markdown, metadata, created_at, updated_at) VALUES ('rep', 'default', '上周的周报', 'done', '# x', '{\"v1\":{\"employeeId\":\"a\"}}', 1, 1)").run()
        // A question in a report it wrote in its own dialogue.
        t.db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES ('cmd', 'default', 'system:lines', 'deliver', 'd', '-', 1)").run()
        t.db.query("INSERT INTO reports (id, namespace, title, status, markdown, metadata, created_at, updated_at) VALUES ('rep2', 'default', '两个标题', 'done', ?, NULL, 1, 1)").run('```decide\n用哪个标题？\n- 甲\n- 乙\n```')
        t.db.query("INSERT INTO deliveries (id, namespace, command_id, line_id, kind, text, report_id, created_at) VALUES ('del', 'default', 'cmd', 'line-main-a', 'report', '两个标题', 'rep2', 1)").run()
        t.db.query("INSERT INTO memory_entries (id, namespace, chain_id, text, coordinates, maturity, origin, valid_from, status, tier, created_at, updated_at) VALUES ('mem', 'default', 'mem', '周报用表格', '{\"employee\":\"a\"}', 'experience', 'user_said', 1, 'active', 'resident', 1, 1)").run()
        t.db.query("INSERT INTO memory_entry_tags (memory_id, kind, key, value) VALUES ('mem', 'coord', 'employee', 'a')").run()
        t.db.query("INSERT INTO issues (id, namespace, employee_id, text, status, created_at, updated_at) VALUES ('iss', 'default', 'a', '权限不够', 'open', 1, 1)").run()
        // Another employee waits for an answer from this one.
        const asked = await t.s.open({ kind: 'system', component: 'lines' }, { kind: 'ask', requestId: 'ask', parentId: 'line-main-b', assigneeLineId: 'line-main-a', title: '周报在哪？', message: { text: '周报在哪？', kind: 'ask' } })
        return { ...t, going, note, sched, q1, q2, asked: asked.lineId }
    }
    /** Whatever the choice was, nothing may point at a line or an employee that is not there any more. */
    async function noOrphans(t: Awaited<ReturnType<typeof busy>>) {
        const gone = await t.http('GET', '/employees/a')
        expect(gone.body.card).toMatchObject({ gone: true, name: '小秘书（已删除）', mainLineId: null, openItems: 0 })
        const list = await t.http('GET', '/employees')
        expect(V2_ROUTES.employeeList.response.safeParse(list.body).success).toBe(true)
        expect(list.body.items.map((e: { id: string }) => e.id)).not.toContain('a')
        expect(list.body.gone).toEqual([{ id: 'a', name: '小秘书（已删除）' }])
        expect(t.one<{ n: number }>("SELECT count(*) AS n FROM work_lines l JOIN line_specs s ON s.line_id = l.id WHERE s.employee_id = 'a' AND l.status NOT IN ('closed','failed')").n).toBe(0)
        expect(t.one<{ n: number }>("SELECT count(*) AS n FROM inbox_items WHERE employee_id = 'a' AND status IN ('open','seen') AND kind <> 'delivery'").n).toBe(0)
        expect(t.one<{ n: number }>("SELECT count(*) AS n FROM issues WHERE employee_id = 'a' AND status = 'open'").n).toBe(0)
        expect((await t.http('GET', '/asks')).body.items.filter((a: { employeeId: string | null }) => a.employeeId === 'a')).toEqual([])
        // Reports and memories are there, under the old name; the closed main dialogue still opens.
        expect((await t.http('GET', '/reports?employeeId=a')).body.items.map((r: { id: string }) => r.id).sort()).toEqual(['rep', 'rep2'])
        expect(t.one<{ status: string }>("SELECT status FROM memory_entries WHERE id = 'mem'").status).toBe('active')
        expect((await t.http('GET', '/lines/line-main-a/messages')).status).toBe(200)
        // The one who asked hears about it.
        expect(t.s.line(t.asked)!.status).toBe('closed')
        expect(t.one<{ text: string }>("SELECT text FROM line_queue WHERE destination_line_id = 'line-main-b' AND kind = 'notice'").text).toContain('removed employee 小秘书')
        // New work for the removed one is refused in the user's words.
        expect((await t.http('POST', '/compose', { text: 'x', to: { kind: 'new_item', employeeId: 'a' }, requestId: t.rid() })).body.message).toBe('这位员工已经删除了，换一位员工')
        expect((await t.http('POST', '/compose', { text: 'x', to: { kind: 'line', lineId: 'line-main-a' }, requestId: t.rid() })).body.message).toBe('这位员工已经删除了，换一位员工')
        // His old dialogue reads as finished, and asks nothing.
        expect((await t.http('GET', '/items/line-main-a')).body.item).toMatchObject({ paused: false, line: { status: 'closed' } })
        expect((await t.http('GET', '/items/line-main-a/asks?reports=rep2')).body.items).toEqual([])
        // And no tick brings it back.
        await t.tick()
        expect(t.one<{ n: number }>("SELECT count(*) AS n FROM line_slots WHERE employee_id = 'a'").n).toBe(0)
    }

    test('what is on hand, before anything happens', async () => {
        const t = await busy()
        const { body } = await t.http('GET', '/employees/a/leaving')
        expect(V2_ROUTES.employeeLeaving.response.safeParse(body).success).toBe(true)
        expect(body).toEqual({ removable: true, items: [{ id: t.going, title: '写周报' }, { id: t.note, title: '以后再说' }], schedules: 1, asks: { withItems: 1, other: 2 }, reports: 2, memories: 1 })
        expect((await t.http('GET', '/employees/sup/leaving')).body.removable).toBe(false)
    })

    test('hand over: the new owner gets items, their questions and the schedules; a note stays a note', async () => {
        const t = await busy()
        const old = t.s.line(t.going)!.current_session_id
        expect(old).toBeTruthy()
        const { body } = await t.http('POST', '/employees/a/remove', { name: '小秘书', work: { to: 'hand', employeeId: 'b' }, requestId: t.rid() })
        expect(body).toEqual({ ok: true, handed: 2, closed: 0, schedules: 1 })
        await t.s.drain()
        for (const id of [t.going, t.note]) {
            expect(t.s.line(id)).toMatchObject({ parent_id: 'line-main-b' })
            expect(t.s.store.spec(id)!.employee_id).toBe('b')
        }
        expect(t.runner.session(old).archived).toBe(true)
        expect(t.s.pauseReason(t.note)).toBe('draft')
        expect(t.row("SELECT status, employee_id FROM inbox_items WHERE id = ?", t.q1)).toEqual({ status: 'open', employee_id: 'b' })
        expect(t.row("SELECT status FROM inbox_items WHERE id = ?", t.q2)).toEqual({ status: 'dismissed' })
        expect(t.row("SELECT employee_id, owner_line_id, target_line_id, enabled FROM schedules WHERE id = ?", t.sched)).toEqual({ employee_id: 'b', owner_line_id: 'line-main-b', target_line_id: 'line-main-b', enabled: 1 })
        await noOrphans(t)
    })

    test('close: items close, schedules stop and stand under 主管, nothing else runs on', async () => {
        const t = await busy()
        const old = t.s.line(t.going)!.current_session_id
        expect((await t.http('POST', '/employees/a/remove', { name: '小秘书', work: { to: 'close' }, requestId: t.rid() })).body).toEqual({ ok: true, handed: 0, closed: 2, schedules: 1 })
        await t.s.drain()
        for (const id of [t.going, t.note]) expect((await t.http('GET', `/items/${id}`)).body.item).toMatchObject({ line: { status: 'closed' }, employeeId: 'a' })
        expect(t.runner.session(old).archived).toBe(true)
        expect(t.row("SELECT status FROM inbox_items WHERE id = ?", t.q1)).toEqual({ status: 'dismissed' })
        expect(t.row("SELECT employee_id, target_line_id, enabled, next_run_at FROM schedules WHERE id = ?", t.sched)).toEqual({ employee_id: 'sup', target_line_id: 'line-main-sup', enabled: 0, next_run_at: null })
        await noOrphans(t)
        // What was closed with him does not open again, and opens nothing new: the page says that he was removed.
        const lines = () => t.one<{ n: number }>('SELECT count(*) AS n FROM work_lines').n, many = lines()
        expect((await t.http('POST', '/compose', { text: '接着写', to: { kind: 'line', lineId: t.going }, requestId: t.rid() })).body).toMatchObject({ ok: false, message: '这位员工已经删除了，换一位员工' })
        expect([t.s.line(t.going)!.status, lines()]).toEqual(['closed', many])
    })

    test('a frozen instance: both ways work and start nothing', async () => {
        for (const work of [{ to: 'hand', employeeId: 'b' }, { to: 'close' }]) {
            const t = await busy(FROZEN)
            expect((await t.http('POST', '/employees/a/remove', { name: '小秘书', work, requestId: t.rid() })).status).toBe(200)
            await noOrphans(t)
            expect(t.runner.spawns).toEqual([])
            expect(t.one<{ n: number }>('SELECT count(*) AS n FROM spawn_operations').n).toBe(0)
        }
    })

    test('a removal that cannot finish keeps the employee; the same name can come back later with its own folders', async () => {
        const t = await busy()
        t.db.query("UPDATE employees SET directory = '/srv/else' WHERE id = 'b'").run()
        ;(t.s as unknown as { opts: { allowedWorkdirs: string[] } }).opts.allowedWorkdirs = ENV.MATEMIND_ALLOWED_WORKDIRS.split(':') // read once at import
        const no = await t.http('POST', '/employees/a/remove', { name: '小秘书', work: { to: 'hand', employeeId: 'b' }, requestId: t.rid() })
        expect(no).toMatchObject({ status: 409, body: { message: '「写周报」没能交给设计经理，小秘书还在' } })
        expect((await t.http('GET', '/employees/a')).body.card).toMatchObject({ name: '小秘书', mainLineId: 'line-main-a' })
        expect((await t.http('POST', '/employees/a/remove', { name: '小秘书', work: { to: 'hand', employeeId: 'sup' }, requestId: t.rid() })).status).toBe(200)

        const { card } = (await t.create({ name: '小秘书' })).body
        expect(card.settings.directory).toBe('/Users/me/.matemind/work/小秘书-2')
        expect(t.store.employees.get(card.id, 'default')!.homePath).toBe('Matemind/员工/小秘书-2')
        expect((await t.http('POST', `/employees/${card.id}/remove`, { name: '小秘书', requestId: t.rid() })).body).toMatchObject({ ok: true })
        expect((await t.http('GET', `/employees/${card.id}`)).body.card.name).toBe('小秘书（已删除 2）')
    })
})

describe('a new install has a 主管 and a 小哈', () => {
    const roles = (t: Awaited<ReturnType<typeof app>>) => t.db.query("SELECT r.position, e.name FROM employee_roles r JOIN employees e ON e.id = r.employee_id WHERE r.position IN ('supervisor','overseer') AND e.status = 'active' ORDER BY r.position").all()
    test('empty database, the machine connects after the hub: both are made by a tick, once', async () => {
        const t = await app({}, { fresh: true })
        await t.tick()
        expect(roles(t).filter((r: any) => r.position === 'overseer')).toEqual([])
        t.machines[0]!.active = true
        await t.tick(); await t.tick()
        expect(roles(t)).toEqual([{ position: 'overseer', name: '小哈' }, { position: 'supervisor', name: '主管' }])
        await t.tick(); await t.tick()
        expect((t.db.query("SELECT count(*) AS n FROM employees WHERE status = 'active'").get() as { n: number }).n).toBe(2)
    })
    test('an instance with employees of its own is not touched: nobody is made, no row changes', async () => {
        const t = await app()
        // No 小哈 at all, as an instance that never had one: only the guard keeps one from being made here.
        t.db.query("DELETE FROM employee_roles WHERE position = 'overseer'").run()
        t.db.query("DELETE FROM employees WHERE id = 'xh'").run()
        const before = JSON.stringify(t.db.query('SELECT * FROM employees ORDER BY id').all())
        await t.tick(); await t.tick()
        expect(JSON.stringify(t.db.query('SELECT * FROM employees ORDER BY id').all())).toBe(before)
        expect(t.db.query("SELECT 1 FROM employee_roles WHERE position = 'overseer'").get()).toBeNull()
    })
})
