/** The user writes to an employee straight in their dialogue: it stands with the items, and only for those words. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK, type Overview } from '@matemind/protocol/v2'
import { talkTitle } from './talks'
import { HOUR, MAIN, app } from './talks.testkit'

describe('the dialogue of an employee among the items', () => {
    test('one row an employee, named by the last words, where every item stands', async () => {
        const t = await app()
        expect(await t.items()).toEqual([])
        await t.say('昨天的单子找到了吗')
        expect(await t.row()).toMatchObject({ title: '昨天的单子找到了吗（和橱窗编辑的对话）', employeeId: 'V', standing: { place: 'doing' }, busy: true })
        expect(await t.counts()).toMatchObject({ running: 1 })
        await t.answer()
        expect(await t.row()).toMatchObject({ standing: { place: 'given', resultAt: t.clock.now() }, busy: false })
        expect(await t.counts()).toMatchObject({ running: 0, given: 1 })
        await t.say('那就先试一天')
        expect((await t.items()).map((i) => i.title)).toEqual(['那就先试一天（和橱窗编辑的对话）'])
        // As old as the employee: not given out on that day.
        expect(((await t.http('GET', '/overview')) as Overview).days.every((d) => d.added === 0)).toBe(true)
        await t.say('在吗', 'W')
        expect((await t.items()).map((i) => i.employeeId).sort()).toEqual(['V', 'W'])
    })

    test('answers to questions, colleagues, schedules and the system do not bring it up, and do not change it', async () => {
        const t = await app(), post = (actor: object, requestId: string, text: string, kind = 'message') => t.s.post(actor as never, { requestId, to: [MAIN], kind: kind as never, text, workLineId: MAIN })
        await post({ kind: 'user' }, 'ask:ra_1', '《报告》我定了：上线吗？ → 上线。')
        await post({ kind: 'user' }, 'ob_1', '撤回：刚才那条')
        await post({ kind: 'user' }, 'x1', '接不接？\n我定了：接')
        await post({ kind: 'user' }, 'x2', '[user] [decision] 上线')
        await post({ kind: 'system', name: 'lines' }, 'answered:1', '[decision] 上线')
        await t.settle()
        expect(await t.items()).toEqual([])
        await t.answer()
        // What Matemind wrote under the words is not theirs, whatever stands in it.
        await t.say(`再看一眼${BACKGROUND_MARK}之前：我定了：上线`)
        await t.answer()
        const was = await t.row()
        expect(was).toMatchObject({ standing: { place: 'given' } })
        await t.http('POST', '/item-marks', { lineIds: [MAIN], seen: was!.standing!.resultAt })
        expect(await t.row()).toMatchObject({ standing: { place: 'none', out: 'seen' } })
        // A colleague asks, and it works on that: nothing of the user's.
        await t.say('在吗', 'W')
        t.clock.advance(5000)
        const w = t.s.actorForSession(t.s.line('line-main-W')!.current_session_id!)!
        await t.s.post(w, { requestId: 'c1', to: [MAIN], kind: 'message', text: '帮我看一下', workLineId: 'line-main-W' }); await t.settle()
        expect(t.s.store.activeRoundForDest(MAIN)).toBeTruthy()
        expect(await t.row()).toEqual({ ...was!, standing: { place: 'none', out: 'seen' }, line: expect.anything() })
        await t.answer()
        expect(await t.row()).toMatchObject({ standing: { place: 'none', out: 'seen' }, lastActivityAt: was!.lastActivityAt })
    })

    test('what runs under the employee is on the list by itself and does not count here', async () => {
        const t = await app()
        await t.say('在吗'); await t.answer()
        const { lineId } = await t.http('POST', '/compose', { text: '写三条标题', attachmentIds: [], to: { kind: 'new_item', employeeId: 'V' }, requestId: 'n' }); await t.s.drain()
        expect(await t.row(lineId)).toMatchObject({ standing: { place: 'doing' } })
        expect(await t.row()).toMatchObject({ standing: { place: 'given' }, childCount: 0 })
        expect(await t.counts()).toMatchObject({ running: 1, given: 1 })
        // Its own page still has all of it.
        expect((await t.http('GET', `/items/${MAIN}`)).tree.children.map((c: { line: { id: string } }) => c.line.id)).toContain(lineId)
    })

    test('关闭 takes it off the list and nothing else; the next words bring it back, and it can be closed again', async () => {
        const t = await app()
        await t.say('在吗'); await t.answer()
        const { lineId } = await t.http('POST', '/compose', { text: '写三条标题', attachmentIds: [], to: { kind: 'new_item', employeeId: 'V' }, requestId: 'n' }); await t.s.drain()
        const session = t.s.line(MAIN)!.current_session_id
        for (const words of ['还在吗', '再说一句']) {
            t.clock.advance(1000)
            expect(await t.update({ op: 'close', cascade: true })).toMatchObject({ ok: true })
            expect(await t.row()).toMatchObject({ standing: { place: 'none', out: 'over' }, line: { status: 'running' } })
            expect(t.s.line(MAIN)).toMatchObject({ status: 'running', current_session_id: session })
            expect(t.s.line(lineId)!.status).toBe('running')
            await t.say(words)
            expect(await t.row()).toMatchObject({ standing: { place: 'doing' } })
            await t.answer()
        }
        await t.update({ op: 'close' }); await t.update({ op: 'reopen' })
        expect(await t.row()).toMatchObject({ standing: { place: 'given' } })
    })

    test('挂起 only takes it off the list: the employee is not stopped; it is given to nobody else', async () => {
        const t = await app()
        await t.say('在吗'); await t.answer()
        await t.update({ op: 'pause', reason: 'snooze' })
        expect(t.s.isPaused(MAIN)).toBe(false)
        expect(await t.http('POST', `/items/${MAIN}/assign`, { employeeId: 'W', requestId: 'a' })).toMatchObject({ ok: false, code: 'invalid_input' })
        await t.http('POST', '/item-marks', { lineIds: [MAIN], snoozedUntil: t.clock.now() + 48 * HOUR })
        expect(await t.row()).toMatchObject({ standing: { out: 'snoozed' } })
        t.clock.advance(48 * HOUR)
        expect(await t.row()).toMatchObject({ standing: { place: 'given' } })
        await t.http('POST', '/item-marks', { lineIds: [MAIN], snoozedUntil: t.clock.now() + 48 * HOUR })
        await t.say('还在吗')
        expect(await t.row()).toMatchObject({ standing: { place: 'doing' } })
        // The switch on the page of the employee does stop it.
        await t.update({ op: 'pause', reason: 'user' })
        expect(t.s.isPaused(MAIN)).toBe(true)
    })

    test('nobody goes on with it: put away at the time a clone that handed in is, by the same rule; an open question keeps it', async () => {
        const t = await app()
        await t.say('在吗'); await t.answer()
        t.clock.advance(24 * HOUR - 1)
        expect(await t.row()).toMatchObject({ standing: { place: 'given' } })
        t.clock.advance(1)
        expect(await t.row()).toMatchObject({ standing: { place: 'none', out: 'over' } })
        await t.v2.mcp.call('ask_user', t.s.actorForSession(t.s.line(MAIN)!.current_session_id!)!, { question: '用哪张图？', options: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }], request_id: 'q' })
        expect(await t.row()).toMatchObject({ standing: { place: 'ask' } })
        t.db.query("UPDATE inbox_items SET status = 'dismissed'").run()
        expect((await t.counts())?.given ?? 0).toBe(0)
        t.db.query("UPDATE monitor_rules SET enabled = 0 WHERE key = 'patrol.archive_idle_clone'").run()
        expect(await t.row()).toMatchObject({ standing: { place: 'given' } })
    })

    test('words that wait behind a colleague are no failed start; a round that hangs is told once', async () => {
        const t = await app()
        await t.say('在吗', 'W'); await t.say('在吗'); await t.answer()
        const w = t.s.actorForSession(t.s.line('line-main-W')!.current_session_id!)!
        await t.s.post(w, { requestId: 'c1', to: [MAIN], kind: 'message', text: '帮我看一下', workLineId: 'line-main-W' }); await t.settle()
        await t.say('那就先试一天')
        t.clock.advance(15 * 60_000)
        expect(await t.row()).toMatchObject({ standing: { place: 'doing' } })
        t.clock.advance(30 * 60_000)
        expect(await t.row()).toMatchObject({ standing: { place: 'stuck', stuck: { why: 'quiet', lineId: MAIN } } })
        t.db.query("INSERT INTO inbox_items (id, namespace, kind, title, line_id, employee_id, status, payload, created_at, updated_at) VALUES ('f', 'default', 'fault', '卡住', ?, 'V', 'open', '{\"ruleKey\":\"patrol.stuck\"}', 1, 1)").run(MAIN)
        expect(await t.counts()).toMatchObject({ stuck: 1 })
    })
})

test('the title: the words, without what the page put in front of them', async () => {
    const { db } = await app(), title = (text: string, id: string | null = 'V') => talkTitle(db, id, text)
    expect(title('关于报告「A：B（第二版）」：海报贴好了吗，今天要用')).toBe('海报贴好了吗，今天要用（和橱窗编辑的对话）')
    expect(title('《三张海报》「颜色对不对？」：这几张都行', 'W')).toBe('这几张都行（和 Cake Owner 的对话）')
    expect(title('https://x.test/a 这个看看')).toBe('这个看看（和橱窗编辑的对话）')
    expect(title('https://x.test/a\n\nAttachments:\n- a.png (1 KB) /tmp/a.png')).toBe('和橱窗编辑的对话')
    expect(title('好', 'gone')).toBe('好（和员工的对话）')
})
