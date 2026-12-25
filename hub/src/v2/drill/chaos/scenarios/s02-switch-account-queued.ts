/** Core scenario 2. */
import type { Scenario } from '../lib/scenario'
import { twoMains } from './_helpers'

export const scenario: Scenario = {
    id: 2,
    title: '换号时队列里还有消息',
    verifies: '换号期间排队的消息不丢不重；旧会话的 ready 仍能完成它自己的轮次；发往旧会话的注入被拒后回到队列',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        await d.post(A, B, 'ask', 's2a')
        await d.tick() // s2a claimed + injected into B
        await d.step() // B running s2a (answer posted)
        await d.post(A, B, 'ask', 's2b')
        await d.post(A, B, 'message', 's2c')
        await d.tick() // gate: B busy, s2b/s2c stay pending
        const oldS = await d.sessionOf(B)
        await d.holdOutbox(true)
        const { newSessionId } = await d.switchAccount(oldS, true)
        await d.holdOutbox(false)
        // deliver callbacks one by one so the hub ticks between ready(old) and replaced
        let guard = 0
        while (guard++ < 10) {
            const r = await d.flushOne()
            if (!r.tag) break
            if (r.tag.startsWith('ready:')) await d.tick() // race: hub may claim onto the dead old session
        }
        await d.settle()
        const now = await d.sessionOf(B)
        ctx.expect('绑定切到新会话', now === newSessionId, `${now} vs ${newSessionId}`)
        // the old session must not write any more (binding version moved)
        const stale = await d.hub('/__drill/api/post', { actor: { kind: 'line', lineId: B, sessionId: oldS, bindingVersion: 1 }, to: A, kind: 'tell', text: 'stale write', requestId: 'stale-s2' })
        ctx.expect('旧会话的写入被拒（stale_binding）', stale.ok === false && stale.code === 'stale_binding', JSON.stringify(stale))
        ctx.expect('s2b/s2c 在新会话上执行', d.ledgers.readExec().filter((e) => (e.msg === 's2b' || e.msg === 's2c') && e.ev === 'start' && e.sessionId === newSessionId).length === 2)
    },
}
