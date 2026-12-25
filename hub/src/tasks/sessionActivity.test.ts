import { describe, expect, it } from 'bun:test'
import type { StoredMessage } from '../store/types'
import { describeStep, lastUserText, lastWorkAt, sessionActivity, sessionAsked } from './sessionActivity'

describe('describeStep', () => {
    it('says what a tool call does in a few words', () => {
        expect(describeStep('Bash', { command: 'npm test\nnpm run lint' })).toBe('运行 npm test')
        expect(describeStep('Edit', { file_path: '/repo/src/todo.js' })).toBe('改 todo.js')
        expect(describeStep('Read', { file_path: '/repo/README.md' })).toBe('读 README.md')
        expect(describeStep('Grep', { pattern: 'count\\(' })).toBe('搜索 count\\(')
        expect(describeStep('mcp__matemind__subtask_done', {})).toBe('调用 subtask_done')
    })

    it('keeps a long command to one short line', () => {
        expect(describeStep('Bash', { command: `echo ${'x'.repeat(200)}` })!.length).toBe(80)
    })
})

describe('sessionActivity quota', () => {
    const reply = (seq: number, model: string, text: string): StoredMessage => ({
        id: `m${seq}`, sessionId: 's1', seq, localId: null, createdAt: seq * 1000,
        content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { model, role: 'assistant', content: [{ type: 'text', text }] } } } }
    } as StoredMessage)
    const ready = (seq: number): StoredMessage => ({ id: `m${seq}`, sessionId: 's1', seq, localId: null, createdAt: seq * 1000, content: { role: 'agent', content: { id: 'e', type: 'event', data: { type: 'ready' } } } } as StoredMessage)
    const limit = "You've hit your weekly limit · resets Oct 31 at 4pm (Asia/Tokyo)"

    it('reports the refusal while it is the latest reply', () => {
        expect(sessionActivity([reply(1, 'claude-opus-5-5', 'working'), reply(2, '<synthetic>', limit), ready(3)], 0).quota).toEqual({ text: limit, at: 2000 })
    })

    it('forgets it once a real reply follows, and ignores a warning', () => {
        expect(sessionActivity([reply(1, '<synthetic>', limit), reply(2, 'claude-opus-5-5', 'back')], 0).quota).toBeNull()
        expect(sessionActivity([reply(1, '<synthetic>', 'Approaching usage limit · resets at 4pm')], 0).quota).toBeNull()
    })

    it('reports a login failure while it is the latest reply', () => {
        const expired = 'Failed to authenticate: this login reached its time limit and cannot be renewed.'
        const activity = sessionActivity([reply(1, 'claude-opus-5-5', 'working'), reply(2, '<synthetic>', expired), ready(3)], 0)
        expect(activity.auth).toEqual({ text: expired, at: 2000 })
        expect(activity.quota).toBeNull()
        expect(sessionActivity([reply(1, '<synthetic>', expired), reply(2, 'claude-opus-5-5', 'back')], 0).auth).toBeNull()
    })
})

describe('sessionAsked', () => {
    const call = (seq: number, name: string, input: Record<string, unknown>): StoredMessage => ({
        id: `m${seq}`, sessionId: 's1', seq, localId: null, createdAt: seq * 1000,
        content: { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${seq}`, name, input }] } } } }
    } as StoredMessage)

    it('sees an ask_user call or a send with kind=ask after the time, and nothing before it', () => {
        expect(sessionAsked([call(5, 'mcp__matemind__ask_user', { question: '选哪个？' })], 1000)).toBe(true)
        expect(sessionAsked([call(5, 'mcp__matemind__send', { to: 'parent', kind: 'ask', text: '?' })], 1000)).toBe(true)
        expect(sessionAsked([call(5, 'mcp__matemind__send', { to: 'parent', kind: 'result', text: 'ok' })], 1000)).toBe(false)
        expect(sessionAsked([call(1, 'mcp__matemind__ask_user', { question: '早先问的' })], 1000)).toBe(false)
    })
})

describe('lastWorkAt', () => {
    const at = (seq: number, content: unknown): StoredMessage => ({ id: `m${seq}`, sessionId: 's1', seq, localId: null, createdAt: seq * 1000, content } as StoredMessage)
    it('skips hub events, such as an expired-account notice, so they do not count as work', () => {
        const messages = [
            at(1, { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { content: [] } } } }),
            at(2, { role: 'user', content: { type: 'text', text: '收到' } }),
            at(9, { role: 'agent', content: { id: 'e', type: 'event', data: { type: 'message', message: '原账号已失效' } } })
        ]
        expect(lastWorkAt(messages)).toBe(2000)
        expect(lastWorkAt([])).toBe(0)
    })
})

describe('sessionActivity credits and lastUserText', () => {
    const at = (seq: number, content: unknown): StoredMessage => ({ id: `m${seq}`, sessionId: 's1', seq, localId: null, createdAt: seq * 1000, content } as StoredMessage)
    const synthetic = (seq: number, text: string) => at(seq, { role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } } } })
    const user = (seq: number, text: string) => at(seq, { role: 'user', content: { type: 'text', text } })

    it('reads "out of usage credits" as a quota refusal', () => {
        const credits = "You're out of usage credits. Switch to another model, or manage usage credits at https://claude.ai/settings/usage?from=cc_cli_limit_message, to continue."
        expect(sessionActivity([user(1, '任务'), synthetic(2, credits)], 0).quota).toEqual({ text: credits, at: 2000 })
    })

    it('finds the newest user text, skipping agent records', () => {
        expect(lastUserText([user(1, '第一条'), user(2, '分身任务：做 X'), synthetic(3, 'You\'re out of usage credits.')])).toBe('分身任务：做 X')
        expect(lastUserText([synthetic(1, 'x')])).toBeNull()
        // Stored content can also be a JSON string.
        expect(lastUserText([at(1, JSON.stringify({ role: 'user', content: { type: 'text', text: '原任务' } }))])).toBe('原任务')
    })
})
