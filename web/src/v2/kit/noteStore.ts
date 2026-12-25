import { useMemo, useSyncExternalStore } from 'react'
import { t } from '@/i18n/runtime'

/** Notes the user writes on a report (批注). They stay on this device, by report, until they are sent. The kinds are kept with them, so they are in Chinese in every language; t() shows one. */
export type NoteKind = '引文' | '段落' | '标题' | '列表项' | '表格' | '表格行' | '图' | '流程图' | '代码' | '提示框' | '引用' | '数字' | '折叠栏' | '问题' | '整份报告'
/** Where a note stands. sig: the first words of its block, without spaces; nth: which one, when a section has the same words twice. */
export type Place = {
    kind: NoteKind; sec: string; /** The heading of the section, as people read it. */ where: string; sig: string; nth: number
    /** The first words of the block, or what a picture shows. */ label: string
    /** Its place among all blocks, for the order in the message. */ pos: number
    /** The folds around it, the outer one first. */ folds?: string[]
    quote?: string; /** Where the quote starts in its block, spaces not counted. */ from?: number
}
export type Note = Place & { id: string; text: string }
/** keys: every name the report goes by (its id, its share token). */
export type NoteSet = { id: string; keys: string[]; title: string; url: string | null; notes: Note[] }
export type NoteOf = Pick<NoteSet, 'id' | 'title'> & { shareUrl?: string | null }

const KEY = 'matemind.notes.', SENT = 'matemind.sentNotes'
type Sent = { text: string; words: string; sets: NoteSet[] }

const parse = <T,>(raw: string | null): T | null => { try { return raw ? JSON.parse(raw) as T : null } catch { return null } }
function readAll(): Map<string, NoteSet> {
    const out = new Map<string, NoteSet>()
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i), s = k?.startsWith(KEY) ? parse<NoteSet>(localStorage.getItem(k)) : null
            if (s && Array.isArray(s.notes) && Array.isArray(s.keys)) out.set(s.id, s)
        }
    } catch { /* no storage: the notes live as long as the page */ }
    return out
}

let all = readAll()
const subs = new Set<() => void>()
const written = (s: NoteSet) => s.notes.filter((n) => n.text.trim())
function put(s: NoteSet) {
    all = new Map(all).set(s.id, s)
    // Only what has words goes on the disk: an empty note is one the user has just opened.
    try { const notes = written(s); if (notes.length) localStorage.setItem(KEY + s.id, JSON.stringify({ ...s, notes })); else localStorage.removeItem(KEY + s.id) } catch { /* no storage */ }
    subs.forEach((f) => f())
}
// Another tab wrote. The empty note that is open here is not on the disk, so it is kept.
if (typeof window !== 'undefined') window.addEventListener('storage', (e) => {
    if (e.key && !e.key.startsWith(KEY)) return
    const next = readAll()
    for (const s of all.values()) { const open = s.notes.filter((n) => !n.text.trim()); if (open.length) next.set(s.id, { ...s, notes: [...(next.get(s.id)?.notes ?? []), ...open] }) }
    all = next
    subs.forEach((f) => f())
})

const useAll = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => all, () => all)
const none: Note[] = []
/** The notes of one report, the open empty one too. */
export const useNotes = (id: string): Note[] => useAll().get(id)?.notes ?? none
/** The notes with words of several reports, in the order of the names. */
export function useNoteSets(keys: (string | null | undefined)[]): NoteSet[] {
    const now = useAll(), names = keys.join(' ')
    return useMemo(() => {
        const list = names.split(' ').filter(Boolean)
        return [...now.values()].map((s) => ({ s, at: list.findIndex((k) => s.id === k || s.keys.includes(k)) })).filter((x) => x.at >= 0)
            .sort((a, b) => a.at - b.at).map(({ s }) => ({ ...s, notes: inOrder(written(s)) })).filter((s) => s.notes.length)
    }, [now, names])
}
const inOrder = (notes: Note[]) => [...notes].sort((a, b) => a.pos - b.pos || (a.from ?? -1) - (b.from ?? -1))

let made = 0
export function addNote(r: NoteOf, key: string, at: Place, text = ''): Note {
    const s = all.get(r.id), n: Note = { ...at, id: `${Date.now().toString(36)}${(made++).toString(36)}`, text }
    put({ id: r.id, keys: [...new Set([...(s?.keys ?? []), r.id, key])], title: r.title, url: r.shareUrl ?? s?.url ?? null, notes: [...(s?.notes ?? []), n] })
    return n
}
export function writeNote(report: string, id: string, text: string) { const s = all.get(report); if (s) put({ ...s, notes: s.notes.map((n) => (n.id === id ? { ...n, text } : n)) }) }
/** Takes notes out. The returned function puts them back. */
export function dropNotes(sets: { id: string; notes: { id: string }[] }[]): () => void {
    const gone: NoteSet[] = []
    for (const { id, notes } of sets) {
        const s = all.get(id), out = new Set(notes.map((n) => n.id))
        if (!s) continue
        gone.push({ ...s, notes: s.notes.filter((n) => out.has(n.id)) })
        put({ ...s, notes: s.notes.filter((n) => !out.has(n.id)) })
    }
    return () => restore(gone)
}
export const dropEmpty = (report: string) => { const s = all.get(report); if (s?.notes.some((n) => !n.text.trim())) put({ ...s, notes: written(s) }) }
function restore(sets: NoteSet[]) {
    for (const g of sets) { const s = all.get(g.id); put({ ...g, notes: [...(s?.notes ?? []), ...g.notes.filter((n) => !s?.notes.some((x) => x.id === n.id))] }) }
}

/* ------------------------------------------------------------ the message */
export const onAll = (n: Pick<Note, 'kind'>) => n.kind === '整份报告' // i18n: raw
const line = (n: Note, i: number) => {
    const what = onAll(n) ? '' : n.quote ? `${n.quote.length < 12 && n.label && n.label !== n.quote ? `「${n.label}」里的` : ''}引文「${n.quote}」：` : `${t(n.kind)}「${n.label}」：`
    return `${i + 1}. 【${onAll(n) ? t(n.kind) : n.where}】${what}${n.text.trim().replace(/\n+/g, '\n   ')}`
}
/** All notes and the words of the box as one message. A line is 「【小节】引文「…」：意见」, as on the share page. about: the question the words are about. */
export function packNotes(sets: NoteSet[], words = '', about?: string): string {
    const parts = sets.map((s) => [`${s.notes.length} 条批注，请逐条处理。报告《${s.url && s.title.length > 40 ? `${s.title.slice(0, 40)}…` : s.title}》`, ...s.notes.map(line), ...(s.url ? [`报告地址：${s.url}`] : [])].join('\n'))
    return [...parts, ...(words.trim() ? [`${about ? `关于「${about}」` : '另外'}：${words.trim()}`] : [])].join('\n\n')
}

/** After sending: the notes leave the report. What was sent stays known on this device, so 撤回 can put each note back. */
export function notesSent(text: string, sets: NoteSet[], words: string) {
    try { localStorage.setItem(SENT, JSON.stringify([...(parse<Sent[]>(localStorage.getItem(SENT)) ?? []), { text, words, sets }].slice(-10))) } catch { /* no storage */ }
    dropNotes(sets)
}
/** Puts the notes of a message back on their report. Returns the words that went with them; null = the message had no notes. */
export function notesBack(text: string): string | null {
    const list = (() => { try { return parse<Sent[]>(localStorage.getItem(SENT)) ?? [] } catch { return [] } })(), hit = [...list].reverse().find((x) => text.includes(x.text))
    if (!hit) return null
    try { localStorage.setItem(SENT, JSON.stringify(list.filter((x) => x !== hit))) } catch { /* no storage */ }
    restore(hit.sets)
    return hit.words
}
