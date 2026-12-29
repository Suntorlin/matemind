/** 要汇报 or 不用汇报 of a schedule: what each result does to the inbox, to 收件箱, and to the line of the run. */
import { describe, expect, test } from 'bun:test'
import type { Actor } from '@matemind/protocol/v2'
import { DECIDE, deskApp } from '../desk/testkit'
import { needsUser } from './runReports'

const MIN = 60_000

async function office() {
    const t = await deskApp(), { mainId, session } = await t.employee('emp1')
    const make = async (over: Record<string, unknown> = {}) => (await t.http('POST', '/schedules', { employeeId: 'emp1', name: '巡检', cron: '0 * * * *', timezone: 'Asia/Tokyo', prompt: '看一遍', requestId: t.rid(), ...over })).body.item as { id: string; reports: boolean; reportsBy: string | null }
    const patch = (id: string, body: object) => t.http('PATCH', `/schedules/${id}`, body)
    /** One run, opened by hand: its line, and the session that works on it. */
    const run = async (id: string) => {
        t.clock.advance(MIN)
        const { lineId } = (await t.http('POST', `/schedules/${id}/run`, { requestId: t.rid() })).body as { lineId: string }
        await t.s.drain()
        const sessionId = t.s.line(lineId)?.current_session_id ?? null
        if (sessionId) { await t.rt.sessionOnline(sessionId); await t.s.drain() }
        return { lineId, sessionId, actor: sessionId ? (t.s.actorForSession(sessionId) as Actor) : null }
    }
    type Run = Awaited<ReturnType<typeof run>>
    /** The turn of its session is over. */
    const idle = async (r: Run) => {
        const round = t.runner.lastRound(r.sessionId!)
        await t.s.onRoundAck(r.sessionId as never, round.roundId, round.bindingVersion, 'running')
        t.runner.session(r.sessionId).ledger.set(round.roundId, 'done'); t.runner.session(r.sessionId).presence = 'idle'
        await t.s.onReady({ sessionId: r.sessionId!, roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: `m-${round.roundId}` } as never)
        await t.s.drain()
    }
    const give = (r: Run, text: string, extra: object = {}) => t.app.mcp.call('line_deliver', r.actor as never, { text, request_id: t.rid(), ...extra })
    const done = async (id: string, text: string, extra: object = {}) => { const r = await run(id); await give(r, text, extra); await idle(r); return r }
    const wait = async (minutes: number) => { for (let i = 0; i < minutes; i += 5) await t.app.tick(t.clock.advance(5 * MIN)) }
    // Not the one of the main dialogue: nobody plays its side here, so it hangs on the first result.
    const cards = () => t.db.query("SELECT kind, title, line_id AS line, json_extract(payload, '$.excerpt') AS says FROM inbox_items WHERE status IN ('open','seen') AND kind IN ('delivery','fault') AND line_id IS NOT ? ORDER BY created_at, rowid").all(mainId) as { kind: string; title: string; line: string | null; says: string | null }[]
    const items = async () => new Map(((await t.http('GET', '/items?status=all&limit=100')).body.items as { line: { id: string }; standing: { place: string; out?: string }; schedule?: object }[]).map((i) => [i.line.id, i]))
    const status = (r: Run) => t.s.line(r.lineId)!.status
    return { ...t, mainId, main: session, make, patch, run, idle, give, done, wait, cards, items, status }
}

describe('要汇报', () => {
    test('a new one reports; the result is a card, and only the newest that nobody read', async () => {
        const t = await office(), s = await t.make()
        expect(s).toMatchObject({ reports: true, reportsBy: null })
        const a = await t.done(s.id, '第一次的结果')
        expect(t.cards()).toMatchObject([{ kind: 'delivery', title: '巡检', line: a.lineId, says: '第一次的结果' }])
        expect((await t.items()).get(a.lineId)).toMatchObject({ standing: { place: 'given' }, schedule: { id: s.id, name: '巡检', reports: true } })
        // Handed in once more: the card says the newest words.
        await t.give(a, '第一次的结果，补了一段')
        expect(t.cards()).toMatchObject([{ line: a.lineId, says: '第一次的结果，补了一段' }])
        // It waits to be read, so it is not put away.
        await t.wait(60)
        expect(t.status(a)).toBe('delivered')
        const b = await t.done(s.id, '第二次的结果')
        expect(t.cards()).toMatchObject([{ line: b.lineId, says: '第二次的结果' }])
        const items = await t.items()
        expect([a, b].map((r) => items.get(r.lineId)!.standing.place)).toEqual(['none', 'given'])
        await t.wait(40)
        expect([a, b].map(t.status)).toEqual(['closed', 'delivered'])
    })
    test('知道了 lets it go: closed after its time', async () => {
        const t = await office(), s = await t.make(), a = await t.done(s.id, '结果')
        await t.http('POST', '/item-marks', { lineIds: [a.lineId], seen: t.clock.now() })
        expect((await t.items()).get(a.lineId)!.standing).toMatchObject({ place: 'none', out: 'seen' })
        await t.wait(40)
        expect([t.status(a), t.cards()]).toEqual(['closed', []])
    })
    test('in the main dialogue: the card outlives the light line and opens the report, or the dialogue', async () => {
        const t = await office(), s = await t.make({ mode: 'main' })
        const r = await t.run(s.id)
        t.report('R1', '晨会', '正文')
        const main = t.s.actorForSession(t.main.id) as Actor
        await t.app.mcp.call('line_deliver', main as never, { text: '开完了', report_id: 'R1', line_id: r.lineId, request_id: t.rid() })
        expect(t.cards()).toMatchObject([{ title: '巡检', line: null, says: '开完了' }])
        await t.idle({ ...r, sessionId: t.main.id })
        expect(t.status(r)).toBe('closed')
        await t.wait(10)
        expect(t.cards()).toHaveLength(1)
    })
})

describe('不用汇报', () => {
    test('done: no card, on no list, and put away soon; the result stays in the runs', async () => {
        const t = await office(), s = await t.make({ reports: false })
        expect(s).toMatchObject({ reports: false, reportsBy: 'user' })
        const a = await t.done(s.id, '没有告警')
        expect((await t.items()).get(a.lineId)!.standing).toMatchObject({ place: 'none', out: 'passed' })
        await t.wait(10)
        expect([t.status(a), t.cards()]).toEqual(['closed', []])
        expect(t.runner.session(a.sessionId).archived).toBe(true)
        expect((await t.http('GET', `/schedules/${s.id}/runs`)).body.items).toMatchObject([{ status: 'done', summary: '没有告警', late: false }])
    })
    test('failed: the one card of the schedule, no second one for the words', async () => {
        const t = await office(), s = await t.make({ reports: false, enabled: true }), a = await t.done(s.id, '令牌过期了', { status: 'failed' })
        await t.wait(5)
        expect(t.cards()).toMatchObject([{ kind: 'fault', title: '定时「巡检」没做成', line: a.lineId }])
    })
    test('too long: the card of the schedule', async () => {
        const t = await office(), s = await t.make({ reports: false, enabled: true }), a = await t.run(s.id)
        t.db.query('UPDATE schedules SET max_minutes = 10, cron = ? WHERE id = ?').run('0 0 1 1 *', s.id)
        await t.wait(15)
        expect(t.cards().filter((c) => c.line === a.lineId && c.title.startsWith('定时'))).toMatchObject([{ title: '定时「巡检」超过 10 分钟还没结束' }])
        expect(t.status(a)).toBe('running')
    })
    test('it hangs: under 卡住了 with its card, and not put away', async () => {
        const t = await office(), s = await t.make({ reports: false }), a = await t.run(s.id)
        await t.wait(40)
        expect((await t.items()).get(a.lineId)!.standing).toMatchObject({ place: 'stuck' })
        expect(t.cards().filter((c) => c.line === a.lineId).map((c) => c.title)).toEqual([expect.stringMatching(/「巡检」卡住 \d+ 分钟了/)])
        expect(t.status(a)).toBe('running')
    })
    test('it asks with ask_user: the question is there, under 要你定, also after the hand-in', async () => {
        const t = await office(), s = await t.make({ reports: false }), a = await t.run(s.id)
        await t.app.mcp.call('ask_user', a.actor as never, { question: '用哪个账号？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: t.rid() })
        await t.give(a, '问了一句'); await t.idle(a); await t.wait(40)
        expect((await t.asks()).map((x) => [x.lineId, x.question])).toEqual([[a.lineId, '用哪个账号？']])
        expect((await t.items()).get(a.lineId)!.standing.place).toBe('ask')
        expect(t.status(a)).not.toBe('closed')
    })
    test('要用户处理: a card for each such run, and the next quiet run does not take it away', async () => {
        const t = await office(), s = await t.make({ reports: false }), a = await t.done(s.id, '要用户处理：确认账号')
        // Handed in once more without the words: it still waits.
        await t.give(a, '补交一次')
        await t.done(s.id, '没事')
        const c = await t.done(s.id, '**要用户处理**：选一张图')
        await t.wait(40)
        expect(t.cards().map((x) => [x.line, x.says])).toEqual([[a.lineId, '要用户处理：确认账号'], [c.lineId, '**要用户处理**：选一张图']])
        expect([t.status(a), t.status(c)]).toEqual(['delivered', 'delivered'])
        expect((await t.items()).get(a.lineId)!.standing.place).toBe('given')
    })
    test('it writes to the user itself: that card comes, and stays until it is read', async () => {
        const t = await office(), s = await t.make({ reports: false }), a = await t.run(s.id)
        await t.app.mcp.call('send', a.actor as never, { to: 'user', kind: 'tell', text: '令牌失效了，去登录一次', request_id: t.rid() })
        await t.give(a, '发过提醒了'); await t.idle(a); await t.wait(40)
        expect([t.cards().map((c) => c.says), t.status(a)]).toEqual([['令牌失效了，去登录一次'], 'delivered'])
    })
    test('it asks the user, or the user went on in it: not put away', async () => {
        const t = await office(), s = await t.make({ reports: false })
        const asks = await t.run(s.id)
        t.report('Q', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: asks.sessionId })
        await t.give(asks, '写好了', { report_id: 'Q' }); await t.idle(asks)
        const talks = await t.done(s.id, '没事')
        await t.http('POST', `/lines/${talks.lineId}/messages`, { text: '再看一眼', requestId: t.rid() })
        await t.s.post({ kind: 'user' }, { requestId: t.rid(), to: [talks.lineId as never], kind: 'message', text: '再看一眼', workLineId: talks.lineId as never } as never)
        await t.s.drain(); await t.idle(talks)
        await t.wait(20)
        expect([t.status(asks), t.status(talks)]).not.toContain('closed')
        expect((await t.asks()).map((a) => a.lineId)).toEqual([asks.lineId])
    })
})

describe('nobody chose yet', () => {
    const before = (t: Awaited<ReturnType<typeof office>>, id: string) => t.db.query('UPDATE schedules SET reports = 0, reports_by = NULL WHERE id = ?').run(id)
    test('all but the inbox is as it was: in 昨晚 with its report, and put away in the usual 30 minutes', async () => {
        const t = await office(), s = await t.make({ name: '市场简报' }); before(t, s.id)
        const a = await t.run(s.id)
        t.report('R', '简报', '正文')
        await t.give(a, '简报发了', { report_id: 'R' }); await t.idle(a)
        expect(t.cards()).toEqual([])
        const night = async () => ((await t.http('GET', '/handover')).body.handover?.items ?? []) as object[]
        expect(await night()).toMatchObject([{ title: '市场简报', note: '简报发了', reportId: 'R', state: 'done' }])
        await t.wait(20)
        expect(t.status(a)).toBe('delivered')
        await t.wait(20)
        expect(t.status(a)).toBe('closed')
        expect(await night()).toHaveLength(1)
        // Only the choice of the user takes it off, not the one of its employee.
        t.db.query("UPDATE schedules SET reports_by = 'employee' WHERE id = ?").run(s.id)
        expect(await night()).toHaveLength(1)
        await t.patch(s.id, { reports: false })
        expect(await night()).toHaveLength(0)
    })
    test('a run under no employee hands in to the user, as it did', async () => {
        const t = await office(), s = await t.make(); before(t, s.id)
        t.db.query('UPDATE schedules SET owner_line_id = NULL WHERE id = ?').run(s.id)
        const a = await t.done(s.id, '结果')
        expect(t.cards()).toMatchObject([{ line: a.lineId, says: '结果' }])
        expect((await t.items()).get(a.lineId)!.standing.place).toBe('given')
    })
    test('撤回 goes back to nobody chose it', async () => {
        const t = await office(), s = await t.make(); before(t, s.id)
        await t.patch(s.id, { reports: true })
        expect((await t.patch(s.id, { reports: null })).body.item).toMatchObject({ reports: false, reportsBy: null })
    })
})

describe('changing it', () => {
    test('counts from the next result on; what is in the inbox stays', async () => {
        const t = await office(), s = await t.make(), a = await t.done(s.id, '一')
        expect((await t.patch(s.id, { reports: false })).body.item).toMatchObject({ reports: false, reportsBy: 'user' })
        await t.done(s.id, '二')
        expect(t.cards().map((c) => c.line)).toEqual([a.lineId])
        await t.patch(s.id, { reports: true })
        const c = await t.done(s.id, '三')
        expect(t.cards().map((x) => x.line)).toEqual([c.lineId])
    })
    test('an employee sets it, but not over the user', async () => {
        const t = await office(), main = t.s.actorForSession(t.main.id) as never
        const call = async (tool: string, body: object) => (await t.app.mcp.call(tool, main, { request_id: t.rid(), ...body })) as { status: number; body: { schedule_id: string; code?: string } }
        const id = (await call('schedule_create', { cron: '0 * * * *', prompt: '看一遍', report: false })).body.schedule_id
        const row = () => t.db.query('SELECT reports, reports_by AS who FROM schedules WHERE id = ?').get(id)
        expect(row()).toEqual({ reports: 0, who: 'employee' })
        await call('schedule_update', { schedule_id: id, report: true })
        expect(row()).toEqual({ reports: 1, who: 'employee' })
        await t.patch(id, { reports: false })
        expect((await call('schedule_update', { schedule_id: id, report: true })).body.code).toBe('forbidden')
        await call('schedule_update', { schedule_id: id, report: false, prompt: '换个说法' })
        expect(row()).toEqual({ reports: 0, who: 'user' })
    })
    test('the ones from before do not report, and nobody chose that', async () => {
        const t = await office()
        t.db.query("INSERT INTO schedules (id, namespace, name, cron, mode, prompt, created_at, updated_at) VALUES ('old', 'default', 'x', '0 * * * *', 'isolated', 'p', 0, 0)").run()
        expect((await t.http('GET', '/schedules')).body.items).toMatchObject([{ id: 'old', reports: false, reportsBy: null }])
    })
})

test('昨晚: the runs of a schedule are one line with how many; one that does not report is out, unless the user has to do something', async () => {
    const t = await office(), loud = await t.make({ name: '日报' }), quiet = await t.make({ name: '巡检', reports: false }), asks = await t.make({ name: '工单', reports: false })
    for (const text of ['一', '二', '三']) await t.done(loud.id, text)
    await t.done(quiet.id, '没事'); await t.done(asks.id, '要用户处理：退款'); await t.done(asks.id, '没事')
    const h = (await t.http('GET', '/handover')).body.handover as { done: number; items: { title: string; note: string; runs?: number }[] }
    expect(h.items.map((i) => [i.title, i.note, i.runs]).sort()).toEqual([['工单', '要用户处理：退款', undefined], ['日报', '三', 3]])
    expect(h.done).toBe(2)
    // It keeps the place of its first run.
    expect(h.items.map((i) => i.title)).toEqual(['日报', '工单'])
})

test('the words that call the user', () => {
    for (const yes of ['要用户处理：x', ' **要用户处理：**x', '\n要用户处理: x', '## 要用户处理：x', '**要用户处理**：x']) expect(needsUser(yes)).toBe(true)
    for (const no of ['没有要用户处理的事', '做完了\n要用户处理：x', '']) expect(needsUser(no)).toBe(false)
})

describe('the user goes on with a run that is over', () => {
    /** A run that handed in and was put away by the patrol. */
    const over = async (o: { resumes?: boolean; cron?: string } = {}) => {
        const t = await office()
        const spawn = t.runner.spawn.bind(t.runner)
        t.runner.spawn = async (req) => ({ ...(await spawn(req)), ...(req.resumeFrom ? (o.resumes === false ? { resumed: false, notResumed: '原会话没有可以接上的对话' } : { resumed: true }) : {}) })
        const s = await t.make(o.cron ? { cron: o.cron } : {})
        // The user chose 不用汇报: put away a minute after it is done.
        await t.patch(s.id, { reports: false, ...(o.cron ? { enabled: true } : {}) })
        const r = await t.done(s.id, '昨晚没有问题')
        await t.wait(40)
        expect(t.status(r)).toBe('closed')
        const say = async (text: string) => {
            const res = await t.http('POST', '/compose', { text, to: { kind: 'line', lineId: r.lineId }, requestId: t.rid() })
            await t.app.tick(t.clock.advance(1000)); await t.s.drain()
            const sessionId = t.s.line(r.lineId)!.current_session_id
            if (sessionId) { await t.rt.sessionOnline(sessionId); await t.s.drain() }
            return { ...r, status: res.status, at: res.body.lineId as string, sessionId, actor: sessionId ? (t.s.actorForSession(sessionId) as Actor) : null }
        }
        const runs = async () => (await t.http('GET', `/schedules/${s.id}/runs?limit=20`)).body.items as { status: string; reportId: string | null; summary: string | null; endedAt: number; late: boolean }[]
        const table = () => t.db.query('SELECT id, slot_at, line_id, status, note, created_at, updated_at FROM schedule_runs ORDER BY created_at, id').all()
        return { ...t, schedule: s, r, say, runs, table }
    }

    test('the words go on in the same item, and its session takes the same conversation up again', async () => {
        const t = await over(), lines = t.db.query('SELECT count(*) AS n FROM work_lines').get()
        const now = await t.say('这个怎么又出现了，原因呢')
        expect(now).toMatchObject({ status: 200, at: t.r.lineId })
        expect(t.db.query('SELECT count(*) AS n FROM work_lines').get()).toEqual(lines)
        expect(t.runner.spawns.at(-1)!.resumeFrom).toEqual([t.r.sessionId] as never)
        expect(t.db.query("SELECT json_extract(data, '$.wake.how') AS how FROM line_events WHERE line_id = ? AND type = 'rebound' ORDER BY rowid DESC LIMIT 1").get(t.r.lineId)).toEqual({ how: 'resumed' })
        // Only the words of the user, not the job of the schedule once more.
        const round = t.runner.lastRound(now.sessionId!)
        expect(round.items.map((i) => i.text)).toEqual([expect.stringContaining('这个怎么又出现了，原因呢')])
        expect(round.items[0]!.text).not.toContain('看一遍')
    })
    test('the conversation cannot be taken up: the new one gets the handoff of what was done', async () => {
        const t = await over({ resumes: false })
        expect((await t.say('为什么')).at).toBe(t.r.lineId)
        expect(t.runner.spawns.at(-1)!.handoff).toContain('昨晚没有问题')
        expect(t.db.query("SELECT json_extract(data, '$.wake.how') AS how FROM line_events WHERE line_id = ? AND type = 'rebound' ORDER BY rowid DESC LIMIT 1").get(t.r.lineId)).toEqual({ how: 'handoff' })
    })
    test('no patrol closes it: not before the first word, not while it works, not after it answered', async () => {
        const t = await over(), hours = async (n: number) => { for (let k = 0; k < n * 2; k++) await t.app.tick(t.clock.advance(30 * MIN)) }
        const hits = () => (t.db.query("SELECT count(*) AS n FROM line_events WHERE type = 'rule_hit' AND json_extract(data, '$.ruleKey') = 'patrol.archive_stale_run' AND json_extract(data, '$.target') = ?").get(`line:${t.r.lineId}`) as { n: number }).n, found = hits()
        expect(found).toBe(1)
        await t.http('POST', `/lines/${t.r.lineId}/update`, { op: 'reopen', requestId: t.rid() })
        await hours(3)
        expect(t.status(t.r)).toBe('running')
        // The patrol closed it once, so finding it again would be a repair that did not help: a card for the user.
        expect(hits()).toBe(found)
        expect(t.cards().filter((c) => c.line === t.r.lineId)).toEqual([])
        const now = await t.say('为什么')
        await t.wait(20)
        expect(t.status(t.r)).toBe('running')
        await t.idle(now)
        await hours(26)
        expect(t.status(t.r)).not.toBe('closed')
        // The user closes it, and speaks once more.
        await t.http('POST', `/lines/${t.r.lineId}/update`, { op: 'close', requestId: t.rid() })
        expect(t.status(t.r)).toBe('closed')
        expect((await t.say('还有一句')).at).toBe(t.r.lineId)
        expect(t.status(t.r)).toBe('running')
    })
    test('what it hands in comes to the user and stands on the list, and the next run does not take its card', async () => {
        const t = await over()
        const now = await t.say('写清楚原因')
        await t.give(now, '原因是巡检只看了一半'); await t.idle(now)
        expect(t.db.query('SELECT to_line_id AS dest FROM deliveries WHERE line_id = ? ORDER BY rowid DESC LIMIT 1').get(t.r.lineId)).toEqual({ dest: null })
        expect(t.cards()).toMatchObject([{ line: t.r.lineId, says: '原因是巡检只看了一半' }])
        expect((await t.items()).get(t.r.lineId)).toMatchObject({ standing: { place: 'given' } })
        await t.done(t.schedule.id, '今天也没有问题')
        expect(t.cards()).toMatchObject([{ line: t.r.lineId, says: '原因是巡检只看了一半' }])
        expect((await t.items()).get(t.r.lineId)).toMatchObject({ standing: { place: 'given' } })
    })
    test('its schedule goes on as it was: the next time comes once and on time, and how that run went stays', async () => {
        const t = await over({ cron: '0 18 * * *' }), before = t.table(), seen = await t.runs(), next = () => (t.db.query('SELECT next_run_at AS at, enabled FROM schedules').get() as { at: number; enabled: number })
        const planned = next()
        const now = await t.say('为什么')
        await t.give(now, '原因是巡检只看了一半'); await t.idle(now)
        await t.wait(5)
        expect(planned.enabled).toBe(1)
        expect(next()).toEqual(planned)
        expect(t.table()).toEqual(before)
        expect(await t.runs()).toEqual(seen)
        expect(seen).toMatchObject([{ status: 'done', summary: '昨晚没有问题', late: false }])
        await t.http('POST', `/lines/${t.r.lineId}/update`, { op: 'close', requestId: t.rid() }); await t.wait(5)
        expect(await t.runs()).toEqual(seen)
        await t.app.tick(t.clock.advance(planned.at - t.clock.now()))
        const slots = t.db.query('SELECT slot_at AS at, line_id AS line FROM schedule_runs WHERE slot_at > 0').all() as { at: number; line: string }[]
        expect(slots.filter((x) => x.at === planned.at)).toHaveLength(1)
        expect(slots.every((x) => x.line !== t.r.lineId)).toBe(true)
    })
    test('closed and opened again before the schedule wrote down how it went: it is over all the same', async () => {
        const t = await office(), s = await t.make(), r = await t.run(s.id)
        await t.give(r, '好了')
        await t.http('POST', `/lines/${r.lineId}/update`, { op: 'close', requestId: t.rid() })
        await t.http('POST', '/compose', { text: '再看看', to: { kind: 'line', lineId: r.lineId }, requestId: t.rid() })
        expect(t.db.query('SELECT status FROM schedule_runs WHERE line_id = ?').get(r.lineId)).toEqual({ status: 'done' })
    })
})
