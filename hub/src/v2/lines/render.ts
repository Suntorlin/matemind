/** Renders an injected round as the text the agent reads (the v1 executor puts it in the message). */
import type { InjectRound } from '@matemind/protocol/v2'

/** Text the agent sees for one injected round. One block per item, with its line and reply hints. */
export function renderRound(round: InjectRound): string {
    if (round.items.length === 1 && round.items[0]!.kind === 'message' && !round.items[0]!.from && !round.items[0]!.replyTarget) return round.items[0]!.text
    return round.items
        .map((it) => {
            const head = [
                `[${it.kind}]`,
                it.from ? `from ${it.from}` : null,
                `line/${it.workLineId}`,
                it.thread ? `thread=${it.thread}` : null,
                it.replyTarget ? `reply=${it.replyTarget}` : null,
                it.deliveryId ? `delivery=${it.deliveryId}` : null,
            ]
                .filter(Boolean)
                .join(' ')
            const group = it.replyTarget?.startsWith('group:') ? it.replyTarget.slice(6).split('/')[0] : null
            const hint =
                it.kind === 'ask'
                    ? `\n(Answer with send kind=result thread=${it.thread ?? it.workLineId}.)`
                    : group
                      ? `\n(To answer in the group, use send to=group/${group}. Your other text stays in your session.)`
                      : ''
            return `${head}\n${it.text}${hint}`
        })
        .join('\n\n---\n\n')
}
