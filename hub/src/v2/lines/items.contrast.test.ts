/**
 * The lists of items are read for all items at once and kept until a table they were read from changes (facts.ts,
 * kernel/changes.ts). Here a world is changed at random, and after every step each page is held against the way items were worked
 * out one by one before (oldItems.testkit.ts), and every other kept answer against one that is made anew.
 */
import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { LINE_STATUSES } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { DECIDE } from '../desk/testkit'
import { changesOf } from '../kernel/changes'
import { VirtualClock } from '../kernel/clock'
import { oldItems } from './oldItems.testkit'
import { getLinesRuntime } from './runtime'

const MIN = 60_000

function random(seed: number) {
    let a = seed
    const next = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    return { next, int: (n: number) => Math.floor(next() * n), of: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p }
}

async function world(seed: number) {
    const r = random(seed), db = new Store(':memory:').database, clock = new VirtualClock(Date.UTC(2026, 11, 26, 1, 0, 0))
    const app = await bootV2({ db, clock }), rt = getLinesRuntime(app.kernel), web = new Hono()
    app.router.mount(web)
    const run = (sql: string, ...p: unknown[]) => db.query(sql).run(...p as never[])
    const ids = (sql: string) => (db.query(sql).all() as { id: string }[]).map((x) => x.id)
    let n = 0
    const id = (p: string) => `${p}${++n}`
    const now = () => clock.now(), ago = (max = 90 * MIN) => now() - r.int(max), lines = () => ids('SELECT id FROM work_lines')
    /** Most of it happens to a few lines, else no line has two of anything. */
    const some = () => { const all = lines(); return r.chance(0.7) ? all[r.int(Math.min(7, all.length))]! : r.of(all) }
    const words = () => r.of(['做完了。结论是可以上线。', '好', '', '[xiaoha] 顺手说一句', '## 结果\n- 三种：\n- 甲\n- 乙', '看 https://a.b/c 就行。', '交好了'])
    const said = (text: string, role = 'agent') => JSON.stringify(role === 'agent' ? { role, content: { type: 'output', data: { type: 'assistant', message: { content: text ? [{ type: 'text', text }] : [{ type: 'tool_use', id: id('t'), name: 'Bash', input: { command: 'ls' } }] } } } } : { role, content: { type: 'text', text } })

    for (const e of ['SUP', 'E1', 'E2']) run(`INSERT INTO employees (id, name, status, home_path, machine_id, directory, agent, timezone, created_at, updated_at) VALUES (?, ?, 'active', ?, 'm1', '/w', 'claude', 'Asia/Shanghai', ?, 0)`, e, `N${e}`, `/nowhere/${e}`, ++n)
    run(`INSERT OR REPLACE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`)

    const line = (kind: string, parent: { id: string; root_id: string; depth: number } | null) => {
        const me = id('L'), at = r.chance(0.2) ? now() - 5 * MIN : ago(), status = kind === 'main' ? 'running' : r.of([...LINE_STATUSES, 'running', 'running', 'delivered'])
        run('INSERT INTO work_lines (id, kind, parent_id, root_id, depth, upstream, current_session_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', me, kind, parent?.id ?? null, parent?.root_id ?? me, parent ? parent.depth + 1 : 0,
            r.of(['user', 'line', 'schedule']), !['ask', 'tell', 'chat', 'run_light'].includes(kind) && r.chance(0.7) ? id('S') : null, status, at, at + r.int(now() - at + 1))
        run('INSERT INTO line_specs (line_id, namespace, employee_id, title, brief, legacy_ref) VALUES (?, ?, ?, ?, ?, ?)', me, 'default', r.of(['E1', 'E2', null]), r.chance(0.8) ? `事项 ${me}` : null, r.chance(0.7) ? `说明😀${'长'.repeat(r.int(120))}` : null, r.chance(0.1) ? `v1:${me}` : null)
    }
    const parentOf = () => db.query('SELECT id, root_id, depth FROM work_lines WHERE depth < 3 ORDER BY id LIMIT 1 OFFSET ?').get(r.int((db.query('SELECT count(*) AS n FROM work_lines WHERE depth < 3').get() as { n: number }).n)) as { id: string; root_id: string; depth: number }
    const steps: (() => void)[] = [
        () => line(r.of(['clone', 'task', 'run', 'ask', 'tell', 'session']), r.chance(0.85) ? db.query(`SELECT id, root_id, depth FROM work_lines WHERE ${r.chance(0.6) ? `kind = 'main'` : 'depth < 3'} ORDER BY id LIMIT 1 OFFSET ?`).get(r.int(2)) as never ?? parentOf() : null),
        () => run('UPDATE work_lines SET status = ?, updated_at = ? WHERE id = ? AND kind <> ?', r.of(LINE_STATUSES), now(), some(), 'main'),
        () => run('UPDATE work_lines SET current_session_id = NULL WHERE id = ?', some()),
        () => run('INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at, until_at, released_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id('h'), some(), r.of(['user', 'draft', 'draft', 'migrated', 'snooze', 'quick', 'trial']), 'user', ago(), r.chance(0.4) ? now() + r.int(30 * MIN) : null, r.chance(0.3) ? ago(20 * MIN) : null),
        () => run('UPDATE line_pause_holds SET released_at = ? WHERE id = ?', now(), r.of(ids('SELECT id FROM line_pause_holds')) ?? ''),
        () => run('DELETE FROM line_pause_holds WHERE id = ?', r.of(ids('SELECT id FROM line_pause_holds')) ?? ''),
        // A round, its words and its messages.
        () => {
            const dest = db.query('SELECT id, current_session_id AS sid FROM work_lines WHERE current_session_id IS NOT NULL ORDER BY id LIMIT 1 OFFSET ?').get(r.int(r.chance(0.7) ? 5 : 30)) as { id: string; sid: string } | null
            if (!dest) return
            const round = id('R'), at = ago(50 * MIN), over = r.chance(0.6), status = over ? r.of(['completed', 'completed', 'aborted', 'failed']) : r.of(['claimed', 'sent', 'running'])
            run('INSERT OR IGNORE INTO sessions (id, created_at, updated_at, metadata) VALUES (?, 0, 0, ?)', dest.sid, '{}')
            run(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at, finished_at) VALUES (?, 'default', ?, ?, 1, 'x', ?, ?, ?)`, round, dest.id, dest.sid, status, at, over ? now() : null)
            run('INSERT OR IGNORE INTO line_bindings (id, line_id, session_id, version, reason, bound_at) VALUES (?, ?, ?, 1, ?, ?)', id('b'), dest.id, dest.sid, 'open', at)
            queue(dest.id, round, over ? 'completed' : 'running')
            for (const [role, text] of [['user', '开始'], ['agent', words()], ['agent', '']] as const) run('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)', id('m'), dest.sid, said(text, role), now(), ++n)
        },
        () => run(`UPDATE line_rounds SET status = 'completed', finished_at = ? WHERE id = ?`, now(), r.of(ids(`SELECT id FROM line_rounds WHERE status IN ('claimed','sent','running')`)) ?? ''),
        () => queue(some(), null, r.of(['pending', 'pending', 'enqueued', 'running'])),
        () => run('UPDATE line_queue SET status = ?, updated_at = ? WHERE id = ?', r.of(['completed', 'pending', 'canceled']), now(), r.of(ids('SELECT id FROM line_queue')) ?? ''),
        () => run(`INSERT INTO deliveries (id, namespace, command_id, line_id, to_line_id, kind, text, report_id, created_at) VALUES (?, 'default', ?, ?, ?, 'result', ?, ?, ?)`, id('d'), r.chance(0.7) ? command() : null, some(), r.chance(0.5) ? some() : null, words(), r.of([...ids('SELECT id FROM reports'), null]), r.chance(0.3) ? now() : ago()),
        () => run(`INSERT INTO deliveries (id, namespace, line_id, to_line_id, kind, text, created_at) VALUES (?, 'default', ?, ?, 'report', ?, ?)`, id('d'), some(), r.chance(0.5) ? some() : null, words(), ago()),
        () => run('DELETE FROM deliveries WHERE id = ?', r.of(ids('SELECT id FROM deliveries')) ?? ''),
        () => run(`INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES (?, 'default', 'decision', '问', ?, ?, ?, ?, ?)`, id('i'), some(), r.of(['open', 'done', 'dismissed', 'seen']), JSON.stringify({ question: `要哪个${n}？后面还有`, options: [{ id: 'a', label: '甲（推荐）' }, { id: 'b', label: '乙' }], source: 'line:x', ...(r.chance(0.7) ? { answer: r.of(['a', 'b：再想想', '自己写的']) } : {}) }), ago(), r.chance(0.3) ? now() : ago()),
        () => run('UPDATE inbox_items SET status = ?, updated_at = ? WHERE id = ?', r.of(['open', 'done']), now(), r.of(ids('SELECT id FROM inbox_items')) ?? ''),
        () => run(`INSERT INTO reports (id, title, markdown, created_at, updated_at) VALUES (?, '报告', ?, ?, ?)`, id('p'), `正文\n\n${DECIDE(`上不上线${n}？`, '上（推荐）', '不上')}`, now(), now()),
        () => run('UPDATE reports SET markdown = ?, updated_at = ? WHERE id = ?', DECIDE(`改过的问题${++n}？`, '行', '不行'), now() + n, r.of(ids('SELECT id FROM reports')) ?? ''),
        () => run(`INSERT OR IGNORE INTO report_ask_answers (id, namespace, report_id, n, question_key, question, choice, note, line_id, answered_at) VALUES (?, 'default', ?, 1, ?, '上不上线？', ?, ?, ?, ?)`, id('a'), r.of(ids('SELECT id FROM reports')) ?? 'x', id('k'), r.of(['上（推荐）', null]), r.of(['先等等', null]), some(), ago()),
        () => run('UPDATE report_ask_answers SET withdrawn_at = ? WHERE id = ?', now(), r.of(ids('SELECT id FROM report_ask_answers')) ?? ''),
        () => run('INSERT OR REPLACE INTO item_marks (namespace, line_id, archived_at, snoozed_until, seen_at) VALUES (?, ?, ?, ?, ?)', 'default', some(), r.chance(0.15) ? now() : null, r.chance(0.4) ? now() + r.int(20 * MIN) - 5 * MIN : null, r.chance(0.5) ? now() : null),
        () => run('INSERT OR REPLACE INTO ask_marks (namespace, ask_id, question, title, snoozed_until) SELECT ?, ?, ?, ?, ? WHERE ? IS NOT NULL', 'default', `inbox:${r.of(ids(`SELECT id FROM inbox_items`)) ?? ''}`, 'q', 't', now() + r.int(20 * MIN), 1),
        () => run(`INSERT INTO line_sleeps (id, namespace, line_id, session_id, machine_id, mode, why, idle_ms, freed_mb, slept_at, woke_at) VALUES (?, 'default', ?, 's', 'm1', ?, 'idle', 0, 0, ?, ?)`, id('z'), some(), r.of(['on', 'on', 'dry']), now(), r.chance(0.3) ? now() : null),
        () => run(`INSERT INTO line_events (namespace, type, line_id, actor, at) VALUES ('default', ?, ?, 'x', ?)`, r.of(['tool_call', 'enqueued', 'round_end']), some(), now()),
        // Schedules, their runs, and what the user chose for them.
        () => run(`INSERT INTO schedules (id, namespace, employee_id, name, cron, timezone, prompt, mode, created_at, updated_at, reports, reports_by) VALUES (?, 'default', 'E1', '每天', '0 9 * * *', 'Asia/Shanghai', 'p', 'isolated', 0, 0, ?, ?)`, id('sc'), r.int(2), r.of(['user', null])),
        () => ofSchedule(),
        () => ofSchedule(),
        () => run('UPDATE schedules SET reports = ?, reports_by = ? WHERE id = ?', r.int(2), r.of(['user', null]), r.of(ids('SELECT id FROM schedules')) ?? ''),
        () => run(`INSERT INTO inbox_items (id, namespace, kind, title, line_id, status, payload, created_at, updated_at) VALUES (?, 'default', 'delivery', '交了', ?, ?, '{"deliveryId":"d","reportId":null,"excerpt":"x"}', ?, ?)`, id('i'), r.chance(0.5) ? r.of(ids(`SELECT id FROM work_lines WHERE upstream = 'schedule'`)) ?? some() : some(), r.of(['open', 'seen', 'done']), ago(), now()),
        // Whom it waits for, said in its newest turn or in one before it.
        () => waits(),
        () => waits(),
        // Work given to a colleague with an ask or a tell.
        () => { const sent = r.of(ids(`SELECT id FROM work_lines WHERE kind IN ('ask','tell')`)); if (sent) run(`INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, scope, kind, text, status, created_at, updated_at) VALUES (?, 'default', ?, ?, ?, ?, 'x', ?, '话', ?, ?, ?)`, id('q'), command(), sent, r.of(lines()), sent, r.of(['ask', 'tell']), r.of(['pending', 'enqueued', 'running']), ago(30 * MIN), now()) },
        () => sentOut(),
        () => run('UPDATE line_specs SET title = ?, employee_id = ? WHERE line_id = ?', `改名${++n}`, r.of(['E1', 'E2', null]), some()),
        // A whole item is taken away; its marks, holds and the rest go by foreign keys.
        () => { const gone = db.query(`SELECT id FROM work_lines l WHERE NOT EXISTS (SELECT 1 FROM work_lines k WHERE k.parent_id = l.id) AND kind <> 'main' ORDER BY id LIMIT 1 OFFSET ?`).get(r.int(8)) as { id: string } | null; if (gone && r.chance(0.3)) try { run('DELETE FROM work_lines WHERE id = ?', gone.id) } catch { /* something still names it */ } },
        () => { const at = lines().filter((l) => l !== 'x').slice(0, 2); run(`INSERT INTO item_groups (id, namespace, title, created_at, closed_at) VALUES (?, 'default', '组', ?, ?)`, id('g'), now(), r.chance(0.3) ? now() : null); for (const l of at) run('INSERT OR REPLACE INTO item_group_members (group_id, line_id) VALUES (?, ?)', `g${n}`, l) },
        // A change that is taken back again.
        () => { try { db.transaction(() => { run('UPDATE work_lines SET status = ?', 'closed'); void changesOf(db).cached('in a transaction', now(), () => ids('SELECT id FROM work_lines')); throw new Error('no') })() } catch { /* taken back */ } },
        () => clock.advance(r.of([1, 1000, 2 * MIN, 9 * MIN, 11 * MIN, 36 * MIN])),
    ]
    function ofSchedule() {
        const of = r.of(ids('SELECT id FROM schedules')), on = r.of(ids(`SELECT id FROM work_lines WHERE upstream = 'schedule'`))
        if (of && on) run(`INSERT INTO schedule_runs (id, schedule_id, slot_at, line_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'started', ?, ?)`, id('sr'), of, ++n, on, ago(), now())
    }
    /** An employee hears a question of an item in its dialogue, and sends somebody out for it. */
    function sentOut() {
        const main = db.query(`SELECT id, root_id FROM work_lines WHERE kind = 'main' ORDER BY id LIMIT 1 OFFSET ?`).get(r.int(2)) as { id: string; root_id: string }, item = r.of(ids(`SELECT id FROM work_lines WHERE kind IN ('clone','task','session') AND depth < 2`))
        const ask = id('L'), round = id('R'), helper = id('L')
        run(`INSERT INTO work_lines (id, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) SELECT ?, 'ask', id, root_id, depth + 1, 'line', ?, ?, ? FROM work_lines WHERE id = ?`, ask, r.of(['running', 'closed']), now(), now(), item)
        run(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at, finished_at) VALUES (?, 'default', ?, 's', 1, 'x', 'completed', ?, ?)`, round, main.id, now(), now())
        run(`INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, round_id, created_at, updated_at) VALUES (?, 'default', ?, ?, ?, ?, ?, 'x', 'ask', '话', 'completed', ?, ?, ?)`, id('q'), command('line:x'), ask, main.id, ask, item, round, now(), now())
        run(`INSERT INTO work_lines (id, kind, parent_id, root_id, depth, upstream, current_session_id, status, created_at, updated_at) VALUES (?, 'clone', ?, ?, 1, 'line', ?, ?, ?, ?)`, helper, main.id, main.root_id, id('S'), r.of(['running', 'opening', 'delivered']), now(), now())
        for (const x of [ask, helper]) run(`INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES (?, 'default', 'E1', ?)`, x, `派出去 ${x}`)
    }
    function waits() {
        const round = db.query(`SELECT id, destination_line_id AS line FROM line_rounds ORDER BY created_at DESC, rowid DESC LIMIT 1 OFFSET ?`).get(r.int(4)) as { id: string; line: string } | null
        if (round) run(`INSERT OR REPLACE INTO line_waits (line_id, namespace, round_id, who, what, since, until) VALUES (?, 'default', ?, '店面设计师', '看稿', ?, ?)`, round.line, round.id, now(), now() + r.int(40 * MIN) - 5 * MIN)
    }
    function command(actor = r.of(['user', 'system:lines', 'line:x'])) { const c = id('c'); run(`INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, 'default', ?, 'post', ?, '', 0)`, c, actor, r.of([c, `answered:${c}`])); return c }
    function queue(dest: string, round: string | null, status: string) {
        run(`INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, round_id, created_at, updated_at) VALUES (?, 'default', ?, ?, ?, ?, ?, 'x', ?, '话', ?, ?, ?, ?)`,
            id('q'), command(), r.chance(0.7) ? dest : some(), dest, r.chance(0.7) ? dest : some(), r.chance(0.3) ? some() : null, r.of(['message', 'message', 'ask', 'trigger']), status, round, ago(30 * MIN), now())
    }
    for (const kind of ['main', 'main', 'clone', 'task', 'clone', 'ask']) line(kind, kind === 'main' ? null : db.query(`SELECT id, root_id, depth FROM work_lines WHERE kind = 'main' ORDER BY id LIMIT 1`).get() as never)
    for (let i = 0; i < 25; i++) line(r.of(['clone', 'task', 'run', 'ask', 'session']), r.chance(0.6) ? db.query(`SELECT id, root_id, depth FROM work_lines WHERE kind = 'main' ORDER BY id LIMIT 1 OFFSET ?`).get(r.int(2)) as never : parentOf())
    return { r, db, clock, app, rt, lines, old: oldItems(app.kernel, rt), step: () => { const s = r.of(steps); try { s() } catch (e) { if (!/constraint/i.test(String(e))) throw e } }, get: async (path: string) => { const res = await web.request(`/api/v2${path}`); return { status: res.status, text: await res.text(), etag: res.headers.get('etag') } } }
}

/** CONTRAST_STEPS=2000 for a long run. */
const ROUNDS = Number(process.env.CONTRAST_STEPS || 160), places = new Set<string>()
for (const seed of [1, 2, 3, 4, 5, 6]) test(`the lists say the same as item by item, whatever changes (${seed})`, async () => {
    const w = await world(seed)
    for (let i = 0; i < 25; i++) w.step()
    for (let i = 0; i < ROUNDS; i++) {
        // Every other time only the clock goes on: what was kept must see that by itself.
        if (i % 2) w.clock.advance(w.r.of([1000, MIN, 3 * MIN, 9 * MIN]))
        else for (let k = w.r.int(4) + 1; k > 0; k--) w.step()
        const at = w.old.standings(), line = (id: string) => w.rt.scheduler.line(id)!
        for (const status of ['all', 'active', 'done']) {
            const list = JSON.parse((await w.get(`/items?status=${status}&limit=200`)).text) as { items: { line: { id: string }; standing: { place: string; out?: string; waits?: unknown }; schedule?: { quiet: boolean; reports: boolean }; helper?: { of: string | null } }[] }
            expect(list.items).toEqual(JSON.parse(JSON.stringify(list.items.map((x) => w.old.itemSummary(line(x.line.id), at)))))
            for (const x of list.items) { places.add(x.standing.out ?? x.standing.place); if (x.helper) places.add(x.helper.of ? 'helper of an item' : 'helper alone'); if (x.standing.waits) places.add(`waits, ${x.standing.place}`); if (x.schedule) places.add(x.schedule.quiet ? 'quiet run' : x.schedule.reports ? 'run that reports' : 'run as before') }
        }
        const one = w.r.of(w.lines())
        expect(JSON.parse((await w.get(`/items/${one}`)).text)).toEqual(JSON.parse(JSON.stringify(w.old.detail(line(one)))))
        // The others: kept or made anew, it is the same.
        const paths = ['/asks', '/item-groups', '/item-marks', '/employees', '/reports', `/reports?lineId=${one}`, `/items/${one}/asks`, `/lines/${one}/messages`, '/inbox?status=all', '/inbox?status=open&per=kind', `/inbox?status=all&under=${one}`]
        const kept = await Promise.all(paths.map(w.get))
        // What is kept goes on to the next round, or nobody would see that it got old.
        const store = (changesOf(w.db) as unknown as { kept: Map<string, unknown> }).kept, before = new Map(store)
        store.clear()
        for (const [k, path] of paths.entries()) expect({ path, ...(await w.get(path)) }).toEqual({ path, ...kept[k]! })
        store.clear()
        for (const [key, value] of before) store.set(key, value)
    }
}, 600_000)

test('the worlds had an item in every place there is', () => expect([...places].sort()).toEqual(['ask', 'doing', 'given', 'held', 'helper alone', 'helper of an item', 'noted', 'over', 'passed', 'quiet run', 'run as before', 'run that reports', 'seen', 'snoozed', 'stuck', 'waits, doing', 'waits, given']))

test('a group: an answer counts once it has been quiet for two minutes, and the kept answer sees that by itself', async () => {
    const w = await world(3), main = w.lines()[0]!, at = w.clock.now()
    for (const id of ['G1', 'G2']) {
        w.db.query(`INSERT INTO work_lines (id, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) VALUES (?, 'clone', ?, ?, 1, 'user', 'running', ?, ?)`).run(id, main, main, at, at)
        w.db.query(`INSERT INTO line_specs (line_id, namespace, title) VALUES (?, 'default', 't')`).run(id)
        w.db.query(`INSERT INTO line_rounds (id, namespace, destination_line_id, session_id, binding_version, scope, status, created_at, finished_at) VALUES (?, 'default', ?, 's', 1, 'x', 'completed', ?, ?)`).run(`r${id}`, id, at, at)
        if (id === 'G1') w.db.query(`INSERT INTO item_groups (id, namespace, title, created_at) VALUES ('grp', 'default', 't', ?)`).run(at)
        w.db.query(`INSERT INTO item_group_members (group_id, line_id) VALUES ('grp', ?)`).run(id)
    }
    const isIn = async () => (JSON.parse((await w.get('/item-groups')).text) as { items: { inLineIds: string[] }[] }).items[0]!.inLineIds
    expect(await isIn()).toEqual([])
    w.clock.advance(2 * MIN - 1)
    expect(await isIn()).toEqual([])
    w.clock.advance(1)
    expect(await isIn()).toEqual(['G1', 'G2'])
})

test('the number of statements does not grow with the items', async () => {
    const w = await world(9), count = async () => {
        let n = 0
        const { query } = w.db
        changesOf(w.db).forget()
        w.db.query = ((sql: string) => { n++; return query.call(w.db, sql) }) as never
        await w.get('/items?status=all&limit=200')
        w.db.query = query
        return n
    }
    for (let i = 0; i < 30; i++) w.step()
    w.clock.advance(2 * MIN)
    await count() // the last words of ended rounds are read once
    const few = await count(), had = w.lines().length
    const main = w.lines()[0]!
    for (let i = 0; i < 100; i++) {
        w.db.query(`INSERT INTO work_lines (id, kind, parent_id, root_id, depth, upstream, status, created_at, updated_at) VALUES (?, 'clone', ?, ?, 1, 'user', 'running', ?, ?)`).run(`X${i}`, main, main, w.clock.now(), w.clock.now())
        w.db.query(`INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES (?, 'default', 'E1', 't')`).run(`X${i}`)
    }
    expect(w.lines().length).toBe(had + 100)
    expect(await count()).toBe(few)
})
