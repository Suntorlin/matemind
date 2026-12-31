/**
 * 整条换人: the user gives an item that was begun to somebody else, and an
 * employee hands over the item it is in. The real hub code with a scripted runner.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags } from '../kernel/flags'
import { setPosition } from '../identity/roles'
import type { V2Kernel } from '../kernel/ports'
import { LineLeave } from './leave'
import { renderRound } from './render'
import { getLinesRuntime } from './runtime'
import { FakeRunner } from './testkit'
import { waitOf } from './waits'

const VAULT = mkdtempSync(join(tmpdir(), 'matemind-hand-')), was = process.env.MATEMIND_VAULT_DIR
beforeAll(() => { process.env.MATEMIND_VAULT_DIR = VAULT })
afterAll(() => { if (was === undefined) delete process.env.MATEMIND_VAULT_DIR; else process.env.MATEMIND_VAULT_DIR = was; rmSync(VAULT, { recursive: true, force: true }) })

const PEOPLE = [['ma', '小文', '写文章'], ['fix', '小修', '修网页'], ['des', '小图', '出图']] as const

async function world() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 27, 1))
    for (const [id, name, duty] of PEOPLE) {
        store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'mac', directory: `/w/${id}`, agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
        mkdirSync(join(VAULT, 'Matemind/员工', name), { recursive: true }); writeFileSync(join(VAULT, 'Matemind/员工', name, 'SOUL.md'), `- 我是谁：${duty}。\n`)
    }
    const v2 = await bootV2({ db, clock, flags: readInstanceFlags({}) }), rt = getLinesRuntime(v2.kernel), s = rt.scheduler, runner = new FakeRunner()
    let seq = 0, n = 0
    const row = (session: string, role: 'user' | 'agent', text: string, meta?: object) => { clock.advance(1000); db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?,?,?,?,?)').run(`m${++seq}`, session, JSON.stringify({ role, content: { type: 'text', text }, ...(meta ? { meta } : {}) }), clock.now(), seq) }
    const spawn = runner.spawn.bind(runner), inject = runner.inject.bind(runner)
    runner.spawn = async (req) => {
        const r = await spawn(req)
        db.query('INSERT OR IGNORE INTO sessions (id, tag, namespace, created_at, updated_at, metadata) VALUES (?,?,?,?,?,?)').run(r.sessionId, r.sessionId, 'default', clock.now(), clock.now(), '{}')
        row(r.sessionId, 'user', [req.statusPack, req.handoff ?? ''].join('\n\n') || '-', { source: 'status-pack' })
        return r
    }
    runner.inject = async (id, round, o) => { await inject(id, round, o); row(id, 'user', renderRound(round), { round: { roundId: round.roundId } }) }
    v2.kernel.executors.register('claude', runner); v2.kernel.liveness = runner as never
    rt.employeeSource = () => PEOPLE.map(([id], i) => ({ id, createdAt: i + 1 }))
    await s.ensureEmployeeMainLines(rt.employeeSource())
    const hono = new Hono()
    v2.router.mount(hono)
    const http = async (method: string, path: string, body?: object) => { const r = await hono.request(`/api/v2${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify({ requestId: `h${++n}`, ...body }) : undefined }); return { status: r.status, ...(await r.json() as object) } as any }
    const settle = async () => { for (let i = 0; i < 3; i++) { await v2.tick(clock.now()); await s.tick(); await s.drain() } }
    const sid = (line: string) => s.line(line)!.current_session_id!
    const mcp = async (line: string, tool: string, input: object) => (await v2.mcp.call(tool, s.actorForSession(sid(line))!, { request_id: `t${++n}`, ...input })).body as any
    const begin = async (line: string) => { const id = sid(line), r = runner.lastRound(id); await s.onRoundAck(id, r.roundId, r.bindingVersion, 'running'); runner.session(id).ledger.set(r.roundId, 'running'); return { id, r } }
    const end = async ({ id, r }: Awaited<ReturnType<typeof begin>>, says = '') => { if (says) row(id, 'agent', says); runner.session(id).ledger.set(r.roundId, 'done'); runner.session(id).presence = 'idle'; await s.onReady({ sessionId: id, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: '' }); await settle() }
    const turn = async (line: string, says: string, does?: () => Promise<any>) => { const t = await begin(line), out = await does?.(); await end(t, says); return out }
    const say = async (line: string, text: string) => { await http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'line', lineId: line } }); await settle() }
    const item = async (text = '返回键点了没反应') => { const id = (await http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'new_item', employeeId: 'ma' } })).lineId as string; await settle(); return id }
    const give = async (line: string, employeeId: string) => { const r = await http('POST', `/items/${line}/assign`, { employeeId }); await settle(); return r }
    const hand = (line: string, more: object = {}) => mcp(line, 'line_update', { op: 'hand_over', line_id: line, to: 'employee/fix', note: '整件是网页的毛病', ...more })
    const main = (e: string) => s.store.slotLine('default', e, 'main')!
    const heard = (line: string) => runner.session(sid(line)).rounds.map((r) => r.items.map((i) => i.text))
    const owner = (line: string) => s.store.spec(line)!.employee_id
    const queue = (line: string) => (db.query('SELECT status FROM line_queue WHERE destination_line_id = ? ORDER BY created_at, rowid').all(line) as { status: string }[]).map((q) => q.status)
    return { db, s, runner, clock, http, settle, sid, mcp, begin, end, turn, say, item, give, hand, main, heard, owner, queue }
}
type World = Awaited<ReturnType<typeof world>>
/** Opens a main line's session: it has none until it gets words. */
const wake = async (w: World, e: string) => { await w.say(w.main(e), '在吗'); await w.turn(w.main(e), '在') }

describe('the user gives an item to somebody else', () => {
    test('the new owner speaks first, knows what was said and decided, and the open question is theirs', async () => {
        const w = await world(), it = await w.item()
        const q = await w.turn(it, '有一件要你定。', () => w.mcp(it, 'ask_user', { question: '没有上一页时去哪里？', options: [{ id: 'home', label: '去首页', recommended: true }, { id: 'stay', label: '不动（代价：点了没反应）' }], force: true, force_reason: '只有用户能定' }))
        await w.http('POST', `/inbox/${q.inbox_item_id}/act`, { action: 'answer', choice: 'home' }); await w.settle(); await w.turn(it, '收到，去首页。')
        await w.say(it, '手机上也要一样')
        await w.turn(it, '还有一件。', () => w.mcp(it, 'ask_user', { question: '滑动也算返回吗？', options: [{ id: 'yes', label: '算', recommended: true }, { id: 'no', label: '不算' }], force: true, force_reason: '只有用户能定' }))
        const old = w.sid(it)
        expect((await w.give(it, 'fix')).status).toBe(200)
        expect(w.runner.session(old).archived).toBe(true)
        expect(w.heard(it)).toEqual([[expect.stringMatching(/^\[Matemind 换人\] employee\/ma -> employee\/fix by=user\n---\n这件事现在归你/)]])
        const start = w.runner.spawns.at(-1)!
        expect(start.systemPrompt).toContain('小修')
        expect(start.resumeFrom ?? []).toEqual([])
        expect(start.handoff).toContain('## 用户定过的\n- 没有上一页时去哪里？ → 去首页')
        expect(start.handoff).toContain('手机上也要一样')
        expect(start.handoff).toContain('滑动也算返回吗？')
        expect(w.db.query("SELECT employee_id AS e FROM inbox_items WHERE line_id = ? AND kind = 'decision' AND status IN ('open','seen')").all(it)).toEqual([{ e: 'fix' }])
        expect(w.s.line(it)!.parent_id).toBe(w.main('fix'))
        await w.turn(it, '我接手了。')
        // The answer goes to the new owner, and back is as good as there, any number of times.
        for (const to of ['ma', 'fix', 'ma']) { await w.give(it, to); await w.turn(it, `${to} 接手了。`); expect(w.owner(it)).toBe(to) }
        expect(w.runner.spawns.at(-1)!.handoff!.split('[Matemind 交接]')).toHaveLength(2)
        expect(w.heard(it)[0]![0]).toContain('换回给你')
    })

    test('in the middle of its round: that one ends there, nothing is done twice, the words are in the handoff', async () => {
        const w = await world(), it = await w.item('第二件')
        await w.begin(it)
        const old = w.sid(it)
        await w.give(it, 'fix')
        expect(w.runner.session(old).archived).toBe(true)
        expect(w.queue(it)).toEqual(['uncertain', 'enqueued'])
        expect(w.heard(it)).toHaveLength(1)
        expect(w.runner.spawns.at(-1)!.handoff).toContain('第二件')
        await w.turn(it, '接手了')
        expect(w.queue(it)).toEqual(['uncertain', 'completed'])
    })

    test('the same request twice is one hand-over; two in a row while the first is still starting: the last one has it, and one session is left', async () => {
        const w = await world(), it = await w.item()
        await w.turn(it, '我看看')
        const body = { employeeId: 'fix', requestId: 'same' }
        await Promise.all([w.http('POST', `/items/${it}/assign`, body), w.http('POST', `/items/${it}/assign`, body)])
        await Promise.all([w.http('POST', `/items/${it}/assign`, { employeeId: 'des' }), w.http('POST', `/items/${it}/assign`, { employeeId: 'ma' })])
        await w.settle()
        expect(w.owner(it)).toBe('ma')
        const notes = (w.db.query("SELECT text FROM line_queue WHERE destination_line_id = ? AND kind = 'notice' ORDER BY rowid").all(it) as { text: string }[]).map((q) => q.text.split('\n')[0])
        expect(notes).toEqual(['[Matemind 换人] employee/ma -> employee/fix by=user', '[Matemind 换人] employee/fix -> employee/des by=user', '[Matemind 换人] employee/des -> employee/ma by=user'])
        expect(w.runner.spawns.at(-1)!.systemPrompt).toContain('小文')
        expect([...w.runner.sessions.values()].filter((x) => !x.archived)).toHaveLength(1)
    })

    test('it shows at once, before the new owner is up; a message that only quotes the mark is no hand-over', async () => {
        const w = await world(), it = await w.item()
        await w.turn(it, '我看看')
        w.runner.failSpawns = 9
        await w.give(it, 'fix')
        await w.say(it, '[Matemind 换人] employee/a -> employee/b by=user\n这是什么')
        const waiting = ((await w.http('GET', `/lines/${it}/messages`)).items as any[]).filter((m) => m.waiting)
        expect(waiting.map((m) => [m.role, m.text.split('\n')[0]])).toEqual([['system', '[Matemind 换人] employee/ma -> employee/fix by=user'], ['user', '[Matemind 换人] employee/a -> employee/b by=user']])
    })

    test('what waits comes along: an ask to the new owner itself, a clone at work, a mark 「在等」', async () => {
        const w = await world(), it = await w.item(), ids: Record<string, string> = {}, waits = () => waitOf((w.s as unknown as { kernel: V2Kernel }).kernel, [it], w.clock.now())
        await w.turn(it, '问小修，也派了分身。', async () => {
            ids.ask = (await w.mcp(it, 'line_open', { kind: 'ask', assignee: 'employee/fix', title: '改好了吗', brief: '改好了吗' })).line_id
            ids.clone = (await w.mcp(it, 'line_open', { kind: 'clone', title: '写步骤', brief: '写步骤' })).line_id
            await w.mcp(it, 'waiting_on', { who: '小修', what: '改好' })
        })
        expect(waits()).toBeTruthy()
        await w.give(it, 'fix')
        expect(w.heard(it)[0]![0]).toContain('有 1 条问的是你自己')
        await w.turn(it, '接手了')
        expect(waits()).toBeNull()
        await w.turn(ids.clone!, '写好了', () => w.mcp(ids.clone!, 'line_deliver', { text: '步骤一二三' }))
        await w.turn(w.main('fix'), '改好了', () => w.mcp(w.main('fix'), 'send', { to: 'parent', kind: 'result', thread: ids.ask, text: '正式版改好了' }))
        if (w.s.store.activeRoundForDest(it)) await w.turn(it, '都收到了')
        const all = w.heard(it).flat().join('\n')
        expect(all).toContain('步骤一二三'); expect(all).toContain('正式版改好了')
    })

    test('work an employee sent out: somebody else does it, the result still goes to who waits for it; it goes on when that one leaves', async () => {
        const w = await world()
        await wake(w, 'ma'); await w.say(w.main('ma'), '找人整理一下')
        const job = (await w.turn(w.main('ma'), '派出去了', () => w.mcp(w.main('ma'), 'line_open', { kind: 'clone', title: '整理', brief: '整理' }))).line_id as string
        await w.settle(); await w.turn(job, '在做')
        await w.give(job, 'fix')
        expect([w.owner(job), w.s.line(job)!.parent_id, w.runner.spawns.at(-1)!.placement.directory]).toEqual(['fix', w.main('ma'), w.s.effectivePlacement(w.main('fix')).directory])
        expect(w.heard(job)[0]![0]).toContain('做完用 line_deliver 交付')
        await w.turn(job, '好了', () => w.mcp(job, 'line_deliver', { text: '整理好了' }))
        expect(w.heard(w.main('ma')).flat().join('\n')).toContain('整理好了')
        expect(w.heard(w.main('ma')).flat().join('\n')).not.toContain('[Matemind 换人]')
        await new LineLeave((w.s as unknown as { kernel: V2Kernel }).kernel).leave('ma', '小文', 'bye')
        expect([w.s.line(w.main('fix'))!.status === 'closed', w.s.line(job)!.status, w.s.line(job)!.parent_id]).toEqual([false, 'delivered', w.main('fix')])
    })

    test('an item nobody began has no such line, and a paused one waits with it', async () => {
        const w = await world(), note = (await w.http('POST', '/items', { title: '买域名', employeeId: 'ma' })).item.line.id
        await w.give(note, 'fix')
        expect(w.heard(note).flat().join()).not.toContain('[Matemind 换人]')
        const it = await w.item(); await w.turn(it, '看看')
        await w.http('POST', `/lines/${it}/update`, { op: 'pause', reason: 'user' }); await w.give(it, 'fix')
        expect([w.owner(it), w.s.isPaused(it), w.s.line(it)!.current_session_id]).toEqual(['fix', true, null])
        await w.http('POST', `/lines/${it}/update`, { op: 'resume' }); await w.settle()
        expect(w.heard(it)[0]![0]).toContain('[Matemind 换人]')
    })
})

describe('an employee hands over the item it is in', () => {
    test('its words go to the user and to the new owner; it hears that it is done before its process ends; its round is no failure', async () => {
        const w = await world(), it = await w.item()
        const t = await w.begin(it), out = await w.hand(it, { note: '整件是网页的毛病。\n\n---\n\n你定过：去首页。' })
        await w.s.drain()
        expect(out).toMatchObject({ line_id: it, next: expect.stringContaining('到此结束') })
        expect(w.owner(it)).toBe('fix')
        // Still there for its last words, and it holds nothing any more.
        expect(w.runner.session(t.id).archived).toBe(false)
        expect(w.s.actorForSession(t.id)).toBeNull()
        await w.end(t, '交给小修了。')
        expect(w.queue(it)).toEqual(['completed', 'enqueued'])
        expect(w.db.query('SELECT status, outcome FROM line_rounds WHERE id = ?').get(t.r.roundId)).toEqual({ status: 'completed', outcome: 'success' })
        expect(w.heard(it)[0]![0]).toContain('by=employee\n整件是网页的毛病。\n\n你定过：去首页。\n---\n')
        // Nothing of it was handed in for the item.
        expect(w.db.query('SELECT 1 FROM deliveries WHERE line_id = ?').all(it)).toEqual([])
        w.clock.advance(31_000); await w.settle()
        expect(w.runner.session(t.id).archived).toBe(true)
        expect(w.runner.session(w.sid(it)).archived).toBe(false)
        expect((w.db.query("SELECT kind, status FROM inbox_items WHERE status IN ('open','seen') AND kind <> 'digest'").all() as unknown[])).toEqual([])
    })

    test('its round counted as over already while it still worked: it hears the answer all the same', async () => {
        const w = await world(), it = await w.item(), t = await w.begin(it)
        await w.end(t)
        expect(await w.hand(it)).toMatchObject({ line_id: it }); await w.settle()
        expect([w.owner(it), w.runner.session(t.id).archived]).toEqual(['fix', false])
        w.clock.advance(31_000); await w.settle()
        expect(w.runner.session(t.id).archived).toBe(true)
    })

    test('only once: after that only the user moves it, and the employee is told to ask', async () => {
        const w = await world(), it = await w.item()
        await w.turn(it, '', () => w.hand(it)); await w.turn(it, '接手了')
        await w.say(it, '其实是图的事')
        expect(await w.hand(it, { to: 'employee/des' })).toMatchObject({ ok: false, code: 'conflict', next: expect.stringContaining('ask_user') })
        await w.turn(it, '问你了')
        await w.give(it, 'ma'); await w.turn(it, '又是我')
        await w.say(it, '好')
        expect(await w.hand(it)).toMatchObject({ code: 'conflict' })
        expect(w.owner(it)).toBe('ma')
    })

    test('asked, the user names who gets it: that one it may move to, no other, and only until it moved', async () => {
        const w = await world(), it = await w.item()
        const ask = async (label: string) => {
            await w.turn(it, '问你', () => w.mcp(it, 'ask_user', { question: '这件归谁？', options: [{ id: 'a', label: '小图' }, { id: 'b', label: '小文' }], force: true, force_reason: '只有用户能定' }))
            const q = w.db.query("SELECT id FROM inbox_items WHERE kind = 'decision' AND line_id = ? AND status = 'open'").get(it) as { id: string }
            await w.http('POST', `/inbox/${q.id}/act`, { action: 'answer', choice: label === '小图' ? 'a' : 'b' }); await w.settle()
        }
        await ask('小图') // before any move: counts for nothing later
        await w.turn(it, '', () => w.hand(it)); await w.turn(it, '接手了')
        await w.say(it, '其实是图的事')
        expect(await w.hand(it, { to: 'employee/des' })).toMatchObject({ code: 'conflict' })
        await ask('小图')
        expect(await w.hand(it, { to: 'employee/ma' })).toMatchObject({ code: 'conflict' })
        await w.turn(it, '', () => w.hand(it, { to: 'employee/des', note: '你选了小图' }))
        expect(w.owner(it)).toBe('des')
        await w.turn(it, '接手了'); await w.say(it, '好')
        expect(await w.hand(it, { to: 'employee/fix' })).toMatchObject({ code: 'conflict' })
    })

    test('said plainly in the dialogue, it moves again without a card; a question, a wish for one piece, or 「不用换」 after it does not', async () => {
        const w = await world(), it = await w.item()
        await w.say(it, '给小图做') // before any move: counts for nothing later
        await w.turn(it, '', () => w.hand(it)); await w.turn(it, '接手了')
        const des = { to: 'employee/des', note: '你说给小图做' }
        for (const words of ['你怎么没让小图去做啊', '让小图看一下颜色', '应该是小图做吧', '「给小图做」是谁说的']) {
            await w.say(it, words)
            expect([words, (await w.hand(it, des)).code]).toEqual([words, 'conflict'])
            await w.turn(it, '答了')
        }
        await w.say(it, '还是给小图做吧'); await w.turn(it, '好'); await w.say(it, '算了，不用换')
        expect(await w.hand(it, des)).toMatchObject({ code: 'conflict' })
        await w.turn(it, '好，不换'); await w.say(it, '这件给小图做')
        expect(await w.hand(it, { to: 'employee/ma' })).toMatchObject({ code: 'conflict' })
        expect(await w.turn(it, '', () => w.hand(it, des))).toMatchObject({ next: expect.stringContaining('能换回来') })
        expect(w.owner(it)).toBe('des')
        // Used up: the next move needs new words.
        await w.turn(it, '接手了'); await w.say(it, '好')
        expect(await w.hand(it)).toMatchObject({ code: 'conflict' })
    })

    test('refused, each with what to do: no words, itself, 小哈, a paused or missing one, a helper, another item, its own dialogue, a run', async () => {
        const w = await world(), it = await w.item(), other = await w.item('别的事')
        const clone = (await w.turn(it, '派了', () => w.mcp(it, 'line_open', { kind: 'clone', title: '帮忙', brief: '帮忙' }))).line_id as string
        await w.settle(); await wake(w, 'ma'); await w.say(it, '再看看')
        const code = async (p: Promise<any>) => { const r = await p; expect(r.next, JSON.stringify(r)).toBeTruthy(); return r.code }
        expect(await code(w.hand(it, { note: '  ' }))).toBe('invalid_input')
        expect(await code(w.hand(it, { to: 'employee/ma' }))).toBe('invalid_input')
        expect(await code(w.hand(it, { to: '小修' }))).toBe('invalid_input')
        expect((await w.hand(it, { to: 'employee/none' })).code).toBe('not_found')
        expect(await code(w.hand(it, { line_id: other }))).toBe('forbidden')
        expect(await code(w.hand(it, { line_id: clone }))).toBe('forbidden')
        expect(await code(w.hand(clone, { line_id: it }))).toBe('forbidden')
        expect(await code(w.hand(clone))).toBe('invalid_transition')
        expect(await code(w.hand(w.main('ma')))).toBe('invalid_transition')
        w.db.query("UPDATE work_lines SET upstream = 'schedule' WHERE id = ?").run(other)
        expect(await code(w.hand(other))).toBe('invalid_transition')
        await w.s.update({ kind: 'user' }, { requestId: 'p', lineId: w.main('des'), action: 'pause', reason: 'user' })
        expect(await code(w.hand(it, { to: 'employee/des' }))).toBe('conflict')
        await w.s.update({ kind: 'user' }, { requestId: 'r', lineId: w.main('des'), action: 'resume' }); setPosition(w.db, 'default', 'des', 'overseer', 1)
        expect(await code(w.hand(it, { to: 'employee/des' }))).toBe('invalid_input')
        expect([w.owner(it), w.owner(other), w.owner(clone)]).toEqual(['ma', 'ma', 'ma'])
    })

    test('the user moved it at the same moment: the employee is too late, and one owner is left', async () => {
        const w = await world(), it = await w.item()
        const { id } = await w.begin(it), actor = w.s.actorForSession(id)!
        const [, late] = await Promise.all([w.http('POST', `/items/${it}/assign`, { employeeId: 'des' }), w.s.assignItem(actor, { requestId: 'late', lineId: it, employeeId: 'fix', mainLineId: w.main('fix'), note: 'x' }).catch((e) => e)])
        await w.settle()
        const won = w.owner(it)
        expect(won).toBe(late instanceof Error ? 'des' : w.owner(it))
        expect([...w.runner.sessions.values()].filter((x) => !x.archived && x.id !== id)).toHaveLength(1)
        expect(w.runner.spawns.at(-1)!.systemPrompt).toContain(won === 'des' ? '小图' : '小修')
    })
})
