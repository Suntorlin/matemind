import type { Scenario } from '../lib/scenario'
import { twoMains, execOf } from './_helpers'

/**
 * 15. Two ticks and one post try to claim the same session at the same time.
 * At any moment the session has at most one active round.
 * Mutant that must fail: no-gate.
 */
export const scenario: Scenario = {
    id: 15,
    title: '并发认领同一会话',
    verifies: '两个 tick 和一次 post 同时认领同一个会话，任何时刻最多一个活动轮次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        const sid = await d.sessionOf(B)

        // Two pending messages from different scopes, so they cannot share one round.
        await d.holdOutbox(true)
        await d.post(A, B, 'message', 'm15a')
        await d.post('user', B, 'message', 'm15b')

        // Race: two scheduler passes and one more post land together.
        await Promise.all([d.tick(), d.tick(), d.post(A, B, 'message', 'm15c')])
        ctx.expect('one active round after the race', activeOn(await d.hubState(), sid) <= 1)

        // Keep racing while rounds finish one by one.
        for (let i = 0; i < 6; i++) {
            await Promise.all([d.tick(), d.tick(), d.step()])
            await d.flushOne()
            const n = activeOn(await d.hubState(), sid)
            ctx.expect(`at most one active round (pass ${i})`, n <= 1, `active=${n}`)
        }

        await d.holdOutbox(false)
        await d.flush()
        await d.settle()
        const runner = await d.ledgers.readExec()
        ctx.expect('runner saw no overlapping rounds', runner.filter((e) => e.ev === 'overlap').length === 0)
        for (const m of ['m15a', 'm15b', 'm15c']) {
            ctx.expect(`${m} started once`, (await execOf(d, m, 'start')) === 1)
        }
    },
}

function activeOn(state: { activeRounds: { session_id: string }[] }, sid: string): number {
    return state.activeRounds.filter((r) => r.session_id === sid).length
}
