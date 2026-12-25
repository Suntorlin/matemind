import { describe, expect, test } from 'bun:test'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { gateMode } from './gate'
import { deskApp } from './testkit'

const OPTIONS = [{ id: 'a', label: '甲', recommended: true }, { id: 'b', label: '乙' }]
/** The scripted judge is sure of the ids given, and says no to the rest. */
const sure = (...ids: string[]) => (q: JudgeQuestion) => (ids.some((id) => q.id.startsWith(id)) ? 0.95 : 0.02)

async function gated(opts: Parameters<typeof deskApp>[0] = {}) {
    const t = await deskApp(opts)
    const { mainId } = await t.employee('emp1')
    const item = await t.item(mainId, '改首页')
    const ask = async (question: string, extra: Record<string, unknown> = {}) => (await t.app.mcp.call('ask_user', item.actor, { question, options: OPTIONS, request_id: t.rid(), ...extra })) as { status: number; body: any }
    const inbox = () => (t.db.query("SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'decision'").get() as { n: number }).n
    const held = async () => (await t.http('GET', '/asks/held')).body.items as any[]
    const causes = () => (t.db.query('SELECT cause FROM ask_gate_log ORDER BY rowid').all() as { cause: string }[]).map((r) => r.cause)
    return { ...t, itemLine: item.lineId, ask, inbox, held, causes }
}

describe('ask gate', () => {
    test('a) a locked question goes to the user, and the judge is not even asked', async () => {
        const t = await gated({ judge: sure('gate:found', 'gate:undoable') })
        expect((await t.ask('要不要充值？')).body.inbox_item_id).toBeString()
        expect(t.judge.calls).toBe(0)
        expect(t.causes()).toEqual(['lock'])
    })

    test('b) it can look it up: back to the employee, one held row', async () => {
        const t = await gated({ judge: sure('gate:found') })
        const { status, body } = await t.ask('首页是哪个文件渲染的？')
        expect(status).toBe(409)
        expect(body.message).toBe('没有问用户：这个问题你自己查得到。')
        expect(body.next).toContain('先查代码')
        expect(body.next).toContain('force=true')
        expect(t.inbox()).toBe(0)
        expect(await t.held()).toEqual([{ id: expect.any(String), question: '首页是哪个文件渲染的？', how: '让它自己查清楚再往下做', reason: 'found', employeeId: 'emp1', at: t.clock.now() }])
        expect(t.db.query('SELECT line_id FROM held_asks').get()).toEqual({ line_id: t.itemLine })
    })

    test('c) a rule the user said, and a past decision, come back with their words', async () => {
        const t = await gated({ judge: sure('gate:ruled') })
        t.memory.store.insert({ text: '报告配图一律用浅色底', coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 'user')
        const rule = await t.ask('报告配图用浅色底还是深色底？')
        expect(rule.body.message).toContain('「报告配图一律用浅色底」')
        t.db.query("INSERT INTO decision_records (id, namespace, question, choice, decided_by, coordinates, created_at) VALUES ('dec1', 'default', '周报按什么顺序写', '先结论', 'user', '{\"user\":\"default\"}', 1)").run()
        const past = await t.ask('周报按什么顺序写？')
        expect(past.body.message).toContain('先结论')
        expect((await t.held()).map((h) => h.reason)).toEqual(['ruled', 'ruled'])
    })

    test('c) not a rule: agent notes, another employee\'s rule, an archived rule, a decision taken back', async () => {
        const t = await gated({ judge: sure('gate:ruled') })
        const put = (text: string, x: object) => t.memory.store.insert({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand', ...x } as never, 'user')
        put('报告配图用浅色底 甲', { origin: 'agent' })
        put('报告配图用浅色底 乙', { coordinates: { user: 'default', employee: 'emp2' } })
        put('报告配图用浅色底 丙', { status: 'archived' })
        t.db.query("INSERT INTO decision_records (id, namespace, question, choice, decided_by, coordinates, source_ref, created_at) VALUES ('dec1', 'default', '报告配图用浅色底还是深色底', '浅色', 'user', '{}', 'inbox:gone', 1)").run()
        expect((await t.ask('报告配图用浅色底还是深色底？')).status).toBe(200)
        expect(t.causes()).toEqual(['unsure'])
    })

    test('d) can be undone: go ahead with the recommended option', async () => {
        const t = await gated({ judge: sure('gate:undoable') })
        const { body } = await t.ask('卡片先用哪种圆角？')
        expect(body.next).toContain('按你推荐的「甲」做')
        expect((await t.held())[0]).toMatchObject({ reason: 'undoable', how: '能退回，先按推荐的做：甲' })
        // Nothing recommended: there is nothing to go ahead with.
        expect((await t.ask('卡片用哪种边框？', { options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }] })).status).toBe(200)
    })

    test('the judge sees a risk the word list missed: ask the user', async () => {
        const t = await gated({ judge: (q) => (q.id === 'gate:risk' ? 0.3 : 0.99) })
        expect((await t.ask('按老样子办吗？')).status).toBe(200)
        expect(t.causes()).toEqual(['unsure'])
    })

    test('not sure enough, no key, a failing judge, a slow judge: ask the user', async () => {
        const low = await gated({ judge: () => 0.2 })
        expect((await low.ask('先看哪块？')).status).toBe(200)
        const offline = await gated()
        expect((await offline.ask('先看哪块？')).status).toBe(200)
        const broken = await gated({ judge: () => { throw new Error('budget used up') } })
        expect((await broken.ask('先看哪块？')).status).toBe(200)
        const slow = await gated({ gateTimeoutMs: 20, judge: () => 0.99 })
        slow.kernel.judge = { ask: () => new Promise(() => {}) }
        expect((await slow.ask('先看哪块？')).status).toBe(200)
        expect([low.causes(), offline.causes(), broken.causes(), slow.causes()]).toEqual([['unsure'], ['unsure'], ['judge_failed'], ['judge_failed']])
    })

    test('force needs a reason, always gets through, and its share can be read', async () => {
        const t = await gated({ judge: sure('gate:found') })
        await t.ask('首页是哪个文件？')
        expect((await t.ask('首页是哪个文件？', { force: true })).status).toBe(400)
        expect((await t.ask('首页是哪个文件？', { force: true, force_reason: '两个文件都像，只有用户知道' })).body.inbox_item_id).toBeString()
        const { body } = await t.http('GET', '/asks/gate')
        expect(body).toMatchObject({ mode: 'on', checked: 2, held: 1, forced: 1, forcedShare: 0.5, forcedReasons: [{ employeeId: 'emp1', reason: '两个文件都像，只有用户知道' }] })
    })

    test('a repeated call gets the same answer and counts once', async () => {
        const t = await gated({ judge: sure('gate:found') })
        const [a, b] = [await t.ask('首页是哪个文件？', { request_id: 'same' }), await t.ask('首页是哪个文件？', { request_id: 'same' })]
        expect(b).toEqual(a)
        expect(await t.held()).toHaveLength(1)
        expect(t.causes()).toEqual(['found'])
    })

    test('shadow: writes what it would hold, asks the user, and askHeld stays empty', async () => {
        const t = await gated({ gate: 'shadow', judge: sure('gate:found') })
        expect((await t.ask('首页是哪个文件？')).body.inbox_item_id).toBeString()
        expect(await t.held()).toEqual([])
        expect((await t.http('GET', '/asks/gate')).body).toMatchObject({ mode: 'shadow', held: 0, shadow: { found: 1 } })
    })

    test('off: no judge, no rows', async () => {
        const t = await gated({ gate: 'off', judge: sure('gate:found') })
        expect((await t.ask('首页是哪个文件？')).status).toBe(200)
        expect(t.judge.calls).toBe(0)
        expect(t.causes()).toEqual([])
    })

    test('the switch: default on', () => {
        expect([{}, { MATEMIND_ASK_GATE: 'shadow' }, { MATEMIND_ASK_GATE: 'OFF' }, { MATEMIND_ASK_GATE: 'on' }].map((env) => gateMode(env))).toEqual(['shadow', 'shadow', 'off', 'on'])
    })

    test('askHeld since', async () => {
        const t = await gated({ judge: sure('gate:found') })
        await t.ask('一是哪个文件？')
        t.clock.advance(1000)
        await t.ask('二是哪个文件？')
        expect((await t.http('GET', `/asks/held?since=${t.clock.now()}`)).body.items.map((h: any) => h.question)).toEqual(['二是哪个文件？'])
    })
})
