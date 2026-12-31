import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Attachment, Turn } from './model'
import type { DataSource } from './source'
import { useSource, v2Keys } from './hooks'

/**
 * What the user wrote or decided and the hub may not have yet. It is on this device before it goes out, so a page that
 * closes on the way loses nothing. Each has one request id for its whole life: the hub does the same id once, so trying
 * again, from this page, a page opened later or a second tab, never sends it twice.
 */
export type Say = { kind: 'say'; line: string; text: string; files: Attachment[]; /** The box the words go back to. */ draft: string; /** The last turn before it: what comes after may be this one. */ seen?: string | null }
export type Answer = { kind: 'answer'; ask: string; optionId?: string; note?: string; decided?: true; /** The hub has an older answer, which goes back first. */ again?: boolean; draft?: string }
/** key: what it is about, one at a time. sentAt: the hub has it; it stays until the dialogue shows it. */
export type Out = (Say | Answer) & { id: string; key: string; at: number; sentAt?: number }
/** What the page that wrote it does when it goes out. A page that is gone needs nothing. */
/** went: the thing was over for good, and the words opened this one. */
type Went = { stillOpen?: boolean; asked?: boolean; went?: string } | void
type Live = { /** true: it told the user itself. */ done?: (r: Went) => boolean | void; failed?: (error: unknown) => void }

const KEY = 'matemind.outbox', TRIED = 'matemind.outbox.tried'
/** Sent, and the dialogue still does not show it: then something else is wrong, and a ghost must not stand there. */
const GHOST_MS = 60_000
/** A send that failed may have reached the hub: the same words sent again within this time are the same message. */
const TRIED_MS = 30 * 60_000
/** Waits between tries while the hub does not answer. */
const AGAIN = [2_000, 5_000, 15_000, 60_000]

export const online = () => typeof navigator === 'undefined' || navigator.onLine
const newId = () => globalThis.crypto?.randomUUID?.() ?? `r-${Date.now()}-${Math.random().toString(36).slice(2)}`
/** No answer, or a server that cannot answer now. Everything else is a no, and trying again does not help. */
const unreachable = (e: unknown) => ['unavailable', 'forbidden', undefined].includes((e as { code?: string } | null)?.code)

/* ------------------------------------------------------------- the store */
let memory: string | null = null // where nothing can be stored: it lives as long as the page
const raw = () => { try { return localStorage.getItem(KEY) ?? memory } catch { return memory } }
let last: string | null = null, list: Out[] = []
const subs = new Set<() => void>()
const tell = () => subs.forEach((f) => f())
function read(): Out[] {
    const now = raw()
    if (now !== last) { last = now; try { list = now ? (JSON.parse(now) as Out[]) : [] } catch { list = [] } }
    return list
}
function write(next: Out[]) {
    const live = next.filter((o) => !o.sentAt || Date.now() - o.sentAt < GHOST_MS), text = live.length ? JSON.stringify(live) : null
    memory = null
    try { if (text) localStorage.setItem(KEY, text); else localStorage.removeItem(KEY) } catch { memory = text }
    tell()
}
const patch = (id: string, p: Partial<Out>) => write(read().map((o) => (o.id === id ? { ...o, ...p } as Out : o)))
const remove = (id: string) => { live.delete(id); write(read().filter((o) => o.id !== id)) }
const subscribe = (f: () => void) => {
    const other = (e: StorageEvent) => { if (e.key === KEY || e.key === null) f() }
    subs.add(f); window.addEventListener('storage', other)
    return () => { subs.delete(f); window.removeEventListener('storage', other) }
}

const live = new Map<string, Live>()
const flying = new Set<string>()
export const isFlying = (id: string) => flying.has(id)

/** Keeps one write until the hub has it. The same key again takes the place of the first. */
export function keep(key: string, what: Say | Answer, page: Live = {}): Out {
    const o: Out = { ...what, id: what.kind === 'say' ? triedId(what) ?? newId() : newId(), key, at: Date.now() }
    live.set(o.id, page)
    write([...read().filter((x) => x.key !== key), o])
    return o
}
/** Takes a write that did not go out yet out again. False = there was none, or it is on its way. */
export function takeOut(key: string): boolean {
    const o = read().find((x) => x.key === key && !x.sentAt && !flying.has(x.id))
    if (o) remove(o.id)
    return !!o
}
/** The dialogue shows it now. */
export const landed = (ids: string[]) => { if (read().some((o) => ids.includes(o.id))) write(read().filter((o) => !ids.includes(o.id))) }

/** What the dialogue shows already. seen: the last turn before it was said; the same words further up were said before. */
export function arrivedIn(turns: Turn[], outs: Out[]): string[] {
    const used = new Set<string>()
    return outs.flatMap((o) => {
        if (o.kind !== 'say' || (!o.sentAt && !flying.has(o.id))) return []
        const at = o.seen ? turns.findIndex((t) => t.id === o.seen) : -1
        const hit = (at >= 0 ? turns.slice(at + 1) : o.seen ? turns.slice(-12) : turns).find((t) => t.role === 'me' && !used.has(t.id) && t.text.trim() === o.text.trim())
        if (!hit) return []
        used.add(hit.id)
        return [o.id]
    })
}
/** The last turn that keeps its id: what waits, and what is being written, gets another one. */
export const lastSeen = (turns: Turn[]) => [...turns].reverse().find((t) => (t.role === 'me' ? !t.waiting : t.role === 'peer' || !t.thinking))?.id ?? null

const triedKey = (s: Say) => JSON.stringify([s.line, s.text, s.files.map((f) => f.id)])
type Tried = Record<string, { id: string; at: number }>
const tried = (): Tried => { try { return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(TRIED) ?? '{}') as Tried).filter(([, t]) => Date.now() - t.at < TRIED_MS)) } catch { return {} } }
const triedId = (s: Say) => { const id = tried()[triedKey(s)]?.id; return id && !read().some((o) => o.id === id) ? id : undefined }
const setTried = (s: Say, id: string | null) => { const t = tried(); if (id) t[triedKey(s)] = { id, at: Date.now() }; else delete t[triedKey(s)]; try { if (Object.keys(t).length) localStorage.setItem(TRIED, JSON.stringify(t)); else localStorage.removeItem(TRIED) } catch { /* then a retry is a new message, as without this */ } }

/* ------------------------------------------------------------- going out */
/** The hub has it. It stays until the dialogue shows it, which the old one never does for words that opened a new item. */
const arrive = (id: string, r: Went) => (r?.went ? remove(id) : patch(id, { sentAt: Date.now() }))
async function deliver(s: DataSource, o: Out): Promise<Went> {
    if (o.kind === 'say') { const went = await s.reply(o.line, o.text, o.files, o.id); return went ? { went } : undefined }
    // Off the disk before the answer goes: a second try must not take back what the first one said.
    if (o.again) { await s.reopenAsk(o.ask); patch(o.id, { again: false }) }
    return s.answerAsk(o.ask, o.note ? { note: o.note, ...(o.decided ? { decided: o.decided } : {}) } : { optionId: o.optionId }, o.id)
}

/** onSome: how many went out by themselves. onLost: refused; the words go back to their box. told: the page that wrote it says so. */
export type Tell = { onSome?: (n: number) => void; onLost?: (o: Out, error: unknown, told: boolean) => void }
let going = false, tries = 0, timer: ReturnType<typeof setTimeout> | undefined
/** Sends everything that waits, oldest first. One run at a time, also over several tabs. */
export async function flush(s: DataSource, tellPage: Tell = {}, refresh: () => void = () => undefined): Promise<void> {
    const waits = () => read().filter((o) => !o.sentAt && !flying.has(o.id))
    if (going || !online() || !waits().length) return
    going = true
    let sent = 0, told = 0, stuck = false
    const run = async () => {
        for (const o of waits()) {
            // Taken back, or sent by another tab, while the ones before it went.
            if (!read().some((x) => x.id === o.id && !x.sentAt)) continue
            const page = live.get(o.id)
            flying.add(o.id); tell()
            try {
                const r = await deliver(s, o)
                if (o.kind === 'say') { setTried(o, null); arrive(o.id, r) } else remove(o.id)
                if (page?.done?.(r) === true) told++; else sent++
            } catch (e) {
                if (unreachable(e)) { stuck = true; break }
                remove(o.id)
                // Decided in the meantime on another page or device. The page that shows this answer says so; without one there is nothing to correct.
                if (o.kind === 'answer' && (e as { code?: string }).code === 'invalid_transition') { page?.failed?.(e); continue }
                page?.failed?.(e); tellPage.onLost?.(o, e, !!page?.failed)
            } finally { flying.delete(o.id); tell() }
        }
    }
    try {
        const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
        if (locks) await locks.request(KEY, { ifAvailable: true }, async (lock) => { if (lock) await run(); else stuck = true })
        else await run()
    } finally { going = false }
    if (sent || told) refresh()
    if (sent) tellPage.onSome?.(sent)
    clearTimeout(timer)
    if (stuck && waits().length) timer = setTimeout(() => void flush(s, tellPage, refresh), AGAIN[Math.min(tries++, AGAIN.length - 1)])
    else tries = 0
}

/* ------------------------------------------------------------- for pages */
export const useOuts = (): Out[] => useSyncExternalStore(subscribe, read, read)
/** What is on its way counts as sent on screen; this follows it. */
export const useWaits = (): Out[] => { useSyncExternalStore(subscribe, () => [...flying].join(), () => ''); return useOuts().filter((o) => !o.sentAt && !flying.has(o.id)) }

/** Says something in a dialogue. It resolves when the hub has it, or at once when there is no network: then it waits here. */
export function useSay() {
    const s = useSource(), qc = useQueryClient(), [busy, setBusy] = useState(0)
    const say = async (what: Omit<Say, 'kind'>, on: { kept?: (o: Out) => void; /** They opened a new item: this one. */ went?: (item: string) => void } = {}): Promise<'sent' | 'kept'> => {
        const full: Say = { kind: 'say', ...what }, o = keep(`say:${newId()}`, full)
        on.kept?.(o)
        if (!online()) return 'kept'
        flying.add(o.id); setBusy((n) => n + 1); tell()
        try {
            const r = await deliver(s, o)
            setTried(full, null); arrive(o.id, r)
            if (r?.went) on.went?.(r.went)
            return 'sent'
        } catch (e) { remove(o.id); setTried(full, unreachable(e) ? o.id : null); throw e } finally {
            flying.delete(o.id); setBusy((n) => n - 1); tell()
            void qc.invalidateQueries({ queryKey: v2Keys.all })
        }
    }
    return { say, busy: busy > 0 }
}

/** On every page: sends what waits when the app opens, when the network is back, and when the user looks at the app again. */
export function useFlush(tellPage: Tell) {
    const s = useSource(), qc = useQueryClient(), t = useMemo(() => ({ now: tellPage }), []) // eslint-disable-line react-hooks/exhaustive-deps
    t.now = tellPage
    useEffect(() => {
        let wait: ReturnType<typeof setTimeout> | undefined
        const go = () => void flush(s, { onSome: (n) => t.now.onSome?.(n), onLost: (o, e, told) => t.now.onLost?.(o, e, told) }, () => void qc.invalidateQueries({ queryKey: v2Keys.all }))
        // The browser says online a moment before requests get through.
        const back = () => { clearTimeout(wait); wait = setTimeout(go, 300) }
        const look = () => { if (document.visibilityState === 'visible') go() }
        go()
        window.addEventListener('online', back); document.addEventListener('visibilitychange', look)
        return () => { clearTimeout(wait); window.removeEventListener('online', back); document.removeEventListener('visibilitychange', look) }
    }, [s, qc, t])
}
