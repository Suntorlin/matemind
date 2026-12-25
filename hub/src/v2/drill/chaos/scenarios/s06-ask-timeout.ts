/** Core scenario 6. */
import type { Scenario } from '../lib/scenario'
import { resultsOf, MIN } from './_helpers'

export const scenario: Scenario = {
    id: 6,
    title: 'ask 超时',
    verifies: '到期只通知一次、不改线状态、不取消排队；迟到的回答照常交回并标「迟到」',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        // B's machine is unreachable, so the ask can only wait
        const A = await d.bootstrapMain('A', 'm1')
        const B = await d.bootstrapMain('B', 'm2')
        await d.setMachine('m2', false)
        const r = await d.post(A, B, 'ask', 's6', { deadlineMs: 30 * MIN })
        await d.passTime(25 * MIN, 5 * MIN)
        ctx.expect('到期前没有通知', resultsOf(d, 's6', 'notice_timeout') === 0)
        await d.passTime(60 * MIN, 5 * MIN)
        ctx.expect('到期通知 1 次', resultsOf(d, 's6', 'notice_timeout') === 1, `${resultsOf(d, 's6', 'notice_timeout')}`)
        const ask = (await d.line(r.lineId)).line
        ctx.expect('ask 线状态不变', ask?.status === 'running', ask?.status)
        const st = await d.hubState()
        ctx.expect('ask 仍在排队', st.openQueue.some((q: any) => q.text.includes('[m:s6]')))
        await d.setMachine('m2', true)
        await d.reconnect('m2')
        await d.settle()
        ctx.expect('迟到的回答标了「迟到」', resultsOf(d, 's6', 'late_result') === 1)
    },
}
