/**
 * For whom a new memory holds. The judge says where a
 * sentence could be true, and that is nearly always everywhere. So it stays with the employee it was said to, unless the user
 * says in so many words that it is for everybody, or from now on for all, and names no project and no employee.
 */
import type { Database } from 'bun:sqlite'
import { mostSimilar } from './adapters/similarity'
import { usersPart } from './answer'

const EVERYBODY = /所有人|所有的?(?:数字)?员工|全体|全员|每一?[位个](?:数字)?员工|(?:你们|大家)[^，。；,;？?]{0,6}(?:都|全)|以后[^，。；,;？?]{0,8}(?:都|一律)|\b(?:everyone|everybody|all (?:agents|employees))\b/i
/** 「不是所有人都要」, 「不用全员」: said of everybody, and not meant for them. */
const NOT_EVERYBODY = /(?:不是|不用|不必|不需要|别让?|不要让?)[^，。；,;]{0,4}(?:所有|全员|全体|每)/
/** Parts of employee names that name no project. */
const COMMON = new Set(['agent', 'owner', 'image', 'video', 'note'])

/** The names of projects and employees that narrow a rule. Matched as words, so 「PA」 is not found in 「page」. */
export function namesOf(db: Database, namespace: string): string[] {
    const read = <T>(sql: string): T[] => { try { return db.query(sql).all(namespace) as T[] } catch { return [] } }
    const out = new Set<string>()
    for (const row of read<{ name: string; label: string | null; aliases: string | null }>('SELECT name, label, aliases FROM domains WHERE namespace = ?')) {
        let aliases: string[] = []
        try { aliases = JSON.parse(row.aliases ?? '[]') as string[] } catch { /* the name is enough */ }
        for (const name of [row.name, row.label, ...aliases]) if (name) out.add(name)
    }
    for (const { name } of read<{ name: string }>('SELECT name FROM employees WHERE namespace = ?')) {
        out.add(name)
        for (const part of name.split(/\s+/)) if (/^[a-z]{4,}$/i.test(part) && !COMMON.has(part.toLowerCase())) out.add(part)
    }
    return [...out].filter((name) => name.trim().length >= 2)
}
export const named = (text: string, names: string[]): string | null => names.find((name) => new RegExp(`(?<![a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i').test(text)) ?? null

/**
 * May this hold for everybody? null = yes; else why not, for the record. whole: all the user wrote, before it was cut into sentences.
 * byUser: these are the user's own words. What an employee passes on in its own wording says nothing about whom the user meant.
 */
export function whyOwn(sentence: string, whole: string, byUser: boolean, names: string[]): string | null {
    if (!byUser) return '员工转述的，看不出用户是不是说给所有人'
    // Of a decision only what they picked or wrote is theirs.
    const said = usersPart(whole)
    const parts = said.split(/(?<=[。！？!?；;\n])/u).map((text) => ({ text })), near = mostSimilar(sentence, parts, 1)[0]?.text ?? ''
    const clear = [said !== whole ? '' : sentence, near].some((text) => EVERYBODY.test(text) && !NOT_EVERYBODY.test(text) && !/[？?]\s*$|[吗么呢]\s*(?:[，。,]|$)/.test(text))
    if (!clear) return '用户没有明说给所有人'
    const name = named(sentence, names) ?? named(whole, names)
    return name ? `提到了「${name}」` : null
}
