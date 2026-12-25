import type { Scenario } from '../lib/scenario'
import { MIN } from './_helpers'

/**
 * 17. @ mentions from two groups plus one private ask are queued to one session at once.
 * No round mixes scopes or reply targets; every group reply lands in the group it answers.
 * The assertions follow the contract: batch key scope = chat:<groupId> for group
 * mentions, private:<line> for the ask; replyTarget = group:<groupId>/msg:<messageId>.
 * refhub has no groups: v2 only.
 */
export const scenario: Scenario = {
    id: 17,
    title: '两个群的 @ 和私密 ask 同时排给一个会话',
    verifies: '不混批：一轮只含一种 scope 和一个 reply_target；群回复只进原来的群',
    status: 'core',
    owner: 'lines',
    targets: ['v2'],
    async run(d, ctx) {
        const A = await d.bootstrapMain('A17', 'm1')
        // B alone on m2, so taking m2 offline really queues its messages (no revive elsewhere).
        const B = await d.bootstrapMain('B17', 'm2')
        for (const g of ['g1', 'g2']) {
            await d.groupJoin(g, A)
            await d.groupJoin(g, B)
        }

        await d.setMachine('m2', false)
        await d.groupPost('g1', 'x1', [B], { reply: true })
        await d.groupPost('g2', 'x2', [B], { reply: true })
        await d.post(A, B, 'ask', 'x3')
        await d.passTime(5 * MIN, MIN)
        const queued = (await d.hubState()).openQueue.filter((q: any) => q.destination_line_id === B)
        ctx.expect('all three queued together', queued.length >= 3, `queued=${queued.length}`)

        await d.setMachine('m2', true)
        await d.reconnect('m2')
        await d.settle({ advanceMs: MIN })

        // No mixed batch: per round one scope and one reply target.
        const byRound = new Map<string, { scopes: Set<string>; targets: Set<string> }>()
        for (const it of (await d.hubState()).roundItems as { round_id: string; scope: string; reply_target: string | null; destination_line_id: string }[]) {
            if (it.destination_line_id !== B) continue
            const r = byRound.get(it.round_id) ?? { scopes: new Set(), targets: new Set() }
            r.scopes.add(it.scope)
            r.targets.add(it.reply_target ?? '-')
            byRound.set(it.round_id, r)
        }
        ctx.expect('B ran at least 3 rounds', byRound.size >= 3, `rounds=${byRound.size}`)
        // Names stay free of hub ids so repeat signatures compare; ids go into the detail.
        const mixedScope = [...byRound].filter(([, r]) => r.scopes.size !== 1)
        const mixedTarget = [...byRound].filter(([, r]) => r.targets.size !== 1)
        ctx.expect('every round has one scope', mixedScope.length === 0, mixedScope.map(([id, r]) => `${id}: ${[...r.scopes].join(',')}`).join(' | '))
        ctx.expect('every round has one reply target', mixedTarget.length === 0, mixedTarget.map(([id, r]) => `${id}: ${[...r.targets].join(',')}`).join(' | '))
        // Batch keys per the contract.
        const keys = [...byRound.values()].map((r) => [...r.scopes][0]!)
        ctx.expect('g1 batch key', keys.includes('chat:g1'), keys.join(','))
        ctx.expect('g2 batch key', keys.includes('chat:g2'), keys.join(','))
        ctx.expect('ask batch key is private', keys.some((k) => k.startsWith('private:')), keys.join(','))
        const targets = [...byRound.values()].flatMap((r) => [...r.targets])
        ctx.expect('group reply targets', ['g1', 'g2'].every((g) => targets.some((t) => t.startsWith(`group:${g}/msg:`))), targets.join(','))

        // Mirror: each [re:X] goes to the group X was posted in, and only there.
        const home: Record<string, string> = { x1: 'g1', x2: 'g2' }
        const mirror = d.readMirror()
        for (const [msg, group] of Object.entries(home)) {
            const writes = mirror.filter((m) => m.text.includes(`[re:${msg}]`))
            ctx.expect(`${msg} reply mirrored once`, writes.length === 1, `writes=${writes.length}`)
            ctx.expect(`${msg} reply in ${group}`, writes.every((w) => w.groupId === group), writes.map((w) => w.groupId).join(','))
        }
        ctx.expect('private ask never mirrored to a group', !mirror.some((m) => m.text.includes('[re:x3]')))
    },
}
