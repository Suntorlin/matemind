/**
 * Scenario 21 (R3).
 * The inject RPC reached the CLI, then the hub died before it recorded `sent` (kill point round.send:before_commit,
 * the transaction right after a successful inject). After the restart the CLI stays silent: no ack, no ready,
 * so only the hub's own lease and ledger reconciliation can move the round on.
 * Must hold: the round does not stay `claimed`; the hub reads the CLI ledger and catches up without a second inject;
 * the CLI runs the message once (same roundId, no second round);
 * the next message to the same line claims a round and runs.
 * 21d: the inject never arrives and the ledger stays unknown: after the send attempts the round goes uncertain.
 * 21e: the inject is accepted but the ledger never has it: after the send attempts the sent round goes uncertain.
 * 21f: as 21e, but the ledger cannot be read: the round waits (no false uncertain) until the ledger answers.
 * Note: "stuck in claimed" never reproduced on v2 — the claim lease and the resend with the same roundId already cover it.
 * 21a asserted exactly one inject (the R3 fix's only visible effect); since then a received
 * round is resent on its lease, so 21a now asserts a bounded count (≤ maxSendAttempts+1), start ×1, no failure notice.
 * The ledger-says-done case is not a separate scenario: it is equally harmless before the fix and fragile to build.
 * 21c: with the inject answer held back, the CLI's ack and ready alone take the round from `claimed` to `completed`.
 */
import type { Scenario } from '../lib/scenario'
import { twoMains, execOf, resultsOf } from './_helpers'

export const scenario: Scenario = {
    id: 21,
    title: 'inject 成功后、sent 落库前 hub 崩溃',
    verifies: '恢复后按 CLI 账本对账或用原 roundId 重发：CLI 只执行一次，轮次不永久卡在 claimed，同线下一条能占位',
    status: 'core',
    owner: 'lines',
    async run(d, ctx) {
        const { A, B } = await twoMains(d)
        // 21c (a plain message: an ask's answer would go through a drill route that waits for the held inject):
        // the inject RPC has not returned yet (the hub still has the round as `claimed`), but the CLI's ack and
        // ready arrive first. The round must finish on those callbacks alone; the late inject answer changes nothing.
        await d.holdInjectReturn(true)
        const posting = d.post(A, B, 'message', 's21c').catch((e) => ({ error: String(e) }))
        let ticking: Promise<unknown> | null = null
        for (let i = 0; i < 100 && execOf(d, 's21c', 'received') === 0; i++) {
            if (i === 20 && !ticking) ticking = d.tick().catch((e) => ({ error: String(e) })) // tick dispatch: the claim comes from tick
            await new Promise((r) => setTimeout(r, 50))
        }
        ctx.expect('21c CLI 收到了这一轮（inject 还没返回）', execOf(d, 's21c', 'received') === 1)
        const roundOf = async () => {
            const s = await d.hubState()
            return (s.roundItems as { round_id: string; round_status: string; text: string }[]).filter((r) => r.text.includes('[m:s21c]'))
        }
        const before = await roundOf()
        ctx.expect('21c inject 返回前轮次是 claimed', before.length > 0 && before.every((r) => r.round_status === 'claimed'), `轮次状态: ${[...new Set(before.map((r) => r.round_status))].join(',') || '无'}`)
        // Only the CLI moves: ack running, then ready. No hub tick, no time.
        const stepping = (async () => {
            for (let i = 0; i < 4; i++) await d.step()
        })()
        const stepped = await Promise.race([stepping.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8_000))])
        ctx.expect('21c 回执不被未返回的 inject 卡住', stepped)
        const after = await roundOf()
        const afterSt = [...new Set(after.map((r) => r.round_status))]
        ctx.expect('21c 凭回执收尾：轮次已 completed', afterSt.length === 1 && afterSt[0] === 'completed', `轮次状态: ${afterSt.join(',') || '无'}`)
        const w = await d.holdInjectReturn(false)
        ctx.expect('21c 放回前确有一个 inject 在等', w.waiting === 1, `waiting ${w.waiting}`)
        await stepping
        await posting
        if (ticking) await ticking
        await d.settle({ advanceMs: 5_000 })
        const final = await roundOf()
        ctx.expect('21c 迟到的 inject 返回不改状态、不另开一轮', new Set(final.map((r) => r.round_id)).size === 1 && final.every((r) => r.round_status === 'completed'), `轮次: ${final.map((r) => `${r.round_id.slice(0, 8)}:${r.round_status}`).join(',')}`)
        ctx.expect('21c CLI 只执行一次', execOf(d, 's21c', 'start') === 1, `start ×${execOf(d, 's21c', 'start')}`)
        ctx.expect('21c CLI 跑完了这一轮', execOf(d, 's21c', 'end') === 1, `end ×${execOf(d, 's21c', 'end')}`)

        // 21a: the hub dies between inject and `sent`.
        // Hold every CLI callback: the CLI received the round but tells the hub nothing.
        await d.holdOutbox(true)
        await d.killpoint('round.send', 'before_commit')
        await d.dieDuring('round.send:before_commit', () => d.post(A, B, 'ask', 's21a'), () => d.tick())
        ctx.expect('21 CLI 收到了这一轮', execOf(d, 's21a', 'received') === 1)

        // Only the hub moves now: virtual time past the ack lease, ticks, no runner steps.
        for (let i = 0; i < 12; i++) {
            await d.advance(10_000)
            await d.tick()
        }
        const st = await d.hubState()
        const mine = (st.roundItems as { round_id: string; round_status: string; text: string }[]).filter((r) => r.text.includes('[m:s21a]'))
        const statuses = [...new Set(mine.map((r) => r.round_status))]
        ctx.expect('21 轮次没有卡在 claimed', mine.length > 0 && !statuses.includes('claimed'), `轮次状态: ${statuses.join(',') || '无'}`)
        const roundIds = new Set(mine.map((r) => r.round_id))
        ctx.expect('21 沿用原轮次，没有另开一轮', roundIds.size === 1, `轮次数: ${roundIds.size}`)

        // The CLI comes back to life: it runs what it received, once.
        await d.holdOutbox(false)
        await d.settle({ advanceMs: 5_000 })
        ctx.expect('21 CLI 只执行一次', execOf(d, 's21a', 'start') === 1, `start ×${execOf(d, 's21a', 'start')}`)
        ctx.expect('21 发送方收到结果', resultsOf(d, 's21a', 'result') === 1)
        // A `received` round keeps a lease and is
        // resent on the same roundId when it runs out, so the CLI's leftover replay can fire. Injects are therefore
        // bounded, not exactly one: at most maxSendAttempts (3) + the first one. The CLI dedupes them (start ×1 above).
        const MAX_SEND_ATTEMPTS = 3
        const rs = (await d.runnerState()) as { sessions: Record<string, { ledger: Record<string, { attempts: string[] }> }> }
        const injects = [...roundIds].flatMap((id) => Object.values(rs.sessions).map((x) => x.ledger[id]?.attempts.length ?? 0)).reduce((a, b) => a + b, 0)
        ctx.expect('21 注入次数有上限（≤ maxSendAttempts+1）', injects >= 1 && injects <= MAX_SEND_ATTEMPTS + 1, `注入 ×${injects}`)
        ctx.expect('21 发送方没有收到失败或不确定通知', resultsOf(d, 's21a', 'notice_failed') + resultsOf(d, 's21a', 'notice_uncertain') === 0)

        // The gate is free: the next message to B claims a round and runs.
        await d.post(A, B, 'message', 's21b')
        await d.settle({ advanceMs: 5_000 })
        ctx.expect('21 同线下一条能占位并执行', execOf(d, 's21b', 'start') === 1)

        // 21d: every inject of this round is lost on the way; the session stays online and its
        // ledger never knows the roundId. After the send attempts run out the round goes uncertain and the sender is
        // told, on the same roundId. Before the fix the hub reset attempts and resent forever, with no notice.
        // v2 only: the reference hub still follows the older rule (a failed inject to a claimed round aborts it and the
        // items go back to pending under a new roundId). Contract .26.10 / R3 keep the roundId; refhub is not updated.
        if (d.opts.target !== 'v2') return
        await d.dropInject(['s21d'])
        await d.post(A, B, 'ask', 's21d')
        for (let i = 0; i < 40; i++) {
            await d.advance(25_000)
            await d.tick()
            await d.step()
            await d.collectResults()
        }
        const st21d = await d.hubState()
        const r21d = (st21d.roundItems as { round_id: string; round_status: string; text: string }[]).filter((r) => r.text.includes('[m:s21d]'))
        const st21dSet = [...new Set(r21d.map((r) => r.round_status))]
        ctx.expect('21d 账本一直说不清：轮次转 uncertain', st21dSet.length === 1 && st21dSet[0] === 'uncertain', `轮次状态: ${st21dSet.join(',') || '无'}`)
        ctx.expect('21d 沿用原轮次，没有另开一轮', new Set(r21d.map((r) => r.round_id)).size === 1, `轮次数: ${new Set(r21d.map((r) => r.round_id)).size}`)
        ctx.expect('21d 发送方收到 uncertain 通知', resultsOf(d, 's21d', 'notice_uncertain') === 1, `通知 ×${resultsOf(d, 's21d', 'notice_uncertain')}`)
        ctx.expect('21d CLI 从没收到', execOf(d, 's21d', 'received') === 0)
        await d.dropInject([])

        // 21e: the inject is accepted (200, so the round is `sent`) but the CLI ledger never
        // gets the roundId; the session stays online. After the send attempts the ledger's clear "unknown" turns the
        // round uncertain on the same roundId and the sender is told. Before the fix it stayed sent and was resent forever.
        await d.swallowInject(['s21e'])
        await d.post(A, B, 'ask', 's21e')
        for (let i = 0; i < 40; i++) {
            await d.advance(25_000)
            await d.tick()
            await d.step()
            await d.collectResults()
        }
        const st21e = await d.hubState()
        const r21e = (st21e.roundItems as { round_id: string; round_status: string; text: string }[]).filter((r) => r.text.includes('[m:s21e]'))
        const st21eSet = [...new Set(r21e.map((r) => r.round_status))]
        ctx.expect('21e 已发出但账本没有：轮次转 uncertain', st21eSet.length === 1 && st21eSet[0] === 'uncertain', `轮次状态: ${st21eSet.join(',') || '无'}`)
        ctx.expect('21e 沿用原轮次，没有另开一轮', new Set(r21e.map((r) => r.round_id)).size === 1, `轮次数: ${new Set(r21e.map((r) => r.round_id)).size}`)
        ctx.expect('21e 发送方收到 uncertain 通知', resultsOf(d, 's21e', 'notice_uncertain') === 1, `通知 ×${resultsOf(d, 's21e', 'notice_uncertain')}`)
        ctx.expect('21e CLI 从没收到', execOf(d, 's21e', 'received') === 0)
        await d.swallowInject([])

        // 21f: same as 21e, but the ledger cannot be read (queryRound fails, the session stays online). No answer is
        // not "unknown": the round keeps waiting, no notice. Once the ledger answers unknown, it goes uncertain.
        await d.swallowInject(['s21f'])
        await d.failQuery(['s21f'])
        await d.post(A, B, 'ask', 's21f')
        const r21f = async () => {
            const st = await d.hubState()
            return (st.roundItems as { round_id: string; round_status: string; text: string }[]).filter((r) => r.text.includes('[m:s21f]'))
        }
        for (let i = 0; i < 40; i++) {
            await d.advance(25_000)
            await d.tick()
            await d.step()
            await d.collectResults()
        }
        const f1 = await r21f()
        const f1Set = [...new Set(f1.map((r) => r.round_status))]
        ctx.expect('21f 账本读不到：不误判，轮次继续等', f1.length > 0 && !f1Set.includes('uncertain') && f1Set.every((x) => x === 'sent' || x === 'claimed'), `轮次状态: ${f1Set.join(',') || '无'}`)
        ctx.expect('21f 账本读不到：发送方没有收到 uncertain', resultsOf(d, 's21f', 'notice_uncertain') === 0)
        await d.failQuery([])
        for (let i = 0; i < 10; i++) {
            await d.advance(25_000)
            await d.tick()
            await d.step()
            await d.collectResults()
        }
        const f2 = await r21f()
        const f2Set = [...new Set(f2.map((r) => r.round_status))]
        ctx.expect('21f 账本能读后回答 unknown：原轮次转 uncertain', f2Set.length === 1 && f2Set[0] === 'uncertain' && new Set(f2.map((r) => r.round_id)).size === 1, `轮次状态: ${f2Set.join(',') || '无'}`)
        ctx.expect('21f 发送方收到 uncertain 通知', resultsOf(d, 's21f', 'notice_uncertain') === 1, `通知 ×${resultsOf(d, 's21f', 'notice_uncertain')}`)
        await d.swallowInject([])
        return { spec: { uncertain: ['s21d', 's21e', 's21f'] } }
    },
}
