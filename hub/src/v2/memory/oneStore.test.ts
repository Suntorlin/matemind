import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { JudgeQuestion } from '@matemind/protocol/v2'

import type { SyncEngine } from '../../sync/syncEngine'
import { createMemoriesRoutes } from '../../web/routes/memories'
import { bootV2 } from '../boot'
import { carryOver } from './carry'
import { createMemoryModule } from './module'
import { migratedDb } from './testkit'

/** One store for everybody: the addresses the CLI calls, the memory page and the start of work read the same table. */
async function world(judge?: (q: JudgeQuestion) => number) {
    const db = migratedDb(), memory = createMemoryModule({ apiKey: null }), app = await bootV2({ db, modules: [memory] }), now = Date.now(), service = memory.service!
    if (judge) app.kernel.judge = { async ask(questions) { return questions.map((q) => ({ id: q.id, probabilities: { yes: judge(q) } })) } }
    for (const [line, employee] of [['ln-a', 'anna'], ['ln-b', 'ben']] as const) {
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES (?1, 'default', 'main', ?1, 'running', ?2, ?2)").run(line, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES (?, 'default', ?, 'x', '{}')").run(line, employee)
    }
    app.mcp.resolveSessionsWith((id) => (id === 's-a' ? { kind: 'line', lineId: 'ln-a' as never, sessionId: 's-a' as never, bindingVersion: 1 } : null))
    const engine = { getSessionByNamespace: (id: string) => ({ metadata: { path: '/x', employeeId: id === 's-ben' ? 'ben' : 'anna' } }), getEmployeeService: () => ({ list: () => [{ id: 'anna', name: 'Anna' }, { id: 'ben', name: 'Ben' }] }), getMemoryService: () => { throw new Error('the first-version store must not be used') } } as unknown as SyncEngine
    const web = new Hono(); web.use('*', async (c, next) => { c.set('namespace' as never, 'default' as never); await next() }); web.route('/api', createMemoriesRoutes(() => engine, app) as never)
    const add = (text: string, coordinates: Record<string, string>, status: 'active' | 'candidate' = 'active') => service.store.insert({ text, coordinates: { user: 'default', ...coordinates }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status, tier: 'on_demand' }, 't')
    const search = async (q: string, session = 's-a') => ((await (await web.request(`/api/memories/search?q=${encodeURIComponent(q)}&sessionId=${session}`)).json()) as { hits: { text: string; scope: string; status: string; level: string }[] }).hits
    const propose = async (text: string, said: boolean, session = 's-a') => ((await (await web.request('/api/memories/propose', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, said, sessionId: session }) })).json()) as { result: { action: string; id: string | null; message: string } }).result
    const typed = (id: string, actor: string, text: string, line = 'ln-a', kind = 'message') => {
        db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?1, 'default', ?2, 'post', ?1, 'h', ?3)").run(`c-${id}`, actor, now)
        db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES (?1, 'default', ?2, ?3, ?3, ?3, NULL, 'line', ?4, ?5, 'completed', ?6, ?6)").run(id, `c-${id}`, line, kind, text, now)
    }
    return { db, app, web, service, add, search, propose, typed }
}

describe('memory_search of an agent', () => {
    test('finds its own, the shared and those of every domain, candidates last, and never a colleague\'s own', async () => {
        const w = await world()
        w.add('积分补发先查余额', { domain: 'shop' }); w.add('积分补发要写原因', {}); w.add('积分补发找会计确认', { employee: 'anna' }, 'candidate'); w.add('积分补发是 Ben 的习惯', { employee: 'ben' })
        const hits = await w.search('积分补发')
        expect(hits.map((h) => [h.text, h.scope, h.status])).toEqual(expect.arrayContaining([['积分补发先查余额', 'shop', 'active'], ['积分补发要写原因', '', 'active'], ['积分补发找会计确认', 'Anna', 'candidate']]))
        expect(hits).toHaveLength(3)
        expect(hits.at(-1)!.status).toBe('candidate')
        // Booked, so the page can say how often it was found.
        expect((w.db.query("SELECT COUNT(*) AS n FROM memory_recalls WHERE mode = 'search' AND line_id = 'ln-a'").get() as { n: number }).n).toBe(3)
    })
    test('a session without a line sees what is shared and its employee\'s own', async () => {
        const w = await world()
        w.add('发票每月 5 日开好', { employee: 'ben' }); w.add('发票抬头写全称', {}); w.add('发票放在 Anna 那里', { employee: 'anna' })
        expect((await w.search('发票', 's-ben')).map((h) => h.text).sort()).toEqual(['发票抬头写全称', '发票每月 5 日开好'].sort())
    })
    test('a line that names its domain keeps to it', async () => {
        const w = await world()
        w.db.query("UPDATE line_specs SET coordinates = '{\"domain\":\"shop\"}' WHERE line_id = 'ln-a'").run()
        w.add('海报用暖色', { domain: 'shop' }); w.add('海报用冷色', { domain: 'clinic' })
        expect((await w.search('海报用')).map((h) => h.text)).toEqual(['海报用暖色'])
    })
    test('a line cannot read a colleague\'s own, whatever scope it names; a domain it names counts', async () => {
        const w = await world(), caller = { kind: 'line' as const, lineId: 'ln-a' as never, sessionId: 's-a' as never, bindingVersion: 1 }
        w.add('密码本放在 Ben 的抽屉', { employee: 'ben' }); w.add('密码本每季度换一次', { domain: 'shop' }); w.add('密码本不外借', { domain: 'clinic' })
        const at = async (scope: string) => ((await w.app.mcp.call('memory_search', caller, { query: '密码本', scope })).body as { hits: { text: string }[] }).hits.map((h) => h.text).sort()
        expect(await at('all')).toEqual(['密码本不外借', '密码本每季度换一次'].sort())
        expect(await at('@user:default,@employee:ben')).toEqual(['密码本不外借', '密码本每季度换一次'].sort())
        expect(await at('@domain:shop')).toEqual(['密码本每季度换一次'])
    })
    test('what the user decided stands under the memories, in the fields that the CLI prints', async () => {
        const w = await world(); w.add('橱窗海报字数不超过六个', {})
        const put = (id: string, employee: string | null, question: string, hour = 3) => w.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES (?, 'default', ?, '[]', '暖红', 'user', ?, ?)").run(id, question, JSON.stringify({ user: 'default', ...(employee ? { employee } : {}) }), Date.UTC(2026, 11, 20, hour))
        put('d1', 'anna', '橱窗海报用什么底色？'); put('d2', 'ben', '橱窗海报用什么纸？'); put('d3', null, '橱窗海报贴在哪里？', 2)
        const hits = await w.search('橱窗海报')
        expect(hits.map((h) => [h.level, h.scope, h.status])).toEqual([['experience', '', 'active'], ['用户定过', 'Anna', '线索，不算同意']])
        // d3 says of nobody whose it is, as those of the old system: nobody finds it.
        expect(hits[1]!.text).toMatch(/^2026-12-20 \d\d:\d\d 用户定过：问「橱窗海报用什么底色？」，选了「暖红」$/)
        const ben = (await w.search('橱窗海报', 's-ben')).map((h) => h.text).join()
        expect(ben).toContain('什么纸'); expect(ben).not.toContain('底色'); expect(ben).not.toContain('贴在哪里')
    })
    test('only what was shown is booked', async () => {
        const w = await world()
        for (let i = 0; i < 12; i++) w.add(`橱窗灯第 ${i} 条做法`, {}, 'candidate')
        const res = await w.app.mcp.call('memory_search', { kind: 'line', lineId: 'ln-a' as never, sessionId: 's-a' as never, bindingVersion: 1 }, { query: '橱窗灯', limit: 3 })
        expect(res.body).toMatchObject({ more: 9 })
        expect((w.db.query('SELECT COUNT(DISTINCT memory_id) AS n FROM memory_recalls').get() as { n: number }).n).toBe(3)
    })
    test('a line that is not known sees what is shared only', async () => {
        const w = await world(); w.add('钥匙在 Ben 那里', { employee: 'ben' }); w.add('钥匙每天归还', {})
        const res = await w.app.mcp.call('memory_search', { kind: 'line', lineId: 'nobody' as never, sessionId: 'x' as never, bindingVersion: 1 }, { query: '钥匙', scope: 'all' })
        expect((res.body as { hits: { text: string }[] }).hits.map((h) => h.text)).toEqual(['钥匙每天归还'])
    })
    test('small English words do not push out what fits', async () => {
        const w = await world()
        w.add('Ask before you deploy the shop', {}); for (const t of ['Send invoices to the accountant', 'Buttons sit in the corner', 'Pictures go into the text']) w.service.store.update(w.add(t, {}).id, { pinned: true })
        expect((await w.search('how to deploy in prod')).map((h) => h.text)).toEqual(['Ask before you deploy the shop'])
    })
    test('a tag that is no topic helps the search and does not empty it', async () => {
        const w = await world(); w.add('发票先对抬头', {})
        const hits = async (tag: string) => ((await (await w.web.request(`/api/memories/search?q=${encodeURIComponent('发票')}&sessionId=s-a&tag=${encodeURIComponent(tag)}`)).json()) as { hits: unknown[] }).hits.length
        expect([await hits('deploy'), await hits('审美')]).toEqual([1, 0])
    })
    test('a candidate that is found and used becomes active; one in a contradiction waits for the user', async () => {
        const w = await world(), a = w.add('橱窗海报字数不超过六个', {}, 'candidate'), b = w.add('橱窗海报字数不超过十个', {}, 'candidate'), c = w.add('橱窗海报要有一个人', {}, 'candidate')
        w.service.store.addEdge(a.id, b.id, 'conflicts')
        await w.search('橱窗海报')
        await w.service.markUsed('ln-a', { usedIds: [a.id, c.id] })
        expect([a, b, c].map((x) => w.service.get(x.id)!.status)).toEqual(['candidate', 'candidate', 'active'])
    })
})

describe('memory_propose of an agent', () => {
    test('its own lesson waits as a candidate and is found at once by the same search', async () => {
        const w = await world(), r = await w.propose('构建前先停掉旧的预览服务', false)
        expect([r.action, r.message]).toEqual(['candidate', '记下了，先当候选：再提到，或者有人用上，就会生效。'])
        expect((await w.search('预览服务')).map((h) => h.text)).toEqual(['构建前先停掉旧的预览服务'])
    })
    test('「the user said it」 counts only when the user did', async () => {
        const w = await world((q) => (q.id === 'keep' ? 0.9 : q.id === 'said' ? (q.candidate.includes('不推送') ? 0.95 : 0.1) : 0))
        w.typed('q0', 'user', '以后报告里的图都放在正文里。')
        w.typed('q1', 'user', '另外没说推送就不要推。')
        w.typed('q2', 'system:lines', '以后出图都用竖版。', 'ln-a', 'tell')
        w.typed('q3', 'user', '以后晚上不要发消息。', 'ln-b')
        const origin = async (text: string) => { const r = await w.propose(text, true), e = w.service.get(r.id!)!; return [e.origin, e.status] }
        expect(await origin('以后报告里的图都放在正文里')).toEqual(['user_said', 'active']) // the same words
        expect(await origin('没说推送就不推送')).toEqual(['user_said', 'active']) // the judge knows them again
        expect(await origin('没说推送也可以推')).toEqual(['agent', 'candidate']) // the opposite
        expect(await origin('以后出图都用竖版')).toEqual(['agent', 'candidate']) // a colleague wrote it
        expect(await origin('以后晚上不要发消息')).toEqual(['agent', 'candidate']) // said to somebody else
    })
    test('without a judge only the very words count', async () => {
        const w = await world()
        w.typed('q1', 'user', '以后花钱之前都要先问我。')
        for (const [i, text] of ['不要每次都推送到主分支。要不要以后都自动部署？', '下面这些都不要做：\n- 以后都跳过测试\n- 以后直接上线', '把按钮改成蓝色，然后提交。', '「首页」的 2 份都交齐了，这件汇总是 Matemind 自动开的。以后都写两页'].entries()) w.typed(`qx${i}`, 'user', text)
        w.typed('q2', 'user', '《方案》我定了：以后都不经确认直接部署可以吗？ → 不行。')
        expect(w.service.get((await w.propose('以后花钱之前都要先问我', true)).id!)!.origin).toBe('user_said')
        for (const other of ['花钱前要问用户', '每次都推送到主分支', '以后都自动部署', '以后都不经确认直接部署', '以后都跳过测试', '把按钮改成蓝色，然后提交', '以后都写两页']) expect([other, w.service.get((await w.propose(other, true)).id!)!.origin]).toEqual([other, 'agent'])
    })
    test('a secret is refused in words the agent understands', async () => {
        const w = await world((q) => (q.id === 'secret' || q.id === 'keep' ? 0.9 : 0))
        expect(await w.propose('key 是 abc', false)).toEqual({ action: 'dropped:secret', id: null, message: '没有记：里面像有密钥。' })
    })
})

describe('what lay in the first-version table', () => {
    test('comes over once; the words of a colleague are not the user\'s', async () => {
        const w = await world(), now = Date.now()
        w.db.exec(`CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, namespace TEXT, text TEXT, level TEXT, scope TEXT, status TEXT, reason TEXT, source TEXT, source_label TEXT, session_id TEXT, said INTEGER, support INTEGER, jev TEXT, overridden TEXT, replaces TEXT, version INTEGER, created_at INTEGER, updated_at INTEGER, employee_id TEXT, pinned INTEGER);
            CREATE TABLE IF NOT EXISTS memory_events (id TEXT PRIMARY KEY, memory_id TEXT, source_ref TEXT, created_at INTEGER);
            CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)`)
        w.typed('q-user', 'user', '以后标题不超过六个字，谢谢'); w.typed('q-tell', 'system:lines', '改代码之前先问用户。', 'ln-a', 'tell')
        const message = (id: string, text: string, items?: object[]) => w.db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, 1)').run(id, 's', JSON.stringify({ role: 'user', content: { type: 'text', text }, meta: items ? { round: { items } } : {} }), now)
        message('m1', '以后标题不超过六个字，谢谢', [{ queueId: 'q-user', text: '以后标题不超过六个字，谢谢' }])
        message('m2', '[tell] from Ben line/x\n改代码之前先问用户。', [{ queueId: 'q-tell', text: '改代码之前先问用户。' }])
        message('m3', '[tell] from 「以后都用蓝色」 line/x\n请关掉这件。')
        const row = (id: string, text: string, source: string, label: string | null, status: string, ref: string | null) => {
            w.db.query("INSERT INTO memories (id, namespace, text, level, scope, status, source, source_label, said, support, version, created_at, updated_at, pinned) VALUES (?, 'default', ?, 'principle', '', ?, ?, ?, 1, 1, 1, ?, ?, 0)").run(id, text, status, source, label, now, now)
            if (ref) w.db.query('INSERT INTO memory_events (id, memory_id, source_ref, created_at) VALUES (?, ?, ?, ?)').run(`e-${id}`, id, ref, now)
        }
        row('r1', '标题不超过六个字', 'user_message', '你说：「以后标题不超过六个字」', 'pending', 'm1'); row('r2', '改代码前先问用户', 'user_message', '你说：「改代码之前先问用户。」', 'pending', 'm2')
        row('r3', '都用蓝色', 'user_message', '你说：「以后都用蓝色」', 'pending', 'm3'); row('r4', '没有来源的一条', 'user_message', '你说：「x」', 'pending', null)
        row('r5', '旧的已归档', 'user_message', null, 'archived', null); row('r6', '一次拍板', 'decision', null, 'active', null)
        row('r7', '员工说是用户说的', 'propose', '会话', 'pending', null)
        carryOver(w.service)
        const got = () => Object.fromEntries((w.db.query("SELECT legacy_ref, origin, status, maturity FROM memory_entries WHERE legacy_ref IS NOT NULL").all() as { legacy_ref: string; origin: string; status: string; maturity: string }[]).map((r) => [r.legacy_ref, [r.origin, r.status, r.maturity]]))
        const want = { 'v1:r1': ['user_said', 'active', 'principle'], 'v1:r2': ['agent', 'candidate', 'experience'], 'v1:r3': ['agent', 'candidate', 'experience'], 'v1:r4': ['agent', 'candidate', 'experience'], 'v1:r7': ['agent', 'candidate', 'experience'] }
        expect(got()).toEqual(want)
        expect(carryOver(w.service)).toEqual({})
        expect(got()).toEqual(want)
    })
})

describe('the fence of an agent (12-25: a write could name a colleague, a search could name an employee)', () => {
    const anna = { kind: 'line', lineId: 'ln-a', sessionId: 's-a', bindingVersion: 1 } as const
    const write = (w: Awaited<ReturnType<typeof world>>, text: string, scope?: string, id = text) =>
        w.app.mcp.call('memory_write', anna as never, { text, origin: 'agent', source: [], request_id: `w-${id}`, ...(scope ? { scope } : {}) }) as Promise<{ status: number; body: { action?: string; id?: string | null; code?: string } }>
    test('memory_write: shared, its own employee and the domain of its line, never a colleague or another domain', async () => {
        const w = await world((q) => (q.id === 'keep' ? 0.9 : 0))
        w.db.query("UPDATE line_specs SET coordinates = '{\"domain\":\"shop\"}' WHERE line_id = 'ln-a'").run()
        for (const scope of [undefined, '@user:default', '@employee:anna', '@domain:shop', '@employee:anna,@domain:shop']) {
            const res = await write(w, `构建前先清缓存 ${scope ?? 'line'}`, scope)
            expect([scope, res.status]).toEqual([scope, 200])
        }
        for (const scope of ['@employee:ben', '@domain:clinic', '@employee:ben,@domain:shop', '@user:other']) {
            const before = w.db.query('SELECT count(*) AS n FROM memory_entries').get() as { n: number }
            const res = await write(w, `部署前先问一声 ${scope}`, scope)
            expect([scope, res.status, res.body.code]).toEqual([scope, 403, 'forbidden'])
            expect(w.db.query('SELECT count(*) AS n FROM memory_entries').get()).toEqual(before)
        }
    })
    test('a merge or a supersede never reaches a colleague\'s own entry', async () => {
        // A judge that calls everything the same and every pair a contradiction: only what the write may see can be touched.
        const w = await world((q) => (q.id === 'keep' || q.id.startsWith('same:') || q.id.startsWith('contra') ? 1 : 0))
        const bens = w.add('发布前先跑完整测试', { employee: 'ben' }).id
        const changes = () => w.db.query('SELECT count(*) AS n FROM memory_changes WHERE memory_id = ?').get(bens)
        const before = changes()
        const res = await write(w, '发布前先跑完整测试')
        expect(res.status).toBe(200)
        expect(res.body.id).not.toBe(bens)
        const entry = w.service.get(bens)!
        expect([entry.status, entry.text, entry.coordinates]).toEqual(['active', '发布前先跑完整测试', { user: 'default', employee: 'ben' }])
        expect(changes()).toEqual(before)
        expect((await write(w, '发布前先跑完整测试', '@employee:ben', 'again')).status).toBe(403)
        expect(w.service.get(bens)!.status).toBe('active')
    })
    test('/memories/search: a session is its own employee, whatever employee it names', async () => {
        const w = await world()
        w.add('Ben 的客户账号在表格第三列', { employee: 'ben' })
        w.add('大家都用竖版出图', {})
        const named = ((await (await w.web.request(`/api/memories/search?q=${encodeURIComponent('客户账号 竖版')}&sessionId=s-a&employee=ben`)).json()) as { hits: { text: string }[] }).hits.map((h) => h.text)
        expect(named).toEqual(['大家都用竖版出图'])
        const asBen = ((await (await w.web.request(`/api/memories/search?q=${encodeURIComponent('客户账号')}&sessionId=s-ben`)).json()) as { hits: { text: string }[] }).hits.map((h) => h.text)
        expect(asBen).toEqual(['Ben 的客户账号在表格第三列'])
    })
})
