/**
 * What the hub gives a new session before its first work: who it is and the rules (meta.appendSystemPrompt), and the start
 * context (meta.source status-pack). Claude Code has a field for the first and takes the second as a message. Codex and Gemini
 * take the first as their instructions; the second goes in front of the first words of work: as a message of its own it would be
 * a turn, answered for nobody. One process has one session, so there is one of these.
 */
import type { MessageMeta } from '@/api/types'

export class HubStart {
    private identity = ''
    private pack = ''

    /** The words to queue, or null when there is nothing to do yet. */
    take(text: string, meta: MessageMeta | undefined): string | null {
        if (typeof meta?.appendSystemPrompt === 'string' && meta.appendSystemPrompt.trim()) this.identity = meta.appendSystemPrompt.trim()
        if (meta?.source === 'status-pack') {
            this.pack = text.trim()
            return null
        }
        const words = this.pack ? `${this.pack}\n\n---\n\n${text}` : text
        this.pack = ''
        return words
    }

    /** Who this session is and its rules. '' for a session that is no employee's. */
    get instructions(): string { return this.identity }
}

export const hubStart = new HubStart()
