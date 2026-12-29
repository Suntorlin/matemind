/**
 * What changed in the rules of a session since it was told them, and cannot wait for the nightly renewal (lines/startUpdates.ts): the user
 * said or changed it, or it is about money, deleting, going outside, a push, keys, production, content or what cannot be undone. By words and by the record of who changed what: no model, no paid call.
 */
import { bare, sameRule, type RulesFile } from './rules'
import { byUser, isUser, lastActor, readsAsPermission } from './permission'
import { startKind } from './start'
import type { MemoryV2Store, StoredEntry } from './store'

export interface RuleNews { added: string[]; gone: string[] }

/** Is this said in there? Word for word, but for marks and spaces. */
export function told(had: string, text: string): boolean { return bare(had).includes(bare(text)) }

export function rulesNews(input: {
    store: MemoryV2Store
    /** The rules a new session of this line would get now: those of the file, and the others. */
    fromFile: readonly string[]; carried: readonly StoredEntry[]
    /** Every entry that can speak about this line, those switched off too, with their own words. */
    known: readonly StoredEntry[]
    file: RulesFile | null
    /** The entry waits (start-memory.json hold), or reads like a permission and no word of the user is behind it. */
    withheld: (entry: StoredEntry) => boolean
    had: string; since: number
}): RuleNews {
    const { store, had, since } = input, words = bare(had)
    const has = (text: string) => words.includes(bare(text))
    const changed = (entry: StoredEntry) => entry.updatedAt > since
    const added = [
        // The file is the user's. A rule of it also reads anew when an entry of the same rule changed (rules.ts).
        ...input.fromFile.filter((rule) => !has(rule) && ((input.file?.changedAt ?? 0) > since || input.known.some((entry) => changed(entry) && sameRule(entry.text, rule)))),
        ...input.carried.filter((entry) => !has(entry.text) && changed(entry) && (byUser(store, entry) || startKind(entry) !== null)).map((entry) => entry.text)
    ]
    const now = bare([...input.fromFile, ...input.carried.map((entry) => entry.text)].join('\n'))
    // Not one that only stands in another's place, or came in two wordings: that rule holds as before, and 「不再算数」 would undo it.
    const gone = input.known.filter((entry) => has(entry.text) && !now.includes(bare(entry.text)) && (
        entry.status === 'active' ? readsAsPermission(entry.text) && input.withheld(entry) : changed(entry) && isUser(lastActor(store, entry.id, 'archive'))
    )).map((entry) => entry.text)
    return { added: [...new Set(added)], gone: [...new Set(gone)] }
}
