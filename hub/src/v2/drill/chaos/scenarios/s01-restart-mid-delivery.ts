/** Core scenario 1. */
import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, resultsOf } from './_helpers'

export const scenario: Scenario = {
    id: 1,
    title: '投递途中重启 hub',
    verifies: '在占位、发送、回执、写结果 4 个位置 kill -9 hub，重启后每条消息只执行一次，发送方收到结果',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        // 1a: dies inside the claim transaction (before commit): claim rolls back, item stays pending
        await d.killpoint('round.claim', 'before_commit')
        await d.dieDuring('round.claim:before_commit', () => d.post(A, B, 'ask', 's1a'), () => d.tick())
        await d.settle()
        ctx.expect('1a 占位前崩溃后照常送达', resultsOf(d, 's1a', 'result') === 1)

        // 1b: inject reached the CLI, hub dies before it records `sent` → recovery asks the CLI ledger
        await d.killpoint('round.send', 'before_commit')
        await d.dieDuring('round.send:before_commit', () => d.post(A, B, 'ask', 's1b'), () => d.tick())
        await d.settle()
        ctx.expect('1b 发出后未记账崩溃，不重发执行', execOf(d, 's1b', 'start') === 1)

        // 1c: external kill -9 while the session is running; ack and ready wait in the runner outbox
        await d.post(A, B, 'ask', 's1c')
        await d.tick()
        await d.holdOutbox(true)
        await d.step() // running + answer queued
        await d.step() // done, ready queued
        await d.killHub()
        await d.restartHub()
        await d.holdOutbox(false)
        await d.settle()
        ctx.expect('1c 外部 kill 后回执补到，结果 1 份', resultsOf(d, 's1c', 'result') === 1)

        // 1d: post committed but the response is lost (dies after commit); client retries with the same request id
        await d.killpoint('line_queue.enqueue', 'after_commit')
        let reqId = ''
        try {
            const r = await d.post(A, B, 'ask', 's1d', { requestId: 'fixed-s1d' })
            reqId = r.requestId
        } catch {}
        await d.waitHubDead()
        await d.restartHub()
        // retry (the send ledger gets one entry only: same logical message)
        const actor = await d.actorOf(A)
        await d.hub('/__drill/api/post', { actor, to: B, kind: 'ask', text: '[m:s1d] ask from retry', requestId: 'fixed-s1d' })
        await d.settle()
        ctx.expect('1d 响应丢失后原样重试，只执行一次', execOf(d, 's1d', 'start') === 1, `reqId=${reqId}`)
    },
}
