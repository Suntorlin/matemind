/**
 * Identity in the system prompt: a session that did not start
 * through this hub's spawn (account switch, resume: a new CLI process; a hub restart) gets it with its first round,
 * once. A session the scheduler spawned got it at spawn and does not get it again.
 */
import { describe, expect, test } from 'bun:test'
import { PUBLIC_SHARES_NOTE } from '../kernel/flags'
import { linesHarness } from './testkit'

describe('the start system prompt reaches every session', () => {
    test('a session not spawned here: with its first round only; a spawned one: never on a round', async () => {
        const h = await linesHarness()
        h.kernel.startPrompt = { render: async (lineId: string) => `你是员工（${lineId}）` } as never
        const main = h.runner.add() // a session that exists outside a spawn, as after an account switch or a resume
        await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const mainLine = (M as { lineId: string }).lineId
        for (const [i, text] of ['one', 'two'].entries()) {
            await h.s.post({ kind: 'user' }, { requestId: `u${i}`, to: [mainLine], kind: 'message', text, workLineId: mainLine })
            await h.s.drain()
            await h.turn(main.id)
        }
        expect(h.runner.injectPrompts.get(main.id)).toEqual([`${PUBLIC_SHARES_NOTE}\n\n你是员工（${mainLine}）`, ''])

        const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const cs = h.s.line(clone.lineId)!.current_session_id!
        expect(h.runner.spawns.at(-1)!.systemPrompt).toContain('你是员工')
        await h.turn(cs)
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'more', workLineId: clone.lineId })
        await h.s.drain()
        expect((h.runner.injectPrompts.get(cs) ?? []).every((p) => p === '')).toBe(true)
    })

    test('a round sent once more carries it again: the first time it may have reached nobody', async () => {
        const h = await linesHarness()
        h.kernel.startPrompt = { render: async () => '你是员工' } as never
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const mainLine = (h.s.actorForSession(main.id) as { lineId: string }).lineId
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [mainLine], kind: 'message', text: 'one', workLineId: mainLine })
        await h.s.drain()
        h.clock.advance(26_000)
        await h.s.tick()
        const text = `${PUBLIC_SHARES_NOTE}\n\n你是员工`
        expect(h.runner.injectPrompts.get(main.id)).toEqual([text, text])
    })

    test('a hub restart: a session that has its rules is left alone, also when they changed; one with other plugins, without rules, or with the messages of an earlier session gets them', async () => {
        const h = await linesHarness()
        let rules = '规矩一', key = 'dispatch:1'
        h.kernel.startPrompt = { render: async () => rules } as never
        h.kernel.linePlugins = { meta: () => ({ key, limits: [], remind: [], readOnly: false }), start: () => [] } as never
        h.db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER, metadata TEXT); CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)')
        const main = h.runner.add()
        await h.u.ensureEmployeeMain('E', main.id)
        const mainLine = (h.s.actorForSession(main.id) as { lineId: string }).lineId
        let n = 0
        const row = (meta: object, at: number, role = 'user') => h.db.query('INSERT INTO messages (session_id, content, created_at, seq) VALUES (?, ?, ?, ?)').run(main.id, JSON.stringify({ role, content: { type: 'text', text: 'x' }, meta }), at, ++n)
        /** What the first round of a hub that knows nothing of this session carries. */
        const afterRestart = async () => {
            ;(h.s as unknown as { updates: { known: Map<string, unknown> } }).updates.known.clear()
            const before = h.runner.injectPrompts.get(main.id)?.length ?? 0
            await h.s.post({ kind: 'user' }, { requestId: `r${++n}`, to: [mainLine], kind: 'message', text: 'go', workLineId: mainLine })
            await h.s.drain()
            await h.turn(main.id)
            return h.runner.injectPrompts.get(main.id)!.slice(before)
        }
        const full = () => [`${PUBLIC_SHARES_NOTE}\n\n${rules}`]
        const t = h.clock.now()
        h.db.query('INSERT INTO sessions VALUES (?, ?, ?)').run(main.id, t - 1000, '{"flavor":"claude"}')
        // Moved in from the session before an account switch: this process never saw it.
        row({ appendSystemPrompt: '规矩一', linePlugins: { key } }, t - 5000)
        expect(await afterRestart()).toEqual(full())
        // It only talks about the words.
        row({ note: 'x', linePlugins: { key } }, t - 900, 'agent')
        expect(await afterRestart()).toEqual(full())
        row({ source: 'status-pack', appendSystemPrompt: '规矩一' }, t - 800)
        row({ round: {}, linePlugins: { key: `${key}|schedule` } }, t - 700)
        rules = '规矩二'
        expect(await afterRestart()).toEqual([''])
        key = 'dispatch:2'
        expect(await afterRestart()).toEqual(full())
    })
})
