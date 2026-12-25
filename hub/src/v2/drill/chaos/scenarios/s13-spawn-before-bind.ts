import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, MIN } from './_helpers'

/**
 * 13. spawn succeeded on the runner, then the hub was killed before it wrote the binding.
 * No two sessions work the same line; the orphan is claimed or stopped.
 * Same-machine case is in s05 (5c); this is the cross-machine case, with the runner
 * of the other machine reconnecting late.
 */
export const scenario: Scenario = {
    id: 13,
    title: 'spawn 成功但绑定前 hub 被杀（跨机器）',
    verifies: '另一台机器上起好的会话在 hub 重启后被认领或停掉，没有两个会话同时干活，brief 只执行一次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A } = await twoMains(d)

        // Spawn may run inside line_open (eager dispatch) or in the next tick; either way the
        // caller retries with the same request id, so it can only get the same line back.
        const requestId = 'rq-13-open'
        await d.killpoint('spawn.bind', 'before_commit')
        await d.expectDeath('runner spawned on m2, hub died before binding', async () => {
            await d.openClone(A, 'm13', { machineId: 'm2', requestId })
            await d.tick()
        })
        const clone = (await d.openClone(A, 'm13', { machineId: 'm2', requestId })).lineId

        // m2 is away while the hub recovers, then reports its live sessions.
        await d.setMachine('m2', false)
        await d.passTime(2 * MIN, 5_000)
        await d.setMachine('m2', true)
        await d.reconnect('m2')
        await d.settle({ advanceMs: MIN })

        const alive = Object.values<{ id: string; lineId?: string; alive: boolean; archived: boolean }>((await d.runnerState()).sessions).filter(
            (s) => s.lineId === clone && s.alive && !s.archived,
        )
        ctx.expect('at most one live session for the clone', alive.length <= 1, `alive=${alive.length}`)
        const bound = (await d.hubState()).lines.find((l: any) => l.id === clone)?.current_session_id
        ctx.expect('the live session is the bound one', alive.length === 0 || alive[0]!.id === bound, `${alive[0]?.id} vs ${bound}`)
        ctx.expect('brief started once', (await execOf(d, 'm13', 'start')) === 1)
    },
}
