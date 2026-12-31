/** The user puts a thing aside (挂起) and then speaks in it, or answers it: the words go at once. */
import { describe, expect, test } from 'bun:test'
import { DECIDE, deskApp } from '../desk/testkit'
import { LineScheduler } from './scheduler'

const H = 3_600_000
async function world() {
    const t = await deskApp(), a = await t.employee('A', '橱窗编辑'), item = await t.item(a.mainId, '首图')
    const day = t.clock.now() + 72 * H
    let n = 0
    /** What 挂起 on a page does: the item leaves the list, and its line is held. */
    const aside = async (lineId = item.lineId) => {
        expect((await t.http('POST', '/item-marks', { lineIds: [lineId], snoozedUntil: day })).status).toBe(200)
        expect((await t.http('POST', `/lines/${lineId}/update`, { op: 'pause', reason: 'snooze', until: day, requestId: `z${n++}` })).status).toBe(200)
        t.clock.advance(1_000)
    }
    const holds = (lineId = item.lineId) => (t.db.query('SELECT reason FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL ORDER BY reason').all(lineId) as { reason: string }[]).map((h) => h.reason)
    const mark = (lineId = item.lineId) => (t.db.query('SELECT snoozed_until AS at FROM item_marks WHERE line_id = ?').get(lineId) as { at: number | null } | null)?.at ?? null
    /** Its session ends what it was at, so the next words can go. */
    const free = async (x = item) => { if (!t.runner.session(x.sessionId).rounds.length) await t.rt.sessionOnline(x.sessionId); const r = t.runner.lastRound(x.sessionId); await t.rt.roundReady({ sessionId: x.sessionId, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'm' }); await t.s.drain() }
    const got = (sid = item.sessionId) => t.runner.session(sid).rounds.flatMap((r) => r.items).map((i) => i.text.split('\n')[0]!)
    const say = (lineId: string, text: string) => t.http('POST', '/compose', { to: { kind: 'line', lineId }, text, requestId: `s${n++}` })
    return { t, a, item, aside, holds, mark, free, got, say }
}

describe('words of the user in a thing that is put aside', () => {
    test('said in it: it is not put aside any more, back on the list, and the words are read now', async () => {
        const w = await world()
        await w.free(); await w.aside()
        expect((await w.say(w.item.lineId, '换成第二张')).status).toBe(200)
        await w.t.s.drain()
        expect(w.holds()).toEqual([]); expect(w.mark()).toBeNull()
        expect(w.got()).toContain('换成第二张')
    })

    test('an answer to its report, and to its card: the same', async () => {
        const w = await world()
        w.t.report('r1', '首图三版', DECIDE('用哪张？', '第一张', '第二张'), { sessionId: w.item.sessionId })
        await w.free(); await w.aside()
        const ask = (await w.t.asks()).find((x) => x.question === '用哪张？')!
        expect((await w.t.http('POST', `/asks/${encodeURIComponent(ask.id)}/answer`, { optionId: ask.options[1]!.id, requestId: 'a1' })).status).toBe(200)
        await w.t.s.drain()
        expect(w.holds()).toEqual([]); expect(w.mark()).toBeNull()
        expect(w.got().some((x) => x.includes('用哪张？ → 第二张'))).toBe(true)

        await w.free(); await w.aside()
        const card = w.t.kernel.inbox.put({ kind: 'decision', title: '上线？', lineId: w.item.lineId as never, employeeId: 'A', dedupeKey: 'd1', payload: { question: '现在上线吗？', options: [{ id: 'a', label: '上线' }, { id: 'b', label: '先不上' }], source: `line:${w.item.lineId}` } } as never) as unknown as string
        const id = (w.t.db.query("SELECT id FROM inbox_items WHERE dedupe_key = 'd1'").get() as { id: string }).id
        void card
        expect((await w.t.http('POST', `/asks/${encodeURIComponent(`inbox:${id}`)}/answer`, { optionId: 'a', requestId: 'a2' })).status).toBe(200)
        const row = w.t.db.query("SELECT id, payload FROM outbox WHERE topic = 'inbox.answered'").get() as { id: string; payload: string }
        await w.t.kernel.outboxHandlers.find('inbox.answered')!(JSON.parse(row.payload), { id: row.id, attempt: 1 })
        w.t.clock.advance(1_000); await w.t.s.tick(); await w.t.s.drain()
        expect(w.holds()).toEqual([])
        expect(w.t.runner.lastRound(w.item.sessionId).items.at(-1)!.text).toContain('你的决定：上线')
    })

    test('said in a part of it: the item it belongs to is not put aside any more; a hold of the dialogue above stays', async () => {
        const w = await world()
        const part = await w.t.s.open(w.item.actor, { kind: 'clone', requestId: 'p', title: '小图', brief: '小图', message: { text: '小图' } } as never)
        await w.t.s.drain(); await w.aside()
        await w.t.s.update({ kind: 'user' }, { requestId: 'm', lineId: w.a.mainId, action: 'pause', reason: 'snooze', until: w.t.clock.now() + H })
        await w.say(part.lineId, '小图不要边框')
        expect(w.holds()).toEqual([]); expect(w.mark()).toBeNull()
        expect(w.holds(w.a.mainId)).toEqual(['snooze'])
    })

    test('it stays put aside for everything else: a colleague, its own helper, a notice, a schedule; and other holds stay', async () => {
        const w = await world(), b = await w.t.employee('B', '店面设计师'), B = w.t.s.actorForSession(b.session.id)!
        await w.free(); await w.aside()
        await w.t.rt.usages.tell(B, { requestId: 'b', to: `line/${w.item.lineId}`, text: '图好了' })
        await w.t.s.open({ kind: 'system', component: 'schedule' } as never, { kind: 'run_light', requestId: 'run', parentId: w.item.lineId, assigneeLineId: w.item.lineId, upstream: 'schedule', message: { text: '定时看一下' } } as never)
        w.t.clock.advance(60_000); await w.t.s.tick(); await w.t.s.drain()
        expect(w.holds()).toEqual(['snooze']); expect(w.mark()).not.toBeNull()
        expect(w.got()).not.toContain('图好了')
        await w.t.s.update({ kind: 'user' }, { requestId: 'u', lineId: w.item.lineId, action: 'pause', reason: 'user' })
        await w.say(w.item.lineId, '说一句')
        expect(w.holds()).toEqual(['user']) // the user paused it by hand: that is theirs to end
        expect(w.got()).not.toContain('说一句')
    })
})

describe('twice, at the same time, and over a restart', () => {
    test('the same words sent twice are one message; put aside again after them, it stays so', async () => {
        const w = await world()
        await w.aside()
        const once = () => w.t.http('POST', '/compose', { to: { kind: 'line', lineId: w.item.lineId }, text: '换第二张', requestId: 'same' })
        await Promise.all([once(), once()])
        expect(w.t.queued(w.item.lineId).filter((q) => q.text === '换第二张')).toHaveLength(1)
        expect(w.holds()).toEqual([])
        // They wait behind the running round. The user puts it aside once more, later than they spoke.
        w.t.clock.advance(1_000); await w.aside(); await w.t.s.tick()
        expect(w.holds()).toEqual(['snooze'])
        await once(); await w.t.s.tick() // a page that sends it a third time says nothing new
        expect(w.holds()).toEqual(['snooze'])
    })

    test('words that lay there since before this version, or before a restart: they go with the first tick', async () => {
        const w = await world()
        await w.free(); await w.aside()
        await w.say(w.item.lineId, '可以，贴到门口')
        // As an older version left it: the words wait, and the hold is still on.
        w.t.db.query("UPDATE line_queue SET status = 'pending', round_id = NULL WHERE text = '可以，贴到门口'").run()
        w.t.db.query("UPDATE line_rounds SET status = 'aborted' WHERE status IN ('claimed','sent','running')").run()
        w.t.db.query("UPDATE line_pause_holds SET released_at = NULL WHERE reason = 'snooze'").run()
        const s = new LineScheduler(w.t.kernel)
        w.t.rt.presence.set(w.item.sessionId, 'idle')
        w.t.clock.advance(1_000); await s.tick(); await s.drain()
        expect(w.holds()).toEqual([])
        expect(w.got().filter((x) => x === '可以，贴到门口')).toHaveLength(2) // the first is the one this test took back
    })
})
