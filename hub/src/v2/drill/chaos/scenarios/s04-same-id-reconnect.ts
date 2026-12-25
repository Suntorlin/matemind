/** Core scenario 4. */
import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, MIN } from './_helpers'

export const scenario: Scenario = {
    id: 4,
    title: '同 id 重连',
    verifies: '会话断线后用同一个 id 回来：已收到的轮次不重跑，晚到的回执和 ready 能完成原轮次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        const sB = await d.sessionOf(B)
        // 4a: received, then disconnect before it runs; hub resends the same roundId while unreachable
        await d.post(A, B, 'ask', 's4a')
        await d.tick()
        await d.setSession(sB, { online: false })
        await d.passTime(5 * MIN, 10_000)
        await d.setSession(sB, { online: true })
        await d.reconnect('m1')
        await d.settle()
        ctx.expect('4a 只执行一次', execOf(d, 's4a', 'start') === 1)
        // 4b: running, ack and ready lost in transit while offline; comes back with the same id
        await d.post(A, B, 'ask', 's4b')
        await d.tick()
        await d.holdOutbox(true)
        await d.step()
        await d.setSession(sB, { online: false })
        await d.passTime(5 * MIN, 10_000)
        await d.setSession(sB, { online: true })
        await d.holdOutbox(false)
        await d.reconnect('m1')
        await d.settle()
        ctx.expect('4b 只执行一次', execOf(d, 's4b', 'start') === 1)
        // 4c: after reconnect the user types into the session directly; that ready has no round id
        //     and must not finish the round that is running
        await d.post(A, B, 'ask', 's4c')
        await d.tick()
        await d.step()
        await d.humanTurn(sB)
        await d.post(A, B, 'message', 's4d')
        await d.tick()
        await d.settle()
        ctx.expect('4c 人工直发的 ready 没有收尾别的轮次', execOf(d, 's4d', 'overlap') === 0)
        ctx.expect('会话 id 没变', (await d.sessionOf(B)) === sB)
    },
}
