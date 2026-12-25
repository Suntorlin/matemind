import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, resultsOf, MIN } from './_helpers'

/**
 * 11. A late or duplicate ready from the previous round arrives while the next round
 * is already in flight. The next round must not be marked completed by it.
 * Mutant that must fail: ready-no-round-match.
 */
export const scenario: Scenario = {
    id: 11,
    title: 'ready 重复或乱序',
    verifies: '上一轮迟到的 ready 和不带轮次号的 ready 都不会把下一轮标成完成',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        const sid = await d.sessionOf(B)

        // Round 1 runs to the end normally.
        await d.post(A, B, 'message', 'm11a')
        await d.settle()
        const r1 = roundOf(d, 'm11a')
        const { binding } = await d.line(B)
        ctx.expect('round 1 ran', !!r1 && (await execOf(d, 'm11a', 'end')) === 1)

        // Round 2 is sent and acked, but its own ready is held back.
        await d.holdOutbox(true)
        await d.post(A, B, 'message', 'm11b')
        await d.tick()
        await d.step()
        const r2 = roundOf(d, 'm11b')
        const inFlight = (await d.hubState()).activeRounds.find((r: any) => r.id === r2)
        ctx.expect('round 2 in flight', !!inFlight && inFlight.id !== r1, JSON.stringify(inFlight))

        // The stale ready of round 1 arrives again, then a human turn ends with a ready without roundId.
        await d.hub('/__drill/executor/ready', {
            sessionId: sid,
            roundId: r1,
            bindingVersion: binding?.version,
            outcome: 'success',
            turnMessageId: 'late-turn-m11a',
        })
        await d.humanTurn(sid)
        await d.tick()

        const stillActive = (await d.hubState()).activeRounds.some((r: any) => r.id === r2)
        ctx.expect('round 2 not completed by stale ready', stillActive)
        ctx.expect('no result for m11b yet', (await resultsOf(d, 'm11b', 'result')) === 0)

        // Release the real ready: round 2 finishes exactly once.
        await d.holdOutbox(false)
        await d.flush()
        await d.settle({ advanceMs: MIN })
        ctx.expect('m11b started once', (await execOf(d, 'm11b', 'start')) === 1)
        ctx.expect('m11b ran to the end once', (await execOf(d, 'm11b', 'end')) === 1)
    },
}

/** Round id that carried msg, from the runner's execution ledger (no hub ids needed up front). */
function roundOf(d: Parameters<NonNullable<Scenario['run']>>[0], msg: string): string | undefined {
    return d.ledgers.readExec().find((e) => e.msg === msg && e.ev === 'start')?.roundId
}
