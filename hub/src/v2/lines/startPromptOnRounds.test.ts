/**
 * Identity in the system prompt: a session that did not start
 * through this hub's spawn (account switch, resume: a new CLI process; a hub restart) gets it with its first round,
 * once. A session the scheduler spawned got it at spawn and does not get it again.
 */
import { describe, expect, test } from 'bun:test'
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
        expect(h.runner.injectPrompts.get(main.id)).toEqual([`你是员工（${mainLine}）`, ''])

        const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const cs = h.s.line(clone.lineId)!.current_session_id!
        expect(h.runner.spawns.at(-1)!.systemPrompt).toContain('你是员工')
        await h.turn(cs)
        await h.s.post(M, { requestId: 'w', to: [clone.lineId], kind: 'message', text: 'more', workLineId: clone.lineId })
        await h.s.drain()
        expect((h.runner.injectPrompts.get(cs) ?? []).every((p) => p === '')).toBe(true)
    })
})
