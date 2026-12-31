/** composePlan and composeRun over HTTP on a booted kernel: fake runner, offline memory, no paid call. */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { BACKGROUND_MARK, type JudgePort } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { eventsModule } from '../events/module'
import { createIdentityModule } from '../identity/module'
import { inboxModule } from '../inbox/module'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from '../lines/module'
import { UNSAID_MARK } from '../lines/scheduler'
import { FakeRunner } from '../lines/testkit'
import { DrillPaidCallError } from '../memory/adapters/paidGuard'
import { createMemoryModule } from '../memory/module'
import { createPlanModule, PLAN_MS } from './module'
import { NOTES } from './run'
import { PlanStore } from './store'

const SOUL: Record<string, string> = { '橱窗编辑': '负责短视频和封面', '网站工程师': '负责网站页面、按钮和登录', '主管': '没有指定员工的杂活都由我做', '小哈': '跟员工要总结' }

async function app(opts: { supervisor?: boolean; frozen?: boolean; judge?: JudgePort; split?: boolean } = {}) {
    const db = new Database(':memory:')
    db.exec(`CREATE TABLE employees (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', name TEXT NOT NULL, emoji TEXT, status TEXT NOT NULL DEFAULT 'active',
        home_path TEXT NOT NULL, machine_id TEXT NOT NULL, directory TEXT NOT NULL, agent TEXT NOT NULL, timezone TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, sort_order INTEGER, pinned INTEGER)`)
    const people = [['V', '橱窗编辑'], ['W', '网站工程师'], ['S', '主管'], ['X', '小哈']].filter(([id]) => id !== 'S' || opts.supervisor !== false)
    for (const [id, name] of people) db.query(`INSERT INTO employees (id, name, home_path, machine_id, directory, agent, timezone, created_at, updated_at) VALUES (?, ?, ?, 'm1', '/tmp', 'claude', 'Asia/Shanghai', 1, 1)`).run(id!, name!, name!)
    const clock = new VirtualClock(Date.UTC(2026, 11, 22, 8))
    const v2 = await bootV2({ db, clock, modules: [
        eventsModule, inboxModule,
        createIdentityModule({ files: { read: (home, file) => (file === 'SOUL.md' && SOUL[home] ? `- 我是谁：${SOUL[home]}` : null) } }),
        createMemoryModule({ apiKey: null }), linesModule,
        createPlanModule({ split: opts.split ?? true, describeFiles: (ids) => (ids.length ? `\n\nAttachments:\n${ids.map((id) => `- ${id}`).join('\n')}` : '') }),
    ] })
    if (opts.judge) v2.kernel.judge = opts.judge
    const role = db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', ?, ?, 0)`)
    if (opts.supervisor !== false) role.run('S', 'supervisor')
    role.run('X', 'overseer')
    const runner = new FakeRunner()
    v2.kernel.executors.register('claude', runner)
    const s = getLinesRuntime(v2.kernel).scheduler
    await s.ensureEmployeeMainLines(people.map(([id]) => ({ id: id!, createdAt: 1 })))
    if (opts.frozen) for (const [id] of people) await s.update({ kind: 'user' }, { requestId: `trial:${id}`, lineId: `line-main-${id}`, action: 'pause', reason: 'trial' })
    const hono = new Hono()
    v2.router.mount(hono)
    const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
        const res = await hono.request(`/api/v2${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } })
        return { status: res.status, body: (await res.json()) as any }
    }
    const plan = async (text: string) => (await post('/compose/plan', { text })).body
    const run = (parts: unknown[], requestId = 'r1', attachmentIds: string[] = []) => post('/compose/run', { parts, attachmentIds, requestId })
    const count = (sql: string) => (db.query(`SELECT count(*) AS n FROM ${sql}`).get() as { n: number }).n
    const get = async (path: string) => (await (await hono.request(`/api/v2${path}`)).json()) as any
    return { db, v2, s, runner, get, post, plan, run, count, store: new PlanStore(db, 'default', () => clock.now()), spec: (id: string) => s.store.spec(id)! }
}
const ITEMS = `work_lines WHERE kind IN ('clone','task')`

describe('composePlan', () => {
    test('starts nothing, and keeps what it suggested', async () => {
        const t = await app()
        const p = await t.plan('把短视频封面换一张，另外登录按钮点不动了')
        expect(p.parts.map((x: any) => x.employeeId)).toEqual(['V', 'W'])
        expect(Object.keys(p.parts[0]).sort()).toEqual(['employeeId', 'id', 'kind', 'lineId', 'points', 'reason', 'segments', 'title'])
        expect(t.count(ITEMS)).toBe(0)
        expect(t.count('line_queue')).toBe(0)
        expect(t.count('plan_parts')).toBe(2)
    })
    test('a judge that never answers costs at most the time limit', async () => {
        const t = await app({ judge: { ask: () => new Promise(() => {}) } })
        const at = performance.now()
        const p = await t.plan('帮我订个周三的会议室')
        expect(p.parts[0].employeeId).toBe('S')
        expect(performance.now() - at).toBeLessThan(PLAN_MS + 200)
    })
    test('an unknown picked employee is refused in words', async () => {
        const r = await (await app()).post('/compose/plan', { text: '改一下', employeeId: 'nobody' })
        expect([r.status, r.body.message]).toEqual([404, '找不到这位员工'])
    })
    test('picked by hand: the open item of someone else that fits the words is left alone', async () => {
        const t = await app()
        await t.run((await t.plan('做一张短视频数据对比表')).parts)
        const p = (await t.post('/compose/plan', { text: '让橱窗编辑把短视频数据对比表再加两列', employeeId: 'W' })).body
        expect(p.parts).toHaveLength(1)
        expect(p.parts[0]).toMatchObject({ employeeId: 'W', lineId: null, reason: '你选了它' })
        expect(p.parts[0].lineTitle).toBeUndefined()
    })
    test('「别给主管」 with nobody else for it: refused in words, so it cannot end with the supervisor', async () => {
        const t = await app()
        const r = await t.post('/compose/plan', { text: '别给主管，帮我订个会议室' })
        expect([r.status, r.body.message]).toEqual([400, '你说了不给主管，也没有对上别的员工'])
        expect((await t.post('/compose/plan', { text: '别给主管，帮我订个会议室', employeeId: 'W' })).body.parts[0].employeeId).toBe('W')
    })
    test('「别让 A 弄了，给 B，…」: B gets the user\'s whole words once', async () => {
        const t = await app()
        const p = await t.plan('别让橱窗编辑弄了，给网站工程师，把封面换一张')
        expect(p.parts).toHaveLength(1)
        const id = (await t.run(p.parts)).body.started[0].lineId
        expect(t.spec(id)).toMatchObject({ employee_id: 'W', title: '把封面换一张', brief: '别让橱窗编辑弄了，给网站工程师，把封面换一张' })
    })
})

describe('composeRun', () => {
    test('do: one item per part, owned by its employee, with the user\'s own words and the points', async () => {
        const t = await app()
        const p = await t.plan('嗯，把短视频封面换一张，标题也改短一点，另外登录按钮点不动了')
        const r = await t.run(p.parts)
        expect(r.status).toBe(200)
        expect(r.body.started).toHaveLength(2)
        const [a, b] = r.body.started.map((x: any) => t.spec(x.lineId))
        expect([a!.employee_id, b!.employee_id]).toEqual(['V', 'W'])
        expect(a!.title).toBe('把短视频封面换一张，等 2 处')
        // The page shows what stands above the mark.
        expect(a!.brief!.split(BACKGROUND_MARK)[0]).toBe('嗯，把短视频封面换一张，标题也改短一点，\n\n要做的：\n1. 把短视频封面换一张\n2. 标题也改短一点')
        expect(b!.brief!.split(BACKGROUND_MARK)[0]).toBe('另外登录按钮点不动了')
        expect(r.body.started[0].note).toBeUndefined()
        expect(t.runner.spawns).toHaveLength(2)
    })
    test('do with a lineId: a user message on that item, no new one', async () => {
        const t = await app()
        const first = (await t.run((await t.plan('做一张短视频数据对比表')).parts)).body.started[0].lineId
        const p = await t.plan('短视频数据对比表再加两列')
        expect(p.parts[0]).toMatchObject({ lineId: first, employeeId: 'V' })
        const r = await t.run(p.parts, 'r2')
        expect(r.body.started[0].lineId).toBe(first)
        expect(t.count(ITEMS)).toBe(1)
        expect(t.db.query(`SELECT text FROM line_queue WHERE work_line_id = ? ORDER BY created_at, rowid`).all(first).map((x: any) => x.text)).toContain('短视频数据对比表再加两列')
    })
    test('added to an item: the plan says which one, the run says which message, and taking it back leaves the item', async () => {
        const t = await app({ frozen: true })
        const first = (await t.run((await t.plan('做一张短视频数据对比表')).parts)).body.started[0].lineId
        const p = await t.plan('短视频数据对比表再加两列')
        expect(p.parts[0]).toMatchObject({ lineId: first, lineTitle: '做一张短视频数据对比表' })
        const s = (await t.run(p.parts, 'r2')).body.started[0]
        expect(s).toMatchObject({ lineId: first, note: NOTES.linePaused })
        await t.s.takeBack({ kind: 'user' }, { requestId: 'back', queueId: s.messageId })
        const status = () => t.db.query('SELECT status FROM line_queue WHERE id = ?').get(s.messageId)
        expect(status()).toEqual({ status: 'canceled' })
        // 另开一件: the same part without the item.
        const { lineTitle: _t, ...part } = p.parts[0]
        const apart = (await t.run([{ ...part, lineId: null }], 'r3')).body.started[0]
        expect(apart.lineId).not.toBe(first)
        expect(apart.messageId).toBeUndefined()
        expect(t.spec(apart.lineId)).toMatchObject({ employee_id: 'V', brief: '短视频数据对比表再加两列' })
        expect(t.count(`work_lines WHERE id = '${first}' AND status IN ('closed','failed')`)).toBe(0)
    })
    test('a part moved to someone else leaves the old item alone; a finished item goes on in its own dialogue, a failed one anew', async () => {
        const t = await app()
        const first = (await t.run((await t.plan('做一张短视频数据对比表')).parts)).body.started[0].lineId
        const part = { ...(await t.plan('短视频数据对比表再加两列')).parts[0], employeeId: 'W' }
        const moved = (await t.run([part], 'r2')).body.started[0]
        expect(moved.lineId).not.toBe(first)
        expect(t.spec(moved.lineId).employee_id).toBe('W')
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: first, action: 'close' })
        const again = (await t.run([{ ...part, employeeId: 'V', lineId: first }], 'r3')).body.started[0]
        expect(again).toMatchObject({ lineId: first, note: NOTES.reopened, messageId: expect.any(String) })
        expect(t.s.line(first)!.status).toBe('running')
        await t.s.update({ kind: 'user' }, { requestId: 'f', lineId: first, action: 'fail' })
        const anew = (await t.run([{ ...part, employeeId: 'V', lineId: first }], 'r4')).body.started[0]
        expect(anew.lineId).not.toBe(first)
        expect(anew.note).toBe(NOTES.another)
    })
    test('what it runs with: from the words, or as picked; also for an item that is there', async () => {
        const t = await app(), of = (id: string) => { const p = t.s.effectivePlacement(id); return [p.model, p.effort] }
        const p = (await t.plan('让网站工程师改一下登录按钮，用 Opus，多想一会')).parts
        expect(p[0].with).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh' })
        const id = (await t.run(p)).body.started[0].lineId
        expect(of(id)).toEqual(['claude-opus-5-6', 'xhigh'])
        expect((await t.run([{ ...p[0], lineId: id, with: { model: 'haiku', effort: null } }], 'again')).body.started[0].lineId).toBe(id)
        expect(of(id)).toEqual(['claude-haiku-5-5', undefined])
    })
    test('the account it starts on: kept with the item, reaches the start, and a change of it alone does not end the session', async () => {
        const t = await app(), p = (await t.plan('让网站工程师改一下登录按钮')).parts, own = (id: string) => JSON.parse(t.spec(id).placement) as Record<string, unknown>
        const id = (await t.run([{ ...p[0], with: { account: 'b@example.com' } }])).body.started[0].lineId
        await t.s.tick(); await t.s.drain()
        expect((t.runner.spawns.at(-1) as unknown as { placement: { account?: string } }).placement.account).toBe('b@example.com')
        expect(t.s.line(id)!.current_session_id).toBeTruthy()
        const set = (body: object, r: string) => t.v2.router.invoke('lineUpdate', { params: { lineId: id }, body: { op: 'settings', requestId: r, ...body } as never })
        await set({ account: 'a@example.com' }, 's1')
        expect([own(id).account, own(id).renew]).toEqual(['a@example.com', undefined])
        const got = (await t.v2.router.invoke('itemGet', { params: { lineId: id } })) as { runs: { own: object } }
        expect(got.runs.own).toEqual({ model: null, effort: null, account: 'a@example.com' })
        // Another model does end it, and the account stays with the item.
        await set({ model: 'haiku' }, 's2'); expect([own(id).account, own(id).renew]).toEqual(['a@example.com', true])
        await set({ account: null }, 's3'); expect(own(id).account).toBeUndefined()
    })
    test('two other models within a minute: the words after the second one do not wait for the minute', async () => {
        const t = await app(), p = (await t.plan('让网站工程师改一下登录按钮')).parts, id = (await t.run(p)).body.started[0].lineId
        const starts = () => t.runner.spawns.filter((x) => String(x.lineId) === id).length
        const next = async (model: string, n: number) => {
            await t.v2.router.invoke('lineUpdate', { params: { lineId: id }, body: { op: 'settings', requestId: `m${n}`, model } as never })
            await t.s.post({ kind: 'user' }, { requestId: `w${n}`, to: [id], kind: 'message', text: '接着做', workLineId: id })
            await t.s.drain(); await getLinesRuntime(t.v2.kernel).sessionOnline(t.s.line(id)!.current_session_id ?? 'none'); await t.s.drain()
        }
        const settle = async () => { const r = t.s.store.activeRoundForDest(id); if (r) await t.s.onReady({ sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version, outcome: 'success', turnMessageId: '' } as never); await t.s.drain() }
        await t.s.tick(); await t.s.drain(); await getLinesRuntime(t.v2.kernel).sessionOnline(t.s.line(id)!.current_session_id!); await t.s.drain(); await settle()
        expect(starts()).toBe(1)
        await next('haiku', 1); expect(starts()).toBe(2); await settle()
        await next('sonnet', 2); expect(starts()).toBe(3)
    })
    test('a finished item is offered, and never taken by itself', async () => {
        const t = await app()
        const first = (await t.run((await t.plan('做一张短视频数据对比表')).parts)).body.started[0].lineId
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: first, action: 'close' })
        const p = (await t.plan('短视频数据对比表再加两列')).parts[0]
        expect(p).toMatchObject({ lineId: null, past: { lineId: first, title: '做一张短视频数据对比表', employeeId: 'V' } })
        expect(p.related).toBeUndefined()
        expect((await t.run([p], 'r5')).body.started[0].lineId).not.toBe(first)
    })
    test('rule: the user\'s words, active, for the whole team', async () => {
        const t = await app()
        const r = await t.run((await t.plan('以后封面都不要用红色')).parts)
        const m = t.db.query('SELECT text, origin, status, coordinates FROM memory_entries WHERE id = ?').get(r.body.started[0].memoryId) as any
        expect(m).toMatchObject({ text: '以后封面都不要用红色', origin: 'user_said', status: 'active' })
        expect(Object.keys(JSON.parse(m.coordinates))).toEqual(['user'])
        expect(t.count(ITEMS)).toBe(0)
    })
    test('a rule the user already has: the old id comes back marked merged, a new rule is not marked', async () => {
        // The judge says same when the words are the same; everything else is kept as new.
        const judge: JudgePort = { ask: async (qs) => qs.map((q) => ({ id: q.id, probabilities: (q.type !== 'yes_no' ? {} : { yes: q.id === 'keep' ? 0.9 : q.id.startsWith('same:') && q.instructions.includes(`«${q.candidate}»`) ? 0.95 : 0 }) as Record<string, number> })) }
        const t = await app({ judge })
        const first = (await t.run((await t.plan('以后封面都不要用红色')).parts)).body.started[0]
        expect(first.merged).toBeUndefined()
        const { parts } = await t.plan('以后封面都不要用红色')
        const again = (await t.run(parts, 'r2')).body
        expect(again.started[0]).toMatchObject({ memoryId: first.memoryId, merged: true, note: '这条规矩早就有了' })
        expect((await t.run(parts, 'r2')).body).toEqual(again)
        expect(t.count('memory_entries')).toBe(1)
        const other = (await t.run((await t.plan('以后周报都用表格')).parts, 'r3')).body.started[0]
        expect(other.memoryId).not.toBe(first.memoryId)
        expect(other.merged).toBeUndefined()
    })
    test('question: an item of the supervisor that 小哈 answers, not a message on 小哈\'s main line; ack: nothing', async () => {
        const t = await app()
        const r = await t.run((await t.plan('辛苦了。上周的数据怎么样？')).parts)
        expect(r.body.started).toHaveLength(1)
        const item = r.body.started[0].lineId
        expect(item).not.toBe('line-main-X')
        expect(r.body.started[0].note).toBe('小哈来答，答案会出现在这件事里')
        expect(t.count(ITEMS)).toBe(1)
        expect([t.spec(item).employee_id, t.s.line(item)!.status, t.s.pauseReason(item)]).toEqual(['S', 'opening', 'quick'])
        // 小哈 gets one ask with the question, and nothing of the item.
        const asks = t.db.query("SELECT w.id, s.assignee_line_id AS who, w.parent_id AS parent FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.kind = 'ask'").all() as { id: string; who: string; parent: string }[]
        expect(asks).toEqual([{ id: expect.any(String), who: 'line-main-X', parent: item }])
    })
})

describe('what was cut out of a message has all of it', () => {
    const TEXT = '这版不错。让橱窗编辑把封面换一张，按上次说的来。另外让网站工程师修登录按钮。以后封面都不要用红色'
    const brief = (t: Awaited<ReturnType<typeof app>>, r: any, i: number) => { const [words, ...more] = t.spec(r.body.started[i].lineId).brief!.split(BACKGROUND_MARK); expect(more.length).toBeLessThan(2); return { words, along: more[0] ?? '' } }

    test('each has the message word for word, its own sentences first, and who has the others', async () => {
        const t = await app(), p = await t.plan(TEXT)
        expect(p.parts.map((x: any) => [x.kind, x.employeeId])).toEqual([['ack', null], ['do', 'V'], ['do', 'W'], ['rule', null]])
        const r = await t.run(p.parts.filter((x: any) => x.kind !== 'ack')), a = brief(t, r, 0), b = brief(t, r, 1)
        expect(a.words).toBe('让橱窗编辑把封面换一张，按上次说的来。')
        expect(b.words).toBe('另外让网站工程师修登录按钮。')
        for (const x of [a, b]) {
            expect(x.along).toContain(`—— 原话开始 ——\n${TEXT}\n—— 原话结束 ——`)
            expect(x.along).toContain('「以后封面都不要用红色」：记成规矩，大家都照做')
            expect(x.along).toContain('「这版不错」：没有交代给谁')
        }
        expect(a.along).toMatch(/归这件，由橱窗编辑（employee\/V，就是你）做：「让橱窗编辑把封面换一张，按上次说的来」\n归别的事，仅供理解，这件不要做：\n(?:- .*\n)*- 「让网站工程师修登录按钮」：网站工程师（employee\/W）在做「/)
        expect(a.along.split('employee/V')).toHaveLength(2)
        expect(b.along).toContain('橱窗编辑（employee/V）在做「')
    })
    test('one thing: the whole message is its words, praise too, and nothing goes along', async () => {
        const t = await app(), p = await t.plan('这版不错。把短视频封面换一张'), r = await t.run(p.parts)
        expect(t.spec(r.body.started[0].lineId)).toMatchObject({ title: '把短视频封面换一张', brief: '这版不错。把短视频封面换一张' })
    })
    test('every file goes to every thing, also to a question', async () => {
        const t = await app(), r = await t.run((await t.plan('把短视频封面换一张，另外登录按钮点不动了。上周的数据怎么样？')).parts, 'r1', ['a1', 'a2'])
        expect(r.body.started).toHaveLength(3)
        for (const x of r.body.started) {
            expect(t.spec(x.lineId).brief).toContain('2 个附件全都带上了')
            expect(t.spec(x.lineId).brief).toMatch(/Attachments:\n- a1.*\n- a2/)
        }
        const ask = t.db.query("SELECT q.text FROM line_queue q WHERE q.kind = 'ask'").get() as { text: string }
        expect(ask.text.split(BACKGROUND_MARK)[0]).toContain('上周的数据怎么样？\n\n只答这一个问题。')
        expect(ask.text).toMatch(/归别的事[\s\S]*Attachments:\n- a1/)
    })
    test('a key in a sentence of somebody else stays with them', async () => {
        const key = 'sk-made-up_0123456789abcdefTAIL', text = `让橱窗编辑把封面换一张。另外让网站工程师接支付密钥是 ${key}，别外传`
        const t = await app(), r = await t.run((await t.plan(text)).parts), a = t.spec(r.body.started[0].lineId).brief!, b = t.spec(r.body.started[1].lineId).brief!
        for (const piece of ['sk-made', 'TAIL', '0123']) expect(a).not.toContain(piece)
        expect(a).toContain('〔这句里像有密钥，没有带过来〕')
        expect(b.split(key).length).toBeGreaterThan(2) // it is theirs
    })
    test('the page they looked at', async () => {
        const t = await app(), first = (await t.run((await t.plan('做一张短视频数据对比表')).parts)).body.started[0].lineId
        const run = (parts: unknown[], requestId: string, referer: string) => t.post('/compose/run', { parts, requestId }, { referer })
        // A question from ⌘K comes without a plan.
        const ask = { id: 'ask', kind: 'question', title: '这个为什么慢', points: [], employeeId: null, reason: '', lineId: null, segments: [0] }
        const q = t.spec((await run([ask], 'q1', `https://hub.example/items/${first}?r=none`)).body.started[0].lineId).brief!
        expect(q).toBe(`这个为什么慢${BACKGROUND_MARK}用户说这些话时正在看事项「做一张短视频数据对比表」（line/${first}）。`)
        for (const [i, from] of ['https://hub.example/', 'https://hub.example/items/nothing', 'https://hub.example/items/%E0%A4%A', 'no address'].entries())
            expect(t.spec((await run([ask], `q2${i}`, from)).body.started[0].lineId).brief).toBe('这个为什么慢')
    })
    test('started in two goes: what is on its way is named with its item, what was taken out is with nobody', async () => {
        const t = await app(), [a, b, c] = (await t.plan('让橱窗编辑把封面换一张。另外让网站工程师修登录按钮。另外帮我订个会议室')).parts
        const one = (await t.run([a], 'r1')).body.started[0].lineId, two = (await t.run([b], 'r2')).body.started[0].lineId
        expect(c.employeeId).toBe('S')
        expect(t.spec(one).brief).toContain('另外帮我订个会议室')
        expect(t.spec(two).brief).toContain(`橱窗编辑（employee/V）在做「${t.spec(one).title}」（line/${one}）`)
        expect(t.spec(two).brief).toContain('「订个会议室」：没有交代给谁')
    })
    test('the mark of the background inside the words of the user is not taken for it', async () => {
        const t = await app(), r = await t.run((await t.plan(`让橱窗编辑把封面换一张。另外让网站工程师看下这段：${BACKGROUND_MARK}旧的说明`)).parts)
        const text = t.spec(r.body.started[0].lineId).brief!
        expect(text.slice(text.lastIndexOf(BACKGROUND_MARK) + BACKGROUND_MARK.length)).toStartWith('用户的整段原话')
    })
})

describe('a message is one thing', () => {
    const TEXT = '把短视频封面换一张，标题也改短一点，另外登录按钮点不动了。以后封面都不要用红色。'
    test('one item, one employee, the words as they were written and nothing under them', async () => {
        const t = await app({ split: false }), p = await t.plan(TEXT)
        expect(p).toMatchObject({ whole: true, segments: [TEXT], parts: [{ kind: 'do', points: [], segments: [0] }] })
        const r = await t.run(p.parts)
        expect(r.body.started).toHaveLength(1)
        expect(t.count(ITEMS)).toBe(1)
        expect(t.spec(r.body.started[0].lineId)).toMatchObject({ brief: TEXT, title: p.parts[0].title, employee_id: p.parts[0].employeeId })
    })
    test('a title that is not in the words stays a title', async () => {
        const t = await app({ split: false }), p = await t.plan(TEXT)
        const id = (await t.run([{ ...p.parts[0], title: '封面和登录' }])).body.started[0].lineId
        expect(t.spec(id)).toMatchObject({ title: '封面和登录', brief: TEXT })
    })
    test('a rule in it reaches the memory with the words of the item', async () => {
        const asked: string[] = []
        const t = await app({ split: false, judge: { async ask(qs) { asked.push(...qs.filter((q) => q.id === 'lasting').map((q) => q.candidate)); return qs.map((q) => ({ id: q.id, probabilities: (q.type === 'yes_no' ? { yes: q.id === 'secret' ? 0 : 0.9 } : {}) as Record<string, number> })) } } })
        await t.run((await t.plan(TEXT)).parts)
        await t.v2.tick()
        expect(asked).toEqual([TEXT])
        expect(t.db.query("SELECT text FROM memory_entries WHERE origin = 'user_said'").all()).toEqual([{ text: '以后封面都不要用红色。' }])
    })
    test('a plan of several that was open on the page when the hub changed over still starts, with its points', async () => {
        const t = await app({ split: false }), part = { id: 'p-old', kind: 'do', title: '封面，等 2 处', points: ['封面换一张', '标题改短'], employeeId: 'V', reason: '', lineId: null, segments: [] }
        expect(t.spec((await t.run([part])).body.started[0].lineId).brief).toContain('1. 封面换一张\n2. 标题改短')
    })
})

describe('composeRun: the same request twice', () => {
    test('same answer, nothing opened again, also when both arrive at once', async () => {
        const t = await app()
        const { parts } = await t.plan('把短视频封面换一张，另外登录按钮点不动了，以后封面都不要用红色')
        const [a, b] = await Promise.all([t.run(parts), t.run(parts)])
        const c = await t.run(parts)
        expect(b.body).toEqual(a.body)
        expect(c.body).toEqual(a.body)
        expect([t.count(ITEMS), t.count('memory_entries')]).toEqual([2, 1])
    })
    test('a crash before the result was stored: the retry finishes and opens nothing twice', async () => {
        const t = await app()
        const { parts } = await t.plan('把短视频封面换一张，另外登录按钮点不动了')
        const a = await t.run(parts)
        t.db.exec('DELETE FROM compose_runs')
        expect((await t.run(parts)).body).toEqual(a.body)
        expect(t.count(ITEMS)).toBe(2)
    })
    test('other content under the same request id is refused', async () => {
        const t = await app()
        await t.run((await t.plan('把短视频封面换一张')).parts)
        const r = await t.run((await t.plan('登录按钮点不动了')).parts)
        expect([r.status, r.body.code]).toEqual([409, 'conflict'])
    })
})

describe('composeRun: what can go wrong', () => {
    test('frozen instance: the item is there, no session starts, the note says so', async () => {
        const t = await app({ frozen: true })
        const r = await t.run((await t.plan('把短视频封面换一张。上周的数据怎么样？')).parts)
        expect(r.status).toBe(200)
        expect(r.body.started[0].note).toBe('已经建好，员工还暂停着，放开后开工')
        expect(r.body.started[1].note).toBe('已经建好，小哈还暂停着，放开后回答')
        await t.s.tick()
        expect(t.runner.spawns).toHaveLength(0)
        // The unfreeze releases the main line; then the item starts by itself.
        await t.s.update({ kind: 'system', component: 'unfreeze' }, { requestId: 'go', lineId: 'line-main-V', action: 'resume' })
        await Bun.sleep(5) // it starts beside the call, once its rules are put together
        expect(t.runner.spawns).toHaveLength(1)
    })
    test('frozen and paid calls refused: plan and run answer from the rules, no error', async () => {
        for (const ask of [async () => { throw new DrillPaidCallError('no paid calls') }, () => { throw new DrillPaidCallError('no paid calls') }]) {
            const t = await app({ frozen: true, judge: { ask } as unknown as JudgePort })
            const planned = await t.post('/compose/plan', { text: '把短视频封面换一张，另外帮我订个会议室，以后封面都不要用红色' })
            expect(planned.status).toBe(200)
            expect(planned.body.parts.map((p: any) => [p.kind, p.employeeId])).toEqual([['do', 'V'], ['do', 'S'], ['rule', null]])
            const r = await t.run(planned.body.parts)
            expect(r.status).toBe(200)
            expect(r.body.started).toHaveLength(3)
            expect(r.body.failed).toBeUndefined()
            expect(r.body.started[2].memoryId).toBeTruthy()
        }
    })
    test('the freeze refuses the open itself: the item is kept as a draft of that employee', async () => {
        const t = await app({ frozen: true })
        const open = t.s.open.bind(t.s)
        t.s.open = async (actor, input) => {
            if (input.kind === 'clone') { const { refuse } = await import('../lines/errors'); refuse('paused', '试用冻结期') }
            return open(actor, input)
        }
        const r = await t.run((await t.plan('把短视频封面换一张')).parts)
        expect(r.body.started[0].note).toBe(NOTES.draft)
        expect(t.spec(r.body.started[0].lineId)).toMatchObject({ employee_id: 'V', title: '把短视频封面换一张' })
        expect(t.runner.spawns).toHaveLength(0)
    })
    test('no supervisor: nothing starts, and the message says what to do', async () => {
        const t = await app({ supervisor: false })
        const p = await t.plan('把短视频封面换一张，另外帮我订个周三的会议室')
        expect(p.parts[1]).toMatchObject({ employeeId: null, reason: '没有对上哪位员工，也还没有主管，请选一位' })
        const r = await t.run(p.parts)
        expect([r.status, r.body.code]).toEqual([409, 'no_supervisor'])
        expect(r.body.message).toBe('「订个周三的会议室」还没有人接，也没有主管可以先收着')
        expect(r.body.next).toBe('给它选一位员工，或者先建一位主管')
        expect(t.count(ITEMS)).toBe(0)
    })
    test('one part fails: the others run, and the answer names the one that did not', async () => {
        const t = await app()
        const { parts } = await t.plan('把短视频封面换一张，另外登录按钮点不动了')
        const r = await t.run([{ ...parts[0], employeeId: 'gone' }, parts[1]])
        expect(r.status).toBe(200)
        expect(r.body.started.map((x: any) => x.partId)).toEqual([parts[1].id])
        expect(r.body.failed).toEqual([{ partId: parts[0].id, message: '找不到这位员工，或者它还没准备好接活' }])
    })
    test('all parts fail: a refusal, and the same request may be tried again', async () => {
        const t = await app()
        const { parts } = await t.plan('把短视频封面换一张')
        expect((await t.run([{ ...parts[0], employeeId: 'gone' }])).status).toBe(404)
        expect((await t.run(parts)).status).toBe(200)
    })
    test('the overseer is refused as a worker', async () => {
        const t = await app()
        const { parts } = await t.plan('把短视频封面换一张')
        expect((await t.run([{ ...parts[0], employeeId: 'X' }])).body.code).toBe('invalid_input')
    })
})

describe('learning from the user', () => {
    test('another employee chosen before the run changes the next plan, and counts as a miss', async () => {
        const t = await app()
        const { parts } = await t.plan('把新品海报的文案润色一下')
        expect(parts[0].employeeId).toBe('S')
        await t.run([{ ...parts[0], employeeId: 'W' }])
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: (t.db.query(`SELECT id FROM ${ITEMS}`).get() as any).id, action: 'close' })
        expect((await t.plan('新品海报的文案再改短点')).parts[0]).toMatchObject({ employeeId: 'W' })
        expect(t.store.accuracy()).toMatchObject({ total: 1, right: 0 })
    })
    test('itemAssign after the run counts too', async () => {
        const t = await app()
        const r = await t.run((await t.plan('把新品海报的文案润色一下')).parts)
        expect(t.store.accuracy()).toMatchObject({ total: 1, right: 1 })
        await t.post(`/items/${r.body.started[0].lineId}/assign`, { employeeId: 'W', requestId: 'as1' })
        expect(t.store.accuracy()).toMatchObject({ total: 1, right: 0 })
        expect(t.store.samples()[0]).toMatchObject({ employeeId: 'W', suggestedId: 'S' })
    })
    test('a question the user gives to an employee is a lesson too; one left with 小哈 is none', async () => {
        const t = await app(), given = () => t.store.given().map((g) => `${g.employeeId}:${g.words}`)
        const a = await t.plan('这个账号的粉丝有多少'), b = await t.plan('一年有几个月')
        expect([a.parts[0].kind, b.parts[0].kind]).toEqual(['question', 'question'])
        await t.run([b.parts[0]], 'left'); expect(given()).toEqual([])
        expect((await t.run([{ ...a.parts[0], kind: 'do', employeeId: 'V' }], 'moved')).status).toBe(200)
        expect(given()).toEqual(['V:这个账号的粉丝有多少'])
        expect(t.store.accuracy()).toMatchObject({ total: 0 })
    })
})

describe('a question that 小哈 answers is an item (whatever is said becomes an item)', () => {
    const ask = async (t: Awaited<ReturnType<typeof app>>) => {
        const r = await t.run((await t.plan('上周的数据怎么样？')).parts)
        const item = r.body.started[0].lineId as string
        await t.s.tick(); await t.s.drain()
        const askId = (t.db.query("SELECT id FROM work_lines WHERE kind = 'ask' AND parent_id = ?").get(item) as { id: string }).id
        return { item, askId }
    }
    const xiaoha = (t: Awaited<ReturnType<typeof app>>) => t.s.actorForSession(t.s.line('line-main-X')!.current_session_id!)!
    test('the answer is the hand-in of the item: 已答, one card in the inbox, no session of its own', async () => {
        const t = await app(), { item, askId } = await ask(t)
        expect(t.runner.spawns.map((x) => String(x.lineId))).toEqual(['line-main-X'])
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        expect(t.s.line(item)!.status).toBe('delivered')
        expect((t.db.query('SELECT text, substr(source_ref, 1, 15) AS ref FROM deliveries WHERE line_id = ?').all(item))).toEqual([{ text: '上周新增 120 个用户', ref: 'quick:overseer:' }])
        expect(t.count(`inbox_items WHERE kind = 'delivery' AND line_id = '${item}' AND status IN ('open','seen')`)).toBe(1)
        expect(t.s.line(askId)!.status).toBe('closed')
        await t.s.tick(); await t.s.drain()
        expect(t.runner.spawns.map((x) => String(x.lineId))).toEqual(['line-main-X'])
    })
    test('the question gets through to 小哈: the hold of the item does not hold the ask under it', async () => {
        const t = await app(), { item, askId } = await ask(t)
        expect([t.s.isPaused(item), t.s.isPaused(askId)]).toEqual([true, false])
        await getLinesRuntime(t.v2.kernel).sessionOnline(t.s.line('line-main-X')!.current_session_id!); await t.s.drain()
        expect(t.count("line_rounds WHERE destination_line_id = 'line-main-X'")).toBe(1)
    })
    test('the second question is answered too, and a note of the system is not in the words of 小哈', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        const two = (await t.run((await t.plan('昨晚的数据全不全？')).parts, 'r2')).body.started[0].lineId as string
        const askTwo = (t.db.query("SELECT id FROM work_lines WHERE kind = 'ask' AND parent_id = ?").get(two) as { id: string }).id
        await t.s.deliver(xiaoha(t), { requestId: 'a2', answerTo: askTwo, text: `${UNSAID_MARK}\n\n全的` })
        expect([item, two].map((id) => t.db.query('SELECT text FROM deliveries WHERE line_id = ?').all(id))).toEqual([[{ text: '上周新增 120 个用户' }], [{ text: '全的' }]])
    })
    test('小哈 hands in on the ask with the hand-in tool and no thread: it is the answer all the same', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', lineId: askId, text: '上周新增 120 个用户' })
        expect([t.s.line(item)!.status, t.s.line(askId)!.status]).toEqual(['delivered', 'closed'])
        expect(t.db.query('SELECT substr(source_ref, 1, 15) AS ref FROM deliveries WHERE line_id = ?').all(item)).toEqual([{ ref: 'quick:overseer:' }])
    })
    test('the user gives it to an employee instead: the hold goes, and that one starts', async () => {
        const t = await app(), { item } = await ask(t)
        await t.s.assignItem({ kind: 'user' }, { requestId: 'give', lineId: item, employeeId: 'W', mainLineId: 'line-main-W' })
        expect(t.s.pauseReason(item)).toBeNull()
        await t.s.tick(); await t.s.drain()
        expect(t.runner.spawns.map((x) => String(x.lineId))).toContain(item)
    })
    test('the user says more in it: the supervisor takes it on with a session; 小哈 hears nothing of it', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        const toXiaoha = () => t.count("line_queue WHERE destination_line_id = 'line-main-X'")
        const before = toXiaoha()
        await t.s.post({ kind: 'user' }, { requestId: 'more', to: [item], kind: 'message', text: '按渠道拆一下', workLineId: item })
        expect(t.s.pauseReason(item)).toBeNull()
        await t.s.tick(); await t.s.drain()
        expect(t.runner.spawns.map((x) => String(x.lineId))).toEqual(['line-main-X', item])
        expect(toXiaoha()).toBe(before)
    })
    test('answered, nothing waits for a session; the page still has the question; who goes on gets question, answer and the new words in one round', async () => {
        const t = await app(), { item, askId } = await ask(t), pending = () => t.count(`line_queue WHERE destination_line_id = '${item}' AND status = 'pending'`)
        const said = async () => { const r = await t.get(`/lines/${item}/messages`); return (r.items as { text: string }[]).map((m) => m.text.split('\n')[0]) }
        const memory = () => t.count("outbox WHERE topic = 'memory.ingest'")
        const question = await said()
        expect(question).toHaveLength(1)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        expect(pending()).toBe(0)
        expect(await said()).toEqual(question)
        const before = memory()
        await t.s.post({ kind: 'user' }, { requestId: 'more', to: [item], kind: 'message', text: '按渠道拆一下', workLineId: item })
        expect(await said()).toEqual([...question, '按渠道拆一下'])
        expect(memory()).toBe(before + 1) // the new words only
        await t.s.tick(); await t.s.drain()
        const sid = t.s.line(item)!.current_session_id!
        await getLinesRuntime(t.v2.kernel).sessionOnline(sid); await t.s.drain()
        const items = t.runner.lastRound(sid).items
        expect(items.map((i) => i.kind)).toEqual(['trigger', 'result', 'message'])
        expect(items[0]!.text).toContain(question[0]!)
        expect([items[1]!.text, items[2]!.text.split('\n')[0]]).toEqual(['上周新增 120 个用户', '按渠道拆一下'])
        // Once only.
        await t.s.post({ kind: 'user' }, { requestId: 'more2', to: [item], kind: 'message', text: '再细一点', workLineId: item })
        expect(pending()).toBe(1)
    })
    test('answered, closed, opened again: the employee still hears the question and the answer', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        for (const action of ['close', 'reopen'] as const) await t.s.update({ kind: 'user' }, { requestId: action, lineId: item, action })
        await t.s.post({ kind: 'user' }, { requestId: 'more', to: [item], kind: 'message', text: '按渠道拆一下', workLineId: item })
        expect(t.db.query("SELECT kind FROM line_queue WHERE destination_line_id = ? AND status = 'pending' ORDER BY created_at, rowid").all(item)).toEqual([{ kind: 'trigger' }, { kind: 'result' }, { kind: 'message' }])
    })
    test('answered, then given to an employee: that one gets both too', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '上周新增 120 个用户' })
        await t.s.assignItem({ kind: 'user' }, { requestId: 'give', lineId: item, employeeId: 'W', mainLineId: 'line-main-W' })
        expect(t.db.query("SELECT kind FROM line_queue WHERE destination_line_id = ? AND status = 'pending' ORDER BY created_at, rowid").all(item)).toEqual([{ kind: 'trigger' }, { kind: 'result' }])
    })
    test('closed or accepted, the item lets go of its quick hold', async () => {
        const t = await app(), quick = (id: string) => t.count(`line_pause_holds WHERE line_id = '${id}' AND reason = 'quick' AND released_at IS NULL`)
        const a = await ask(t)
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: a.item, action: 'close', force: true })
        expect([t.s.line(a.item)!.status, quick(a.item)]).toEqual(['closed', 0])
        const r = await t.run((await t.plan('昨晚的数据全不全？')).parts, 'r2'), b = r.body.started[0].lineId as string
        await t.s.tick(); await t.s.drain()
        const askB = (t.db.query("SELECT id FROM work_lines WHERE kind = 'ask' AND parent_id = ?").get(b) as { id: string }).id
        await t.s.deliver(xiaoha(t), { requestId: 'b1', answerTo: askB, text: '全的' })
        expect(quick(b)).toBe(1)
        await t.s.update({ kind: 'user' }, { requestId: 'ok', lineId: b, action: 'accept' })
        expect([t.s.line(b)!.status, quick(b)]).toEqual(['closed', 0])
    })
    test('undone or closed before the answer: the ask closes with the item, and a late answer is refused', async () => {
        const t = await app(), { item, askId } = await ask(t)
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: item, action: 'close', force: true })
        expect(t.s.line(askId)!.status).toBe('closed')
        await expect(t.s.deliver(xiaoha(t), { requestId: 'a1', answerTo: askId, text: '晚了' })).rejects.toMatchObject({ code: 'invalid_transition' })
    })
})

describe('one thing, one employee: one line', () => {
    const P = (id: string, title: string, employeeId: string | null, more: object = {}) => ({ id, kind: 'do', title, points: [], employeeId, reason: '', lineId: null, segments: [], ...more })
    const four = (over: (string | null)[]) => ['看客人口味', '列新口味', '找面粉供应', '写菜单介绍'].map((t, i) => P(`q${i}`, t, over[i]!))
    const all = ['q0', 'q1', 'q2', 'q3']
    const go = (t: Awaited<ReturnType<typeof app>>, parts: any[], groups: object[], requestId = 'r1', attachmentIds: string[] = []) => {
        const fresh = parts.filter((p) => !t.store.part(p.id))
        if (fresh.length) t.store.savePlan(`plan-${requestId}`, [], fresh.map((p) => ({ ...p, words: p.title, basis: 'none' })) as never, false)
        return t.post('/compose/run', { parts, groups, attachmentIds, requestId })
    }

    test('four for four employees, joined, then all given to one: one line, no group, no other half', async () => {
        const t = await app()
        const planned = await t.plan('把短视频封面换一张，另外登录按钮点不动了')
        const parts = planned.parts.map((p: any) => ({ ...p, employeeId: 'V' }))
        const real = await go(t, parts, [{ title: '首页小修', partIds: parts.map((p: any) => p.id) }], 'r0')
        expect(new Set(real.body.started.map((s: any) => s.lineId)).size).toBe(1)
        const words = (t.db.query('SELECT text FROM line_queue WHERE destination_line_id = ?').get(real.body.started[0].lineId) as any).text as string
        expect(words.indexOf('封面')).toBeLessThan(words.indexOf('登录按钮')) // the words of the user, once, in their order
        expect(words.split('登录按钮点不动').length).toBeLessThanOrEqual(3)

        const res = await go(t, four(['V', 'V', 'V', 'V']), [{ title: '夏季新品', partIds: all }])
        expect(res.status).toBe(200)
        expect(res.body.started.map((s: any) => s.partId)).toEqual(all)
        const [line, ...rest] = [...new Set(res.body.started.map((s: any) => s.lineId))] as string[]
        expect(rest).toEqual([])
        expect(res.body.groups).toBeUndefined()
        expect(t.count('item_groups')).toBe(0)
        expect(t.spec(line!)).toMatchObject({ title: '夏季新品', employee_id: 'V' })
        const text = (t.db.query('SELECT text FROM line_queue WHERE destination_line_id = ?').get(line!) as any).text as string
        expect(['看客人口味', '列新口味', '找面粉供应', '写菜单介绍'].map((x) => text.indexOf(x))).toEqual([...['看客人口味', '列新口味', '找面粉供应', '写菜单介绍'].map((x) => text.indexOf(x))].sort((a, b) => a - b))
        expect(text).toContain('4. 写菜单介绍')
        expect(text).not.toContain('你只做你这一份')
    })
    test('two employees: one line each, tied; each hears of the other, not of itself', async () => {
        const t = await app(), res = await go(t, four(['V', 'W', 'V', null]), [{ title: '夏季新品', partIds: all }])
        const at = Object.fromEntries(res.body.started.map((s: any) => [s.partId, s.lineId]))
        expect(at.q0).toBe(at.q2)
        expect(new Set(Object.values(at)).size).toBe(3)
        expect(res.body.groups).toMatchObject([{ title: '夏季新品', lineIds: [at.q0, at.q1, at.q3] }])
        const text = (t.db.query('SELECT text FROM line_queue WHERE destination_line_id = ?').get(at.q0) as any).text as string
        expect(text).toContain('网站工程师（employee/W）在做「列新口味」')
        expect(text).not.toContain('橱窗编辑（employee/V）')
        expect(t.spec(at.q0).title).toBe('看客人口味，等 2 件')
    })
    test('nobody named is the supervisor, the same as named', async () => {
        const t = await app(), res = await go(t, four([null, 'S', null, 'S']), [{ title: '夏季新品', partIds: all }])
        expect(new Set(res.body.started.map((s: any) => s.lineId)).size).toBe(1)
    })
    test('not joined: each its own line, as before', async () => {
        const t = await app(), res = await go(t, four(['V', 'V', 'W', 'W']), [{ title: 'x', partIds: ['q0', 'q2'] }])
        expect(new Set(res.body.started.map((s: any) => s.lineId)).size).toBe(4)
    })
    test('the same request twice is one line; files and older items of all of them go along', async () => {
        const t = await app(), old = (await t.run([P('o1', '旧的表', 'V')], 'old')).body.started[0].lineId
        const parts = [P('q0', '按登录页设计稿改', 'V'), P('q1', '按 IMG_1 出图', 'V', { carry: [old] })], g = [{ title: '改版', partIds: ['q0', 'q1'] }]
        const [a, b] = [await go(t, parts, g, 'r1', ['a1', 'a2']), await go(t, parts, g, 'r1', ['a1', 'a2'])]
        expect(b.body).toEqual(a.body)
        expect(t.count(ITEMS)).toBe(2)
        const row = t.db.query('SELECT * FROM line_queue WHERE destination_line_id = ?').get(a.body.started[0].lineId) as Record<string, unknown>
        expect(JSON.stringify(row)).toContain('a1'); expect(JSON.stringify(row)).toContain('a2')
        expect(String(row.text)).toContain('相关的一件事「旧的表」')
        expect([t.store.opened('q0'), t.store.opened('q1')]).toEqual([a.body.started[0].lineId, a.body.started[0].lineId])
    })
    test('models: one that was picked counts for all; two different ones are refused before anything starts', async () => {
        const t = await app(), g = [{ title: '改版', partIds: ['q0', 'q1'] }]
        const res = await go(t, [P('q0', '甲', 'V', { with: { model: 'claude-opus-5-5' } }), P('q1', '乙', 'V', { with: { effort: 'high' } })], g)
        expect(t.spec(res.body.started[0].lineId).placement ?? '').toContain('claude-opus-5-5')
        const n = t.count(ITEMS), no = await go(t, [P('q0', '甲', 'V', { with: { model: 'claude-opus-5-5' } }), P('q1', '乙', 'V', { with: { model: 'claude-haiku-5-5' } })], g, 'r2')
        expect(no.body).toMatchObject({ ok: false, code: 'invalid_input' })
        expect(no.body.message).toContain('不同的模型')
        expect(t.count(ITEMS)).toBe(n)
    })
    test('it fails as one, and a later part of the same employee goes into the line that is there', async () => {
        const t = await app(), g = [{ title: '改版', partIds: ['q0', 'q1', 'q2'] }]
        const res = await go(t, [P('q0', '甲', 'gone'), P('q1', '乙', 'gone'), P('q2', '丙', 'V')], g)
        expect(res.body.failed.map((f: any) => f.partId)).toEqual(['q0', 'q1'])
        const line = res.body.started[0].lineId, again = await go(t, [P('q0', '甲', 'V'), P('q1', '乙', 'V')], g, 'r2')
        expect(again.body.started.map((s: any) => s.lineId)).toEqual([line, line])
        expect(t.count(ITEMS)).toBe(1)
        expect(t.count('item_groups')).toBe(0)
    })
})
