import { chat, jsonIn } from './adapters/chat'
import type { SpendLedger } from './judge'
import type { ExtractorPort } from './ports'

const SYSTEM = [
    'You turn material into memory candidates for one developer and their AI agents.',
    'Write each lasting fact, lesson, rule or preference as one short standalone sentence (one thing per sentence, at most 120 characters), in the language of the material.',
    'Leave out task progress, one-time status, small talk and secrets. When unsure, leave it out.',
    'Answer with JSON only: {"items":["..."]}. At most 12 items. If there is none, answer {"items":[]}.'
].join('\n')

/** Short single sentences skip the model; longer material goes to a small chat model. */
export class ChatExtractor implements ExtractorPort {
    readonly model = true
    constructor(private apiKey: string, private ledger: SpendLedger, private fetchFn?: typeof fetch) {}

    async extract(text: string): Promise<string[]> {
        const trimmed = text.trim()
        if (isOneSentence(trimmed)) return [trimmed]
        this.ledger.check()
        const started = Date.now()
        const reply = await chat({ apiKey: this.apiKey, system: SYSTEM, user: trimmed.slice(0, 8000), maxTokens: 1200, json: true, fetchFn: this.fetchFn })
        this.ledger.book('extract', reply.costUsd, Date.now() - started)
        const parsed = jsonIn(reply.content) as { items?: unknown } | null
        const items = Array.isArray(parsed?.items) ? parsed.items : []
        return items.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
    }
}

export function isOneSentence(text: string): boolean {
    if (text.length > 160 || text.includes('\n')) return false
    const ends = text.match(/[。！？!?；;]/gu)?.length ?? 0
    return ends <= 1 || (ends === 2 && /[。！？!?]$/u.test(text) && text.length <= 80)
}
