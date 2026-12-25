import { describe, expect, it } from 'vitest'
import type { MessageRouteContext } from '@/api/types'
import { MessageQueue2 } from '@/utils/MessageQueue2'
import { hashObject } from '@/utils/deterministicJson'
import {
    MAIN_SESSION_DISALLOWED_TOOLS,
    createGroupMessageMerger,
    isEmployeeMainSession,
    withMainSessionDisallowedTools
} from './mainSessionDispatch'

type Mode = { model?: string; routeContext?: MessageRouteContext }

function queueWithMerger() {
    const queue = new MessageQueue2<Mode>((mode) => hashObject(mode))
    queue.setMerger(createGroupMessageMerger(queue.modeHasher))
    return queue
}

function routed(groupId: string, taskId: string, traceId = `trace-${taskId}`): Mode {
    return { model: 'opus', routeContext: { groupId, taskId, traceId, source: 'employee-send' } }
}

const enqueued = { isolate: true, deferUserMessageUntilDequeue: true }

describe('main session dispatch', () => {
    it('knows the main session from the runner role', () => {
        expect(isEmployeeMainSession({ MATEMIND_EMPLOYEE_ROLE: 'main', MATEMIND_EMPLOYEE_DISPATCH_ONLY: '1' })).toBe(true)
        // The 小哈 brain is a main session without the flag: it keeps its tools.
        expect(isEmployeeMainSession({ MATEMIND_EMPLOYEE_ROLE: 'main' })).toBe(false)
        expect(isEmployeeMainSession({ MATEMIND_EMPLOYEE_ROLE: 'clone', MATEMIND_EMPLOYEE_DISPATCH_ONLY: '1' })).toBe(false)
        expect(isEmployeeMainSession({})).toBe(false)
    })

    it('adds the work tools to the disallowed list of the main session only', () => {
        expect(withMainSessionDisallowedTools(undefined, false)).toBeUndefined()
        expect(withMainSessionDisallowedTools(['WebFetch'], false)).toEqual(['WebFetch'])
        const tools = withMainSessionDisallowedTools(['WebFetch', 'Bash'], true)
        expect(tools).toEqual(expect.arrayContaining(['WebFetch', ...MAIN_SESSION_DISALLOWED_TOOLS]))
        expect(tools?.filter((tool) => tool === 'Bash')).toHaveLength(1)
    })

    it('merges queued results from one group into one turn with all their tasks', async () => {
        const queue = queueWithMerger()
        queue.push('result A', routed('g1', 't1'), enqueued)
        queue.push('result B', routed('g1', 't2'), enqueued)
        queue.push('result C', routed('g1', 't3'), enqueued)

        const batch = await queue.waitForMessagesAndGetAsString()
        expect(batch?.isolate).toBe(true)
        expect(batch?.deferUserMessageUntilDequeue).toBe(true)
        expect(batch?.message).toContain('[Matemind 合并消息]')
        expect(batch?.message).toContain('3 条')
        expect(batch?.message.indexOf('result A')).toBeLessThan(batch?.message.indexOf('result C') ?? 0)
        expect(batch?.mode.routeContext?.taskId).toBe('t3')
        expect(batch?.mode.routeContext?.traceId).toBe('trace-t3')
        expect(batch?.mode.routeContext?.mergedTaskIds).toEqual(['t1', 't2', 't3'])
        expect(queue.size()).toBe(0)
    })

    it('keeps one queued result as it is', async () => {
        const queue = queueWithMerger()
        queue.push('result A', routed('g1', 't1'), enqueued)

        const batch = await queue.waitForMessagesAndGetAsString()
        expect(batch?.message).toBe('result A')
        expect(batch?.mode.routeContext?.mergedTaskIds).toBeUndefined()
    })

    it('does not merge across groups, modes or a message of the user', async () => {
        const queue = queueWithMerger()
        queue.push('g1 first', routed('g1', 't1'), enqueued)
        queue.push('g2 only', routed('g2', 't2'), enqueued)
        queue.push('other model', { ...routed('g2', 't3'), model: 'sonnet' }, enqueued)
        queue.push('user text', { model: 'sonnet' })
        queue.push('g2 after user', routed('g2', 't4'), enqueued)

        const messages: string[] = []
        while (queue.size() > 0) {
            const batch = await queue.waitForMessagesAndGetAsString()
            messages.push(batch?.message ?? '')
        }
        expect(messages).toEqual(['g1 first', 'g2 only', 'other model', 'user text', 'g2 after user'])
    })

    it('does not merge isolated messages that the chat already shows', async () => {
        const queue = queueWithMerger()
        queue.push('shown A', routed('g1', 't1'), { isolate: true })
        queue.push('shown B', routed('g1', 't2'), { isolate: true })

        const first = await queue.waitForMessagesAndGetAsString()
        expect(first?.message).toBe('shown A')
        expect(queue.size()).toBe(1)
    })

    it('leaves a queue without a merger as it was', async () => {
        const queue = new MessageQueue2<Mode>((mode) => hashObject(mode))
        queue.push('result A', routed('g1', 't1'), enqueued)
        queue.push('result B', routed('g1', 't2'), enqueued)

        const first = await queue.waitForMessagesAndGetAsString()
        expect(first?.message).toBe('result A')
        expect(queue.size()).toBe(1)
    })
})
