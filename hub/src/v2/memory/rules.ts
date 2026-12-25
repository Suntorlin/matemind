/**
 * The standing rules a session starts with, for its system prompt. Two places hold them:
 * - MEMORY.md of the instance: the user's rules as the old system kept them. Some of them are fuller there, a few are
 *   only there, so the file is not dropped.
 * - the memory database: principles of the line's layers, and what the user pinned.
 * Each rule is said once. The file wins, unless the user changed or switched off that rule in the database afterwards.
 * Experience and facts stay out: the session looks them up with memory_search when it needs them.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import type { StoredEntry } from './store'

export interface RulesFile { text: string; changedAt: number }

export function readRulesFile(path: string): RulesFile | null {
    try { return existsSync(path) ? { text: readFileSync(path, 'utf8'), changedAt: statSync(path).mtimeMs } : null } catch { return null }
}

const bare = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s`*"'“”‘’，。；：:,.;()（）、!！?？]/g, '')
/** Two versions of one rule begin with the same words. */
const HEAD = 14
const headOf = (text: string) => bare(text).slice(0, HEAD)
export const sameRule = (a: string, b: string): boolean => { const x = headOf(a), y = headOf(b); return x.length >= 8 && y.length >= 8 && (x.startsWith(y) || y.startsWith(x)) }

interface Section { title: string; rules: string[] }
function sections(text: string): Section[] {
    const out: Section[] = []
    for (const line of text.split('\n')) {
        const head = /^#{1,4}\s+(.+?)\s*$/.exec(line)
        if (head) { out.push({ title: head[1]!, rules: [] }); continue }
        const at = out.at(-1) ?? (out.push({ title: '', rules: [] }), out[0]!)
        if (/^\s*[-*]\s+/.test(line)) at.rules.push(line.replace(/^\s*[-*]\s+/, '').trim())
        else if (line.trim() && at.rules.length) at.rules[at.rules.length - 1] += `\n${line.trim()}`
        else if (line.trim()) at.rules.push(line.trim())
    }
    return out.filter((s) => s.rules.length)
}

/**
 * carried: what the line's layers give (principles and pinned ones). known: every entry of the database that can speak
 * about a rule of the file, switched off ones too.
 */
export function mergeRules(file: RulesFile | null, carried: StoredEntry[], known: Pick<StoredEntry, 'text' | 'status' | 'version' | 'updatedAt'>[]): { markdown: string; count: number } {
    const later = known.filter((e) => file && e.updatedAt > file.changedAt)
    const own = (file ? sections(file.text) : []).map((s) => ({ ...s, rules: s.rules.flatMap((r) => {
        const about = known.filter((e) => sameRule(e.text, r)), on = about.filter((e) => e.status === 'active')
        // Said anew in the database since: the new words stand in its place. Switched off since, and no other version is on: gone.
        const anew = on.find((e) => e.version > 1 && later.includes(e))
        return anew ? [anew.text] : !on.length && about.some((e) => e.status === 'archived' && later.includes(e)) ? [] : [r]
    }) })).filter((s) => s.rules.length)
    const said = own.flatMap((s) => s.rules), rest = carried.filter((e) => !said.some((r) => sameRule(r, e.text)))
    const parts = [
        ...own.map((s) => `${s.title ? `### ${s.title}\n` : ''}${s.rules.map((r) => `- ${r}`).join('\n')}`),
        ...(rest.length ? [`${own.length ? '### 另外\n' : ''}${rest.map((e) => `- ${e.text} <!-- m:${e.id} -->`).join('\n')}`] : []),
    ]
    return { markdown: parts.join('\n\n'), count: said.length + rest.length }
}
