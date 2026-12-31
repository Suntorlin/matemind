/** The budget is one of a day, somebody hears when it is used up, and what nobody judged meanwhile is on record and can be read later. */
import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootV2 } from '../boot'
import { deskApp } from '../desk/testkit'
import { VirtualClock } from '../kernel/clock'
import { linesModule } from '../lines/module'
import { BudgetError } from './judge'
import { BUDGET_USED_UP, createMemoryModule, MEMORY_BUDGET_USD } from './module'
import { NO_CONFIG, type StartConfig } from './start'
import { migratedDb, scriptedJudge, type JudgeScript } from './testkit'
import { AGAIN_EVERY_MS, isUnjudged, queueAgain, unjudgedMessages, unreadDeliveries } from './unjudged'

const at = (day: number, hour: number) => new Date(2030, 0, day, hour, 0).getTime()
const lasting = { id: 'lasting', type: 'yes_no' as const, candidate: '以后都用蓝色', instructions: '?' }

describe('the budget of a day', () => {
    const realFetch = globalThis.fetch
    afterEach(() => { globalThis.fetch = realFetch })
    test('used up: refused until midnight and no request goes out; then it starts again, and what was spent before does not count', async () => {
        let calls = 0
        globalThis.fetch = (async () => { calls++; return Response.json({ answers: { lasting: { type: 'noul', noul: 0.9 } }, usage: { cost: 0.01 } }) }) as unknown as typeof fetch
        const clock = new VirtualClock(at(29, 22)), memory = createMemoryModule({ apiKey: 'test-key', renderDir: null }), { kernel } = await bootV2({ db: migratedDb(), clock, modules: [memory, linesModule] })
        memory.service!.store.spend('extract', MEMORY_BUDGET_USD * 3, 0)
        clock.set(at(30, 0))
        expect((await kernel.judge.ask([lasting]))[0]!.probabilities.yes).toBe(0.9)
        memory.service!.store.spend('extract', MEMORY_BUDGET_USD - 0.01, 0)
        clock.set(at(31, 0) - 1)
        await expect(kernel.judge.ask([lasting])).rejects.toThrow(BudgetError)
        await expect(kernel.embeddings.embed(['蓝色'])).rejects.toThrow(BudgetError)
        expect(calls).toBe(1)
        clock.set(at(31, 0))
        await kernel.judge.ask([lasting])
        expect(calls).toBe(2)
    })
})

describe('the notice', () => {
    test('one a day to the main line of the supervisor, also after a restart, and nothing for the user', async () => {
        const t = await deskApp({ at: at(30, 9) }), cards = () => (t.db.query("SELECT count(*) AS n FROM inbox_items WHERE json_extract(payload, '$.digest') IS NULL").get() as { n: number }).n
        const BUDGET_LINE = 'line-main-boss', boss = t.s.supervisorId()!
        t.db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES (?1, 'default', 'main', ?1, 'running', 0, 0)").run(BUDGET_LINE)
        t.db.query("INSERT INTO line_specs (line_id, namespace, employee_id) VALUES (?, 'default', ?)").run(BUDGET_LINE, boss)
        t.db.query("INSERT INTO line_slots (namespace, employee_id, slot_key, line_id, claimed_at) VALUES ('default', ?, 'main', ?, 0)").run(boss, BUDGET_LINE)
        const told = () => t.queued(BUDGET_LINE).filter((row) => row.text.includes(BUDGET_USED_UP)).length
        t.memory.store.spend('extract', MEMORY_BUDGET_USD - 0.01, 0)
        await t.app.tick(t.clock.advance(60_000))
        expect(told()).toBe(0)
        t.memory.store.spend('jev', 0.02, 0)
        for (let i = 0; i < 4; i++) await t.app.tick(t.clock.advance(60_000))
        expect([told(), cards()]).toEqual([1, 0])
        // Nobody was there: the notice waits, and after 10 minutes it wakes the line (patrol.queue_wait).
        for (let i = 0; i < 12; i++) await t.app.tick(t.clock.advance(60_000))
        expect(t.db.query("SELECT count(*) AS n FROM spawn_operations WHERE line_id = ?").get(BUDGET_LINE)).not.toEqual({ n: 0 })
        // A restart forgets that it was told: the module once more on the same lines.
        const ticks = new Map<string, (now: number) => unknown>(), none = () => {}
        t.kernel.outboxHandlers.register = none as never
        await createMemoryModule({ apiKey: null, renderDir: null }).install(t.kernel, { router: { handle: none }, mcp: { handle: none }, provide: none, onTick: (name: string, fn: (now: number) => unknown) => ticks.set(name, fn) } as never)
        await ticks.get('memory.budget')!(t.clock.advance(60_000))
        expect(told()).toBe(1)
        t.clock.set(at(31, 1))
        await t.app.tick()
        expect(told()).toBe(1)
        t.memory.store.spend('extract', MEMORY_BUDGET_USD, 0)
        await t.app.tick(t.clock.advance(60_000))
        expect(told()).toBe(2)
    })
})

async function office() {
    const t = await deskApp({ gate: 'off', at: at(30, 9) }), E = await t.employee('E');
    (t.memory as unknown as { startConfig: () => StartConfig }).startConfig = () => ({ ...NO_CONFIG, deliveryLessons: true })
    const deps = (t.memory as unknown as { pipeline: { deps: { judge: unknown; extractor: unknown } } }).pipeline.deps
    const judge = (script: JudgeScript | null) => { deps.judge = t.app.kernel.judge = script ? scriptedJudge(script) : { async ask() { throw new BudgetError('memory API budget of $1 used up') } } }
    const extract = (fn: (text: string) => string[]) => { deps.extractor = { model: true, extract: async (text: string) => fn(text) } }
    const run = async (n = 3) => { for (let i = 0; i < n; i++) await t.app.tick(t.clock.advance(AGAIN_EVERY_MS)) }
    const say = async (text: string) => { t.clock.advance(60_000); expect((await t.http('POST', '/compose', { text, attachmentIds: [], to: { kind: 'line', lineId: E.mainId }, requestId: t.rid() })).status).toBe(200); return t.db.query('SELECT id, created_at AS at FROM line_queue ORDER BY rowid DESC LIMIT 1').get() as { id: string; at: number } }
    const record = (id: string) => JSON.parse((t.db.query("SELECT detail FROM memory_changes WHERE actor = ? AND action = 'ingest_message' ORDER BY rowid DESC LIMIT 1").get(`message:${id}`) as { detail: string }).detail)
    const kept = () => t.memory.store.listMatching({ line: null, statuses: ['active', 'candidate'] })
    const open = (from = at(30, 0), to = at(31, 0)) => unjudgedMessages(t.db, 'default', from, to)
    return { ...t, E, judge, extract, run, say, record, kept, open }
}
const judged: JudgeScript = { lasting: (c) => (c.includes('以后') ? 0.95 : 0) }

describe('what nobody judged', () => {
    test('is written down as that, and a real 0 as judged; the zeros from before count as not judged', async () => {
        const t = await office()
        t.judge(null)
        const missed = await t.say('以后海报都用蓝色，不要用红色')
        await t.run()
        expect(t.record(missed.id)).toEqual({ unjudged: 'memory API budget of $1 used up', outcomes: [] })
        t.judge(judged)
        const task = await t.say('把这个按钮改成蓝色，然后提交')
        await t.run()
        expect(t.record(task.id)).toEqual({ lasting: 0, judged: true, outcomes: [] })
        expect(['{"lasting":0,"outcomes":[]}', '{"lasting":0.02,"outcomes":[]}', '{"skipped":"too short"}'].map(isUnjudged)).toEqual([true, false, false])
        expect(t.open().map((m) => m.sourceRef)).toEqual([`message:${missed.id}`])
    })

    test('is read later once, with the day it was said; what fails again can be sent again, what the user took back is not', async () => {
        const t = await office()
        t.judge(null)
        const rule = await t.say('以后海报都用蓝色，不要用红色'), task = await t.say('把这个按钮改成蓝色，然后提交'), back = await t.say('以后标题都用竖排，不用横排')
        await t.run()
        t.db.query("UPDATE line_queue SET status = 'canceled' WHERE id = ?").run(back.id)
        expect(t.open().map((m) => m.sourceRef)).toEqual([`message:${rule.id}`, `message:${task.id}`])
        expect(t.open(task.at, task.at + 1)).toHaveLength(1)
        // Too early: the budget is still used up.
        expect(queueAgain(t.db, t.kernel.outbox, t.open())).toBe(2)
        expect(queueAgain(t.db, t.kernel.outbox, t.open())).toBe(0)
        await t.run(4)
        expect([t.open().length, t.kept().length]).toEqual([2, 0])
        t.clock.set(at(31, 9))
        t.judge(judged)
        expect(queueAgain(t.db, t.kernel.outbox, t.open())).toBe(2)
        await t.run(4)
        expect(t.kept()).toMatchObject([{ text: '以后海报都用蓝色，不要用红色', origin: 'user_said', status: 'active', createdAt: rule.at, validFrom: rule.at }])
        expect(t.open()).toEqual([])
        expect(queueAgain(t.db, t.kernel.outbox, t.open())).toBe(0)
        await t.run()
        expect(t.kept()).toMatchObject([{ support: 1 }])
    })

    test('a delivery no model could read: found by itself, read later with its day; one with nothing in it is not', async () => {
        const t = await office()
        t.judge(judged)
        t.extract(() => { throw new BudgetError('memory API budget of $1 used up') })
        const deliver = async (text: string) => { await t.app.mcp.call('line_deliver', t.s.actorForSession(t.E.session.id) as never, { text, request_id: t.rid() }); await t.run(); return t.db.query('SELECT id, created_at AS at FROM deliveries ORDER BY rowid DESC LIMIT 1').get() as { id: string; at: number } }
        const lost = await deliver('导出做完了。图片导出前先把字体转成曲线，不然印刷会缺字。另外两张图也换了。')
        t.extract(() => [])
        await deliver('三张图都换好了，尺寸没动。下一步等你看。这次没有别的要说的。')
        const unread = () => unreadDeliveries(t.db, 'default', at(30, 0), at(31, 0))
        expect(unread().map((d) => d.sourceRef)).toEqual([`delivery:${lost.id}`])
        expect(t.open()).toEqual([])
        t.clock.set(at(31, 9))
        t.extract(() => ['图片导出前先把字体转成曲线，不然印刷会缺字。'])
        expect([queueAgain(t.db, t.kernel.outbox, unread()), queueAgain(t.db, t.kernel.outbox, unread())]).toEqual([1, 0])
        await t.run()
        expect(t.kept()).toMatchObject([{ text: '图片导出前先把字体转成曲线，不然印刷会缺字。', origin: 'agent', createdAt: lost.at }])
        expect(unread()).toEqual([])
    })

    test('the script only counts until it is told to apply; deliveries only when asked for and switched on; twice adds nothing', async () => {
        const t = await office()
        t.judge(null)
        t.extract(() => { throw new BudgetError('memory API budget of $1 used up') })
        await t.say('以后海报都用蓝色，不要用红色')
        await t.app.mcp.call('line_deliver', t.s.actorForSession(t.E.session.id) as never, { text: '导出做完了。图片导出前先把字体转成曲线，不然印刷会缺字。', request_id: t.rid() })
        await t.run()
        const dir = mkdtempSync(join(tmpdir(), 'matemind-unjudged-')), file = join(dir, 'copy.db')
        try {
            writeFileSync(file, t.db.serialize())
            const script = (...more: string[]) => { const r = Bun.spawnSync([process.execPath, join(import.meta.dir, '../../../scripts/v2-memory-unjudged.ts'), file, '--since', '2030-01-30', '--until', '2030-01-31', ...more]); return `${r.stdout}${r.stderr}` }
            const dry = script()
            expect(dry).toContain('用户的话没判断过：1 条')
            expect(dry).toContain('员工交付没提炼过：1 份（从交付提炼是关着的，不补）')
            expect(dry).toContain('什么都没写')
            // The dry run left nothing: the first real one still has something to add.
            expect(script('--apply')).toContain('排进去 1 条，之前排过 0 条')
            expect(script('--apply')).toContain('排进去 0 条，之前排过 1 条')
            // Switched off, the hub would pass the delivery over and it could not be sent again.
            const queued = () => { const db = new Database(file, { readonly: true }); try { return (db.query("SELECT count(*) AS n FROM outbox WHERE id LIKE 'again:%'").get() as { n: number }).n } finally { db.close() } }
            for (const more of [['--deliveries'], ['--apply', '--deliveries']]) {
                const refused = script(...more)
                expect(refused).toContain('不能补交付')
                expect(refused).not.toContain('排进去 ')
            }
            expect(queued()).toBe(1)
            writeFileSync(join(dir, 'start-memory.json'), JSON.stringify({ deliveryLessons: true }))
            expect(script()).toContain('员工交付没提炼过：1 份（没带 --deliveries，不补）')
            expect(script('--apply', '--deliveries')).toContain('排进去 1 条，之前排过 1 条')
        } finally { rmSync(dir, { recursive: true }) }
    })
})
