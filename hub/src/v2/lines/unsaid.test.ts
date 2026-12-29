/** Somebody waits, and it was only said, not handed in (a clone on a small model). */
import { describe, expect, test } from 'bun:test'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { inboxModule } from '../inbox/module'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from './module'
import { HANDED_IN_MS, UNSAID_MARK, UNSAID_QUIET_MS } from './scheduler'
import { FakeRunner } from './testkit'
import { renderRound } from './render'
import { FOLLOW_UPS } from './talk'

async function app() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 24, 1))
    for (const id of ['A', 'B']) store.employees.insert({ id, namespace: 'default', name: id, emoji: null, status: 'active', homePath: id, machineId: 'mac', directory: '/w', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock, modules: [inboxModule, linesModule] })
    db.run('PRAGMA foreign_keys = OFF')
    const runner = new FakeRunner(), rt = getLinesRuntime(v2.kernel), s = rt.scheduler
    v2.kernel.executors.register('claude', runner); v2.kernel.liveness = runner as never
    await s.ensureEmployeeMainLines([{ id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    let n = 0
    const main = (e: string) => s.store.slotLine('default', e, 'main')!, as = (l: string) => s.actorForSession(s.line(l)!.current_session_id!)!
    const settle = async (ms = 0) => { clock.advance(ms); await s.tick(); await s.drain(); await s.tick(); await s.drain() }
    /** The session of the line says it, and the round is over. */
    const says = async (l: string, text: string | null, before?: () => Promise<unknown>) => {
        const sid = s.line(l)!.current_session_id!, round = runner.lastRound(sid)
        clock.advance(1000); await before?.()
        if (text) db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)').run(`m${n}`, sid, JSON.stringify({ role: 'agent', content: text }), clock.now(), n++)
        clock.advance(1000); runner.session(sid).presence = 'idle'
        await s.onReady({ sessionId: sid as never, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never); await s.drain()
    }
    const parent = (await s.open({ kind: 'user' }, { kind: 'clone', requestId: 'p', parentId: main('A'), upstream: 'user', employeeId: 'A', title: 'p', brief: 'p', message: { text: 'p' } })).lineId; await s.drain()
    const clone = async () => { const { lineId } = await s.open(as(parent), { kind: 'clone', requestId: `c${n++}`, title: 'c', brief: 'c', message: { text: 'c' } }); await s.drain(); return lineId }
    const given = (l: string) => (db.query('SELECT text FROM deliveries WHERE line_id = ? ORDER BY created_at').all(l) as { text: string }[]).map((x) => x.text)
    const got = () => (db.query("SELECT text FROM line_queue WHERE destination_line_id = ? AND kind IN ('deliver','result') ORDER BY created_at").all(parent) as { text: string }[]).map((x) => x.text)
    return { v2, runner, s, rt, db, main, as, settle, says, parent, clone, given, got }
}

describe('answered, and not handed in', () => {
    test('a clone: its last words go to who sent it, once, after a short quiet', async () => {
        const t = await app(), c = await t.clone()
        await t.says(c, '1. 玫瑰 2. 牡丹')
        await t.settle(); expect(t.given(c)).toEqual([])
        await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
        // Marked as handed in by Matemind, so the upstream does not take it for the clone's own delivery.
        expect(t.given(c)).toEqual([`${UNSAID_MARK}\n\n1. 玫瑰 2. 牡丹`])
        expect(t.s.line(c)!.status).toBe('delivered')
        expect(t.got().join()).toContain('【系统代交】')
        expect(t.got().join()).toContain('1. 玫瑰 2. 牡丹')
        // Once: more ticks hand in nothing more; the command row (unsaid:<round>) keeps a restart from doing it again.
        await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
        expect(t.given(c)).toHaveLength(1)
        expect((t.db.query("SELECT count(*) AS n FROM line_commands WHERE request_id LIKE 'unsaid:%'").get() as { n: number }).n).toBe(1)
    })
    describe('a clone that waits is not over', () => {
        const HOUR = 60 * 60_000
        const waits = (t: Awaited<ReturnType<typeof app>>, c: string, minutes = 720) => async () => {
            expect((await t.v2.mcp.call('waiting_on', t.as(c), { who: '上线时段', what: '15:00 后上线', minutes, request_id: `w${minutes}` })).status).toBe(200)
        }
        /** Who sent it out reads all that came, so nothing is queued any more. */
        const read = async (t: Awaited<ReturnType<typeof app>>) => {
            const open = () => (t.db.query("SELECT count(*) AS n FROM line_queue WHERE destination_line_id = ? AND status IN ('pending','enqueued','running')").get(t.parent) as { n: number }).n
            for (let i = 0; i < 5 && open(); i++) { await t.says(t.parent, '好'); await t.settle() }
            expect(open()).toBe(0)
        }
        const handsIn = (t: Awaited<ReturnType<typeof app>>, c: string) => t.s.deliver(t.as(c), { requestId: 'own', text: '全部做完并验证' })
        test('sent back to work, it marks what it waits for: nothing is handed in, it is not closed, its own result comes hours later', async () => {
            const t = await app(), c = await t.clone()
            // Its progress was handed in for it, its upstream sent it on, waiting_on, the round is over.
            await t.says(c, '合并好了，15:00 之后上线'); await t.settle(UNSAID_QUIET_MS)
            expect(t.given(c)).toHaveLength(1); await t.settle(5000)
            await t.s.update(t.as(t.parent), { requestId: 'go on', lineId: c, action: 'rework', text: '这是进度，不是交付' }); await t.settle()
            await t.says(c, '确认挂好了，15:02 叫醒我', waits(t, c))
            // It must not be handed in again, nor closed with its timer.
            await t.settle(UNSAID_QUIET_MS + 5000); await read(t)
            await t.settle(HOUR); await t.settle(HOUR)
            expect([t.given(c).length, t.s.line(c)!.status]).toEqual([1, 'running'])
            await handsIn(t, c); await t.settle()
            expect(t.given(c).at(-1)).toBe('全部做完并验证')
            expect(t.s.line(c)!.status).toBe('delivered')
        })
        test('the time it gave is over, or it went on and only said it: handed in as before', async () => {
            const t = await app(), a = await t.clone(), b = await t.clone()
            await t.says(a, '等上线', waits(t, a, 30))
            await t.says(b, '等上线', waits(t, b))
            await t.s.post(t.as(t.parent), { requestId: 'up', to: [b], kind: 'message', text: '上线了', workLineId: b }); await t.settle()
            await t.says(b, '验证过了'); await t.settle(UNSAID_QUIET_MS)
            expect([t.given(a), t.given(b)]).toEqual([[], [`${UNSAID_MARK}\n\n验证过了`]])
            await t.settle(HOUR / 2)
            expect(t.given(a)).toEqual([`${UNSAID_MARK}\n\n等上线`])
        })
        test('helpers of its own in the background and no mark: its words are handed in as a draft, and it is still there for its own result', async () => {
            const t = await app(), c = await t.clone()
            await t.says(c, '前半份已经写完。两位帮手还在后台写，回来后我合并并交付。')
            await t.settle(UNSAID_QUIET_MS); await read(t)
            expect(t.given(c)).toHaveLength(1)
            // They may take over an hour. Then the line was closed, and the background work with it.
            await t.settle(HOUR); await t.settle(HOUR)
            expect(t.s.line(c)!.status).toBe('delivered')
            await handsIn(t, c); await t.settle()
            expect(t.got().at(-1)).toContain('全部做完并验证')
        })
    })
    test('handed in by itself, still waiting for a clone of its own, or work of the user: left alone', async () => {
        const t = await app(), a = await t.clone(), b = await t.clone()
        await t.says(a, '交好了', () => t.s.deliver(t.as(a), { requestId: 'd', text: '结果' }))
        await t.s.open(t.as(b), { kind: 'clone', requestId: 'k', title: 'k', brief: 'k', message: { text: 'k' } }); await t.settle()
        await t.says(b, '派出去了，等他')
        await t.says(t.parent, '我说完了')
        await t.settle(UNSAID_QUIET_MS * 2)
        expect([t.given(a), t.given(b), t.given(t.parent)]).toEqual([['结果'], [], []])
    })
    test('an ask answered in words only comes back to who asked', async () => {
        const t = await app(), { lineId } = await t.rt.usages.ask(t.as(t.parent), { requestId: 'ask', to: 'employee/B', text: '一个还是两个？' })
        await t.settle()
        await t.says(t.main('B'), '一个就够')
        await t.settle(UNSAID_QUIET_MS)
        expect(t.s.line(lineId)!.status).toBe('closed')
        expect(t.got().join()).toContain('一个就够')
    })

    describe('an ask, and other words for the same colleague right behind it', () => {
        /** B hears the ask; a word about something else waits behind it and is the next round. */
        const asked = async () => {
            const t = await app(), B = t.main('B')
            const { lineId } = await t.rt.usages.ask(t.as(t.parent), { requestId: 'ask', to: 'employee/B', text: '两份菜单差在哪里？' })
            await t.settle()
            const sid = t.s.line(B)!.current_session_id!, first = t.runner.lastRound(sid).roundId
            await t.s.post({ kind: 'user' }, { requestId: 'other', to: [B], kind: 'message', text: '另外三件事', workLineId: B })
            const next = async (text: string) => { expect(t.runner.lastRound(sid).roundId).not.toBe(first); await t.says(B, text) }
            const helper = async () => { const { lineId: k } = await t.s.open(t.as(B), { kind: 'clone', requestId: 'k', title: 'k', brief: 'k', message: { text: 'k' } }); await t.s.drain(); return k }
            return { ...t, B, ask: lineId, next, helper, status: () => t.s.line(lineId)!.status }
        }
        test('its own words are handed in, not those of the next round, however soon they come', async () => {
            const t = await asked()
            await t.says(t.B, '差在价格')
            await t.next('三件都不大，我自己做。')
            await t.settle(UNSAID_QUIET_MS)
            expect(t.given(t.ask)).toEqual([`${UNSAID_MARK}\n\n差在价格`])
        })
        test('a clone sent out for it is still at it: nothing is handed in; when its result was read, the words about that are', async () => {
            const t = await asked()
            let k = ''
            await t.says(t.B, '派了分身去查', async () => { k = await t.helper() })
            await t.next('三件都不大，我自己做。')
            await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
            expect([t.given(t.ask), t.status()]).toEqual([[], 'running'])
            await t.says(k, '交好了', () => t.s.deliver(t.as(k), { requestId: 'kd', text: '差在价格和配图' })); await t.settle()
            await t.s.update(t.as(t.B), { requestId: 'ka', lineId: k, action: 'accept' })
            // Taken, but B is still at the round that read it: its own answer may come any moment.
            await t.settle(UNSAID_QUIET_MS)
            expect(t.given(t.ask)).toEqual([])
            await t.says(t.B, '查完了：差在价格和配图')
            await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
            expect(t.given(t.ask)).toEqual([`${UNSAID_MARK}\n\n查完了：差在价格和配图`])
            expect(t.status()).toBe('closed')
        })
        test('its result was read and nobody accepted it: the answer goes out after an hour, not when the clone is archived', async () => {
            const t = await asked()
            let k = ''
            await t.says(t.B, '派了分身去查', async () => { k = await t.helper() })
            await t.next('三件都不大，我自己做。')
            await t.says(k, '交好了', () => t.s.deliver(t.as(k), { requestId: 'kd', text: '差在价格和配图' })); await t.settle()
            await t.says(t.B, '查完了：差在价格和配图')
            await t.settle(HANDED_IN_MS / 2)
            expect([t.given(t.ask), t.status()]).toEqual([[], 'running'])
            await t.settle(HANDED_IN_MS / 2 + UNSAID_QUIET_MS)
            expect([t.given(t.ask), t.status(), t.s.line(k)!.status]).toEqual([[`${UNSAID_MARK}\n\n查完了：差在价格和配图`], 'closed', 'delivered'])
        })
        test('the clone ended without a result: the first words are not passed off as the answer', async () => {
            const t = await asked()
            let k = ''
            await t.says(t.B, '派了分身去查', async () => { k = await t.helper() })
            await t.next('三件都不大，我自己做。')
            await t.s.update(t.as(t.B), { requestId: 'kc', lineId: k, action: 'close', force: true })
            await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
            expect(t.given(t.ask)).toEqual([])
        })
    })
})

describe('one more thing after the hand-in (the second line_deliver was refused, its report hung nowhere)', () => {
    test('an item of the user: handed in again, one card in the inbox, the newest', async () => {
        const t = await app(), l = t.parent
        const cards = () => (t.db.query("SELECT json_extract(payload, '$.excerpt') AS x FROM inbox_items WHERE kind = 'delivery' AND line_id = ? AND status IN ('open','seen')").all(l) as { x: string }[]).map((r) => r.x)
        await t.says(l, null, () => t.s.deliver(t.as(l), { requestId: 'd1', text: '第一版' }))
        expect([t.s.line(l)!.status, cards()]).toEqual(['delivered', ['第一版']])
        await t.s.post({ kind: 'user' }, { requestId: 'more', to: [l], kind: 'message', text: '再短一点', workLineId: l }); await t.settle()
        await t.says(l, null, () => t.s.deliver(t.as(l), { requestId: 'd2', text: '第二版' }))
        expect(t.given(l)).toEqual(['第一版', '第二版'])
        expect([t.s.line(l)!.status, cards()]).toEqual(['delivered', ['第二版']])
        await t.s.update({ kind: 'user' }, { requestId: 'ok', lineId: l, action: 'accept' })
        expect(t.s.line(l)!.status).toBe('closed')
    })
    test('a clone: who sent it gets both', async () => {
        const t = await app(), c = await t.clone()
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd1', text: '第一版' }))
        await t.s.post(t.as(t.parent), { requestId: 'more', to: [c], kind: 'message', text: '再短一点', workLineId: c }); await t.settle()
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd2', text: '第二版' }))
        expect(t.got()).toEqual(['第一版', '第二版'])
    })
})

describe('asked again after the hand-in: at most FOLLOW_UPS times without the user', () => {
    const cards = (t: Awaited<ReturnType<typeof app>>) => (t.db.query("SELECT title FROM inbox_items WHERE kind = 'decision' AND status IN ('open','seen')").all() as { title: string }[]).map((r) => r.title)
    /** The parent asks the delivered clone once more, and the clone hands in again. */
    const again = async (t: Awaited<ReturnType<typeof app>>, c: string, i: number) => {
        await t.s.post(t.as(t.parent), { requestId: `more${i}`, to: [c], kind: 'message', text: `再改一次 ${i}`, workLineId: c }); await t.settle()
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: `d${i + 1}`, text: `第 ${i + 1} 版` }))
    }
    test('the 7th time is refused and the user gets no card; the hand-in side is never stopped', async () => {
        const t = await app(), c = await t.clone()
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd0', text: '第 0 版' }))
        for (let i = 0; i < FOLLOW_UPS; i++) await again(t, c, i)
        expect(t.given(c)).toHaveLength(FOLLOW_UPS + 1)
        await expect(t.s.post(t.as(t.parent), { requestId: 'more-x', to: [c], kind: 'message', text: '还是不行', workLineId: c })).rejects.toMatchObject({ code: 'rate_limited', next: expect.stringContaining('Take its last delivery') })
        await expect(t.s.post(t.as(t.parent), { requestId: 'more-y', to: [c], kind: 'message', text: '再来', workLineId: c })).rejects.toMatchObject({ code: 'rate_limited' })
        expect(cards(t)).toEqual([])
        // A retry of one that went through gets its first answer again.
        await expect(t.s.post(t.as(t.parent), { requestId: 'more0', to: [c], kind: 'message', text: '再改一次 0', workLineId: c })).resolves.toBeTruthy()
    })
    test('the send tool goes another way than post (seven went through): tell and ask count and are stopped as well', async () => {
        const t = await app(), c = await t.clone(), u = t.rt.usages
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd0', text: '第 0 版' }))
        for (let i = 0; i < FOLLOW_UPS; i++) {
            await u.tell(t.as(t.parent), { requestId: `t${i}`, to: `line/${c}`, text: '换一种水果' }); await t.settle()
            await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: `d${i + 1}`, text: `第 ${i + 1} 版`, lineId: c }))
        }
        expect(t.given(c)).toHaveLength(FOLLOW_UPS + 1)
        for (const go of [u.tell, u.ask]) await expect(go.call(u, t.as(t.parent), { requestId: `x${go.name}`, to: `line/${c}`, text: '再换' })).rejects.toMatchObject({ code: 'rate_limited' })
        expect(cards(t)).toEqual([])
        await expect(u.tell(t.as(t.parent), { requestId: 't0', to: `line/${c}`, text: '换一种水果' })).resolves.toBeTruthy()
    })
    test('rework is a follow-up too, and post, send and rework count together', async () => {
        const t = await app(), c = await t.clone(), u = t.rt.usages
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd0', text: '第 0 版' }))
        const ways = [
            (i: number) => t.s.post(t.as(t.parent), { requestId: `p${i}`, to: [c], kind: 'message', text: '再改', workLineId: c }),
            (i: number) => u.tell(t.as(t.parent), { requestId: `t${i}`, to: `line/${c}`, text: '再改' }),
            (i: number) => t.s.update(t.as(t.parent), { requestId: `r${i}`, lineId: c, action: 'rework', text: '返工' }),
        ]
        for (let i = 0; i < FOLLOW_UPS; i++) {
            await ways[i % 3]!(i); await t.settle()
            await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: `d${i + 1}`, text: `第 ${i + 1} 版` }))
            expect(t.s.line(c)!.status).toBe('delivered')
        }
        expect(t.given(c)).toHaveLength(FOLLOW_UPS + 1)
        await expect(t.s.update(t.as(t.parent), { requestId: 'r-x', lineId: c, action: 'rework', text: '再返工' })).rejects.toMatchObject({ code: 'rate_limited' })
        expect(t.s.line(c)!.status).toBe('delivered')
        expect(cards(t)).toEqual([])
        // The user may still send it back.
        await expect(t.s.update({ kind: 'user' }, { requestId: 'r-user', lineId: c, action: 'rework', text: '用户要返工' })).resolves.toBeTruthy()
    })
    test('the user speaks in the parent: the count starts again', async () => {
        const t = await app(), c = await t.clone()
        await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: 'd0', text: '第 0 版' }))
        for (let i = 0; i < FOLLOW_UPS; i++) await again(t, c, i)
        await t.s.post({ kind: 'user' }, { requestId: 'user', to: [t.parent], kind: 'message', text: '让它再改一版', workLineId: t.parent }); await t.settle()
        await t.says(t.parent, '好')
        await again(t, c, FOLLOW_UPS)
        expect(t.given(c)).toHaveLength(FOLLOW_UPS + 2)
        expect(cards(t)).toEqual([])
    })
    test('an item of the user is handed in again and again, no limit', async () => {
        const t = await app(), l = t.parent
        await t.says(l, null, () => t.s.deliver(t.as(l), { requestId: 'p0', text: 'v0' }))
        for (let i = 0; i < FOLLOW_UPS + 2; i++) {
            await t.s.post({ kind: 'user' }, { requestId: `u${i}`, to: [l], kind: 'message', text: `再短一点 ${i}`, workLineId: l }); await t.settle()
            await t.says(l, null, () => t.s.deliver(t.as(l), { requestId: `p${i + 1}`, text: `v${i + 1}` }))
        }
        expect(t.given(l)).toHaveLength(FOLLOW_UPS + 3)
        expect(t.s.line(l)!.status).toBe('delivered')
        expect(cards(t)).toEqual([])
    })
})

test('a main line that tells the user something: its words are the title in the inbox', async () => {
    const t = await app()
    await t.s.post({ kind: 'user' }, { requestId: 'q', to: [t.main('A')], kind: 'message', text: '你是什么模型？', workLineId: t.main('A') }); await t.settle()
    await t.says(t.main('A'), null, () => t.s.deliver(t.as(t.main('A')), { requestId: 'd', text: '我是小哈。\n细节在后面。', informOnly: true } as never))
    expect(t.db.query("SELECT title FROM inbox_items WHERE kind = 'delivery'").all()).toEqual([{ title: '我是小哈' }])
})

describe('rework by the employee (each one failed first, the number of the hand-in was nowhere to be read)', () => {
    test('without a number: the newest hand-in, at the first try; the result carries its number', async () => {
        const t = await app(), c = await t.clone()
        const newest = () => (t.db.query('SELECT id FROM deliveries WHERE line_id = ? ORDER BY created_at DESC LIMIT 1').get(c) as { id: string }).id
        const seen = () => t.runner.lastRound(t.s.line(t.parent)!.current_session_id!).items.at(-1)!
        await t.says(t.parent, null)
        for (const i of [1, 2]) {
            await t.says(c, null, () => t.s.deliver(t.as(c), { requestId: `d${i}`, text: `第 ${i} 版` })); await t.settle()
            expect(seen()).toMatchObject({ kind: 'result', text: `第 ${i} 版`, deliveryId: newest() })
            expect(renderRound({ items: [seen()] } as never).split('\n')[0]).toEndWith(` delivery=${newest()}`)
            await t.says(t.parent, null)
            const r = await t.v2.mcp.call('line_update', t.as(t.parent), { op: 'rework', line_id: c, note: '换一种', request_id: `r${i}` })
            expect([r.status, t.s.line(c)!.status]).toEqual([200, 'running']); await t.settle()
        }
        // accept still names what it takes.
        expect((await t.v2.mcp.call('line_update', t.as(t.parent), { op: 'accept', line_id: c, request_id: 'a' })).status).not.toBe(200)
    })
    test('an answer to a question has no number: there is nothing to rework', async () => {
        const t = await app(), { lineId } = await t.rt.usages.ask(t.as(t.parent), { requestId: 'q', to: 'employee/B', text: '几个按钮？' }); await t.settle()
        await t.says(t.parent, null)
        await t.says(t.main('B'), null, () => t.rt.usages.answer(t.as(t.main('B')), { requestId: 'a', askLineId: lineId, text: '两个' })); await t.settle()
        const it = t.runner.lastRound(t.s.line(t.parent)!.current_session_id!).items.at(-1)!
        expect([it.kind, it.text, it.deliveryId]).toEqual(['result', '两个', undefined])
    })
})
