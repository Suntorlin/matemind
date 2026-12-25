/**
 * What the memory context needs besides the kernel ports. The module wires real adapters;
 * tests use the in-memory ones below.
 */
import type { InboxPort } from '../kernel/ports'

export type MemoryInboxPort = InboxPort
export type InboxPut = Parameters<InboxPort['put']>[0]

/** Writes long text (Jev only answers questions): split material into one-sentence memories. */
export interface ExtractorPort {
    extract(text: string, hint: { origin: string }): Promise<string[]>
    /** A model reads the material (ChatExtractor). Without one, an agent's material longer than one sentence is not written. */
    readonly model?: boolean
}

/** Publishes markdown as a report (the user's material, the morning report). Optional. */
export interface ReportPort {
    create(input: { title: string; markdown: string; metadata: Record<string, unknown> }): Promise<{ id: string }>
}

/** In-memory inbox with the same dedupe rule as SqlInbox: an open item with the same key is counted, not repeated. */
export class MemoryInboxCollector implements InboxPort {
    items: Array<InboxPut & { id: string; count: number }> = []
    put(item: InboxPut): string {
        const open = item.dedupeKey ? this.items.find((existing) => existing.dedupeKey === item.dedupeKey) : undefined
        if (open) {
            open.count += 1
            return open.id
        }
        const id = `ib_${this.items.length + 1}`
        this.items.push({ ...item, id, count: 1 })
        return id
    }
}

/** Split on sentence ends; used when no extractor model is wired. */
export class SentenceSplitter implements ExtractorPort {
    async extract(text: string): Promise<string[]> {
        return text
            .split(/(?<=[。！？!?；;])\s*|\n+/u)
            .map((part) => part.replace(/^[-*\d.、)\s]+/u, '').trim())
            .filter((part) => part.length >= 4)
    }
}
