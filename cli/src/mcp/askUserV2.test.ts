import { describe, expect, it } from 'vitest'
import { MCP_V2_TOOLS } from '@matemind/protocol/v2'
import { askUserV2Body, describeAskUser } from './v2LineTools'

describe('ask_user on a v2 line', () => {
    const args = { question: '先做哪块？', context: '两块都要三天', options: [{ label: '甲', good: '少一步' }, { label: '乙', cost: '慢' }], recommended: '甲' }

    it('sends what the hub tool takes', () => {
        const body = askUserV2Body(args, 'round1')
        expect(MCP_V2_TOOLS.ask_user.input.safeParse(body).success).toBe(true)
        expect(body).toMatchObject({
            question: '先做哪块？\n两块都要三天',
            options: [{ id: 'a', label: '甲（推荐：少一步）', recommended: true }, { id: 'b', label: '乙（代价：慢）', recommended: false }],
        })
        expect(body).not.toHaveProperty('force')
    })

    it('a forced call is a new request, not a repeat of the held one', () => {
        const forced = askUserV2Body({ ...args, force: true, force_reason: '只有用户知道' }, 'round1')
        expect(forced).toMatchObject({ force: true, force_reason: '只有用户知道' })
        expect(forced.request_id).not.toBe(askUserV2Body(args, 'round1').request_id)
    })

    it('tells the agent what to do next', () => {
        expect(describeAskUser({ inbox_item_id: 'ib1' })).toContain('in the inbox')
        expect(describeAskUser({ ok: false, code: 'conflict', message: '没有问用户：…', next: '先查代码' })).toBe('没有问用户：…\nNext: 先查代码')
    })
})
