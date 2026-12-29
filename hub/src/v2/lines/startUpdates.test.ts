/** When an open conversation hears of a change in the rules: at once with the round, or once in the night. */
import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { lastRenewal, StartUpdates } from './startUpdates'
import { GONE_HEAD, NEWS_HEAD } from './told'

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
function world(agent = 'claude') {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER, metadata TEXT); CREATE TABLE messages (session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)')
    const w = { now: at(27, 10), text: '规矩一', news: { added: [] as string[], gone: [] as string[] }, asked: [] as { had: string; since: number }[], renders: 0, breaks: false }
    const make = () => new StartUpdates(db, {
        render: async (_, preview) => { if (!preview) w.renders++; return w.text },
        news: async (_, had, since) => { if (w.breaks) throw new Error('x'); w.asked.push({ had, since }); return { added: w.news.added.filter((r) => !had.includes(r)), gone: w.news.gone.filter((r) => !had.includes(`${GONE_HEAD}\n- ${r}`)) } },
    }, () => w.now, 4)
    let u = make(), n = 0, seq = 0
    db.query('INSERT INTO sessions VALUES (?, ?, ?)').run('s', w.now, JSON.stringify({ flavor: agent }))
    /** One round, stored as the session layer does. lost: it did not go out. */
    const round = async (o: { again?: boolean; id?: string; key?: string; lost?: boolean } = {}) => {
        const roundId = o.id ?? `r${++n}`, key = o.key ?? 'k'
        const got = await u.forRound({ sessionId: 's', lineId: 'l', roundId, agent: 'claude', key, again: o.again ?? false })
        if (!o.lost) {
            db.query('INSERT INTO messages VALUES (?, ?, ?, ?)').run('s', JSON.stringify({ role: 'user', content: { text: `说的话${got.note}` }, meta: { round: { roundId }, linePlugins: { key }, ...(got.systemPrompt ? { appendSystemPrompt: got.systemPrompt } : {}) } }), w.now, ++seq)
            got.sent()
        }
        return { start: got.systemPrompt, note: got.note }
    }
    return { w, round, restart: () => { u = make() }, began: () => u.began('s', 'k', w.text, agent) }
}
const NONE = { start: '', note: '' }

describe('a change in the rules, for a conversation that is open', () => {
    test('nothing changed: nothing goes out, day after day, also after a restart of the hub', async () => {
        const { w, round, restart, began } = world()
        began()
        expect(await round()).toEqual(NONE)
        // It has the start on record once its first message is there.
        w.now = at(27, 11); expect((await round({ key: 'k2' })).start).toBe('规矩一')
        for (const day of [28, 29]) { w.now = at(day, 9); restart(); expect(await round({ key: 'k2' })).toEqual(NONE) }
        expect(w.renders).toBe(1)
    })
    test('a change that can wait: not on that day, however often the hub restarts; whole with the first round after 4:00, once', async () => {
        const { w, round, restart } = world()
        expect((await round()).start).toBe('规矩一')
        w.text = '规矩一，换个说法'
        for (const hour of [12, 18, 23]) { w.now = at(27, hour); restart(); expect(await round()).toEqual(NONE) }
        w.now = at(28, 3, 59); expect(await round()).toEqual(NONE)
        w.text = '又改了一次'
        w.now = at(28, 4, 1); expect(await round()).toEqual({ start: '又改了一次', note: '' })
        w.now = at(28, 9); restart(); expect(await round()).toEqual(NONE)
        expect(w.renders).toBe(2)
    })
    test('one that cannot wait: with the next round, under the words, once; the night brings the whole', async () => {
        const { w, round, restart } = world()
        await round()
        w.text = '规矩一\n花钱前先问'; w.news = { added: ['花钱前先问'], gone: ['积分不够自己补'] }
        w.now = at(27, 12)
        expect(await round()).toEqual({ start: '', note: `${NEWS_HEAD}\n- 花钱前先问\n${GONE_HEAD}\n- 积分不够自己补` })
        expect(await round()).toEqual(NONE)
        restart(); expect(await round()).toEqual(NONE)
        w.now = at(28, 8); expect((await round()).start).toBe('规矩一\n花钱前先问')
    })
    test('a round that did not go out, or is sent again, has it still', async () => {
        const { w, round, restart } = world()
        await round()
        w.news = { added: ['花钱前先问'], gone: [] }
        await round({ lost: true })
        expect((await round({ id: 'x' })).note).toContain('花钱前先问')
        expect(await round({ id: 'x', again: true })).toEqual({ start: '规矩一', note: `${NEWS_HEAD}\n- 花钱前先问` })
        restart(); expect((await round({ id: 'x', again: true })).note).toContain('花钱前先问')
        expect(await round()).toEqual(NONE)
        w.now = at(28, 8); w.text = '规矩二'
        await round({ lost: true })
        expect((await round()).start).toBe('规矩二')
    })
    test('Codex and Gemini keep their start: what cannot wait comes as lines, and in the night what is new in it, once', async () => {
        const { w, round, began, restart } = world('codex')
        w.text = '<matemind-rules>\n- 规矩一\n- 说话要客气'
        began()
        w.text = '<matemind-rules>\n### 另外\n- 说话要热情\n- 规矩一'; w.news = { added: ['花钱前先问'], gone: [] }
        expect(await round()).toEqual({ start: '', note: `${NEWS_HEAD}\n- 花钱前先问` })
        w.now = at(28, 9)
        expect(await round()).toEqual({ start: '', note: `${NEWS_HEAD}\n- 说话要热情` })
        expect(await round()).toEqual(NONE)
        // On record: what it began with, as the hub stores it.
        restart(); expect(await round()).toEqual(NONE)
    })
    test('too much for a few lines: Claude gets the whole at once', async () => {
        const many = world(); many.began()
        many.w.text = '规矩二'; many.w.news = { added: Array.from({ length: 60 }, (_, i) => `第 ${i} 条：不要删除第 ${i} 类文件，先问过用户再说，免得收不回来，这一句只是为了长一点`), gone: [] }
        const got = await many.round()
        expect(got.start).toBe('规矩二')
        expect(got.note.length).toBeLessThan(2_100)
    })
    test('the look at the rules fails: the words go all the same', async () => {
        const { w, round } = world()
        await round(); w.breaks = true
        expect(await round()).toEqual(NONE)
    })
    test('4:00 of this day, or of the day before', () => {
        expect(lastRenewal(at(28, 4), 4)).toBe(at(28, 4))
        expect(lastRenewal(at(28, 3, 59), 4)).toBe(at(27, 4))
    })
})
