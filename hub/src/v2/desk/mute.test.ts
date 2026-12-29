import { describe, expect, test } from 'bun:test'
import { ruleText } from './mute'
import { DECIDE, deskApp } from './testkit'

const OPTIONS = [{ id: 'a', label: '甲（推荐）', recommended: true }, { id: 'b', label: '乙' }]

/** The question stands with the user. When an older one of the same employee asks the same, the answer of the tool says so (moot.ts). */
const reached = (r: { status: number; body: any }) => r.status === 200 || !!r.body.message?.startsWith('题已经发给用户了')

async function setup(opts: Parameters<typeof deskApp>[0] = {}) {
    const t = await deskApp(opts)
    const { mainId } = await t.employee('emp1')
    const item = await t.item(mainId, '改首页')
    const ask = async (question: string, options: unknown[] = OPTIONS, who = item) => (await t.app.mcp.call('ask_user', who.actor, { question, options, request_id: t.rid() })) as { status: number; body: any }
    const mute = (id: string, requestId = t.rid()) => t.http('POST', `/asks/${encodeURIComponent(id)}/mute`, { requestId })
    return { ...t, openItem: t.item, item, ask, mute }
}

describe('以后别问我', () => {
    test('takes the recommended option, keeps a rule for this employee, and the next one is held without a judge', async () => {
        const t = await setup()
        const id = `inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`
        const { status, body } = await t.mute(id)
        expect(status).toBe(200)
        expect(body.rule).toBe('「卡片用哪种圆角」这类事按推荐的做，做完告诉我')
        expect(t.memory.get(body.memoryId)).toMatchObject({ text: body.rule, origin: 'user_said', status: 'active', coordinates: { user: 'default', employee: 'emp1' } })
        expect(await t.asks()).toEqual([])
        await t.app.tick()
        expect(t.queued(t.item.lineId).at(-1)!.text).toContain('你的决定：甲')

        const again = await t.ask('卡片用哪种圆角 ?')
        expect(again.status).toBe(409)
        expect(again.body.message).toContain(body.rule)
        expect(again.body.next).toContain('按你推荐的「甲」做')
        expect((await t.http('GET', '/asks/held')).body.items[0]).toMatchObject({ reason: 'ruled', employeeId: 'emp1' })
        // Nothing recommended this time: the rule says nothing, so the user is asked.
        expect((await t.ask('卡片用哪种圆角？', [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }])).status).toBe(200)
    })

    test('a similar question reaches the judge with the rule', async () => {
        const t = await setup({ judge: (q) => (q.id.startsWith('gate:ruled') && q.instructions.includes('卡片用哪种圆角') ? 0.95 : 0.02) })
        await t.mute(`inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`)
        expect((await t.ask('弹窗的卡片用哪种圆角好？')).body.message).toContain('「卡片用哪种圆角」')
    })

    test('the rule holds for this employee only', async () => {
        const t = await setup()
        await t.mute(`inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`)
        const other = await t.openItem((await t.employee('emp2')).mainId, '别的事')
        expect((await t.ask('卡片用哪种圆角？', OPTIONS, other)).status).toBe(200)
    })

    test('a report question', async () => {
        const t = await setup()
        t.report('R1', '方案', DECIDE('用哪种排法？', '甲（推荐）', '乙'), { sessionId: t.item.sessionId })
        expect((await t.mute((await t.asks())[0]!.id)).status).toBe(200)
        expect(t.queued(t.item.lineId).at(-1)!.text).toBe('《方案》我定了：用哪种排法？ → 甲。')
        expect((await t.ask('用哪种排法？')).status).toBe(409)
    })

    for (const [lock, question] of [['money', '要充值吗？'], ['publish', '上线吗？'], ['delete', '旧图删掉吗？'], ['access', '给他登录权限吗？']] as const) {
        test(`${lock} is refused, and nothing is answered or kept`, async () => {
            const t = await setup()
            const id = `inbox:${(await t.ask(question)).body.inbox_item_id}`
            expect(await t.mute(id)).toMatchObject({ status: 403, body: { code: 'forbidden' } })
            expect((await t.asks()).map((a) => [a.id, a.lock])).toEqual([[id, lock]])
            expect(t.memory.store.listMatching({ line: null })).toEqual([])
        })
    }

    test('refused: nothing recommended, a memory card, answered already, unknown', async () => {
        const t = await setup()
        const plain = `inbox:${(await t.ask('先看哪块？', [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }])).body.inbox_item_id}`
        expect((await t.mute(plain)).status).toBe(400)
        const card = t.kernel.inbox.put({ kind: 'decision', title: '升原则？', lineId: null, employeeId: 'emp1', dedupeKey: 'memory:promote:x', payload: { question: '写短句', options: [{ id: 'promote', label: '升', recommended: true }, { id: 'keep', label: '不升' }], source: 'memory:promote:x' } } as never)
        expect((await t.mute(`inbox:${card}`)).status).toBe(403)
        const done = `inbox:${(await t.ask('圆角？')).body.inbox_item_id}`
        await t.mute(done)
        expect((await t.mute(done)).status).toBe(409)
        expect((await t.mute('inbox:nope')).status).toBe(404)
    })

    test('the same requestId gives the same rule; taking the answer back stops the rule', async () => {
        const t = await setup()
        const id = `inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`
        const one = await t.mute(id, 'same')
        expect((await t.mute(id, 'same')).body).toEqual(one.body)
        await t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId: t.rid() })
        expect(t.memory.get(one.body.memoryId)!.status).toBe('archived')
        expect(reached(await t.ask('卡片用哪种圆角？'))).toBe(true)
    })

    test('asked in the inbox and in the report: the suggestion and the lock of the report count', async () => {
        const t = await setup()
        t.report('R1', '方案', [DECIDE('用哪种排法？', '甲（推荐）', '乙'), DECIDE('走哪条路？', '甲（推荐，顺便上线）', '乙')].join('\n'), { sessionId: t.item.sessionId })
        const plain = [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }]
        const [one, two] = [`inbox:${(await t.ask('用哪种排法？', plain)).body.inbox_item_id}`, `inbox:${(await t.ask('走哪条路？', plain)).body.inbox_item_id}`]
        expect((await t.mute(one)).status).toBe(200)
        expect((await t.mute(two)).status).toBe(403)
    })

    test('other options are another question; so is another question text', async () => {
        const t = await setup()
        await t.mute(`inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`)
        expect((await t.ask('卡片用哪种圆角？', [{ id: 'a', label: '甲', recommended: true }, { id: 'b', label: '丙' }])).status).toBe(200)
        expect(reached(await t.ask('卡片用哪种圆角？\n这次是付印的那版'))).toBe(true)
        expect((await t.ask('卡片用哪种圆角？', [...OPTIONS].reverse())).status).toBe(409)
    })

    test('under a rule the judge still looks for a risk, and a judge that is down means: ask', async () => {
        let risk = 0
        const t = await setup({ judge: (q) => { if (risk < 0) throw new Error('down'); return q.id === 'gate:risk' ? risk : 0 } })
        await t.mute(`inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`)
        expect((await t.ask('卡片用哪种圆角？')).status).toBe(409)
        risk = 0.4
        expect((await t.ask('卡片用哪种圆角？')).status).toBe(200)
        risk = -1
        expect(reached(await t.ask('卡片用哪种圆角？'))).toBe(true)
    })

    test('shadow mode: the user\'s own rule really holds; what the system works out only gets written down', async () => {
        const t = await setup({ gate: 'shadow', judge: (q) => (q.id.startsWith('gate:ruled') || q.id === 'gate:found' ? 0.99 : 0.02) })
        await t.mute(`inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`)
        expect((await t.ask('卡片用哪种圆角？')).status).toBe(409)
        expect((await t.ask('弹窗用哪种圆角？')).status).toBe(200)
        expect((await t.http('GET', '/asks/held')).body.items).toHaveLength(1)
    })

    test('rule and answer come together or not at all, and the same request can run again', async () => {
        const t = await setup()
        const id = `inbox:${(await t.ask('卡片用哪种圆角？')).body.inbox_item_id}`
        t.db.exec("CREATE TRIGGER boom BEFORE INSERT ON outbox WHEN NEW.topic = 'inbox.answered' BEGIN SELECT RAISE(ABORT, 'disk full'); END")
        expect((await t.mute(id, 'again').catch(() => ({ status: 500 }))).status).toBe(500)
        expect(t.memory.store.listMatching({ line: null })).toEqual([])
        expect((await t.asks()).map((a) => a.id)).toEqual([id])
        t.db.exec('DROP TRIGGER boom')
        expect((await t.mute(id, 'again')).status).toBe(200)
        expect(t.memory.store.listMatching({ line: null })).toHaveLength(1)
        expect(await t.asks()).toEqual([])
    })

    test('a long question is cut in the rule', () => {
        expect(ruleText(`${'长'.repeat(200)}？\n背景`).length).toBeLessThan(110)
    })
})
