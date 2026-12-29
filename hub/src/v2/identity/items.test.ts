/** The directory of items: looked up, never sent; one safe sentence each. */
import { describe, expect, test } from 'bun:test'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { conclusionOf, safeLine } from '../lines/conclusion'
import { getLinesRuntime, linesModule } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { inboxModule } from '../inbox/module'
import { createIdentityModule } from './module'

async function app() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 23, 1))
    for (const id of ['A', 'B']) store.employees.insert({ id, namespace: 'default', name: `员工${id}`, emoji: null, status: 'active', homePath: `Matemind/员工/${id}`, machineId: 'mac', directory: '/w', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock, modules: [inboxModule, linesModule, createIdentityModule({ files: { read: () => null } })] })
    db.run('PRAGMA foreign_keys = OFF') // messages of sessions the fake runner made
    const runner = new FakeRunner(), s = getLinesRuntime(v2.kernel).scheduler
    v2.kernel.executors.register('claude', runner)
    v2.kernel.liveness = runner as never
    await s.ensureEmployeeMainLines([{ id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    const user = { kind: 'user' } as const, main = (e: string) => s.store.slotLine('default', e, 'main')!
    let n = 0
    const give = async (employeeId: string, title: string) => { const { lineId } = await s.open(user, { kind: 'clone', requestId: `o${n++}`, parentId: main(employeeId), upstream: 'user', employeeId, title, brief: title, message: { text: title } }); await s.drain(); return lineId }
    /** Its session answers, and hands in when delivered is given. */
    const answers = async (lineId: string, text: string, delivered?: string) => {
        const sid = s.line(lineId)!.current_session_id!, round = runner.lastRound(sid)
        clock.advance(1000)
        if (delivered) await s.deliver(s.actorForSession(sid)!, { requestId: `d${n++}`, text: delivered })
        clock.advance(1000)
        db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)').run(`m${n}`, sid, JSON.stringify({ role: 'agent', content: text }), clock.now(), n++)
        runner.session(sid).presence = 'idle'
        await s.onReady({ sessionId: sid as never, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never)
        await s.drain()
    }
    const as = (lineId: string) => s.actorForSession(s.line(lineId)!.current_session_id!)!
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const call = async (tool: string, caller: any, input: unknown): Promise<any> => (await v2.mcp.call(tool, caller, input)).body
    return { db, clock, s, v2, user, give, answers, as, call, main }
}

describe('safeLine', () => {
    test('one sentence, no links, no markup, at most 80 characters', () => {
        expect(safeLine('## 结论\n\n**三个名字**起好了，推荐「半窗山色」。报告在 https://x.test/r/abc 。')).toBe('结论')
        expect(safeLine('[报告](https://x.test/a) 写好了，<b>先看</b>第二节。再看第三节。')).toBe('报告 写好了， 先看 第二节')
        expect(safeLine('```sh\nrm -rf /\n```\n做完了')).toBe('做完了')
        const long = safeLine('很长的一句话'.repeat(40))
        expect(long).toHaveLength(80)
        expect(long.endsWith('…')).toBe(true)
        expect(safeLine('https://only.a.link/x')).toBe('')
        expect(safeLine('三种常见的树：\n1. 松树\n2. 柳树。\n3. 杨树')).toBe('三种常见的树：松树、柳树、杨树')
    })
})

describe('find kind=item, get line', () => {
    test('an answer that was never handed in counts too; a delivery is not hidden by 「交好了」', async () => {
        const t = await app(), a = await t.give('A', '起三个店名'), b = await t.give('A', '列三种树')
        expect(conclusionOf(t.db, a)).toBeNull()
        await t.answers(a, '起好了，推荐「半窗山色」。另外两个在下面。')
        await t.answers(b, '已交回上游。', '松树、柳树、杨树。按常见程度排。')
        const r = await t.call('find', t.as(a), { kind: 'item' })
        const by = Object.fromEntries(r.items.map((i: { title: string }) => [i.title, i]))
        expect(by['起三个店名']).toMatchObject({ ref: `line/${a}`, state: '答完了，等用户说', conclusion: '起好了，推荐「半窗山色」' })
        expect(by['列三种树']).toMatchObject({ state: '交了，等用户看', conclusion: '松树、柳树、杨树' })
        await t.s.post(t.user, { requestId: 'more', to: [b], kind: 'message', text: '收到了吗', workLineId: b }); await t.s.drain()
        await t.answers(b, '好')
        expect(conclusionOf(t.db, b)!.text).toBe('松树、柳树、杨树')
        // It said whom it waits for: a colleague who asks hears that, not 「等用户看」.
        await t.s.post(t.user, { requestId: 'go', to: [b], kind: 'message', text: '那就上线', workLineId: b }); await t.s.drain()
        await t.call('waiting_on', t.as(b), { who: 'Matemind', what: '上线', request_id: 'w' }); await t.answers(b, '好，交给 Matemind 上线了')
        expect((await t.call('get', t.as(a), { ref: `line/${b}` })).detail.card.state).toBe('在等Matemind：上线')
    })
    test('mine by default, a colleague by id or all; over for some days = gone', async () => {
        const t = await app(), a = await t.give('A', '甲的事'), b = await t.give('B', '乙的事')
        const titles = async (input: object) => (await t.call('find', t.as(a), { kind: 'item', ...input })).items.map((i: { title: string }) => i.title).sort()
        expect(await titles({})).toEqual(['甲的事'])
        expect(await titles({ employee: '员工B' })).toEqual(['乙的事'])
        expect(await titles({ employee: 'all' })).toEqual(['乙的事', '甲的事'].sort())
        expect((await t.call('find', t.as(a), { kind: 'item', employee: 'nobody' })).code).toBe('not_found')
        await t.s.update(t.user, { requestId: 'c', lineId: b, action: 'close' })
        expect((await t.call('find', t.as(a), { kind: 'item', employee: 'B' })).items[0].state).toBe('做完了')
        t.clock.advance(4 * 86_400_000)
        expect(await titles({ employee: 'B' })).toEqual([])
    })
    test('get gives state, conclusion, delivery, and what the user decided, in one call', async () => {
        const t = await app(), a = await t.give('A', '起三个店名')
        t.db.query(`INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES ('i1', 'default', 'decision', 'x', ?, 'done', ?, 1, ?)`).run(a, JSON.stringify({ question: '要什么感觉？选好我再写', options: [{ id: 'b', label: '文艺（推荐：有画面感；代价：偏长）' }], source: 's', answer: 'b' }), t.clock.now() + 60_000)
        await t.answers(a, '好了', '三个名字写好了。')
        const { detail } = await t.call('get', t.as(a), { ref: `line/${a}` })
        expect(detail.card).toMatchObject({ state: '交了，等用户看', conclusion: '用户选了「文艺」，问的是要什么感觉' })
        expect(detail.lastDelivery.text).toBe('三个名字写好了。')
        expect(detail.decisions).toMatchObject([{ question: '要什么感觉？', choice: '文艺' }, { said: '起三个店名' }])
        expect(detail.brief).toBe('起三个店名')
    })
    test('its own employee gets the timeline with their words; a colleague gets the decisions as before, and no words', async () => {
        const t = await app(), a = await t.give('A', '起三个店名'), b = await t.give('B', '记账')
        t.db.query(`INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES ('i1', 'default', 'decision', 'x', ?, 'done', ?, 1, ?)`).run(a, JSON.stringify({ question: '要什么感觉？', options: [{ id: 'b', label: '文艺' }], source: 's', answer: 'b' }), t.clock.now())
        t.clock.advance(60_000); await t.s.post(t.user, { requestId: 'say', to: [a], kind: 'message', text: '名字不要超过四个字', workLineId: a }); await t.s.drain()
        const own = (await t.call('get', t.as(a), { ref: `line/${a}` })).detail, other = (await t.call('get', t.as(b), { ref: `line/${a}` })).detail
        expect(own.decisionsNote).toContain('线索，不算同意')
        expect(own.decisions).toMatchObject([{ said: '名字不要超过四个字', from: '对话' }, { question: '要什么感觉？', choice: '文艺', from: '提问卡' }, { said: '起三个店名' }])
        expect(other.decisions).toEqual([{ question: '要什么感觉？', choice: '文艺', at: expect.any(Number) }])
        expect(other.decisionsNote).toBeUndefined(); expect(JSON.stringify(other)).not.toContain('四个字')
        // A helper is no item of the list; what was decided about its thing is there for it.
        const { lineId: helper } = await t.s.open(t.as(a), { kind: 'clone', requestId: 'h', parentId: a, title: '查重名', brief: '查重名', message: { text: '查重名' } } as never); await t.s.drain()
        expect((await t.call('get', t.as(helper), { ref: `line/${helper}` })).detail.decisions).toMatchObject([{ said: '名字不要超过四个字' }, { choice: '文艺' }, { said: '起三个店名' }])
    })
    test('a delivery of a thing that is over leaves the inbox', async () => {
        const t = await app(), a = await t.give('A', '列三种树')
        await t.answers(a, '好了', '松树、柳树、杨树')
        const open = async () => { const r = await t.v2.router.invoke('inboxList', { query: { status: 'open', limit: 50 } }); return 'items' in r ? r.items.filter((i) => i.kind === 'delivery').length : -1 }
        expect(await open()).toBe(1)
        await t.s.update(t.user, { requestId: 'c', lineId: a, action: 'close' })
        expect(await open()).toBe(0)
    })
})
