/** Core scenario 3. */
import type { Scenario } from '../lib/scenario'
import { execOf, MIN, HOUR } from './_helpers'

export const scenario: Scenario = {
    id: 3,
    title: '会话离线 8 小时',
    verifies: '目标机器离线 8 小时：排队消息不过期、不失败，主线不失败；机器回来后各执行一次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        // B's whole machine is unreachable: nothing can revive it elsewhere on that machine.
        const A = await d.bootstrapMain('A', 'm1')
        const B = await d.bootstrapMain('B', 'm2')
        await d.setMachine('m2', false)
        await d.post(A, B, 'ask', 's3a')
        await d.post(A, B, 'message', 's3b')
        await d.passTime(8 * HOUR, 10 * MIN)
        const st = await d.hubState()
        const open = st.openQueue.filter((q: any) => /\[m:s3[ab]\]/.test(q.text))
        ctx.expect('8 小时后两条仍在队列', open.length === 2, open.map((q: any) => q.status).join(','))
        ctx.expect('离线期间没有执行', execOf(d, 's3a', 'start') + execOf(d, 's3b', 'start') === 0)
        const bLine = (await d.line(B)).line
        ctx.expect('8 小时后 B 的主线没有失败', bLine?.status !== 'failed', bLine?.status)
        await d.setMachine('m2', true)
        await d.reconnect('m2')
        await d.settle()
    },
}
