import { join, resolve } from 'node:path'
import type { Drill } from '../lib/harness'
import type { Scenario } from '../lib/scenario'
import { execOf, MIN } from './_helpers'

/**
 * 9. A deploy restarts the runner (kill -9, then start again): every session drops at once, with
 * work done but its callbacks lost, and a message still queued behind. The runner comes back
 * with the same session ids and its on-disk round ledgers and reports what is alive; the hub
 * reconciles through onRunnerReconnect / listAlive. Each message runs once; nothing is lost.
 * (s04 covers one session reconnecting.) Maintenance leases are scenario 10.
 */
export const scenario: Scenario = {
    id: 9,
    title: '机器维护：部署时重启 runner',
    verifies: 'runner 被 kill -9 后重启，在途和排队的消息按 listAlive 对账恢复，都只执行一次，不丢',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const A = await d.bootstrapMain('A09', 'm1')
        const B = await d.bootstrapMain('B09', 'm2')
        const C = await d.bootstrapMain('C09', 'm2')
        const sB = await d.sessionOf(B)
        const sC = await d.sessionOf(C)

        // B and C both finish a round, but their ack and ready are still in the runner outbox.
        await d.holdOutbox(true)
        await d.post(A, B, 'message', 'm09b1')
        await d.post(A, C, 'message', 'm09c1')
        await d.tick()
        await d.step()
        // A second message for B waits behind the active round.
        await d.post(A, B, 'message', 'm09b2')

        // Deploy: callbacks still in the socket are lost, the runner is killed and stays down a while.
        await d.dropCallbacks('ack:')
        await d.dropCallbacks('ready:')
        await d.holdOutbox(false)
        d.runnerProc?.kill('SIGKILL')
        await d.runnerProc?.exited
        await d.advance(5 * MIN)
        for (let i = 0; i < 5; i++) await d.tick().then(() => d.advance(30_000))

        // Back with the same sessions; the hub must find out from the ledgers, not re-run.
        await restartRunner(d)
        await d.reconnect('m1')
        await d.reconnect('m2')
        await d.settle({ advanceMs: MIN })

        ctx.expect('B keeps its session', (await d.sessionOf(B)) === sB)
        ctx.expect('C keeps its session', (await d.sessionOf(C)) === sC)
        for (const m of ['m09b1', 'm09c1', 'm09b2']) {
            ctx.expect(`${m} started once`, execOf(d, m, 'start') === 1, `start=${execOf(d, m, 'start')}`)
        }
        const stuck = (await d.hubState()).activeRounds.filter((r: any) => r.session_id === sB || r.session_id === sC)
        ctx.expect('no round left open on m2', stuck.length === 0, stuck.map((r: any) => r.status).join(','))
    },
}

/** Start the fake runner again on the same port and state dir (it reloads its ledgers from disk). */
async function restartRunner(d: Drill) {
    d.note('restart runner')
    d.runnerProc = Bun.spawn(['bun', join(resolve(import.meta.dir, '..'), 'lib/fake-runner.ts'), String(d.runnerPort), d.dir, d.hubUrl], {
        stdout: d.opts.verbose ? 'inherit' : 'ignore',
        stderr: 'inherit',
    })
    for (let i = 0; i < 200; i++) {
        if (await fetch(`${d.runnerUrl}/health`).then((r) => r.ok, () => false)) return
        await Bun.sleep(25)
    }
    throw new Error('runner did not restart')
}
