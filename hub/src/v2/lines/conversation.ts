import { wordsOf } from './agentMessage'

/** One stored message as the dialogue shows it. */
export function toConversation(
    lineId: string,
    m: { id: string; session_id: string; content: string; created_at: number },
    source: (roundId: string) => { role: 'line' | 'user' | 'system'; from: string | null } = () => ({ role: 'user', from: null }),
) {
    let role: 'user' | 'agent' | 'system' | 'line' = 'system'
    let text = ''
    let roundId: string | null = null
    let from: string | null = null
    let failed = false
    try {
        const c = JSON.parse(m.content) as { role?: string; content?: unknown; meta?: { round?: { roundId?: string }; from?: string } }
        roundId = c.meta?.round?.roundId ?? null
        from = c.meta?.from ?? null
        if (c.role === 'user' && roundId) {
            // An injected round: role line only when another line sent it.
            const src = source(roundId)
            role = src.role
            from = src.from ?? from
        } else role = c.role === 'user' ? 'user' : c.role === 'agent' ? 'agent' : 'system'
        const said = wordsOf(c.content as never)
        text = said.text
        failed = role === 'agent' && said.failed
    } catch {
        text = ''
    }
    return { id: m.id, lineId, sessionId: m.session_id, roundId, role, from, text, attachments: [], createdAt: m.created_at, ...(failed ? { failed } : {}) }
}
