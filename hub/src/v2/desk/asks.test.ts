import { describe, expect, test } from 'bun:test'
import { AskSchema } from '@matemind/protocol/v2'
import { RESEND_EVERY_MS, headOf } from './asks'
import { DECIDE, deskApp } from './testkit'

const TWO = [{ id: 'a', label: '甲（推荐：少一步）' }, { id: 'b', label: '乙' }]

async function withItem() {
    const t = await deskApp({ gate: 'off' })
    const { mainId } = await t.employee('emp1')
    const item = await t.item(mainId, '改首页')
    const askUser = async (question = '先看哪块？', options: unknown[] = TWO) =>
        ((await t.app.mcp.call('ask_user', item.actor, { question, options, request_id: t.rid() })).body as { inbox_item_id: string }).inbox_item_id
    const answer = (id: string, body: object, requestId = t.rid()) => t.http('POST', `/asks/${encodeURIComponent(id)}/answer`, { ...body, requestId })
    const reopen = (id: string, requestId = t.rid()) => t.http('POST', `/asks/${encodeURIComponent(id)}/reopen`, { requestId })
    const last = (lineId = item.lineId) => t.queued(lineId).at(-1)!
    return { ...t, openItem: t.item, mainId, item, askUser, answer, reopen, last }
}

describe('askList: where questions come from', () => {
    test('ask_user: question, clean labels, reason, item title', async () => {
        const t = await withItem()
        const id = await t.askUser()
        const asks = await t.asks()
        expect(asks).toEqual([{
            id: `inbox:${id}`, question: '先看哪块？', why: '少一步', lineId: t.item.lineId, employeeId: 'emp1', reportId: null, title: '改首页', lock: null, createdAt: t.clock.now(),
            options: [{ id: 'a', label: '甲', recommended: true, name: '甲', note: '少一步' }, { id: 'b', label: '乙', recommended: false }], background: '', itemId: t.item.lineId, // beside the contract: the card it stands on
        }] as never)
        expect(AskSchema.safeParse(asks[0]).success).toBe(true)
    })

    test('a question that does not fit its schema shows as unreadable; the others still come, and it can be closed', async () => {
        const t = await withItem()
        const bad = await t.askUser('坏的？'), broken = await t.askUser('更坏的？'), good = await t.askUser('好的？')
        t.db.query('UPDATE inbox_items SET payload = ? WHERE id = ?').run(JSON.stringify({ question: '坏的？' }), bad)
        t.db.query("UPDATE inbox_items SET payload = '{' WHERE id = ?").run(broken)
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId }) // reads the questions of the line too
        const asks = await t.asks()
        expect(asks).toHaveLength(4)
        for (const ask of asks) expect(AskSchema.safeParse(ask).success).toBe(true)
        const of = (id: string) => asks.find((a) => a.id === `inbox:${id}`)!
        expect(of(good).question).toBe('好的？')
        expect(of(bad)).toMatchObject({ question: '这条读不出来：坏的？', options: [] })
        expect((await t.http('GET', `/items/${t.item.lineId}/asks?reports=R1`)).status).toBe(200)
        for (const id of [bad, broken]) {
            const said = await t.answer(`inbox:${id}`, { note: '就这样' })
            expect(said.body).toMatchObject({ ok: false, code: 'conflict' })
            const mark = (op: string) => t.http('POST', '/ask-marks', { ids: [`inbox:${id}`], op, requestId: t.rid() })
            expect((await mark('close')).status).toBe(200)
            expect((await t.asks()).some((a) => a.id === `inbox:${id}`)).toBe(false)
            expect((await mark('open')).status).toBe(200)
            expect((await t.asks()).some((a) => a.id === `inbox:${id}`)).toBe(true)
        }
        expect((await t.answer(`inbox:${good}`, { optionId: 'a' })).status).toBe(200)
    })

    test('a memory card is in the list with its text untouched', async () => {
        const t = await withItem()
        t.kernel.inbox.put({ kind: 'decision', title: '两条记忆说法相反，留哪条？', lineId: null, employeeId: null, dedupeKey: 'memory:conflict:a:b', payload: { question: '新：x\n旧：y', options: [{ id: 'keep:a', label: 'x（推荐）做法', recommended: true }, { id: 'both', label: '都留' }], source: 'memory:conflict:a:b' } } as never)
        expect((await t.asks())[0]).toMatchObject({ title: '两条记忆说法相反，留哪条？', options: [{ label: 'x（推荐）做法', recommended: true }, { label: '都留' }] })
    })

    test('a report written in a line session, and a report handed over by line_deliver', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲（推荐）', '乙'), { sessionId: t.item.sessionId })
        t.report('R2', '第二份', DECIDE('先后？', '先甲', '先乙'))
        expect((await t.asks()).map((a) => a.id)).toEqual([expect.stringMatching(/^report:R1:[0-9a-f]{16}$/)])
        await t.app.mcp.call('line_deliver', t.item.actor, { text: '好了', report_id: 'R2', request_id: t.rid() })
        expect((await t.asks()).map((a) => [a.reportId, a.lineId, a.employeeId, a.title])).toEqual([['R1', t.item.lineId, 'emp1', '方案'], ['R2', t.item.lineId, 'emp1', '第二份']])
    })

    test('migrated reports never show, on a main line or an item line, whatever their date', async () => {
        const t = await withItem()
        t.report('OLD', '旧报告', DECIDE('还选吗？', '选', '不选'))
        for (const [id, lineId] of [['d1', t.mainId], ['d2', t.item.lineId]]) {
            t.db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, report_id, source_ref, acceptance, created_at) VALUES (?, 'default', ?, 'report', 'x', 'OLD', ?, 'n/a', ?)").run(id!, lineId!, `v1:reports:${id}`, t.clock.now())
        }
        expect(await t.asks()).toEqual([])
    })

    test('an edited report asks again only what changed', async () => {
        const t = await withItem()
        const write = (md: string) => t.db.query('UPDATE reports SET markdown = ?, updated_at = updated_at + 1').run(md)
        t.report('R1', '方案', DECIDE('一？', 'a', 'b'), { sessionId: t.item.sessionId })
        const [first] = await t.asks()
        await t.answer(first!.id, { optionId: first!.options[0]!.id })
        write([DECIDE('新的？', 'x', 'y'), DECIDE('一？', 'a', 'b')].join('\n'))
        expect((await t.asks()).map((a) => a.question)).toEqual(['新的？'])
    })

    test('order: someone waits for it first, then the oldest', async () => {
        const t = await withItem()
        const other = await t.openItem(t.mainId, '第二件')
        await t.askUser('早的？')
        t.clock.advance(1000)
        await t.app.mcp.call('ask_user', other.actor, { question: '卡住的？', options: TWO, request_id: t.rid() })
        t.db.query("UPDATE work_lines SET status = 'blocked' WHERE id = ?").run(other.lineId)
        t.clock.advance(1000)
        await t.askUser('晚的？')
        expect((await t.asks()).map((a) => a.question)).toEqual(['卡住的？', '早的？', '晚的？'])
    })

    test('the question is the title; what its employee wrote behind it is the background', async () => {
        const t = await withItem()
        await t.askUser('写哪种风格？选好后我再动笔。\n你说「等我选了再写」。')
        expect((await t.asks())[0]).toMatchObject({ question: '写哪种风格？', why: expect.stringContaining('选好后我再动笔。\n你说「等我选了再写」。') })
        expect(headOf('先改首页？还是先改定价页？')).toEqual({ question: '先改首页？还是先改定价页？', rest: '' })
        expect(headOf('是否上线？（优惠卡按上一项处理）').question).toBe('是否上线？（优惠卡按上一项处理）')
    })
})

describe('askAnswer', () => {
    test('inbox: the line reads the decision, the ask leaves the list', async () => {
        const t = await withItem()
        const id = await t.askUser()
        expect((await t.answer(`inbox:${id}`, { optionId: 'b', note: '先别动导航' })).body).toEqual({ ok: true })
        await t.app.tick()
        expect(t.last().text).toBe('[user] [decision] 问题：先看哪块？\n你的决定：乙（b）\n先别动导航')
        expect(await t.asks()).toEqual([])
    })

    test('a long answer in the user\'s own words reaches the employee whole and once', async () => {
        const t = await withItem(), id = await t.askUser(), words = `都不是。${'先做三条样片，'.repeat(60)}再说`
        expect(words.length).toBeGreaterThan(200)
        expect((await t.answer(`inbox:${id}`, { note: words })).status).toBe(200)
        await t.app.tick(); const got = t.last().text
        expect(got.split(words)).toHaveLength(2)
        expect(got.length).toBeLessThan(words.length + 60)
    })
    test('own words longer than ANSWER_NOTE_MAX are refused before anything is written (they go to the employee whole)', async () => {
        const t = await withItem(), id = await t.askUser()
        const res = await t.answer(`inbox:${id}`, { note: '长'.repeat(4001) })
        expect(res.status).toBe(400)
        expect(await t.asks()).toHaveLength(1)
        expect((await t.answer(`inbox:${id}`, { note: '长'.repeat(4000) })).status).toBe(200)
    })
    test('inbox: only the user\'s own words', async () => {
        const t = await withItem()
        const id = await t.askUser()
        expect((await t.answer(`inbox:${id}`, { note: '都不要，先停' })).status).toBe(200)
        await t.app.tick()
        expect(t.last().text).toBe('[user] [decision] 问题：先看哪块？\n你的决定：都不要，先停')
    })

    test('words that only ask are no answer: they go to the employee as the words of the user, and the question stays', async () => {
        for (const from of ['inbox', 'report'] as const) {
            const t = await withItem()
            if (from === 'report') t.report('R1', '方案', DECIDE('这个样子可以吗？', '可以', '还要改'), { sessionId: t.item.sessionId }); else await t.askUser('这个样子可以吗？')
            t.clock.advance(1000)
            const [ask] = await t.asks(), n = t.queued(t.item.lineId).length
            expect((await t.answer(ask!.id, { note: '这是做什么用的' }, 'q')).body).toEqual({ ok: true, stillOpen: true, asked: true })
            // Sent again by a page that lost the answer: once.
            await t.answer(ask!.id, { note: '这是做什么用的' }, 'q'); await t.app.tick()
            expect(t.queued(t.item.lineId)).toHaveLength(n + 1)
            expect(t.last().text).toBe(`《${from === 'report' ? '方案' : '改首页'}》「这个样子可以吗？」\n这是做什么用的\n（我先问一句，这题还没定。答了我再选。）`)
            expect((await t.asks()).map((a) => [a.id, !!a.replied])).toEqual([[ask!.id, true]])
            expect(t.db.query('SELECT count(*) AS n FROM decision_records').get()).toEqual({ n: 0 })
            // The pick after it counts as ever.
            expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id })).body).toEqual({ ok: true })
            expect(await t.asks()).toEqual([])
        }
    })
    test('a decision with a question behind it decides, and the question goes along; so do words the user says are meant so', async () => {
        const t = await withItem()
        await t.answer(`inbox:${await t.askUser('用哪个？')}`, { note: '用甲，要多久？' }); await t.app.tick()
        expect(t.last().text).toBe('[user] [decision] 问题：用哪个？\n你的决定：用甲，要多久？')
        await t.answer(`inbox:${await t.askUser('顺序？')}`, { note: '能不能倒着', decided: true }); await t.app.tick()
        expect(t.last().text).toContain('你的决定：能不能倒着')
        expect(await t.asks()).toEqual([])
    })
    test('a question with nobody left to answer it is refused, so the words stay in their box; a frozen instance sends it later', async () => {
        const t = await withItem(), id = `inbox:${await t.askUser()}`
        t.freeze()
        expect((await t.answer(id, { note: '为什么' })).body).toMatchObject({ asked: true })
        t.db.query('UPDATE inbox_items SET line_id = NULL WHERE id = ?').run(id.slice(6))
        expect((await t.answer(id, { note: '为什么' })).body).toMatchObject({ code: 'conflict', next: '直接选一项，或写明怎么定。' })
        expect(await t.asks()).toHaveLength(1)
    })

    test('report: a plain sentence as a user message, one question at a time', async () => {
        const t = await withItem()
        t.report('R1', '方案', [DECIDE('用哪个？', '甲（推荐）', '乙'), DECIDE('顺序？', '顺着', '倒着')].join('\n'), { sessionId: t.item.sessionId })
        const [one, two] = await t.asks()
        await t.answer(one!.id, { optionId: one!.options[0]!.id, note: '周五前' })
        expect(t.last().text).toBe('《方案》我定了：用哪个？ → 甲。补充：周五前')
        expect((await t.asks()).map((a) => a.id)).toEqual([two!.id])
        await t.answer(two!.id, { note: '随便' })
        expect(t.last().text).toBe('《方案》我定了：顺序？ → 随便')
        expect(t.db.query('SELECT question, choice, decided_by FROM decision_records ORDER BY rowid').all()).toEqual([{ question: '用哪个？', choice: '甲', decided_by: 'user' }, { question: '顺序？', choice: '随便', decided_by: 'user' }])
    })

    test('refused: nothing chosen, unknown ask, answered before, an option of an older report text', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        expect((await t.answer(ask!.id, {})).status).toBe(400)
        expect((await t.answer(ask!.id, { note: '  ' })).status).toBe(400)
        expect((await t.answer('inbox:nope', { note: 'x' })).status).toBe(404)
        expect((await t.answer(`report:R1:${'0'.repeat(16)}`, { note: 'x' })).status).toBe(404)
        expect((await t.answer('report:R1:1', { note: 'x' })).status).toBe(404)
        t.db.query('UPDATE reports SET markdown = ?, updated_at = updated_at + 1').run(DECIDE('删掉哪个？', '甲', '乙'))
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id })).status).toBe(404)
        const [now] = await t.asks()
        expect((await t.answer(now!.id, { optionId: now!.options[0]!.id })).status).toBe(200)
        expect((await t.answer(now!.id, { optionId: now!.options[1]!.id })).status).toBe(409)
    })

    test('the same requestId twice: one answer, one message', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        const n = t.queued(t.item.lineId).length
        for (let i = 0; i < 2; i++) expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id }, 'same')).body).toEqual({ ok: true })
        expect(t.queued(t.item.lineId)).toHaveLength(n + 1)
        expect((await t.answer(ask!.id, { optionId: ask!.options[1]!.id }, 'same')).status).toBe(409)
    })

    test('a claim left by a process that died does not block its request id', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id }, 'q')
        t.db.query('DELETE FROM report_ask_answers').run()
        t.db.query("UPDATE line_commands SET result_json = NULL WHERE request_id = 'desk:q'").run()
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id }, 'q')).body).toEqual({ ok: true })
        expect(await t.asks()).toEqual([])
    })

    test('a crash while writing leaves nothing; the same request works afterwards', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        t.db.exec("CREATE TRIGGER boom BEFORE INSERT ON decision_records BEGIN SELECT RAISE(ABORT, 'disk full'); END")
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id }, 'q')).status).toBe(500)
        expect((await t.asks()).map((a) => a.id)).toEqual([ask!.id])
        t.db.exec('DROP TRIGGER boom')
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id }, 'q')).status).toBe(200)
    })

    test('a paused line keeps the answer and starts no session', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        await t.s.update({ kind: 'user' }, { requestId: 'p', lineId: t.item.lineId, action: 'pause' })
        t.db.query('UPDATE work_lines SET current_session_id = NULL WHERE id = ?').run(t.item.lineId)
        const spawns = t.runner.spawns.length
        const [ask] = await t.asks()
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id })).status).toBe(200)
        await t.app.tick()
        await t.s.drain()
        expect(t.last().status).toBe('pending')
        expect(t.runner.spawns).toHaveLength(spawns)
    })

    test('a frozen instance keeps the answer; it goes out after the freeze', async () => {
        const t = await withItem()
        // A root line hangs under no held main line: only the desk keeps it quiet.
        t.db.query('UPDATE work_lines SET parent_id = NULL, depth = 0, current_session_id = NULL WHERE id = ?').run(t.item.lineId)
        t.db.query("UPDATE line_queue SET status = 'completed'").run()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        t.freeze()
        const [ask] = await t.asks()
        const spawns = t.runner.spawns.length
        expect((await t.answer(ask!.id, { optionId: ask!.options[0]!.id })).status).toBe(200)
        t.clock.advance(RESEND_EVERY_MS)
        await t.app.tick()
        await t.s.drain()
        expect(t.runner.spawns).toHaveLength(spawns)
        expect(await t.asks()).toEqual([])
        t.thaw()
        t.clock.advance(RESEND_EVERY_MS)
        await t.app.tick()
        expect(t.queued(t.item.lineId).filter((q) => q.text.startsWith('《方案》'))).toHaveLength(1)
    })

    test('the item is closed: the answer goes to the main line of its employee', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        await t.s.update({ kind: 'user' }, { requestId: 'c', lineId: t.item.lineId, action: 'close' })
        const [ask] = await t.asks()
        await t.answer(ask!.id, { optionId: ask!.options[1]!.id })
        expect(t.last(t.mainId).text.split('\n')[0]).toBe('《方案》我定了：用哪个？ → 乙。')
    })
})

describe('the same question in the inbox and in a report', () => {
    async function both() {
        const t = await withItem()
        t.report('R1', '方案', [DECIDE('先看哪块？', '甲（推荐：少一步）', '乙', '丙'), DECIDE('别的？', 'x', 'y')].join('\n'), { sessionId: t.item.sessionId })
        const fromReport = (await t.asks())[0]!
        const inboxId = `inbox:${await t.askUser('先看哪块？\n两块都要三天', [{ id: 'a', label: '甲（代价：慢）' }, { id: 'b', label: '乙' }])}`
        return { ...t, fromReport, inboxId }
    }

    test('one entry, with the report and its reason; one answer closes both, and the line hears it once', async () => {
        const t = await both()
        const asks = await t.asks()
        expect(asks.map((a) => a.id)).toEqual([t.inboxId, expect.stringMatching(/^report:R1:/)])
        expect(asks[0]).toMatchObject({ reportId: 'R1', question: '先看哪块？', why: '两块都要三天\n推荐的理由：少一步', options: [{ id: 'a', recommended: true }, { id: 'b', recommended: false }] })
        const n = t.queued(t.item.lineId).length
        await t.answer(t.inboxId, { optionId: 'a' })
        await t.app.tick()
        expect((await t.asks()).map((a) => a.question)).toEqual(['别的？'])
        expect(t.queued(t.item.lineId)).toHaveLength(n + 1)
        // Taking it back by either id opens the one entry again.
        await t.reopen(t.fromReport.id)
        expect((await t.asks()).map((a) => a.id)).toEqual(asks.map((a) => a.id))
    })

    test('answered from the report page: the inbox item is the one that is answered', async () => {
        const t = await both()
        await t.answer(t.fromReport.id, { optionId: t.fromReport.options[1]!.id })
        await t.app.tick()
        expect(t.last().text).toContain('你的决定：乙（b）')
        expect((await t.asks()).map((a) => a.question)).toEqual(['别的？'])
        expect((await t.answer(t.fromReport.id, { note: '再来' })).status).toBe(409)
    })

    test('an option only the report has goes over as words', async () => {
        const t = await both()
        await t.answer(t.fromReport.id, { optionId: t.fromReport.options[2]!.id, note: '周五前' })
        await t.app.tick()
        expect(t.last().text).toContain('你的决定：丙。周五前')
    })

    test('not merged: another line, other options, or asked long before the report', async () => {
        const t = await withItem()
        const other = await t.openItem(t.mainId, '第二件')
        const ask = (options: unknown[], actor = t.item.actor) => t.app.mcp.call('ask_user', actor, { question: '先看哪块？', options, request_id: t.rid() })
        await ask([{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }])
        t.clock.advance(25 * 3600_000)
        t.report('R1', '方案', DECIDE('先看哪块？', '甲', '乙'), { sessionId: t.item.sessionId })
        await ask([{ id: 'a', label: '子' }, { id: 'b', label: '丑' }])
        await ask([{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], other.actor)
        expect(await t.asks()).toHaveLength(4)
    })
})

describe('an answer never lands on another question', () => {
    const setup = async (...blocks: string[]) => {
        const t = await withItem()
        t.report('R1', '方案', blocks.join('\n'), { sessionId: t.item.sessionId })
        const edit = (...next: string[]) => t.db.query('UPDATE reports SET markdown = ?, updated_at = updated_at + 1').run(next.join('\n'))
        return { ...t, edit }
    }
    const A = DECIDE('用哪张？', '甲', '乙')
    const B = DECIDE('先后？', '顺着', '倒着')

    test('two questions in the same words with other options, and one that is there twice', async () => {
        const t = await setup(A, DECIDE('用哪张？', '丙', '丁'), A)
        const asks = await t.asks()
        expect(new Set(asks.map((a) => a.id)).size).toBe(3)
        await t.answer(asks[1]!.id, { optionId: asks[1]!.options[0]!.id })
        expect(t.last().text).toBe('《方案》我定了：用哪张？ → 丙。')
        expect((await t.asks()).map((a) => a.id)).toEqual([asks[0]!.id, asks[2]!.id])
    })

    test('the options changed: the old id is refused, the new question is open although the old one was answered', async () => {
        const t = await setup(A)
        const [old] = await t.asks()
        await t.answer(old!.id, { optionId: old!.options[0]!.id })
        t.edit(DECIDE('用哪张？', '甲', '丙'))
        const [now] = await t.asks()
        expect(now!.options.map((o) => o.label)).toEqual(['甲', '丙'])
        expect((await t.answer(old!.id, { note: '甲' })).status).toBe(404)
        // The answer that was given can still be taken back by its own id; the new question stays as it is.
        expect((await t.reopen(old!.id)).status).toBe(200)
        expect((await t.reopen(old!.id)).status).toBe(404)
        expect((await t.asks()).map((a) => a.id)).toEqual([now!.id])
    })

    test('a question was put in front after the page loaded: the answer still goes to the one that was shown', async () => {
        const t = await setup(A)
        const [shown] = await t.asks()
        t.edit(B, A)
        await t.answer(shown!.id, { optionId: shown!.options[1]!.id })
        expect(t.last().text).toBe('《方案》我定了：用哪张？ → 乙。')
        expect((await t.asks()).map((a) => a.question)).toEqual(['先后？'])
    })

    test('two questions changed places: taking back and 以后别问我 hit the right one', async () => {
        const t = await setup(A, DECIDE('先后？', '顺着（推荐）', '倒着'))
        const [a, b] = await t.asks()
        await t.answer(a!.id, { optionId: a!.options[0]!.id })
        t.edit(DECIDE('先后？', '倒着', '顺着（推荐）'), A)
        await t.reopen(a!.id)
        expect((await t.asks()).map((x) => x.id)).toEqual([b!.id, a!.id])
        const res = await t.http('POST', `/asks/${encodeURIComponent(b!.id)}/mute`, { requestId: t.rid() })
        expect(res.body.rule).toContain('先后')
        expect(t.last().text).toBe('《方案》我定了：先后？ → 顺着。')
        expect((await t.http('POST', `/asks/report:R1:${'0'.repeat(16)}/mute`, { requestId: t.rid() })).status).toBe(404)
    })

    test('signs count: A+ is not A-', async () => {
        const t = await setup(DECIDE('选？', 'A+', 'B'), DECIDE('选？', 'A-', 'B'))
        const [one, two] = await t.asks()
        expect(one!.id).not.toBe(two!.id)
        expect((await t.answer(two!.id, { optionId: one!.options[0]!.id })).status).toBe(409)
    })
})

describe('askReopen', () => {
    test('report, not read yet: the message is taken back and nothing else is said', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id })
        const n = t.queued(t.item.lineId).length
        expect((await t.reopen(ask!.id)).body).toEqual({ ok: true })
        expect(t.queued(t.item.lineId)).toHaveLength(n)
        expect(t.last().status).toBe('canceled')
        expect((await t.asks()).map((a) => a.id)).toEqual([ask!.id])
        expect((await t.answer(ask!.id, { optionId: ask!.options[1]!.id })).status).toBe(200)
        expect(t.last()).toEqual({ text: '《方案》我定了：用哪个？ → 乙。', status: 'pending' })
    })

    test('report, read already: the line gets a take-back message, once', async () => {
        const t = await withItem()
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id })
        t.db.query("UPDATE line_queue SET status = 'completed'").run()
        await t.reopen(ask!.id, 'back')
        await t.reopen(ask!.id, 'back')
        expect(t.queued(t.item.lineId).filter((q) => q.text.startsWith('撤回'))).toEqual([{ text: '撤回：《方案》「用哪个？」我刚才的决定先不算。先别按它做，等我重新定。', status: 'pending' }])
    })

    test('while frozen, an employee who is let go already gets the answer at once', async () => {
        const t = await withItem()
        t.db.query('UPDATE work_lines SET parent_id = NULL, depth = 0 WHERE id = ?').run(t.item.lineId)
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        t.freeze()
        const [ask] = await t.asks(), n = t.queued(t.item.lineId).length
        ;(t.kernel.flags as { trialFrozenExcept?: string[] }).trialFrozenExcept = ['emp1']
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id })
        expect(t.queued(t.item.lineId).slice(n).map((q) => q.text)).toEqual(['《方案》我定了：用哪个？ → 甲。'])
    })

    test('while frozen, an employee who is not let go still waits; another one being let go changes nothing', async () => {
        const t = await withItem()
        t.db.query('UPDATE work_lines SET parent_id = NULL, depth = 0 WHERE id = ?').run(t.item.lineId)
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        t.freeze()
        const [ask] = await t.asks(), n = t.queued(t.item.lineId).length
        ;(t.kernel.flags as { trialFrozenExcept?: string[] }).trialFrozenExcept = ['someone-else']
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id })
        await t.app.tick()
        expect(t.queued(t.item.lineId)).toHaveLength(n)
    })

    test('taken back while frozen: the line hears it after the freeze, before the new answer', async () => {
        const t = await withItem()
        t.db.query('UPDATE work_lines SET parent_id = NULL, depth = 0 WHERE id = ?').run(t.item.lineId)
        t.report('R1', '方案', DECIDE('用哪个？', '甲', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        await t.answer(ask!.id, { optionId: ask!.options[0]!.id })
        t.db.query("UPDATE line_queue SET status = 'completed'").run()
        t.freeze()
        const n = t.queued(t.item.lineId).length
        await t.reopen(ask!.id)
        await t.answer(ask!.id, { optionId: ask!.options[1]!.id })
        await t.app.tick()
        expect(t.queued(t.item.lineId)).toHaveLength(n)
        t.thaw()
        t.clock.advance(RESEND_EVERY_MS)
        await t.app.tick()
        expect(t.queued(t.item.lineId).slice(n).map((q) => q.text)).toEqual(['撤回：《方案》「用哪个？」我刚才的决定先不算。先别按它做，等我重新定。', '《方案》我定了：用哪个？ → 乙。'])
    })

    test('inbox: before and after the line got it', async () => {
        const t = await withItem()
        const id = `inbox:${await t.askUser()}`
        await t.answer(id, { optionId: 'a' })
        await t.reopen(id) // still in the outbox
        await t.app.tick()
        expect(t.queued(t.item.lineId).filter((q) => q.text.includes('[decision]'))).toEqual([])
        await t.answer(id, { optionId: 'a' })
        await t.app.tick()
        await t.reopen(id) // in the queue
        expect(t.last().status).toBe('canceled')
        await t.answer(id, { optionId: 'b' })
        await t.app.tick()
        t.db.query("UPDATE line_queue SET status = 'completed' WHERE status = 'pending'").run()
        await t.reopen(id) // read
        expect(t.last().text).toBe('撤回：「先看哪块？」我刚才的决定先不算。先别按它做，等我重新定。')
        expect((await t.asks()).map((a) => a.id)).toEqual([id])
    })

    test('an open ask stays open; an unknown one is 404', async () => {
        const t = await withItem()
        expect((await t.reopen(`inbox:${await t.askUser()}`)).status).toBe(200)
        expect((await t.reopen('inbox:nope')).status).toBe(404)
    })
})

describe('askOfItem: every question of one item, also from the old system', () => {
    const ofItem = async (t: Awaited<ReturnType<typeof withItem>>, lineId: string, reports = '') => (await t.http('GET', `/items/${lineId}/asks${reports ? `?reports=${reports}` : ''}`)).body.items as { id: string; question: string; answer: string | null; old: boolean; reportId: string }[]
    const old = (t: Awaited<ReturnType<typeof withItem>>, id: string, lineId: string) => t.db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, report_id, source_ref, created_at) VALUES (?, 'default', ?, 'report', 'x', ?, ?, 1)").run(`d-${id}`, lineId, id, `v1:reports:${id}`)

    test('a moved report shows its questions here, takes an answer, and takes it back; the list of open ones never has it', async () => {
        const t = await withItem()
        t.report('OLD', '旧报告', DECIDE('还选吗？', '选（推荐）', '不选'))
        old(t, 'OLD', t.item.lineId)
        const [ask] = await ofItem(t, t.item.lineId)
        expect(ask).toMatchObject({ question: '还选吗？', answer: null, old: true, reportId: 'OLD' })
        expect(await t.asks()).toEqual([])
        const pick = (ask as unknown as { options: { id: string }[] }).options[1]!.id
        expect((await t.answer(ask!.id, { optionId: pick })).body).toEqual({ ok: true })
        expect((await ofItem(t, t.item.lineId))[0]!.answer).toBe('不选')
        expect((await t.reopen(ask!.id)).body).toEqual({ ok: true })
        expect((await ofItem(t, t.item.lineId))[0]!.answer).toBeNull()
        expect(await t.asks()).toEqual([])
    })

    test('a question asked twice shows once, with the answer of the inbox in words', async () => {
        const t = await withItem()
        const id = await t.askUser('先看哪块？')
        t.report('R1', '方案', DECIDE('先看哪块？', '甲（推荐）', '乙'), { sessionId: t.item.sessionId, deliver: false } as never)
        const [ask] = await ofItem(t, t.item.lineId, 'R1')
        expect(ask).toMatchObject({ id: `inbox:${id}`, answer: null, old: false })
        await t.answer(ask!.id, { optionId: 'b' })
        expect((await ofItem(t, t.item.lineId, 'R1'))[0]!.answer).toBe('乙')
    })

    test('the main line of an employee does not collect the reports of everything they ever did', async () => {
        const t = await withItem()
        t.report('OLD', '旧报告', DECIDE('还选吗？', '选', '不选'))
        old(t, 'OLD', t.mainId)
        expect(await ofItem(t, t.mainId)).toEqual([])
        expect((await ofItem(t, t.mainId, 'OLD')).map((a) => a.question)).toEqual(['还选吗？'])
    })
})
