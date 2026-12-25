import type { Drill } from '../lib/harness'
import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, resultsOf, MIN } from './_helpers'

/**
 * 16. A pause collides with spawn, inject or deliver.
 * Pause state matches the business result; an in-flight delivery is not refused.
 * Pause rule (strict): a pause blocks new spawns and injects. A spawn handed to
 * the runner before the pause that comes back during it is not bound: it is stopped and a new
 * one starts on resume. Either way the line gets no work while paused, runs once after resume,
 * and no session is left idle if the line is closed instead.
 * Mutants that must fail: spawn-ignores-pause, pause-no-descendants.
 */
export const scenario: Scenario = {
    id: 16,
    title: '暂停撞上 spawn、注入、交付',
    verifies: '暂停后不发起新会话、不占新轮次；暂停期间回来的会话不派活，关闭时不留空挂会话；在途的一轮跑完，交付照常接收；恢复后各执行一次',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)

        // 16a pause lands while the clone is still opening. Spawn happens inside line_open when the
        // machine is up, so open it on a machine that is down: the line stays opening.
        await d.setMachine('m9', false)
        const { lineId: c1 } = await d.openClone(A, 'm16spawn', { machineId: 'm9' })
        const h1 = await d.pause(A)
        await d.setMachine('m9', true)
        await d.passTime(5 * MIN, 5_000)
        ctx.expect('paused clone did not run', execOf(d, 'm16spawn', 'received') === 0)
        const c1Row = (await d.hubState()).lines.find((l: any) => l.id === c1)
        ctx.expect('paused clone has no session', !c1Row?.current_session_id, JSON.stringify(c1Row))
        await d.resume(h1)
        await d.settle()
        ctx.expect('clone ran once after resume', execOf(d, 'm16spawn', 'start') === 1)

        // 16b pause lands between post and inject. Inject also happens inside post when the session
        // is idle, so keep B offline while posting: the message stays queued.
        const sB = await d.sessionOf(B)
        await d.setSession(sB, { online: false })
        await d.post(A, B, 'message', 'm16inject')
        const h2 = await d.pause(B)
        await d.setSession(sB, { online: true })
        await d.passTime(5 * MIN, 5_000)
        ctx.expect('no inject while paused', (await execOf(d, 'm16inject', 'received')) === 0)
        await d.resume(h2)
        await d.settle()
        ctx.expect('injected once after resume', (await execOf(d, 'm16inject', 'start')) === 1)

        // 16c pause (not force) lands while a clone is mid-round: its delivery is still accepted.
        // Spawn runs in the background, so drive until the brief round has really started; hold its
        // ready back so the hub still sees the round in flight when the pause lands.
        await d.holdOutbox(true)
        const { lineId: c3 } = await d.openClone(A, 'm16deliver')
        for (let i = 0; i < 20 && execOf(d, 'm16deliver', 'start') === 0; i++) {
            await d.tick()
            await d.step()
        }
        ctx.expect('brief round started before the pause', execOf(d, 'm16deliver', 'start') === 1)
        const h3 = await d.pause(A)
        await d.holdOutbox(false)
        await d.flush()
        await d.settle({ advanceMs: MIN })
        ctx.expect('in-flight round finished', (await execOf(d, 'm16deliver', 'end')) === 1)
        const state = await d.hubState()
        ctx.expect('delivery accepted while paused', state.deliveries.some((x: any) => x.line_id === c3))
        const holds = state.activeHolds.filter((p: any) => p.id === h3)
        ctx.expect('pause still held after delivery', holds.length === 1)
        await d.resume(h3)
        await d.settle()
        ctx.expect('parent got the result once after resume', (await resultsOf(d, 'm16deliver', 'result')) === 1)

        // 16d/16e need the v2 line routes (close) and reconnect claiming; refhub has neither.
        if (d.opts.target !== 'v2') return { spec: { stillOpen: ['m16closed'] } }

        // 16d a spawn handed to the runner before the pause comes back during it: it gets no work
        // until resume (v2 stops it and spawns again on resume).
        const held = await spawnThenPause(d, A, 'm16held')
        ctx.expect('16d at most one live session', held.alive.length <= 1, `alive=${held.alive.length}`)
        ctx.expect('16d no work while paused', execOf(d, 'm16held', 'received') === 0 && execOf(d, 'm16held', 'start') === 0)
        await d.resume(held.hold)
        await d.settle({ advanceMs: MIN })
        ctx.expect('16d ran once after resume', execOf(d, 'm16held', 'start') === 1, `start=${execOf(d, 'm16held', 'start')}`)

        // 16e same, but the paused line is closed instead of resumed: its session is wound up.
        const closed = await spawnThenPause(d, A, 'm16closed')
        const res = await d.api('POST', `/api/v2/lines/${closed.lineId}/update`, { op: 'close', requestId: 'rq-16e-close' })
        ctx.expect('16e close accepted', res.status === 200, JSON.stringify(res.body))
        await d.settle({ advanceMs: MIN })
        const left = liveFor(await d.runnerState(), closed.lineId)
        ctx.expect('16e no session left idle after close', left.length === 0, `alive=${left.length}`)
        ctx.expect('16e never ran', execOf(d, 'm16closed', 'start') === 0)
        await d.resume(closed.hold).catch(() => {})
        return { spec: { stillOpen: ['m16closed'] } }
    },
}

/**
 * The runner creates the session, then the hub dies before binding it (spawn handed over).
 * After restart the line is paused, then the runner reports the session and the hub may claim it.
 */
async function spawnThenPause(d: Drill, parent: string, msg: string) {
    const requestId = `rq-${msg}`
    await d.killpoint('spawn.bind', 'before_commit')
    await d.expectDeath(`${msg}: spawned on m2, hub died before binding`, async () => {
        await d.openClone(parent, msg, { machineId: 'm2', requestId })
        await d.tick()
    })
    const { lineId } = await d.openClone(parent, msg, { machineId: 'm2', requestId })
    const hold = await d.pause(lineId)
    await d.reconnect('m2')
    await d.passTime(5 * MIN, 30_000)
    return { lineId, hold, alive: liveFor(await d.runnerState(), lineId) }
}

function liveFor(runner: { sessions: Record<string, { lineId?: string; alive: boolean; archived: boolean }> }, lineId: string) {
    return Object.values(runner.sessions).filter((s) => s.lineId === lineId && s.alive && !s.archived)
}
