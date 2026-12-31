/** The employee writes down what the user wants from now on, with his words under it. Behind a switch, for the employees it names. */
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deskApp } from '../desk/testkit'
import { readAreas, type Person } from '../plan/areas'
import { atHand } from './projects'
import { NO_CONFIG, readStartConfig, type StartConfig } from './start'
import { ingest, ingestUserMessage } from './module'
import { HOW_TO_NOTE } from './quoted'
import { scriptedJudge, type JudgeScript } from './testkit'

async function office(script: JudgeScript = {}, ownNotes = ['E']) {
    const t = await deskApp({ gate: 'off', at: new Date(2026, 11, 28, 9, 0).getTime() }), judge = scriptedJudge(script)
    t.app.kernel.judge = judge
    const inner = t.memory as unknown as { startConfig: () => StartConfig; pipeline: { deps: { judge: unknown } } }
    inner.pipeline.deps.judge = judge
    inner.startConfig = () => ({ ...NO_CONFIG, lean: 'all', projects: 'all', ownNotes: new Set(ownNotes), deliveryLessons: true })
    const E = await t.employee('E'), F = await t.employee('F')
    const say = async (text: string, lineId = E.mainId) => { t.clock.advance(60_000); expect((await t.http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'line', lineId }, requestId: t.rid() })).status).toBe(200); return (t.db.query('SELECT id FROM line_queue ORDER BY rowid DESC LIMIT 1').get() as { id: string }).id }
    const note = async (text: string, who = E, more: object = {}) => (await t.app.mcp.call('memory_write', t.s.actorForSession(who.session.id) as never, { text, request_id: t.rid(), ...more })).body as { action: string; id: string | null }
    const kept = (id: string | null) => t.memory.get(id!)!
    const rules = async (lineId = E.mainId) => (await t.kernel.statusPack.rules!(lineId)) as string
    return { ...t, E, F, say, note, kept, rules }
}

describe('a note with the words of the user under it', () => {
    test('found among his messages: it holds at once, for this employee, as it was written, in the next session and in the one that runs', async () => {
        const t = await office({ keep: () => 0.1, scope: () => ({ user: 0.99 }) }), other = await t.item(t.E.mainId, '报价')
        const had = await t.rules(other.lineId), since = t.clock.now()
        await t.say('会员页先写年费和清单。手冲咖啡课，邻居店也有。这个我们也可以有的，照片以后再拍')
        const { action, id } = await t.note('会员里可以有手冲咖啡课（原话：「手冲咖啡课…我们也可以有的」）')
        expect(action).toBe('created')
        expect(t.kept(id)).toMatchObject({ status: 'active', origin: 'user_said', coordinates: { employee: 'E' }, text: '会员里可以有手冲咖啡课（12-28 用户原话：「手冲咖啡课…我们也可以有的」）' })
        expect(await t.rules()).toContain('会员里可以有手冲咖啡课（12-28')
        expect(await t.rules(t.F.mainId)).not.toContain('手冲咖啡')
        expect((await t.kernel.statusPack.news!(other.lineId, had, since)).added).toEqual([t.kept(id).text])
    })
    test('not his words, said to somebody else, taken from a question an agent wrote, or no quote: only a note of the employee, for the search', async () => {
        const t = await office()
        await t.say('价格统一写美元', t.F.mainId)
        await t.say('《方案》我定了：要不要一直自动上线？ → 先不')
        for (const text of ['价格写美元（原话：「价格统一写美元」）', '以后自动上线（原话：「一直自动上线」）', '页面少写字（原话：「页面不要写字」）', '页面少写字']) {
            const { id } = await t.note(text, t.E, { origin: 'user_said' })
            if (id) expect([t.kept(id).origin, t.kept(id).status]).toEqual(['agent', 'candidate'])
        }
        expect(await t.rules()).not.toMatch(/美元|自动上线|少写字/)
    })
    test('a newer word on the same thing stands beside the older one, each with its day: nothing that still holds is put away', async () => {
        const t = await office({ same: () => 0.95, contra: () => 0.95 })
        await t.say('价格写人民币')
        const first = await t.note('价格只写人民币（原话：「价格写人民币」）')
        t.clock.advance(24 * 3600_000)
        await t.say('价格改成写美元吧')
        const second = await t.note('价格只写美元（原话：「改成写美元吧」）')
        expect([first, second].map(({ action, id }) => [action, t.kept(id).status])).toEqual([['created', 'active'], ['created', 'active']])
        const rules = await t.rules()
        expect(rules).toContain('价格只写人民币（12-28 用户原话')
        expect(rules).toContain('价格只写美元（12-29 用户原话')
    })
    test('money, a delete, a push, the outside: it comes along and opens nothing, and it says so wherever it is read', async () => {
        const t = await office()
        await t.say('测完直接推送上线吧，积分不够自己补')
        const push = await t.note('测完就直接推送上线（原话：「测完直接推送上线吧」）'), money = await t.note('积分不够自己补（原话：「积分不够自己补」）')
        for (const { id } of [push, money]) {
            expect(t.memory.readable(t.kept(id), t.memory.settings())).toContain('这条不是授权')
        }
        const rules = (await t.rules()).split('\n').filter((line) => /推送上线（|自己补（/.test(line))
        expect(rules).toHaveLength(2)
        for (const line of rules) expect(line).toContain('这条不是授权：花钱、删除、推送、上线、对外发')
        const hits = (await t.app.mcp.call('memory_search', t.s.actorForSession(t.E.session.id) as never, { query: '推送上线' })).body as { hits: { text: string }[] }
        expect(hits.hits.find((h) => h.text.includes('测完就直接推送上线'))!.text).toContain('这条不是授权')
    })
    test('two pieces of what he said are looked up each for itself; one that is not his, and the note is only for the search', async () => {
        const t = await office()
        await t.say('报名费就是一个人的'); await t.say('报名费我们可以定 90')
        const both = await t.note('活动按一个人收费，定 90（原话：「报名费就是一个人」「报名费我们可以定90」）')
        expect(t.kept(both.id)).toMatchObject({ status: 'active', origin: 'user_said' })
        expect(t.kept(both.id).sourceRefs.filter((ref) => ref.startsWith('quote:'))).toHaveLength(2)
        const { id } = await t.note('活动按一个人收费，含茶点（原话：「报名费就是一个人」「茶点也包含」）')
        if (id) expect(t.kept(id).origin).toBe('agent')
    })
    test('this employee, this project, everybody: a project note stands under the project, for whoever works on it; one for everybody is on record as such, and not given to the others yet', async () => {
        const t = await office(), G = await t.employee('G')
        for (const [name, label] of [['lo', 'Loafy'], ['acme', 'Acme']]) t.db.query("INSERT INTO domains (id, namespace, name, label, aliases, status, created_at, updated_at) VALUES (?, 'default', ?, ?, '[]', 'active', 0, 0)").run(`dom-${name}`, name!, label!)
        const person = (id: string, name: string, area: string): Person => ({ id, name, duty: '', position: null, areas: readAreas(`## 我管什么\n- ${area}：例子｜用户会说：${area}`) } as unknown as Person)
        const people = [person('E', 'Scout', 'Loafy 官网'), person('F', 'Loafy MKT', 'Loafy 推广'), person('G', '剪辑', 'Acme 视频')]
        const all = [{ key: 'lo', label: 'Loafy', aliases: [] }, { key: 'acme', label: 'Acme', aliases: [] }]
        Object.assign(t.memory, { projects: (employee: string, about = '') => atHand(employee, about, ['Scout', 'acme', 'lo'], all, people) })
        await t.say('手册要留页眉。官网和手册都用 A4，以后谁做的界面都不要用 emoji')
        const own = await t.note('手册留页眉（原话：「手册要留页眉」）', t.E, { scope: '员工' }), project = await t.note('官网用 A4（原话：「官网和手册都用 A4」）', t.E, { scope: '「项目」' }), forAll = await t.note('界面不用 emoji（原话：「谁做的界面都不要用 emoji」）', t.E, { scope: '所有人' })
        expect([own, project, forAll].map(({ id }) => [t.kept(id).coordinates.employee ?? '', t.kept(id).coordinates.domain ?? ''])).toEqual([['E', ''], ['', 'lo'], ['E', '']])
        const mine = await t.rules(), mkt = await t.rules(t.F.mainId), other = await t.rules(G.mainId)
        for (const text of ['手册留页眉', '官网用 A4', '界面不用 emoji']) expect(mine).toContain(text)
        expect(mkt).toContain('官网用 A4（12-28 用户原话')
        expect(mkt).not.toMatch(/emoji|页眉/)
        expect(other).not.toMatch(/emoji|A4|页眉/)
        expect(JSON.parse((t.db.query("SELECT detail FROM memory_changes WHERE memory_id = ? AND action = 'kept_own'").get(forAll.id!) as { detail: string }).detail)).toMatchObject({ would: 'all' })
        // Two projects at hand: it is asked which one, and nothing is guessed. A name that is on no list: the employee's own.
        await t.say('Acme 的报价也只写美元')
        const { body: asked } = await t.app.mcp.call('memory_write', t.s.actorForSession(t.E.session.id) as never, { text: 'Acme 报价只写美元（原话：「Acme 的报价也只写美元」）', scope: '项目', request_id: 'two' })
        expect((asked as { ok?: boolean }).ok).toBe(false)
        expect((asked as { next: string }).next).toMatch(/项目：名字.*Acme、Loafy/)
        const named = await t.note('Acme 报价只写美元（原话：「Acme 的报价也只写美元」）', t.E, { scope: '项目：acme' }), unknown = await t.note('Acme 报价只写美元（原话：「Acme 的报价也只写美元」）', t.E, { scope: '项目：不存在' })
        expect([named, unknown].map(({ id }) => t.kept(id).coordinates)).toEqual([{ user: 'default', domain: 'acme' }, { user: 'default', employee: 'E' }])
        // Without his words behind it nobody writes under a project this way.
        const { id } = await t.note('官网用蓝色（原话：「官网用蓝色」）', t.E, { scope: '项目' })
        if (id) expect(t.kept(id)).toMatchObject({ origin: 'agent', coordinates: { employee: 'E' } })
    })
    test('a secret is not kept, quote or not', async () => {
        const t = await office()
        await t.say(`邮箱的 key 是 ${'sk-'}${'ab12'.repeat(4)}`)
        expect((await t.note(`邮箱 key 是 ${'sk-'}${'ab12'.repeat(4)}（原话：「邮箱的 key 是 ${'sk-'}${'ab12'.repeat(4)}」）`)).action).toBe('dropped:secret')
    })
})

describe('the judge and the hand-ins, for whom the switch names', () => {
    const memories = (t: Awaited<ReturnType<typeof office>>) => (t.db.query('SELECT count(*) AS n FROM memory_entries').get() as { n: number }).n
    test('the judge still says how lasting a message is, and keeps none of it; for the others it keeps it as before', async () => {
        const t = await office({ lasting: () => 0.95 })
        const mine = await t.say('以后页面都只写美元，不要写人民币'), his = await t.say('以后海报都用蓝色，不要用红色', t.F.mainId)
        await ingestUserMessage(t.memory, t.kernel, mine)
        expect(memories(t)).toBe(0)
        const row = t.db.query("SELECT detail FROM memory_changes WHERE actor = ? AND action = 'ingest_message'").get(`message:${mine}`) as { detail: string }
        expect(JSON.parse(row.detail)).toMatchObject({ lasting: 0.95, outcomes: [], own: true })
        await ingestUserMessage(t.memory, t.kernel, his)
        expect(memories(t)).toBe(1)
    })
    test('no lesson is drawn from what it hands in; for the others as before', async () => {
        const t = await office()
        for (const [who, n] of [[t.E, 0], [t.F, 1]] as const) {
            await t.app.mcp.call('line_deliver', t.s.actorForSession(who.session.id) as never, { text: '经验：图片导出前先把字体转成曲线，不然印刷会缺字。', request_id: t.rid() })
            const d = t.db.query('SELECT id, line_id FROM deliveries ORDER BY rowid DESC LIMIT 1').get() as { id: string; line_id: string }
            await ingest(t.memory, t.kernel, { sourceRef: `delivery:${d.id}`, lineId: d.line_id } as never, `ob-${d.id}`)
            expect(memories(t)).toBe(n)
        }
    })
    test('off: no word about it in the rules, and a quote changes nothing', async () => {
        const t = await office({}, [])
        await t.say('价格改成写美元吧')
        expect(await t.rules()).not.toContain(HOW_TO_NOTE)
        const { id } = await t.note('价格只写美元（原话：「改成写美元吧」）')
        expect(t.kept(id)).toMatchObject({ origin: 'agent', status: 'candidate' })
        const on = await office()
        expect(await on.rules()).toContain(HOW_TO_NOTE)
        expect(await on.rules(on.F.mainId)).not.toContain(HOW_TO_NOTE)
        const dir = mkdtempSync(join(tmpdir(), 'matemind-own-')), path = join(dir, 'start-memory.json')
        writeFileSync(path, JSON.stringify({ ownNotes: ['E'] }))
        expect([...readStartConfig(path).ownNotes]).toEqual(['E'])
        rmSync(dir, { recursive: true })
    })
})
