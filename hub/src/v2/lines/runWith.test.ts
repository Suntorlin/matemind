/** What one item runs with, and who may wake a colleague. */
import { describe, expect, test } from 'bun:test'
import { runWithOf } from '../plan/route'
import { modelList } from './models'
import { linesHarness } from './testkit'
import { TALK_ROUNDS } from './talk'

const user = { kind: 'user' } as const
async function app(flags: Record<string, unknown> = {}) {
    const h = await linesHarness()
    h.db.exec(`CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, name TEXT, directory TEXT, model TEXT, timezone TEXT, machine_id TEXT)`)
    for (const id of ['A', 'B']) h.db.query('INSERT INTO employees (id, name, model) VALUES (?, ?, ?)').run(id, id, 'sonnet')
    Object.assign(h.kernel.flags, flags)
    await h.s.ensureEmployeeMainLines([{ id: 'A', createdAt: 1 }, { id: 'B', createdAt: 2 }])
    const main = (e: string) => h.s.store.slotLine('default', e, 'main')!
    let n = 0
    const settle = async () => { for (let i = 0; i < 3; i++) { await h.s.tick(); await h.s.drain() } }
    const open = async (placement?: object) => { const { lineId } = await h.s.open(user, { kind: 'clone', requestId: `o${n++}`, parentId: main('A'), upstream: 'user', employeeId: 'A', title: 't', brief: 't', message: { text: 't' }, placement: placement as never }); await settle(); return lineId }
    const say = async (lineId: string, text = 'go on') => { await h.s.post(user, { requestId: `p${n++}`, to: [lineId], kind: 'message', text, workLineId: lineId }); await settle() }
    const set = (lineId: string, set: object) => h.s.update(user, { requestId: `s${n++}`, lineId, action: 'set', set })
    const done = async (lineId: string) => { const sid = h.s.line(lineId)!.current_session_id!, r = h.runner.lastRound(sid); h.runner.session(sid).presence = 'idle'; await h.s.onReady({ sessionId: sid as never, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: 'x' } as never); await settle() }
    const runs = (lineId: string) => { const p = h.s.effectivePlacement(lineId); return [p.model, p.effort] }
    return { h, main, open, say, set, done, runs, settle, as: (l: string) => h.s.actorForSession(h.s.line(l)!.current_session_id!)! }
}

describe('model and thinking level of one item', () => {
    test('set at the start; without it, as its employee', async () => {
        const t = await app()
        expect(t.runs(await t.open())).toEqual(['claude-sonnet-5-5', undefined])
        expect(t.runs(await t.open({ model: 'opus', effort: 'max' }))).toEqual(['claude-opus-5-6', 'max'])
    })
    test('changed while it works: the work is not broken off; the next words start another session with it, once', async () => {
        const t = await app(), id = await t.open(), first = t.h.s.line(id)!.current_session_id
        await t.set(id, { model: 'opus' })
        await t.settle()
        expect(t.h.s.line(id)!.current_session_id).toBe(first)
        await t.done(id)
        expect(t.h.s.line(id)!.current_session_id).toBe(first) // no words, no new session
        await t.say(id)
        const second = t.h.s.line(id)!.current_session_id
        expect(second).toBeTruthy()
        expect(second).not.toBe(first)
        expect(t.runs(id)).toEqual(['claude-opus-5-6', undefined])
        await t.done(id); await t.say(id)
        expect(t.h.s.line(id)!.current_session_id).toBe(second)
        await t.done(id)
        await t.set(id, { model: null, effort: 'low' })
        expect(t.runs(id)).toEqual(['claude-sonnet-5-5', 'low'])
    })
    test('an employee gives its clone another model', async () => {
        const t = await app(), id = await t.open()
        const { lineId } = await t.h.s.open(t.as(id), { kind: 'clone', requestId: 'c', title: 'look up', brief: 'look up', message: { text: 'look up' }, placement: { model: 'haiku' } as never })
        await t.settle()
        expect(t.runs(lineId)).toEqual(['claude-haiku-5-5', undefined])
        expect(t.h.s.line(lineId)!.current_session_id).toBeTruthy()
    })
})

describe('MATEMIND_LINES_AUTOSPAWN_DISABLED and colleagues', () => {
    test('an ask wakes the one who is asked, though it had no session; a tell and a notice do not', async () => {
        const t = await app({ linesAutospawnDisabled: true }), id = await t.open()
        await t.h.u.tell(t.as(id), { requestId: 'tell', to: 'employee/B', text: 'for your information' }); await t.settle()
        expect(t.h.s.line(t.main('B'))!.current_session_id).toBeNull()
        await t.h.u.ask(t.as(id), { requestId: 'ask', to: 'employee/B', text: 'one or two buttons?' }); await t.settle()
        expect(t.h.s.line(t.main('B'))!.current_session_id).toBeTruthy()
    })

    test('two colleagues who wake each other with asks stop at the talk limit: nothing past it is queued, so nothing past it wakes anybody', async () => {
        const t = await app({ linesAutospawnDisabled: true }), id = await t.open()
        await t.say(t.main('B'))
        let accepted = 0, refused = 0
        for (let i = 0; i < 10; i++) {
            const [from, to] = i % 2 === 0 ? [id, 'employee/B'] : [t.main('B'), `line/${id}`]
            try { await t.h.u.ask(t.as(from), { requestId: `loop${i}`, to, text: `第 ${i} 问` }); accepted++ } catch (e) { if ((e as { code?: string }).code !== 'rate_limited') throw e; refused++ }
            await t.settle()
        }
        expect(accepted).toBe(TALK_ROUNDS)
        expect(refused).toBe(10 - TALK_ROUNDS)
        expect(t.h.db.query<{ n: number }, []>(`SELECT count(*) AS n FROM line_queue WHERE kind = 'ask'`).get()!.n).toBe(TALK_ROUNDS)
    })
})

describe('modelList', () => {
    test('what sessions really ran on: a new one joins the list, and 默认 is what work without a choice is started with', async () => {
        const t = await app(), plain = await t.open(), picked = await t.open({ model: 'haiku' })
        t.h.db.exec('UPDATE employees SET model = NULL; CREATE TABLE messages (id TEXT, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)')
        const ran = (l: string, model: string) => t.h.db.query('INSERT INTO messages VALUES (?, ?, ?, 1, 1)').run(l, t.h.s.line(l)!.current_session_id, JSON.stringify({ role: 'agent', content: { data: { type: 'assistant', message: { model, content: [] } } } }))
        ran(plain, 'claude-opus-5-5'); ran(picked, 'claude-haiku-6-0')
        const list = modelList(t.h.s, t.h.clock.now())
        expect(list.default).toBe('claude-opus-5-6')
        expect(t.runs(plain)[0]).toBe('claude-opus-5-6')
        expect(list.items.map((m) => m.id).slice(0, 3)).toEqual(['claude-haiku-6-0', 'claude-opus-5-6', 'claude-opus-5-5'])
        expect(list.items.filter((m) => m.id === 'claude-opus-5-5')).toHaveLength(1)
    })
})

describe('runWithOf', () => {
    test('says it in words', () => {
        const of = (t: string) => runWithOf(t)
        expect(of('这件用 Opus，多想一会')).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh' })
        expect(of('换成 haiku 做，不用多想')).toEqual({ model: 'claude-haiku-5-5', effort: 'low' })
        expect(of('用 Opus 5.5 写一版')).toEqual({ model: 'claude-opus-5-5' })
        expect(of('用 Opus 9.9 写一版')).toEqual({ model: 'claude-opus-5-6' })
        expect(of('用 Opus 5.6 写一版')).toEqual({ model: 'claude-opus-5-6' })
        expect(of('用fable，思考拉满')).toEqual({ model: 'claude-fable-5-2', effort: 'max' })
        for (const t of ['写一篇介绍 Opus 的文章', '用 Opus 写的那篇改短', '把首页的按钮改大', '我想要一个新首页']) expect(of(t)).toBeUndefined()
    })
})
