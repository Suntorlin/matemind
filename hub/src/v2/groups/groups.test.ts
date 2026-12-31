/** 父事项: one goal for two employees, from the sentence to the summary. */
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { createIdentityModule } from '../identity/module'
import { inboxModule } from '../inbox/module'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { createPlanModule } from '../plan/module'
import { groupsModule, QUIET_MS } from './module'

const PEOPLE = [['V', '橱窗编辑', '负责短视频和封面'], ['W', '网站工程师', '负责网站页面、按钮和登录'], ['S', '主管', '没有指定员工的杂活都由我做'], ['X', '小哈', '跟员工要总结']] as const

async function app() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 23, 1))
    for (const [id, name] of PEOPLE) store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: name, machineId: 'm1', directory: '/tmp', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock, modules: [inboxModule, createIdentityModule({ files: { read: (home, f) => (f === 'SOUL.md' ? `- 我是谁：${PEOPLE.find((p) => p[1] === home)?.[2]}` : null) } }), linesModule, groupsModule, createPlanModule({ split: true })] })
    db.run('PRAGMA foreign_keys = ON')
    for (const [id, position] of [['S', 'supervisor'], ['X', 'overseer']]) db.query(`INSERT OR REPLACE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', ?, ?, 0)`).run(id!, position!)
    const runner = new FakeRunner(), s = getLinesRuntime(v2.kernel).scheduler
    v2.kernel.executors.register('claude', runner)
    v2.kernel.liveness = runner as never
    await s.ensureEmployeeMainLines(PEOPLE.map(([id]) => ({ id, createdAt: 1 })))
    const hono = new Hono(); v2.router.mount(hono)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const http = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => { const r = await hono.request(`/api/v2${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }); return { status: r.status, body: await r.json() } }
    let n = 0
    const start = async (text: string, change: (p: { parts: { id: string; carry?: string[] }[]; groups?: { title: string; partIds: string[] }[] }) => void = () => {}) => {
        const p = (await http('POST', '/compose/plan', { text })).body; change(p)
        const r = await http('POST', '/compose/run', { parts: p.parts, groups: p.groups ?? [], requestId: `r${n++}` }); await s.drain(); return r.body
    }
    const answer = async (lineId: string, delivered?: string) => {
        const sid = s.line(lineId)!.current_session_id!, round = runner.lastRound(sid)
        if (delivered) await s.deliver(s.actorForSession(sid)!, { requestId: `d${n++}`, text: delivered })
        runner.session(sid).presence = 'idle'
        await s.onReady({ sessionId: sid as never, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never); await s.drain()
    }
    const groups = async () => (await http('GET', '/item-groups')).body.items
    const first = (lineId: string) => s.store.spec(lineId)!.brief!
    const tick = async (ms = 0) => { clock.advance(ms); await v2.tick(clock.now()); await s.drain() }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const get = async (as: string, ref: string): Promise<any> => (await v2.mcp.call('get', s.actorForSession(s.line(as)!.current_session_id!)!, { ref })).body
    return { get, db, s, http, start, answer, groups, first, tick, rid: () => `q${n++}` }
}
const TEXT = '官网要改版，文案让橱窗编辑写，页面让网站工程师做'

describe('one goal, two employees', () => {
    test('the items are tied, and each is told of the other half and of nothing else', async () => {
        const t = await app(), r = await t.start(TEXT)
        expect(r.groups).toHaveLength(1)
        const [g] = await t.groups()
        expect(g).toMatchObject({ title: '官网要改版', summaryLineId: null, closedAt: null })
        expect(g.lineIds.sort()).toEqual(r.started.map((x: { lineId: string }) => x.lineId).sort())
        const web = r.started.map((x: { lineId: string }) => x.lineId).find((id: string) => t.s.store.spec(id)!.employee_id === 'W')
        const [words, background] = t.first(web).split(BACKGROUND_MARK)
        expect(words).toContain('页面让网站工程师做')
        expect(background).toContain('这是「官网要改版」的一部分。另一半：橱窗编辑（employee/V）在做')
        expect(background).toContain('归这件，由网站工程师（employee/W，就是你）做：')
        expect(background!.split('employee/W')).toHaveLength(2)
        // Later, `get` says how far the other half is.
        const video = r.started.map((x: { lineId: string }) => x.lineId).find((id: string) => id !== web)
        await t.answer(video, '标题写好了：三选一。')
        const { detail } = await t.get(web, `line/${web}`)
        expect(detail.partOf).toEqual({ title: '官网要改版', others: [expect.objectContaining({ ref: `line/${video}`, who: '橱窗编辑', state: '交了，等用户看', conclusion: '标题写好了：三选一' })] })
        // Each still hangs under the main line of its own employee: pause and machine follow the employee.
        expect(t.s.line(web)!.parent_id).toBe('line-main-W')
    })
    test('opened on the plan page: two items with no goal in common; each still has the whole message', async () => {
        const t = await app(), r = await t.start(TEXT, (p) => { delete p.groups })
        expect(r.groups).toBeUndefined()
        expect(await t.groups()).toEqual([])
        for (const x of r.started) { expect(t.first(x.lineId)).not.toContain('另一半'); expect(t.first(x.lineId)).toContain(`—— 原话开始 ——\n${TEXT}\n—— 原话结束 ——`) }
    })
    test('all handed in: 主管 sums up by itself, once, with both halves', async () => {
        const t = await app(), r = await t.start(TEXT), [a, b] = r.started.map((x: { lineId: string }) => x.lineId)
        await t.answer(a, '第一份好了：标题三选一。'); await t.tick()
        expect((await t.groups())[0].summaryLineId).toBeNull()
        await t.answer(b, '第二份好了：首屏换成一张图。'); await t.tick(); await t.tick()
        const id = (await t.groups())[0].summaryLineId
        expect(t.s.store.spec(id)).toMatchObject({ employee_id: 'S', title: '汇总：官网要改版' })
        expect(t.first(id)).toContain('标题三选一')
        expect(t.first(id)).toContain('首屏换成一张图')
        await t.tick(QUIET_MS * 3)
        expect((t.db.query("SELECT count(*) AS n FROM line_specs WHERE title LIKE '汇总：%'").get() as { n: number }).n).toBe(1)
        // The summary is not a half, so it is not waited for or summed up again.
        expect((await t.groups())[0].lineIds).not.toContain(id)
    })
    test('an answer that was not handed in counts after a quiet while; an open question holds it back', async () => {
        const t = await app(), r = await t.start(TEXT), [a, b] = r.started.map((x: { lineId: string }) => x.lineId)
        await t.answer(a, '好了'); await t.answer(b)
        await t.tick()
        expect((await t.groups())[0].summaryLineId).toBeNull()
        t.db.query(`INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES ('i', 'default', 'decision', 'q', ?, 'open', '{}', 1, 1)`).run(b)
        await t.tick(QUIET_MS)
        expect((await t.groups())[0].summaryLineId).toBeNull()
        t.db.query("UPDATE inbox_items SET status = 'done'").run()
        await t.tick()
        expect((await t.groups())[0].summaryLineId).toBeTruthy()
    })
    test('一半撤回: no group is left; all closed by the user: closed, without a summary', async () => {
        const t = await app(), r = await t.start(TEXT), lines = r.started.map((x: { lineId: string }) => x.lineId)
        for (const lineId of lines) await t.http('POST', `/lines/${lineId}/update`, { op: 'close', requestId: t.rid() })
        await t.tick()
        expect((await t.groups())[0]).toMatchObject({ summaryLineId: null })
        expect((await t.groups())[0].closedAt).toBeGreaterThan(0)
        const [g] = await t.groups()
        expect(g.lineIds).toHaveLength(2)
        expect((await t.http('POST', `/item-groups/${g.id}`, { op: 'remove', lineIds: [lines[0]], requestId: t.rid() })).body).toEqual({ ok: true, group: null })
        expect(t.s.line(lines[0])).toBeTruthy()
    })
    test('by hand: tied, named, one group each, closed together', async () => {
        const t = await app(), ids: string[] = []
        for (const x of ['让橱窗编辑剪视频', '让网站工程师修登录按钮', '让网站工程师改页脚，单独的一件']) ids.push((await t.start(x)).started[0].lineId)
        const made = await t.http('POST', '/item-groups', { title: '圣诞活动', lineIds: ids.slice(0, 2), requestId: 'g1' })
        expect((await t.http('POST', '/item-groups', { title: '圣诞活动', lineIds: ids.slice(0, 2), requestId: 'g1' })).body.group.id).toBe(made.body.group.id)
        const twice = await t.http('POST', '/item-groups', { title: '别的', lineIds: ids.slice(1), requestId: 'g2' })
        expect(twice.status).toBe(409)
        expect(twice.body.message).toContain('已经在「圣诞活动」里了')
        const u = (body: object) => t.http('POST', `/item-groups/${made.body.group.id}`, { ...body, requestId: t.rid() })
        expect((await u({ op: 'rename', title: '新年活动' })).body.group.title).toBe('新年活动')
        expect((await u({ op: 'close' })).body.group.closedAt).toBeGreaterThan(0)
        expect(ids.slice(0, 2).map((id) => t.s.line(id)!.status)).toEqual(['closed', 'closed'])
        expect(t.s.line(ids[2]!)!.status).not.toBe('closed')
    })
})

describe('a start in two goes', () => {
    test('the half that came later is told of the first, and joins it', async () => {
        const t = await app(), p = (await t.http('POST', '/compose/plan', { text: TEXT })).body, go = async (i: number) => { const r = (await t.http('POST', '/compose/run', { parts: [p.parts[i]], groups: p.groups, requestId: t.rid() })).body; await t.s.drain(); return r }
        const a = await go(0)
        expect(await t.groups()).toEqual([])
        const b = await go(1)
        expect(b.groups[0].lineIds.sort()).toEqual([a.started[0].lineId, b.started[0].lineId].sort())
        expect(t.first(b.started[0].lineId)).toContain('另一半：橱窗编辑')
    })
    test('「做完了」 closes the summary too; a tie taken back keeps it', async () => {
        const t = await app(), r = await t.start(TEXT), lines = r.started.map((x: { lineId: string }) => x.lineId)
        await t.answer(lines[0], '一'); expect((await t.groups())[0].inLineIds).toEqual([lines[0]])
        await t.answer(lines[1], '二'); await t.tick()
        const [g] = await t.groups()
        await t.http('POST', `/item-groups/${g.id}`, { op: 'dissolve', requestId: t.rid() })
        const back = (await t.http('POST', '/item-groups', { title: g.title, lineIds: g.lineIds, summaryLineId: g.summaryLineId, requestId: t.rid() })).body.group
        expect(back).toMatchObject({ summaryLineId: g.summaryLineId, inLineIds: g.lineIds })
        await t.tick()
        expect((await t.groups())[0].summaryLineId).toBe(g.summaryLineId)
        await t.http('POST', `/item-groups/${back.id}`, { op: 'close', requestId: t.rid() })
        expect([...lines, g.summaryLineId].map((id) => t.s.line(id)!.status)).toEqual(['closed', 'closed', 'closed'])
        // One of them opened again: the goal goes on.
        await t.http('POST', `/lines/${lines[0]}/update`, { op: 'reopen', requestId: t.rid() }); await t.tick()
        expect((await t.groups())[0].closedAt).toBeNull()
    })
})

describe('what goes along', () => {
    test('only what the user picked, as one safe sentence', async () => {
        const t = await app(), old = (await t.start('让橱窗编辑列竞品价格')).started[0].lineId
        await t.answer(old, '五家里最低的是 9 元，见 https://x.test/a 。其余在表里。')
        const plain = (await t.start('让网站工程师改价格页')).started[0].lineId
        expect(t.first(plain)).not.toContain('【背景】')
        const withIt = (await t.start('让网站工程师修登录按钮', (p) => { p.parts[0]!.carry = [old] })).started[0].lineId
        expect(t.first(withIt)).toContain('五家里最低的是 9 元')
        expect(t.first(withIt)).not.toContain('https://')
        expect(t.db.query('SELECT carry FROM plan_parts WHERE final_line_id = ?').get(withIt)).toEqual({ carry: JSON.stringify([old]) })
    })
})
