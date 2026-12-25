import { describe, expect, it } from 'vitest'
import { HubStart } from './hubStart'

describe('HubStart', () => {
    it('the start context is no turn of its own: it goes with the first words of work, once; the identity is kept', () => {
        const h = new HubStart()
        expect(h.take('## 记忆（带上了 3 条）', { source: 'status-pack', appendSystemPrompt: '你是测试员' })).toBeNull()
        expect(h.instructions).toBe('你是测试员')
        expect(h.take('[trigger] line/1\n列两种树', {})).toBe('## 记忆（带上了 3 条）\n\n---\n\n[trigger] line/1\n列两种树')
        expect(h.take('再加一种', {})).toBe('再加一种')
        expect(h.instructions).toBe('你是测试员')
    })
    it('a session without a hub start takes its words as they are; a later identity replaces the first', () => {
        const h = new HubStart()
        expect([h.take('hi', undefined), h.instructions]).toEqual(['hi', ''])
        h.take('go on', { appendSystemPrompt: '你是主管' }); expect(h.instructions).toBe('你是主管')
    })
})
