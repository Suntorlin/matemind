/** Core scenario 8. */
import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, resultsOf } from './_helpers'

export const scenario: Scenario = {
    id: 8,
    title: '额度耗尽后换号',
    verifies: '没执行工具就被拒：换号后用新 attempt 重发，只执行一次；执行过工具才撞额度：不自动重放，进 uncertain 并通知发送方',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        // 8a: refused before any tool
        await d.setSession(await d.sessionOf(B), { mode: 'quota_refuse' })
        await d.post(A, B, 'ask', 's8a')
        await d.settle()
        ctx.expect('8a 被拒记录 1 次', execOf(d, 's8a', 'refused') === 1)
        ctx.expect('8a 新会话执行 1 次', execOf(d, 's8a', 'start') === 1)
        // 8b: a tool ran, then the quota hit
        await d.setSession(await d.sessionOf(B), { mode: 'quota_after_tools' })
        await d.post(A, B, 'message', 's8b')
        await d.settle()
        ctx.expect('8b 没有自动重放', execOf(d, 's8b', 'start') === 1)
        ctx.expect('8b 发送方收到 uncertain 通知', resultsOf(d, 's8b', 'notice_uncertain') === 1)
        return { spec: { uncertain: ['s8b'] } }
    },
}
