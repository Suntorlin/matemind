/** Core scenario 5. */
import type { Scenario } from '../lib/scenario'

export const scenario: Scenario = {
    id: 5,
    title: '分身交回',
    verifies: '开分身 → 起会话 → 简报 → 交回 → 上级收到结果；起会话和交回途中崩溃都不重复、不留孤儿',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const A = await d.bootstrapMain('A')
        // 5a: happy path
        const c1 = await d.openClone(A, 's5a')
        await d.settle()
        const l1 = (await d.line(c1.lineId)).line
        ctx.expect('5a 分身交回后为 delivered 或已验收关闭', l1?.status === 'delivered' || l1?.status === 'closed', l1?.status)
        // 5b: hub dies right after the delivery commits; the clone's deliver call is retried from the runner outbox
        await d.openClone(A, 's5b')
        await d.killpoint('delivery.write', 'after_commit')
        await d.expectDeath('delivery.write:after_commit', () => d.settle())
        await d.settle()
        // 5c: hub dies after the runner created the session but before the binding commits
        await d.killpoint('spawn.bind', 'before_commit')
        let c3: { lineId: string } | null = null
        await d.dieDuring('spawn.bind:before_commit', async () => (c3 = await d.openClone(A, 's5c', { requestId: 'open-s5c' })), () => d.tick())
        // the open may have died with the hub; the same request id returns the same line
        c3 ??= await d.openClone(A, 's5c', { requestId: 'open-s5c' })
        await d.settle()
        await d.passTime(5 * 60_000, 30_000) // a spawn interrupted by the crash is retried after its backoff
        const rs = await d.runnerState()
        const forC3 = Object.values<any>(rs.sessions).filter((s) => s.lineId === c3!.lineId)
        ctx.expect('5c 同一条线只有一个会话', forC3.length === 1, `${forC3.length}`)
        const st = await d.hubState()
        ctx.expect('5 共 3 份交回', st.deliveries.filter((x: any) => x.kind === 'result').length === 3, `${st.deliveries.length}`)
    },
}
