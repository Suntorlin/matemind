import { describe, expect, test } from 'bun:test'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { FRESH } from './fresh'
import { DECIDE, deskApp } from './testkit'

const MIN = 60_000
const sure = (...ids: string[]) => (q: JudgeQuestion) => (ids.some((id) => q.id.startsWith(id)) ? 0.95 : 0.02)
const GO = ['行，照这个做（推荐）', '还要改，我写在批注里']
const ONWARD = DECIDE('菜单和价目，照这个样子往下做吗？', ...GO)

async function app(opts: Parameters<typeof deskApp>[0] = {}) {
    const t = await deskApp({ gate: 'on', waitMs: FRESH.waitMs, judge: sure(), ...opts })
    const main = (await t.employee('emp1')).mainId, a = await t.item(main, '改首页')
    // The gate is not waited for by the tick, so it gets a moment; the note goes out with it.
    const tick = async () => { for (let i = 0; i < 2; i++) { t.clock.advance(2_001); await t.app.tick(t.clock.now()); await Bun.sleep(1) } }
    const pass = async (minutes: number) => { t.clock.advance(minutes * MIN); await tick() }
    const report = async (id: string, markdown: string) => { t.report(id, `报告 ${id}`, markdown, { sessionId: a.sessionId }); await tick() }
    const decided = (n: number, question = '左侧菜单，照这个样子往下做吗？', options = ['行，照这个做', '还要改'], choice = options[0]!) => { for (let i = 0; i < n; i++) t.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES (?, 'default', ?, ?, ?, 'user', '{\"employee\":\"emp2\"}', ?)").run(`dec-${question}-${choice}-${i}`, question, JSON.stringify(options), choice, t.clock.now() - (i + 1) * 60 * MIN) }
    const notes = () => t.db.query("SELECT q.text FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ? AND q.kind = 'notice' AND c.actor_id = 'system:desk' ORDER BY q.rowid").all(a.lineId) as { text: string }[]
    const log = () => (t.db.query('SELECT outcome, cause FROM ask_gate_log ORDER BY rowid').all() as { outcome: string; cause: string }[]).map((r) => `${r.outcome}:${r.cause}`)
    const shown = async () => (await t.asks()).map((x) => x.question)
    await t.app.tick(t.clock.now())
    await pass(60)
    return { ...t, a, main, tick, pass, report, decided, notes, log, shown }
}

describe('the choices in reports take the check of ask_user', () => {
    test('a habit: it never reaches the user, its employee hears what to do and why, and the user can bring it back', async () => {
        const t = await app()
        t.decided(6)
        await t.report('R1', ONWARD)
        await t.pass(30)
        expect(await t.shown()).toEqual([])
        expect(t.log()).toEqual(['held:ruled'])
        expect(t.notes()).toHaveLength(1)
        const [{ text }] = t.notes() as [{ text: string }]
        for (const part of ['[Matemind] 报告《报告 R1》里的选择题「菜单和价目，照这个样子往下做吗？」没有给用户', '6 次里 6 次', '按你推荐的「行，照这个做」一次做完', '做成能看的成品', '照旧先问', 'force=true']) expect(text).toContain(part)
        // It is a note of Matemind, not a word of the user.
        expect(t.db.query("SELECT count(*) AS n FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE c.actor_id = 'user' AND q.text LIKE '%没有给用户%'").get()).toEqual({ n: 0 })
        const [held] = (await t.http('GET', '/asks/held')).body.items, id = held.askId as string
        expect(held).toMatchObject({ question: '菜单和价目，照这个样子往下做吗？', reason: 'ruled', itemId: t.a.lineId, askId: expect.stringContaining('report:R1:') })
        expect((await t.http('GET', `/asks/state?ids=${encodeURIComponent(id)}`)).body.items[0]).toMatchObject({ state: 'closed', why: expect.stringContaining('你') })
        // 找回: it is with the user, for good.
        expect((await t.http('POST', '/ask-marks', { op: 'open', ids: [id], requestId: t.rid() })).body.ok).toBe(true)
        await t.pass(20)
        expect(await t.shown()).toEqual(['菜单和价目，照这个样子往下做吗？'])
        expect(t.notes()).toHaveLength(1)
    })
    test('a lock: money, publishing, deleting go to the user as before, and the judge is not asked', async () => {
        const t = await app({ judge: sure('gate:found', 'gate:ruled') })
        t.decided(9)
        await t.report('R1', [DECIDE('照这个方向往下做，花 $5 试一条，行吗？', ...GO), DECIDE('照这个做完就上线，行吗？', ...GO), DECIDE('照这个做吗？', '行，照这个做（推荐：旧的会删掉）', '还要改')].join('\n\n'))
        await t.pass(16)
        expect(await t.shown()).toHaveLength(3)
        expect(t.judge.calls).toBe(0)
        expect(t.log()).toEqual(['asked:lock', 'asked:lock', 'asked:lock'])
        expect(t.notes()).toEqual([])
    })
    test('a lock is a lock: not even 「不用再问」 takes it from the user here; nor what touches data in production, also when only the remark says so', async () => {
        const t = await app({ judge: sure('gate:stop', 'gate:found') })
        t.decided(9)
        t.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES ('stop', 'default', '要不要花钱换大的烤箱？', '[\"换\",\"不换\"]', '换烤箱的事不用再问', 'user', '{\"employee\":\"emp1\"}', ?)").run(t.clock.now() - MIN)
        expect(t.log()).toEqual([])
        await t.report('R1', [DECIDE('要不要花钱换大的烤箱？', '换（推荐）', '不换'), DECIDE('菜单和价目，照这个做吗？', '行，照这个做（推荐：会改生产数据库）', '还要改')].join('\n\n'))
        await t.pass(16)
        expect(await t.shown()).toHaveLength(2)
        expect(t.log()).toEqual(['asked:lock', 'asked:lock'])
        expect(t.notes()).toEqual([])
    })
    test('the lock reads the price that stands in the report, and what a yes allows as well', async () => {
        const t = await app(), it = DECIDE('菜单和价目，照这个样子往下做吗？', '照这个做（推荐）', '还要改')
        t.decided(9)
        await t.report('R1', `价目改好了。\n\n- **照这个做**：代价是花 $5 重出一版。\n- **还要改**：晚一天。\n\n${it}`)
        await t.report('R2', `菜单改好了。同意后我会把旧的 3 份删掉。\n\n${DECIDE('左侧菜单，照这个样子往下做吗？', ...GO)}`)
        await t.pass(16)
        expect((await t.asks()).map((x) => x.lock).sort()).toEqual(['delete', 'money'])
        expect(t.log()).toEqual(['asked:lock', 'asked:lock'])
        // Other words of the report are no lock: they say what it is about.
        await t.report('R3', `旧的首页昨天已经删掉。\n\n${DECIDE('右侧菜单，照这个样子往下做吗？', ...GO)}`)
        await t.pass(16)
        expect(t.log().at(-1)).toBe('held:ruled')
    })
    test('it can look it up, or the user ruled on it: back too; in shadow mode only written down', async () => {
        const q = DECIDE('首页是哪个文件渲染的？', '甲（推荐）', '乙')
        const on = await app({ judge: sure('gate:found') })
        await on.report('R1', q)
        await on.pass(16)
        expect(await on.shown()).toEqual([])
        expect(on.notes()[0]!.text).toContain('这个问题你自己查得到')
        const shadow = await app({ gate: 'shadow', judge: sure('gate:found') })
        await shadow.report('R1', q)
        await shadow.pass(16)
        expect(await shadow.shown()).toHaveLength(1)
        expect(shadow.log()).toEqual(['asked:shadow'])
        expect(shadow.notes()).toEqual([])
    })
    test('a habit holds in shadow mode; off is off', async () => {
        for (const [gate, n] of [['shadow', 0], ['off', 1]] as const) {
            const t = await app({ gate })
            t.decided(6)
            await t.report('R1', ONWARD)
            await t.pass(16)
            expect(await t.shown()).toHaveLength(n)
        }
    })
    test('the judge sees a risk, fails, or has no budget left: the user is asked', async () => {
        const risky = await app({ judge: (q) => (q.id === 'gate:risk' ? 0.4 : 0.02) }), broken = await app()
        broken.kernel.judge = { ask: async () => { throw new Error('memory API budget of $0.5 used up') } }
        for (const t of [risky, broken]) {
            t.decided(6)
            await t.report('R1', ONWARD)
            await t.pass(16)
            expect(await t.shown()).toHaveLength(1)
            expect(t.notes()).toEqual([])
        }
        expect([risky.log(), broken.log()]).toEqual([['asked:unsure'], ['asked:judge_failed']])
    })
    test('one call for a question, and each is looked at once', async () => {
        const t = await app()
        await t.report('R1', DECIDE('卡片先用哪种圆角？', '小圆角（推荐）', '大圆角'))
        await t.pass(5)
        await t.pass(5)
        expect(t.judge.calls).toBe(1)
        expect(t.log()).toEqual(['asked:unsure'])
        await t.pass(6)
        expect(await t.shown()).toEqual(['卡片先用哪种圆角？'])
    })
    test('what is with the user already stays; what they answered in the report stays answered', async () => {
        const t = await app()
        await t.report('R1', ONWARD)
        await t.pass(16)
        expect(await t.shown()).toHaveLength(1)
        t.decided(9)
        await t.pass(5)
        expect(await t.shown()).toHaveLength(1)
        expect(t.notes()).toEqual([])
    })
    test('the line that asked is over, or nobody may start now: nobody is told to go on, and the user gets the question', async () => {
        const over = await app(), frozen = await app()
        over.db.query("UPDATE work_lines SET status = 'closed' WHERE id = ?").run(over.a.lineId)
        frozen.rt.scheduler.instanceFrozen = () => true
        frozen.rt.scheduler.frozenExempt = () => false
        for (const t of [over, frozen]) {
            t.decided(6)
            await t.report('R1', ONWARD)
            await t.pass(16)
            expect(await t.shown()).toHaveLength(1)
            expect(t.db.query("SELECT count(*) AS n FROM outbox WHERE topic = 'desk.say'").get()).toEqual({ n: 0 })
        }
    })
    test('a card of ask_user takes the habit too', async () => {
        const t = await app()
        t.decided(6)
        const r = (await t.app.mcp.call('ask_user', t.a.actor, { question: '菜单和价目，照这个样子往下做吗？', options: [{ id: 'a', label: '行，照这个做', recommended: true }, { id: 'b', label: '还要改' }], request_id: 'q1' })) as { status: number; body: any }
        expect(r.status).toBe(409)
        expect(r.body.message).toContain('6 次里 6 次')
    })
})
