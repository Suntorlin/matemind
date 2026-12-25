/**
 * 以后别问我: keep the user's rule for this employee and take the recommended option now. Both or neither.
 * The gate finds the rule by the question itself (no judge), and offers it to the judge for a similar one.
 */
import type { Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import type { Asks } from './asks'
import type { DeskPorts } from './ports'
import { command, isRefusal, questionKey, refusal } from './util'

const LOCKED = { money: '花钱', publish: '对外发布', delete: '删除', access: '给权限' } as const

/** The rule in the user's voice. One line, without the question mark. */
export function ruleText(question: string): string {
    const topic = question.trim().split('\n')[0]!.replace(/[\s?？。.!！]+$/, '')
    return `「${topic.length > 80 ? `${topic.slice(0, 79)}…` : topic}」这类事按推荐的做，做完告诉我`
}

export function mute(kernel: V2Kernel, ports: DeskPorts, asks: Asks, askId: string, requestId: string): Promise<{ ok: true; memoryId: string; rule: string } | Refusal> {
    return command(kernel, requestId, { op: 'mute', id: askId }, () => {
        const { id } = asks.canonical(askId)
        const found = asks.find(id)
        if (!found) return refusal('not_found', '没有找到这个问题。', '刷新后再看。')
        const { ask } = found
        if (ask.lock) return refusal('forbidden', `${LOCKED[ask.lock]}的事每次都要你定，不能设成以后别问。`, '这次选一项就行。')
        if (found.memoryCard) return refusal('forbidden', '记忆要不要留，每条都不一样，不能设成以后别问。', '这次选一项就行。')
        if (!ask.employeeId) return refusal('invalid_input', '这个问题不属于哪位员工，没法立规矩。', '这次选一项就行。')
        const recommended = ask.options.find((o) => o.recommended)
        if (!recommended) return refusal('invalid_input', '这个问题没有推荐项，没法按推荐的做。', '自己选一项。')
        const rule = ruleText(ask.question)
        const memoryId = ports.memory.keepRule({ employeeId: ask.employeeId, text: rule, key: questionKey(ask.question, ask.options.map((o) => o.label)), sourceRefs: [`ask:${id}`] })
        const answered = asks.record(id, recommended.id, undefined)
        if (isRefusal(answered)) return answered
        return { ok: true as const, memoryId, rule }
    }, () => asks.flush())
}
