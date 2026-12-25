import type { Scenario } from '../lib/scenario'
import { execOf, resultsOf, MIN, HOUR } from './_helpers'

/**
 * 12. The CLI produced a side effect, then crashed; the work moves to another session.
 * No blind replay: the item goes to uncertain and the sender is notified.
 * Mutants that must fail: replay-after-tools, drop-on-unreachable.
 */
export const scenario: Scenario = {
    id: 12,
    title: '副作用后崩溃再换会话',
    verifies: '执行过工具后崩溃或换号，不盲目重放；进 uncertain，发送方收到通知',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        // B and C live on their own machines, so their failures do not take the sender down.
        const A = await d.bootstrapMain('A12', 'm1')
        const B = await d.bootstrapMain('B12', 'm2')

        // 12a quota hit after a tool ran; the runner switches account.
        const sid = await d.sessionOf(B)
        await d.setSession(sid, { mode: 'quota_after_tools' })
        await d.post(A, B, 'message', 'm12quota')
        // The runner switches the account by itself; the hub must not replay the round.
        await d.settle({ advanceMs: MIN })
        ctx.expect('12a account switched', (await d.sessionOf(B)) !== sid)
        ctx.expect('12a started once', (await execOf(d, 'm12quota', 'start')) === 1)
        ctx.expect('12a sender notified uncertain', (await resultsOf(d, 'm12quota', 'notice_uncertain')) >= 1)

        // 12b the CLI crashes mid-round after its side effect (kill -9): the session is gone for good.
        const sid2 = await d.sessionOf(B)
        await d.setSession(sid2, { mode: 'hang' })
        await d.post(A, B, 'message', 'm12crash')
        await d.tick()
        await d.step()
        ctx.expect('12b reached the runner', (await execOf(d, 'm12crash', 'start')) === 1)
        await d.setSession(sid2, { alive: false })
        // The runner reports what is alive; the crashed session is not in the list.
        await d.reconnect('m2')
        await d.settle({ advanceMs: MIN })
        ctx.expect('12b not replayed after the crash', (await execOf(d, 'm12crash', 'start')) === 1)
        ctx.expect('12b sender notified uncertain', (await resultsOf(d, 'm12crash', 'notice_uncertain')) >= 1)

        // 12c the machine dies mid-round and never comes back: after the 72-hour backstop, uncertain.
        const C = await d.bootstrapMain('C12', 'm3')
        await d.setSession(await d.sessionOf(C), { mode: 'hang' })
        await d.post(A, C, 'message', 'm12lost')
        await d.tick()
        await d.step()
        ctx.expect('12c reached the runner', (await execOf(d, 'm12lost', 'start')) === 1)
        await d.setMachine('m3', false)
        await d.passTime(73 * HOUR, 30 * MIN)
        ctx.expect('12c not replayed', (await execOf(d, 'm12lost', 'start')) === 1)
        ctx.expect('12c sender notified uncertain', (await resultsOf(d, 'm12lost', 'notice_uncertain')) >= 1)

        return { spec: { uncertain: ['m12quota', 'm12crash', 'm12lost'] } }
    },
}
