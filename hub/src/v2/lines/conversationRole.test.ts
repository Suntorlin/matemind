import { describe, expect, test } from 'bun:test'
import { roundSource, toConversation } from './routes'
import { linesHarness } from './testkit'

/** role line only for a message another line sent (from = that line); the user's follow-up is role user. */
describe('conversation role of injected rounds', () => {
    test('a user follow-up → user (from null); a message from another line → line (from = its id); a notice → system', async () => {
        const h = await linesHarness()
        const main = h.runner.add()
        const ml = await h.u.ensureEmployeeMain('E', main.id)
        const M = h.s.actorForSession(main.id)!
        const clone = await h.u.spawnClone(M, { requestId: 'c', task: 'job' })
        await h.s.drain()
        const cs = h.s.line(clone.lineId)!.current_session_id!
        const asMessage = (roundId: string) => ({ id: roundId, session_id: cs, content: JSON.stringify({ role: 'user', content: { type: 'text', text: 'x' }, meta: { round: { roundId } } }), created_at: 1 })
        const view = (roundId: string) => toConversation(clone.lineId, asMessage(roundId), (r) => roundSource(h.db, r))

        // The brief: posted by the parent line → line, from the parent.
        const brief = h.runner.lastRound(cs)
        expect(view(brief.roundId)).toMatchObject({ role: 'line', from: ml })
        await h.turn(cs)

        // The user's follow-up into the clone.
        await h.s.post({ kind: 'user' }, { requestId: 'u', to: [clone.lineId], kind: 'message', text: 'and also this', workLineId: clone.lineId })
        await h.s.drain()
        const follow = h.runner.lastRound(cs)
        expect(view(follow.roundId)).toMatchObject({ role: 'user', from: null })
        await h.turn(cs)

        // A reminder from the system.
        await h.s.remind(clone.lineId, 'no progress', 'r1')
        await h.s.drain()
        const notice = h.runner.lastRound(cs)
        expect(view(notice.roundId)).toMatchObject({ role: 'system', from: null })

        // A plain user message (no round) stays user; agent stays agent.
        expect(toConversation(clone.lineId, { id: 'p', session_id: cs, content: JSON.stringify({ role: 'user', content: 'hi' }), created_at: 1 }).role).toBe('user')
        expect(toConversation(clone.lineId, { id: 'a', session_id: cs, content: JSON.stringify({ role: 'agent', content: 'ok' }), created_at: 1 }).role).toBe('agent')
    })
})
