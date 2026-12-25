/**
 * What the observer reads from a session's stored messages: when it last wrote, the shell commands it ran, its
 * latest step in a few words for the task page, and whether its latest reply was Claude refusing for quota.
 */
import { claudeAuthFailure, claudeQuotaRefusal, isObject } from '@matemind/protocol'
import { unwrapRoleWrappedRecordEnvelope } from '@matemind/protocol/messages'
import type { StoredMessage } from '../store/types'
import { extractToolBlocks } from '../sync/teams'

const SHELL_TOOLS = new Set(['Bash', 'CodexBash', 'shell', 'exec_command'])

export type SessionActivity = {
    lastMessageAt: number
    commands: string[]
    lastStep: string | null
    /** The latest reply is the account's quota refusal ("You've hit your weekly limit · resets …"), and when. */
    quota: { text: string; at: number } | null
    /** The latest reply is the account's login failure ("Failed to authenticate: …"), and when. */
    auth: { text: string; at: number } | null
}

export function sessionActivity(messages: StoredMessage[], since: number): SessionActivity {
    let lastMessageAt = 0
    let lastStep: { at: number; text: string } | null = null
    let quota: SessionActivity['quota'] = null
    let auth: SessionActivity['auth'] = null
    const commands: string[] = []
    for (const message of messages) {
        lastMessageAt = Math.max(lastMessageAt, message.createdAt)
        const envelope = unwrapRoleWrappedRecordEnvelope(parse(message.content))
        const content = envelope && isObject(envelope.content) ? envelope.content as Record<string, unknown> : null
        if (!content) continue
        const data = content.type === 'output' && isObject(content.data) ? content.data as Record<string, unknown> : null
        if (data?.type === 'assistant') {
            const refusal = claudeQuotaRefusal(data.message)
            quota = refusal ? { text: refusal, at: message.createdAt } : null
            const failure = claudeAuthFailure(data.message)
            auth = failure ? { text: failure, at: message.createdAt } : null
        }
        for (const block of extractToolBlocks(content)) {
            const step = describeStep(block.name, block.input)
            if (step && (!lastStep || message.createdAt >= lastStep.at)) lastStep = { at: message.createdAt, text: step }
            if (message.createdAt <= since || !SHELL_TOOLS.has(block.name)) continue
            const command = shellCommand(block.input)
            if (command) commands.push(command)
        }
    }
    return { lastMessageAt, commands, lastStep: lastStep?.text ?? null, quota, auth }
}

/** The text of the newest user message, or null. A session moved after a refused first turn gets it again. */
export function lastUserText(messages: StoredMessage[]): string | null {
    for (let i = messages.length - 1; i >= 0; i--) {
        const record = parse(messages[i].content)
        if (!isObject(record) || record.role !== 'user') continue
        const content = isObject(record.content) ? record.content as Record<string, unknown> : null
        if (content?.type === 'text' && typeof content.text === 'string' && content.text.trim()) return content.text
    }
    return null
}

/**
 * When the session last did work: its newest message that is not a hub event. A notice the hub writes into every
 * session (an expired account, a restart) is no work, so it does not keep an idle clone from being archived.
 */
export function lastWorkAt(messages: StoredMessage[]): number {
    let last = 0
    for (const message of messages) {
        if (message.createdAt <= last) continue
        const envelope = unwrapRoleWrappedRecordEnvelope(parse(message.content))
        const content = envelope && isObject(envelope.content) ? envelope.content as Record<string, unknown> : null
        if (content?.type === 'event') continue
        last = message.createdAt
    }
    return last
}

/**
 * The session asked someone after `since` and may wait for the answer: an ask_user call, a send with kind=ask, or
 * Claude's own question tool.
 */
export function sessionAsked(messages: StoredMessage[], since: number): boolean {
    for (const message of messages) {
        if (message.createdAt <= since) continue
        const envelope = unwrapRoleWrappedRecordEnvelope(parse(message.content))
        const content = envelope && isObject(envelope.content) ? envelope.content as Record<string, unknown> : null
        if (!content) continue
        for (const block of extractToolBlocks(content)) {
            const name = block.name.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '')
            if (name === 'ask_user' || name === 'AskUserQuestion') return true
            if (name === 'send' && block.input.kind === 'ask') return true
        }
    }
    return false
}

function shellCommand(input: Record<string, unknown>): string | null {
    const command = input.command
    if (typeof command === 'string') return command
    if (Array.isArray(command)) return command.map(String).join(' ')
    return null
}

const STEP_MAX = 80

/** A tool call in a few words: what it ran, changed, read or searched. */
export function describeStep(tool: string, input: Record<string, unknown>): string | null {
    const file = (key: string) => typeof input[key] === 'string' ? (input[key] as string).split('/').filter(Boolean).pop() ?? null : null
    let step: string | null
    if (SHELL_TOOLS.has(tool)) step = shellCommand(input) ? `运行 ${shellCommand(input)!.split('\n')[0]}` : null
    else if (tool === 'Edit' || tool === 'MultiEdit' || tool === 'Write' || tool === 'NotebookEdit') step = `改 ${file('file_path') ?? file('notebook_path') ?? '文件'}`
    else if (tool === 'Read') step = `读 ${file('file_path') ?? '文件'}`
    else if (tool === 'Grep' || tool === 'Glob') step = `搜索 ${typeof input.pattern === 'string' ? input.pattern : ''}`.trim()
    else if (tool === 'Task' || tool === 'Agent') step = '派了一个子 agent'
    else if (tool.startsWith('mcp__')) step = `调用 ${tool.split('__').pop()}`
    else step = tool
    return step && step.length > STEP_MAX ? `${step.slice(0, STEP_MAX - 1)}…` : step
}

function parse(content: unknown): unknown {
    if (typeof content !== 'string') return content
    try {
        return JSON.parse(content)
    } catch {
        return null
    }
}
