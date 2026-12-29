/**
 * When the rules change, what does a conversation that is already open hear, and when?
 *
 * - What the user said or changed, and what keeps harm away (memory/news.ts): with its next round, as a few lines under the words.
 * - Everything else: once a day. The first round after RULES_HOUR brings the whole start, if it reads otherwise than what it has. Codex and
 *   Gemini read their start only when they begin: they get the lines that are new in it.
 * - A new session, or one opened again: always the newest.
 *
 * The start stands before the whole conversation. Claude Code takes another one only with a new process, which writes the conversation to
 * the cache anew. So a restart of the hub must not send it to every open session. At night the
 * cache is gone anyhow, and lines under the words cost no more than themselves.
 */
import type { Database } from 'bun:sqlite'
import { told } from '../memory/news'
import { flavorOf, GONE_HEAD, NEWS_HEAD, readTold, type Told } from './told'

/** After the nightly work of the memory (3:00), before the first digest (7:50). Time of this machine. */
export const RULES_HOUR = Number(process.env.MATEMIND_V2_RULES_HOUR ?? 4)
/** More than this in one note: the whole start, for who can take it. */
const NOTE_MAX = 2_000

/** The last time it struck RULES_HOUR. */
export function lastRenewal(now: number, hour = RULES_HOUR): number {
    const at = new Date(now)
    at.setHours(hour, 0, 0, 0)
    if (at.getTime() > now) at.setDate(at.getDate() - 1)
    return at.getTime()
}

export interface StartSource {
    render(lineId: string, preview?: boolean): Promise<string>
    news(lineId: string, had: string, since: number): Promise<{ added: string[]; gone: string[] }>
}

/** What stands in the start now and was not said to this session, line by line. An order or a mark more is no news. */
export const newLines = (start: string, had: string): string[] =>
    start.split('\n').map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, '').trim()).filter((line) => line && !/^(?:<\/?[a-z-]+>|#+\s.*)$/.test(line) && !told(had, line))

const noteOf = (news: { added: string[]; gone: string[] }): string => [
    ...(news.added.length || news.gone.length ? [NEWS_HEAD] : []), ...news.added.map((rule) => `- ${rule}`),
    ...(news.gone.length ? [GONE_HEAD, ...news.gone.map((rule) => `- ${rule}`)] : []),
].join('\n')

const NOTHING = { systemPrompt: '', note: '', sent: () => {} }

export class StartUpdates {
    private readonly known = new Map<string, Told & { agent: string; checked: number }>()

    constructor(private readonly db: Database, private readonly source: StartSource, private readonly now: () => number, private readonly hour = RULES_HOUR) {}

    /** A new session got this with its first message. */
    began(sessionId: string, key: string, text: string, agent: string): void {
        const at = this.now()
        this.known.set(sessionId, { agent, key, text, at, sent: [], checked: at })
    }

    /**
     * What goes with this round. again: it was sent before, and may have reached nobody. Call sent() when it went out: until then
     * nothing counts as told.
     */
    async forRound(r: { sessionId: string; lineId: string; roundId: string; agent: string; key: string; again: boolean }): Promise<{ systemPrompt: string; note: string; sent: () => void }> {
        const now = this.now()
        let has = this.known.get(r.sessionId)
        if (!has) {
            const read = readTold(this.db, r.sessionId)
            if (read) this.known.set(r.sessionId, has = { ...read, agent: flavorOf(this.db, r.sessionId) ?? r.agent, checked: read.at })
        }
        const whole = async (note = '') => {
            const text = await this.source.render(r.lineId)
            return { systemPrompt: text, note, sent: () => { if (text) this.known.set(r.sessionId, { agent: 'claude', key: r.key, text, at: now, sent: note ? [{ roundId: r.roundId, text: note }] : [], checked: now }) } }
        }
        // Only Claude takes its start anew while it runs. The others got theirs when they began.
        const claude = (has?.agent ?? flavorOf(this.db, r.sessionId) ?? r.agent) === 'claude'
        if (!has) return claude ? await whole() : NOTHING
        if (claude && has.key !== r.key) return await whole()
        if (!has.text) return NOTHING

        const held = has, before = held.sent.filter((s) => s.roundId !== r.roundId), had = [held.text, ...before.map((s) => s.text)].join('\n')
        let note = '', due = false
        try {
            const news = await this.source.news(r.lineId, had, held.at), night = lastRenewal(now, this.hour)
            if (held.at < night && held.checked < night) {
                const start = await this.source.render(r.lineId, true)
                if (claude) due = start !== held.text
                else news.added = [...new Set([...news.added, ...newLines(start, had)])]
            }
            note = noteOf(news)
        } catch (error) {
            console.warn(`[lines] round ${r.roundId} goes without a look at the rules:`, error)
        }
        // Beside the whole start the note is for a process of an older CLI, which keeps the start it began with.
        const short = note.length > NOTE_MAX ? `${note.slice(0, NOTE_MAX)}\n…（其余见开头的规矩）` : note
        if (due || (claude && note.length > NOTE_MAX)) return await whole(short)
        return {
            // The same words again change nothing for a session that has them.
            systemPrompt: claude && r.again ? held.text : '', note: claude ? short : note,
            sent: () => { held.checked = now; held.sent = note ? [...before, { roundId: r.roundId, text: note }] : held.sent },
        }
    }
}
