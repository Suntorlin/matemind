/** Small changes of the user's lists reach another device: each one gives an event, and the stream a hint. */
import { afterEach, describe, expect, test } from 'bun:test'
import { EVENT_DATA_MAX_BYTES, SseV2EventSchema, idsForEvents } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2, type V2App } from '../boot'
import { DECIDE } from '../desk/testkit'
import { VirtualClock } from '../kernel/clock'
import { Hono } from 'hono'
import { eventToHints } from './stream'

const T0 = Date.UTC(2026, 11, 26, 1), MIN = 60_000
let seq = 0

async function hub() {
    const db = new Store(':memory:').database, clock = new VirtualClock(T0), app: V2App = await bootV2({ db, clock }), web = new Hono()
    app.router.mount(web)
    const run = (sql: string, ...p: unknown[]) => db.query(sql).run(...p as never[])
    const line = (id: string, status = 'running') => {
        run(`INSERT INTO work_lines (id, kind, root_id, upstream, status, created_at, updated_at) VALUES (?1, 'clone', ?1, 'user', ?2, ?3, ?3)`, id, status, T0)
        run(`INSERT INTO line_specs (line_id, namespace, title) VALUES (?, 'default', 't')`, id)
    }
    const last = () => (db.query('SELECT coalesce(max(id), 0) AS n FROM line_events').get() as { n: number }).n
    return {
        db, clock, app, run, line,
        post: async (path: string, body: object) => { const r = await web.request(`/api/v2${path}`, { method: 'POST', body: JSON.stringify({ requestId: `r${++seq}`, ...body }), headers: { 'content-type': 'application/json' } }); const j = await r.json() as any; expect({ path, status: r.status, j }).toMatchObject({ status: 200 }); return j },
        /** The hints a page gets for what `step` does; each fits the contract, and no event is a sign of life of a line. */
        async told(step: () => unknown, all = false) {
            const from = last()
            await step()
            const events = app.kernel.events.readAfter(from, 1000).filter((e) => all || ['item_marked', 'item_grouped', 'ask_marked', 'inbox_changed', 'line_edited', 'schedule_changed'].includes(e.type))
            for (const e of events) { expect(e.lineId).toBeNull(); expect(Buffer.byteLength(JSON.stringify(e.data))).toBeLessThanOrEqual(EVENT_DATA_MAX_BYTES) }
            return events.flatMap(eventToHints).map((h) => SseV2EventSchema.parse(h))
        },
    }
}
const card = (h: Awaited<ReturnType<typeof hub>>, key: string, lineId: string | null = 'A', kind: 'fault' | 'delivery' = 'fault') =>
    h.app.kernel.inbox.put({ kind, title: 't', lineId, dedupeKey: key, payload: kind === 'fault' ? { ruleKey: 'r', target: 'line:A', detail: 'd' } : { deliveryId: 'd', reportId: null, excerpt: 'x' } } as never)
const decision = (h: Awaited<ReturnType<typeof hub>>, source = 'line:A') =>
    h.app.kernel.inbox.put({ kind: 'decision', title: 'q', lineId: 'A', dedupeKey: `ask:${++seq}`, payload: { question: '选哪个？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], source } } as never)

describe('置顶, 归档, 挂起, 知道了', () => {
    test('each one is told with the ids of the items; the same call again changes nothing and says nothing', async () => {
        const h = await hub(); h.line('A'); h.line('B')
        for (const set of [{ pinned: true }, { seen: T0 }, { snoozedUntil: T0 + MIN }, { archived: true }, { pinned: false }]) {
            expect(await h.told(() => h.post('/item-marks', { lineIds: ['A', 'B', 'no such line'], ...set }))).toEqual([{ type: 'marks', lineIds: ['A', 'B'] }])
            expect(await h.told(() => h.post('/item-marks', { lineIds: ['A', 'B'], ...set }))).toEqual([])
        }
    })
    test('500 items at once: several events, none too long, every item once', async () => {
        const h = await hub(), ids = Array.from({ length: 500 }, () => crypto.randomUUID())
        ids.forEach((id) => h.line(id))
        const hints = await h.told(() => h.post('/item-marks', { lineIds: ids, seen: T0 }))
        expect(hints.length).toBeGreaterThan(20)
        expect(hints.flatMap((x) => (x.type === 'marks' ? x.lineIds : []))).toEqual(ids)
    })
    test('ids of any letters fit', () => {
        const ids = Array.from({ length: 40 }, (_, i) => `线-"${'长'.repeat(i)}`)
        for (const lineIds of idsForEvents(ids)) expect(Buffer.byteLength(JSON.stringify({ lineIds }))).toBeLessThanOrEqual(EVENT_DATA_MAX_BYTES)
        expect(idsForEvents(ids).flat()).toEqual(ids)
        expect(idsForEvents([])).toEqual([])
    })
})

test('分组: made, renamed, one more, one less, closed, taken apart, and one of it being in', async () => {
    const h = await hub(); for (const id of ['A', 'B', 'C', 'D']) h.line(id)
    const groups = async (step: () => unknown) => [...new Set((await h.told(step)).map((x) => (x.type === 'group' ? x.groupId : x.type)))]
    let id = ''
    const made = await groups(async () => { id = (await h.post('/item-groups', { title: '组', lineIds: ['A', 'B'] })).group.id })
    expect(made).toEqual([id])
    for (const op of [{ op: 'rename', title: '新名' }, { op: 'add', lineIds: ['C'] }, { op: 'remove', lineIds: ['C'] }]) expect(await groups(() => h.post(`/item-groups/${id}`, op))).toEqual([id])
    const tick = () => h.app.ticks.get('groups')!(h.clock.now())
    expect(await groups(tick)).toEqual([])
    // An answer counts two minutes after it came. Nothing else happens then.
    h.run(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at, finished_at) VALUES ('R', 'default', 'A', 's', 1, 'x', 'completed', ?1, ?1)`, T0)
    expect(await groups(tick)).toEqual([])
    h.clock.advance(2 * MIN)
    expect(await groups(tick)).toEqual([id])
    expect(await groups(tick)).toEqual([])
    expect(await groups(() => h.post(`/item-groups/${id}`, { op: 'dissolve' }))).toEqual([id])
})

describe('先放着 and 不用定了', () => {
    test('a question of the inbox and one of a report', async () => {
        const h = await hub(); h.line('A')
        h.run(`INSERT INTO sessions (id, created_at, updated_at) VALUES ('S', 0, 0)`)
        h.run(`INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at) VALUES ('B', 'A', 'S', 1, 'open', 0)`)
        h.run(`INSERT INTO reports (id, session_id, title, markdown, created_at, updated_at) VALUES ('rep', 'S', '报告', ?, ?, ?)`, DECIDE('上线吗？', '上', '不上'), T0, T0)
        const inbox = `inbox:${decision(h)}`, report = ((await h.app.router.invoke('askList')) as { items: { id: string }[] }).items.map((a) => a.id).find((x) => x.startsWith('report:'))!
        for (const id of [inbox, report]) {
            const about = async (step: () => unknown) => (await h.told(step)).filter((x) => x.type === 'ask')
            expect(await about(() => h.post('/ask-marks', { op: 'later', until: T0 + MIN, ids: [id] }))).toEqual([{ type: 'ask', askId: id }])
            expect(await about(() => h.post('/ask-marks', { op: 'open', ids: [id] }))).toEqual([{ type: 'ask', askId: id }])
            expect(await about(() => h.post('/ask-marks', { op: 'close', ids: [id] }))).toEqual([{ type: 'ask', askId: id }])
            expect(await about(() => h.post('/ask-marks', { op: 'open', ids: [id] }))).toEqual([{ type: 'ask', askId: id }])
        }
        // Answered in the report, and taken back: no card of the inbox says so.
        const option = ((await h.app.router.invoke('askList')) as { items: { id: string; options: { id: string }[] }[] }).items.find((a) => a.id === report)!.options[0]!.id
        expect(await h.told(() => h.post(`/asks/${encodeURIComponent(report)}/answer`, { optionId: option }))).toEqual([{ type: 'ask', askId: report }])
        expect(await h.told(() => h.post(`/asks/${encodeURIComponent(report)}/reopen`, {}))).toEqual([{ type: 'ask', askId: report }])
    })
})

describe('a card of the inbox', () => {
    test('that closes by itself: by its key, with its line, or because the rule sees nothing any more', async () => {
        const h = await hub(); h.line('A'); h.line('B')
        const { inbox } = h.app.kernel, one = card(h, 'k1'), two = card(h, 'k2'), three = card(h, 'k3', 'B', 'delivery')
        expect(await h.told(() => { expect(inbox.settle!('k1')).toBe(true) })).toEqual([{ type: 'inbox', itemId: one, change: 'updated' }])
        expect(await h.told(() => { expect(inbox.settle!('k1')).toBe(false) })).toEqual([])
        expect(await h.told(() => { expect(inbox.settleLines!(['A', 'B'])).toBe(2) })).toEqual([two, three].map((itemId) => ({ type: 'inbox' as const, itemId, change: 'updated' as const })))
        expect(await h.told(() => { expect(inbox.settleLines!(['A', 'B'])).toBe(0) })).toEqual([])
        // The clock rule of hung lines: this one hangs no more.
        const hung = card(h, 'rule:line_stuck:line:A')
        const hints = await h.told(async () => { for (let i = 0; i < 3; i++) { h.clock.advance(10 * MIN); await h.app.ticks.get('monitor.rules')!(h.clock.now()) } })
        expect(hints).toEqual([{ type: 'inbox', itemId: hung, change: 'updated' }])
    })
    test('that the user puts away, reads or opens again on another device', async () => {
        const h = await hub(); h.line('A')
        const id = card(h, 'k'), act = (action: string) => h.told(() => h.post(`/inbox/${id}/act`, { action }))
        for (const action of ['seen', 'done', 'reopen', 'dismiss']) expect(await act(action)).toEqual([{ type: 'inbox', itemId: id, change: 'updated' }])
        expect(await act('dismiss')).toEqual([])
        const memory = decision(h, 'memory:x')
        expect(await h.told(() => h.post(`/inbox/${memory}/act`, { action: 'answer', choice: '', note: '两条都不对' }))).toEqual([{ type: 'inbox', itemId: memory, change: 'updated' }])
    })
    test('that is hit once more: the number on it', async () => {
        const h = await hub(); h.line('A')
        const id = card(h, 'k')
        expect(await h.told(() => card(h, 'k'))).toEqual([{ type: 'inbox', itemId: id, change: 'updated' }])
    })
    test('an event that cannot be written takes its change back with it: a page is never left with the old card and no word', async () => {
        const h = await hub(); h.line('A')
        const id = card(h, 'k'), status = () => (h.db.query('SELECT status FROM inbox_items WHERE id = ?').get(id) as { status: string }).status, { events } = h.app.kernel, append = events.append
        events.append = () => { throw new Error('disk full') }
        expect(() => h.app.kernel.inbox.settle!('k')).toThrow('disk full')
        expect(status()).toBe('open')
        events.append = append
        h.app.kernel.inbox.settle!('k')
        expect(status()).toBe('done')
    })
    test('a write that is taken back tells nothing', async () => {
        const h = await hub(); h.line('A'); card(h, 'k')
        expect(await h.told(() => { try { h.db.transaction(() => { h.app.kernel.inbox.settle!('k'); throw new Error('no') })() } catch { /* taken back */ } })).toEqual([])
    })
})

test('an item with another name or model; one that was only written down and is taken back', async () => {
    const h = await hub(); h.line('A')
    const line = [{ type: 'line', lineId: 'A' }]
    expect(await h.told(() => h.post('/lines/A/update', { op: 'rename', title: '新名' }))).toEqual(line as never)
    expect(await h.told(() => h.post('/lines/A/update', { op: 'settings', effort: 'high' }))).toEqual(line as never)
    const event = { id: 9, namespace: 'default', type: 'line_discarded', lineId: null, at: 1, actor: 'user', dedupeKey: null, data: { lineId: 'A', requestId: 'r' } }
    expect(eventToHints(event as never)).toEqual([...line, { type: 'ops', eventId: 9 }] as never)
    expect(eventToHints({ ...event, data: {} } as never)).toEqual([{ type: 'ops', eventId: 9 }])
})

test('定时: made, changed, switched, deleted, brought back; a run that began, was passed over, and is over', async () => {
    const h = await hub(); h.line('M'); h.line('L')
    h.run(`INSERT INTO employees (id, name, status, home_path, machine_id, directory, agent, timezone, created_at, updated_at) VALUES ('E', 'E', 'active', '/nowhere', 'm', '/w', 'claude', 'Asia/Shanghai', 0, 0)`)
    h.run(`UPDATE work_lines SET kind = 'main' WHERE id = 'M'`)
    h.run(`INSERT INTO line_slots (namespace, employee_id, slot_key, line_id, claimed_at) VALUES ('default', 'E', 'main', 'M', 0)`)
    const call = (name: string, input: object) => h.app.router.invoke(name as never, input as never) as Promise<any>
    let id = ''
    const said = async (step: () => unknown) => [...new Set((await h.told(step)).map((x) => (x.type === 'schedule' ? x.scheduleId : x.type)))]
    const made = await said(async () => { id = (await call('scheduleCreate', { body: { requestId: 'c1', employeeId: 'E', name: 'n', cron: '0 9 * * *', timezone: 'Asia/Shanghai', prompt: 'p', mode: 'isolated', enabled: true } })).item.id })
    expect(made).toEqual([id])
    expect(await said(() => call('schedulePatch', { params: { id }, body: { name: 'x' } }))).toEqual([id])
    expect(await said(() => call('scheduleDelete', { params: { id } }))).toEqual([id])
    expect(await said(() => call('scheduleDelete', { params: { id } }))).toEqual([]) // deleted already
    expect(await said(() => call('scheduleRestore', { params: { id } }))).toEqual([id])
    const tick = () => h.app.ticks.get('schedules')!(h.clock.now())
    expect(await said(tick)).toEqual([])
    h.run(`INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES ('run1', ?, 1, 'L', 'started', ?, ?)`, id, T0, T0)
    expect(await said(tick)).toEqual([])
    h.run(`UPDATE work_lines SET status = 'closed' WHERE id = 'L'`)
    expect(await said(tick)).toEqual([id]) // it is over
    expect(await said(tick)).toEqual([])
    h.clock.advance(24 * 60 * MIN)
    expect(await said(tick)).toEqual([id]) // the next one began
})
