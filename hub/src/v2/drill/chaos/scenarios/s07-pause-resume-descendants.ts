/** Core scenario 7. */
import type { Scenario } from '../lib/scenario'
import { execOf, MIN } from './_helpers'

export const scenario: Scenario = {
    id: 7,
    title: '暂停后恢复（含后代线）',
    verifies: '暂停对本线和后代线都生效：不占位、不起会话；在途一轮照常跑完；恢复后每条各执行一次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const A = await d.bootstrapMain('A')
        const C = await d.openClone(A, 's7c', { deliver: false })
        await d.settle()
        // in-flight round on C when the pause lands: allowed to finish
        await d.post(A, C.lineId, 'message', 's7g')
        await d.tick()
        await d.step()
        const hold = await d.pause(C.lineId)
        // a descendant opened under the paused clone, and messages to both
        const D = await d.openClone(C.lineId, 's7d', { deliver: false })
        await d.post(A, C.lineId, 'message', 's7e')
        await d.post('user', D.lineId, 'message', 's7f')
        await d.passTime(30 * MIN, 5 * MIN)
        ctx.expect('在途一轮跑完', execOf(d, 's7g', 'end') === 1)
        ctx.expect('暂停期间本线不执行', execOf(d, 's7e', 'start') === 0)
        ctx.expect('暂停期间后代线不起会话', !(await d.line(D.lineId)).line?.current_session_id)
        ctx.expect('暂停期间后代线不执行', execOf(d, 's7d', 'start') + execOf(d, 's7f', 'start') === 0)
        await d.resume(hold)
        await d.settle()
        ctx.expect('恢复后都执行了', ['s7d', 's7e', 's7f'].every((m) => execOf(d, m, 'start') === 1))
    },
}
