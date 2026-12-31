/** Where an item stands: the table row by row, every input there can be, the lines behind it, and a list of items as a hub has them. */
import { describe, expect, test } from 'bun:test'
import { ITEM_PLACES, LINE_STATUSES, type ItemStanding } from '@matemind/protocol/v2'
import { DECIDE, deskApp } from '../desk/testkit'
import { UNOPENED_MS, standingOf, type Facts } from './standing'

const NOW = 1_000_000_000, MIN = 60_000, user = { kind: 'user' } as const
const quiet = { why: 'quiet', since: NOW - 40 * MIN, lineId: 'L' } as const
const base: Facts = { status: 'running', archived: false, hold: null, snoozed: false, owned: true, asks: false, hangs: null, session: true, active: false, words: false, waits: null, seen: false, forUser: true, freeSince: NOW - 60 * MIN }
const at = (f: Partial<Facts>) => standingOf('L', { ...base, ...f }, NOW)

describe('the table', () => {
    const rows: [string, Partial<Facts>, ItemStanding][] = [
        // First: in none of the four.
        ['closed', { status: 'closed', asks: true, active: true }, { place: 'none', out: 'over' }],
        ['failed', { status: 'failed', asks: true }, { place: 'none', out: 'over' }],
        ['put away with 归档 in an older version', { status: 'delivered', archived: true }, { place: 'none', out: 'over' }],
        ['only written down', { status: 'opening', hold: 'draft', session: false }, { place: 'none', out: 'noted' }],
        ['moved from the old system, not begun', { status: 'opening', hold: 'migrated', session: false }, { place: 'none', out: 'noted' }],
        ['taken back to 先记下', { hold: 'draft' }, { place: 'none', out: 'noted' }],
        ['挂起, its work stopped for it', { hold: 'snooze', asks: true }, { place: 'none', out: 'snoozed' }],
        ['挂起, nothing to stop', { status: 'delivered', snoozed: true }, { place: 'none', out: 'snoozed' }],
        ['暂停', { hold: 'user', asks: true, hangs: quiet }, { place: 'none', out: 'held' }],
        ['stopped by the system, its reason in words', { status: 'opening', hold: '工作目录不在允许范围内', session: false }, { place: 'none', out: 'held' }],
        // 1. 要你定
        ['a question is open', { asks: true }, { place: 'ask' }],
        ['a question, while it goes on', { asks: true, active: true }, { place: 'ask' }],
        ['a question, after the hand-in', { status: 'delivered', asks: true }, { place: 'ask' }],
        ['a question, and it hangs: both are said', { asks: true, active: true, hangs: quiet }, { place: 'ask', stuck: quiet }],
        // 2. 卡住了
        ['35 minutes without progress', { active: true, hangs: quiet }, { place: 'stuck', stuck: quiet }],
        ['handed in, and what came after hangs', { status: 'delivered', active: true, hangs: quiet }, { place: 'stuck', stuck: quiet }],
        ['handed out 10 minutes ago, nobody began', { status: 'opening', session: false, freeSince: NOW - UNOPENED_MS }, { place: 'stuck', stuck: { why: 'unopened', since: NOW - UNOPENED_MS, lineId: 'L' } }],
        ['小哈 has it and never took the question', { status: 'opening', hold: 'quick', session: false }, { place: 'stuck', stuck: { why: 'unopened', since: NOW - 60 * MIN, lineId: 'L' } }],
        // 3. 在做
        ['a round runs', { active: true }, { place: 'doing' }],
        ['words wait that can be delivered', { words: true }, { place: 'doing' }],
        ['the user said more after the hand-in', { status: 'delivered', words: true }, { place: 'doing' }],
        ['handed out just now', { status: 'opening', session: false, freeSince: NOW - UNOPENED_MS + 1 }, { place: 'doing' }],
        ['小哈 answers it now', { status: 'opening', hold: 'quick', session: false, active: true }, { place: 'doing' }],
        // 4. 交给你看的
        ['handed in', { status: 'delivered' }, { place: 'given' }],
        ['answered, nothing handed in', {}, { place: 'given' }],
        ['answered, and its session sleeps', { session: false }, { place: 'given' }],
        ['小哈 answered it', { status: 'delivered', hold: 'quick', session: false }, { place: 'given' }],
        ['handed in to the employee who sent it out, or a scheduled run to the main dialogue', { status: 'delivered', forUser: false }, { place: 'none', out: 'passed' }],
        ['the same, but it hangs', { status: 'delivered', forUser: false, active: true, hangs: quiet }, { place: 'stuck', stuck: quiet }],
        ['handed in, and the user pressed 知道了', { status: 'delivered', seen: true }, { place: 'none', out: 'seen' }],
        ['知道了, then the user said more', { status: 'delivered', seen: true, words: true }, { place: 'doing' }],
        ['知道了, and a question is open', { status: 'delivered', seen: true, asks: true }, { place: 'ask' }],
        ['it waits for the user, without a question', { status: 'blocked' }, { place: 'given' }],
    ]
    for (const [name, facts, place] of rows) test(name, () => expect(at(facts)).toEqual(place))
})

test('any input there can be gives one place, and says what that place needs', () => {
    const bools = [false, true], places = new Set<string>()
    let n = 0
    for (const status of LINE_STATUSES) for (const hold of [null, 'draft', 'migrated', 'snooze', 'quick', 'user', 'trial', 'x']) for (const archived of bools) for (const snoozed of bools) for (const owned of bools)
        for (const asks of bools) for (const hangs of [null, quiet]) for (const session of bools) for (const active of bools) for (const words of bools) for (const seen of bools) for (const forUser of bools) for (const freeSince of [NOW, NOW - 60 * MIN]) for (const waits of [null, { who: 'F', what: '上线', since: NOW, until: NOW + 1 }, { who: 'F', what: '上线', since: NOW - 2, until: NOW }]) {
            const s = standingOf('L', { status, hold, archived, snoozed, owned, asks, hangs, session, active, words, waits, seen, forUser, freeSince }, NOW)
            n++; places.add(s.place)
            const fits = ITEM_PLACES.filter((p) => p === s.place).length === 1 && (s.place === 'none') === (s.out !== undefined) && (s.place !== 'stuck' || !!s.stuck) && (!s.stuck || s.place === 'stuck' || s.place === 'ask')
            // What this was all about: nothing that runs is ever 交给你看的.
            if (!fits || (s.place === 'given' && (active || words || asks || seen || !forUser || (waits && waits.until > NOW))) || ((status === 'closed' || status === 'failed') && s.out !== 'over')) throw new Error(JSON.stringify({ status, hold, archived, snoozed, owned, asks, session, active, words, s }))
        }
    expect(n).toBe(6 * 8 * 2 ** 11 * 3)
    expect([...places].sort()).toEqual([...ITEM_PLACES].sort())
})

describe('read from the lines', () => {
    async function desk() {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('E')
        const at = (id: string) => { const { busy: _, resultAt: __, ...s } = t.rt.standings().of(t.s.line(id)!); return s }
        /** An item whose session has its first round. */
        const item = async (title: string) => { const x = await t.item(mainId, title); await t.rt.sessionOnline(x.sessionId); await t.s.drain(); return x }
        /** The session ends the turn it is in. */
        const turn = async (sessionId: string) => { const r = t.runner.lastRound(sessionId); await t.rt.roundReady({ sessionId, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: r.roundId }); await t.s.drain() }
        const say = async (lineId: string, text: string) => { await t.s.post(user, { requestId: t.rid(), to: [lineId], kind: 'message', text, workLineId: lineId }); await t.s.drain() }
        const deliver = (actor: unknown, text = '好了') => t.app.mcp.call('line_deliver', actor as never, { text, request_id: t.rid() })
        const hold = (lineId: string, reason: string) => t.s.update(user, { requestId: t.rid(), lineId, action: 'pause', reason })
        return { ...t, mainId, item, at, turn, say, deliver, hold }
    }

    test('it works, hands in, works on what the user says next, and the hand-in is there again', async () => {
        const t = await desk(), x = await t.item('改首页')
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        await t.deliver(x.actor)
        // The turn in which it handed in still runs.
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        await t.turn(x.sessionId)
        expect(t.at(x.lineId)).toEqual({ place: 'given' })
        const cards = async () => ((await t.http('GET', '/inbox?per=kind')).body.items as { kind: string; id: string }[]).filter((c) => c.kind === 'delivery').map((c) => c.id), card = await cards()
        await t.say(x.lineId, '标题再短一点')
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        await t.turn(x.sessionId)
        expect(t.at(x.lineId)).toEqual({ place: 'given' })
        // Nothing was written to take the card away and back: without a new result it is the old one.
        expect(await cards()).toEqual(card)
        await t.say(x.lineId, '再改')
        await t.deliver(x.actor, '第二版'); await t.turn(x.sessionId)
        const now = await cards()
        expect([now.length, now[0] === card[0]]).toEqual([1, false])
    })

    test('知道了: it leaves 交给你看的 and stays open; a new result brings it back, one that came before the press reached the hub is not lost', async () => {
        const t = await desk(), x = await t.item('改首页')
        const see = (seen: number | null) => t.http('POST', '/item-marks', { lineIds: [x.lineId], seen }), result = () => t.rt.standings().of(t.s.line(x.lineId)!).resultAt!
        const given = async () => ((await t.http('GET', '/overview')).body.employees as { given?: number }[]).reduce((n, e) => n + (e.given ?? 0), 0)
        await t.deliver(x.actor); t.clock.advance(1000); await t.turn(x.sessionId)
        const first = result()
        expect([first, await given()]).toEqual([t.clock.now(), 1])
        await see(first)
        expect([t.at(x.lineId), t.s.line(x.lineId)!.status, await given()]).toEqual([{ place: 'none', out: 'seen' }, 'delivered', 0])
        // 撤回.
        await see(null); expect(t.at(x.lineId).place).toBe('given')
        await see(first)
        t.clock.advance(1000); await t.say(x.lineId, '再改')
        expect(t.at(x.lineId).place).toBe('doing')
        t.clock.advance(1000); await t.turn(x.sessionId)
        expect(t.at(x.lineId).place).toBe('given')
        // The page still showed the first one when the user pressed.
        await see(first); expect(t.at(x.lineId).place).toBe('given')
        await see(result()); expect(t.at(x.lineId)).toEqual({ place: 'none', out: 'seen' })
        // Other marks leave it, and it leaves them.
        await t.http('POST', '/item-marks', { lineIds: [x.lineId], pinned: true })
        expect(t.at(x.lineId)).toEqual({ place: 'none', out: 'seen' })
    })

    test('a scheduled run and what employees send out are not for the user, until the user speaks in it', async () => {
        const t = await desk()
        for (const [kind, upstream] of [['run', 'schedule'], ['task', 'line']] as const) {
            const { lineId } = await t.s.open({ kind: 'system', component: upstream === 'schedule' ? 'schedule' : 'lines' }, { kind, requestId: t.rid(), parentId: t.mainId, upstream, title: '每小时看一次', brief: '看', message: { text: '看' } }); await t.s.drain()
            const sid = () => t.s.line(lineId)!.current_session_id!
            if (!t.s.line(lineId)!.current_session_id) { await t.s.tick(); await t.s.drain() }
            await t.rt.sessionOnline(sid()); await t.s.drain()
            expect(t.at(lineId)).toEqual({ place: 'doing' })
            await t.deliver(t.s.actorForSession(sid()), 'OK，无告警'); await t.turn(sid())
            expect(t.at(lineId)).toEqual({ place: 'none', out: 'passed' })
            await t.say(lineId, '昨天的呢？'); expect(t.at(lineId)).toEqual({ place: 'doing' })
            await t.turn(sid()); expect(t.at(lineId)).toEqual({ place: 'given' })
        }
    })

    test('a scheduled run is still seen when it hands the user a report, asks, or hangs', async () => {
        const t = await desk()
        const run = async () => { const { lineId } = await t.s.open({ kind: 'system', component: 'schedule' }, { kind: 'run', requestId: t.rid(), parentId: t.mainId, upstream: 'schedule', title: '每小时看一次', brief: '看', message: { text: '看' } }); await t.s.drain(); if (!t.s.line(lineId)!.current_session_id) { await t.s.tick(); await t.s.drain() } const sid = t.s.line(lineId)!.current_session_id!; await t.rt.sessionOnline(sid); await t.s.drain(); return { lineId, sid, actor: t.s.actorForSession(sid)! } }
        const told = await run()
        t.report('R', '今天的告警', '两处', { sessionId: null })
        await t.s.deliver(told.actor, { requestId: t.rid(), text: '有两处告警', reportId: 'R', informOnly: true }); await t.s.deliver(told.actor, { requestId: t.rid(), text: '看完了' }); await t.turn(told.sid)
        expect(t.at(told.lineId)).toEqual({ place: 'given' })
        const asks = await run()
        await t.app.mcp.call('ask_user', asks.actor as never, { question: '要不要重跑？', options: [{ id: 'a', label: '重跑' }, { id: 'b', label: '不用' }], request_id: t.rid() }); await t.s.deliver(asks.actor, { requestId: t.rid(), text: '问了' }); await t.turn(asks.sid)
        expect(t.at(asks.lineId)).toEqual({ place: 'ask' })
        const hangs = await run(); t.clock.advance(36 * MIN)
        expect(t.at(hangs.lineId)).toMatchObject({ place: 'stuck', stuck: { why: 'quiet' } })
    })

    test('a colleague works on what the item gave them, with a tell or an ask: 在做 until that turn is over; a tell that only waits is not', async () => {
        for (const kind of ['tell', 'ask'] as const) {
            const t = await desk(), x = await t.item('汇总'), b = await t.employee('F')
            t.rt.sessionBusy(b.session.id)
            await t.s.open(x.actor, { kind, requestId: t.rid(), assigneeLineId: b.mainId, title: '再改一轮', brief: '再改一轮', message: { text: '再改一轮' } }); await t.s.drain()
            await t.deliver(x.actor, '先看这版'); await t.turn(x.sessionId)
            expect(t.at(x.lineId).place).toBe(kind === 'ask' ? 'doing' : 'given')
            await t.rt.sessionOnline(b.session.id); await t.s.drain()
            expect(t.at(x.lineId)).toEqual({ place: 'doing' })
            if (kind === 'ask') continue
            await t.turn(b.session.id)
            expect(t.at(x.lineId)).toEqual({ place: 'given' })
        }
    })

    test('waiting_on: 在做 with whom it waits for, the next words end it, and after its time it is back, also when it was read', async () => {
        const t = await desk(), x = await t.item('试吃进度')
        const waits = (input: object, actor: unknown = x.actor) => t.app.mcp.call('waiting_on', actor as never, { who: 'Matemind', what: '今晚上线', request_id: t.rid(), ...input }) as Promise<{ ok?: boolean; code?: string }>
        // Said before the hand-in or after it, in the same turn.
        expect(await waits({ minutes: 60 })).toMatchObject({ body: { ok: true } })
        await t.deliver(x.actor, '收到，开始上线'); await t.turn(x.sessionId)
        const since = t.clock.now(), waiting = { who: 'Matemind', what: '今晚上线', since, until: since + 60 * MIN }
        expect(t.at(x.lineId)).toEqual({ place: 'doing', waits: waiting })
        const seen = () => t.http('POST', '/item-marks', { lineIds: [x.lineId], seen: t.clock.now() })
        await seen(); expect(t.at(x.lineId).place).toBe('doing')
        t.clock.advance(60 * MIN)
        expect(t.at(x.lineId)).toEqual({ place: 'given', waits: waiting })
        await seen(); expect(t.at(x.lineId)).toMatchObject({ place: 'none', out: 'seen' })
        // The answer comes: a new turn, and what was said in the one before does not count.
        t.clock.advance(1000); await t.say(x.lineId, '上了'); expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        await t.turn(x.sessionId); expect(t.at(x.lineId)).toEqual({ place: 'given' })
        // Between turns there is nothing to mark. The user is never the one, and a standing dialogue is on no list.
        expect(await waits({})).toMatchObject({ body: { code: 'invalid_transition' } })
        await t.say(x.lineId, '还有吗'); expect(await waits({ who: ' 用户 ' })).toMatchObject({ body: { code: 'invalid_input' } })
        expect(await waits({}, { kind: 'line', lineId: t.mainId })).toMatchObject({ body: { code: 'invalid_transition' } })
        // A question comes first.
        await waits({}); t.report('R', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: x.sessionId }); await t.turn(x.sessionId)
        expect(t.at(x.lineId)).toEqual({ place: 'ask' })
    })

    test('words that cannot be delivered are no work: 挂起, 暂停', async () => {
        const t = await desk(), x = await t.item('改首页')
        const other = await t.employee('B', '店面设计师'), B = t.s.actorForSession(other.session.id)!
        await t.deliver(x.actor); await t.turn(x.sessionId)
        for (const [reason, out] of [['snooze', 'snoozed'], ['user', 'held']] as const) {
            await t.hold(x.lineId, reason)
            // The user themselves would end 挂起 by speaking (snoozeSpoke.test.ts); a colleague does not.
            if (reason === 'snooze') await t.rt.usages.tell(B, { requestId: t.rid(), to: `line/${x.lineId}`, text: '再看看' }); else await t.say(x.lineId, '再看看')
            expect(t.rt.standings().of(t.s.line(x.lineId)!)).toEqual({ place: 'none', out, busy: false })
            await t.s.update(user, { requestId: t.rid(), lineId: x.lineId, action: 'resume' }); await t.s.drain()
            await t.turn(x.sessionId)
        }
    })

    test('a question of a helper is a question of the item; put aside it is not', async () => {
        const t = await desk(), x = await t.item('改首页')
        t.report('R', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: x.sessionId })
        expect(t.at(x.lineId)).toEqual({ place: 'ask' })
        const id = (await t.asks())[0]!.id
        await t.http('POST', '/ask-marks', { op: 'later', until: t.clock.now() + 3_600_000, ids: [id], requestId: t.rid() })
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
    })

    test('35 minutes without progress: stuck, and it names the line to let go, also when a helper hangs', async () => {
        const t = await desk(), x = await t.item('改首页'), since = t.clock.now()
        const { lineId: helper } = await t.s.open(x.actor, { kind: 'clone', requestId: t.rid(), title: '找图', brief: '找图', message: { text: '找图' } }); await t.s.drain()
        await t.rt.sessionOnline(t.s.line(helper)!.current_session_id!); await t.s.drain()
        await t.turn(x.sessionId)
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        t.clock.advance(34 * MIN); expect(t.at(x.lineId).place).toBe('doing')
        t.clock.advance(2 * MIN); expect(t.at(x.lineId)).toEqual({ place: 'stuck', stuck: { why: 'quiet', since, lineId: helper } })
    })

    test('nobody began: after 10 minutes stuck, and 让他开工 starts it with what it is about', async () => {
        const t = await desk()
        const { lineId } = await t.s.open(user, { kind: 'task', requestId: 'o', parentId: t.mainId, upstream: 'line', title: '菜单价签补齐', brief: '把价签补齐', pauseReason: 'draft' })
        expect(t.at(lineId)).toEqual({ place: 'none', out: 'noted' })
        t.clock.advance(60 * MIN)
        await t.s.update(user, { requestId: 'r', lineId, action: 'resume' })
        expect(t.at(lineId)).toEqual({ place: 'doing' })
        t.clock.advance(UNOPENED_MS)
        expect(t.at(lineId)).toEqual({ place: 'stuck', stuck: { why: 'unopened', since: t.clock.now() - UNOPENED_MS, lineId } })
        const read = () => (t.db.query("SELECT count(*) AS n FROM outbox WHERE topic = 'memory.ingest'").get() as { n: number }).n, before = read()
        await t.http('POST', `/lines/${lineId}/update`, { op: 'release', requestId: 'go' }); await t.s.drain()
        expect(t.at(lineId)).toEqual({ place: 'doing' })
        await t.rt.sessionOnline(t.s.line(lineId)!.current_session_id!); await t.s.drain()
        expect(t.runner.lastRound(t.s.line(lineId)!.current_session_id!).items.map((i) => i.text)).toEqual(['把价签补齐'])
        // The brief is not something the user said.
        expect(read()).toBe(before)
    })

    test('words wait and no session takes them: stuck after 10 minutes, not at once when a hold just ended', async () => {
        const t = await desk(), x = await t.item('改首页')
        await t.turn(x.sessionId); t.rt.sessionOffline(x.sessionId)
        await t.hold(x.lineId, 'user'); await t.say(x.lineId, '再改')
        t.clock.advance(30 * MIN)
        await t.s.update(user, { requestId: 'r', lineId: x.lineId, action: 'resume' }); await t.s.drain()
        expect(t.at(x.lineId)).toEqual({ place: 'doing' })
        t.clock.advance(UNOPENED_MS)
        expect(t.at(x.lineId)).toMatchObject({ place: 'stuck', stuck: { why: 'start', lineId: x.lineId } })
    })

    test('starts failed twice, the next try is minutes away: 放开它 tries at once', async () => {
        const t = await desk(), x = await t.item('改首页'), sid = () => t.s.line(x.lineId)!.current_session_id
        await t.turn(x.sessionId)
        await t.http('POST', `/lines/${x.lineId}/update`, { op: 'release', requestId: 'one' }); await t.s.drain()
        t.runner.failSpawns = 2
        await t.say(x.lineId, '再改')
        for (let i = 0; i < 4; i++) { await t.s.tick(); await t.s.drain(); t.clock.advance(61_000) }
        // Two tries are used up, and the third one waits 5 minutes.
        expect([sid(), t.runner.failSpawns]).toEqual([null, 0])
        await t.http('POST', `/lines/${x.lineId}/update`, { op: 'release', requestId: 'two' }); await t.s.drain()
        expect(sid()).toBeTruthy()
    })
})

/** Items in many states (busy = a round or words, held or not) and where each belongs. */
test('17 open items', () => {
    const items: [string, Partial<Facts> & { busy: boolean }, string][] = [
        ['橱窗灯光', { status: 'delivered', busy: false }, 'given'], ['花材清单', { busy: false }, 'given'], ['电脑版走查', { asks: true, busy: false }, 'ask'],
        ['试吃进度', { status: 'delivered', hold: 'quick', session: false, busy: true }, 'given'], ['店面平面图', { status: 'delivered', busy: true }, 'doing'], ['打个招呼', { status: 'delivered', busy: false }, 'given'],
        ['书单的 3 个问题', { status: 'delivered', busy: false }, 'given'], ['云朵', { status: 'delivered', asks: true, busy: false }, 'ask'], ['门铃不响', { status: 'delivered', busy: false }, 'given'],
        ['片头动画', { hold: 'snooze', busy: true }, 'none'], ['封底插图', { status: 'delivered', busy: true }, 'doing'], ['周末读书会', { status: 'delivered', busy: false }, 'given'],
        ['首页布局', { status: 'opening', hold: 'draft', session: false, busy: true }, 'none'], ['Twig 改版', { status: 'opening', session: false, busy: false }, 'stuck'],
        ['云朵 7 条', { status: 'opening', hold: 'draft', session: false, busy: true }, 'none'], ['价签补齐', { status: 'opening', session: false, busy: false }, 'stuck'],
        ['后门改造', { status: 'opening', hold: '工作目录不在允许范围内，会话起不来；等用户定目录', session: false, busy: true }, 'none'],
    ]
    const places = items.map(([name, { busy, ...f }, place]) => { const got = at({ ...f, words: busy && !f.hold }).place; expect([name, got]).toEqual([name, place]); return got })
    expect(ITEM_PLACES.map((p) => places.filter((x) => x === p).length)).toEqual([4, 2, 2, 2, 7])
})
