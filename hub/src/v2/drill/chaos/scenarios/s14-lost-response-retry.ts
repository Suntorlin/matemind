import type { Scenario } from '../lib/scenario'
import { twoMains, execOf } from './_helpers'

/**
 * 14. The write succeeded but the response was lost; the caller retries the same request.
 * It takes effect once. post is covered by s01 (1d), deliver by s05 (5b); this covers line_open.
 * Mutant that must fail: no-idempotency.
 */
export const scenario: Scenario = {
    id: 14,
    title: '响应丢失后原样重试',
    verifies: '开线提交后响应丢了，原样重试只开一条线、brief 只执行一次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A } = await twoMains(d)

        // 14a line_open: hub dies right after COMMIT, the caller never sees the line id.
        await d.killpoint('line.open', 'after_commit')
        await d.expectDeath('line_open committed, response lost', () => d.openClone(A, 'm14open', { requestId: 'rq-14-open' }))
        const first = await d.openClone(A, 'm14open', { requestId: 'rq-14-open' })
        const again = await d.openClone(A, 'm14open', { requestId: 'rq-14-open' })
        ctx.expect('retry returns the same line', first.lineId === again.lineId, `${first.lineId} vs ${again.lineId}`)
        const clones = (await d.hubState()).lines.filter((l: any) => l.parent_id === A && l.kind === 'clone')
        ctx.expect('one clone line only', clones.length === 1, `clones=${clones.length}`)
        await d.settle()
        ctx.expect('brief started once', (await execOf(d, 'm14open', 'start')) === 1)
    },
}
