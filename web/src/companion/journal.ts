import type { Mood } from './wellbeing'

/**
 * 小哈的运行记录，存在本机 Matemind Hub 里（/api/companion/journal），给「小哈的状态」页面画图用。
 * 同一账号在任何设备、浏览器打开都看到同一份。只发到本站 /api，不发给第三方。
 * 心情每分钟记一个点（只在「看着我」开着时）；通话、重连、出错、应声延迟、大脑问答、提醒各记一条。
 * 保留 14 天，最多 20000 条。页面上可以一键清空，Hub 上的也一起清。
 *
 * 写：先进内存和本地待传队列（localStorage），5 秒内合并或满 50 条一起上传；失败或离线留在队列，
 * 联网、下次记录或 30 秒后再传。每条带 id，Hub 按 id 去重，重传不会多出来。
 * 读：连上 Hub 时读一次；状态页开着时每 60 秒读一次，再并上还没传上去的。
 */
type Kind =
    | { t: number; k: 'mood'; m: Mood; p: 0 | 1 }
    | { t: number; k: 'call'; a: 'start' | 'end' }
    | { t: number; k: 'reconnect' }
    | { t: number; k: 'fault'; issue: string }
    | { t: number; k: 'turn'; ms: number }
    | { t: number; k: 'consult'; q: string; s: string; ms: number; steps: number }
    | { t: number; k: 'remind'; why: 'seated' | 'tired' | 'night' }
    | { t: number; k: 'camera'; a: 'on' | 'off' }
export type Entry = Kind & { id?: string }

/** The Hub's journal endpoints (ApiClient in the app, a fake in tests). */
export type JournalRemote = {
    list(from: number, to: number): Promise<{ entries: Entry[] }>
    save(entries: Entry[]): Promise<unknown>
    clear(): Promise<unknown>
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
/** Before the Hub kept the journal: the whole journal on this device. Read once, moved into the outbox. */
const LEGACY = 'xiaoha.journal.v1'
const OUTBOX = 'xiaoha.journal.outbox.v1'
/** Set while a clear has not reached the Hub yet; the Hub is cleared before anything new is sent. */
const CLEARING = 'xiaoha.journal.clearing.v1'
const KEEP_MS = 14 * 86_400_000
const MAX = 20_000
const BATCH = 50
const WAIT_MS = 5_000
const RETRY_MS = 30_000
const REFRESH_MS = 60_000
const POST_MAX = 2_000

const newId = () => globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)
const valid = (raw: unknown): Entry[] => Array.isArray(raw)
    ? raw.filter((e): e is Entry => Boolean(e) && typeof e.t === 'number' && typeof e.k === 'string') : []

/**
 * Ids for the old device-only journal come from the entry itself, not at random: two tabs open at
 * the same time both move the same old entries, and the Hub then keeps one copy of each.
 */
function legacyIds(list: Entry[]): Entry[] {
    const seen = new Map<string, number>()
    return list.map(e => {
        if (e.id) return e
        const body = JSON.stringify(e)
        const n = (seen.get(body) ?? 0) + 1
        seen.set(body, n)
        let h1 = 0x811c9dc5, h2 = 0x01000193
        for (let i = 0; i < body.length; i++) {
            const c = body.charCodeAt(i)
            h1 = Math.imul(h1 ^ c, 0x01000193)
            h2 = Math.imul(h2 ^ c, 0x5bd1e995)
        }
        return { ...e, id: `v1-${e.t}-${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}-${n}` }
    })
}

/** Oldest first, one per id, nothing older than 14 days before the newest, at most MAX. */
function tidy(list: Entry[]): Entry[] {
    const byId = new Map<string, Entry>()
    for (const e of list) byId.set(e.id!, e)
    const out = [...byId.values()].sort((a, b) => a.t - b.t)
    const newest = out.at(-1)?.t ?? 0
    let drop = 0
    while (drop < out.length && (out[drop].t < newest - KEEP_MS || out.length - drop > MAX)) drop++
    return drop ? out.slice(drop) : out
}

export class Journal {
    private entries?: Entry[]
    private queue?: Entry[]
    private listeners = new Set<() => void>()
    private version = 0
    private remote: JournalRemote | null = null
    private chain: Promise<void> = Promise.resolve()
    private timer?: ReturnType<typeof setTimeout>
    private poll?: ReturnType<typeof setInterval>
    private followers = 0
    private clears = 0

    constructor(private readonly store: Store | undefined = globalThis.localStorage) {
        globalThis.addEventListener?.('online', () => { void this.flush() })
    }

    private read(key: string): Entry[] {
        try { return valid(JSON.parse(this.store?.getItem(key) ?? '[]')) } catch { return [] }
    }

    private save(): boolean {
        try { this.store?.setItem(OUTBOX, JSON.stringify(this.outbox())); return true } catch { return false /* Full storage: keep it in memory for this visit. */ }
    }

    private notify() {
        this.version++
        for (const listener of this.listeners) listener()
    }

    /** Entries not yet on the Hub. On first use, the old device-only journal moves in here with ids. */
    private outbox(): Entry[] {
        if (this.queue) return this.queue
        const queue = this.read(OUTBOX).map(e => e.id ? e : { ...e, id: newId() })
        const legacy = this.read(LEGACY)
        this.queue = tidy([...queue, ...legacyIds(legacy)])
        // Ids are fixed once written, so a retry after a lost reply cannot make a second copy.
        if (legacy.length ? this.save() : true) this.store?.removeItem(LEGACY)
        return this.queue
    }

    private load(): Entry[] {
        return this.entries ??= [...this.outbox()]
    }

    add(entry: Entry) {
        const e: Entry = entry.id ? entry : { ...entry, id: newId() }
        this.entries = tidy([...this.load(), e])
        this.queue = tidy([...this.outbox(), e])
        this.save()
        this.notify()
        if (this.queue.length >= BATCH) void this.flush()
        else this.timer ??= setTimeout(() => { void this.flush() }, WAIT_MS)
    }

    all(): readonly Entry[] { return this.load() }

    clear() {
        this.entries = []
        this.queue = []
        this.clears++
        this.save()
        try { this.store?.setItem(CLEARING, String(Date.now())) } catch { /* Full storage: still cleared on the Hub this visit. */ }
        this.store?.removeItem(LEGACY)
        this.notify()
        void this.flush()
    }

    /** The app calls this when the user signs in (a remote) or out (null). */
    connect(remote: JournalRemote | null) {
        this.remote = remote
        if (remote) void this.refresh()
    }

    /** The status page: read from the Hub now and every minute while it is open. Returns the stop. */
    follow = () => {
        if (this.followers++ === 0) {
            void this.refresh()
            this.poll = setInterval(() => { void this.refresh() }, REFRESH_MS)
        }
        return () => { if (--this.followers === 0) clearInterval(this.poll) }
    }

    /** Send what is waiting. Runs one at a time, so a clear never lands before an earlier upload. */
    flush(): Promise<void> {
        return this.enqueue(() => this.push())
    }

    /** Send what can be sent, then read the last 14 days from the Hub and add what is still waiting. */
    refresh(): Promise<void> {
        return this.enqueue(async () => {
            await this.push()
            const remote = this.remote
            // Not signed in, or a clear has not reached the Hub: show only what is on this device.
            if (!remote || this.store?.getItem(CLEARING)) return
            const clears = this.clears
            const now = Date.now()
            let got: Entry[]
            try { got = valid((await remote.list(now - KEEP_MS, now + 60_000)).entries).filter(e => typeof e.id === 'string') } catch { return }
            // A clear while the answer was on its way: the answer is stale.
            if (clears !== this.clears || this.store?.getItem(CLEARING)) return
            this.entries = tidy([...got, ...this.outbox()])
            this.notify()
        })
    }

    private enqueue(job: () => Promise<unknown>): Promise<void> {
        this.chain = this.chain.then(job).then(() => {}, () => {})
        return this.chain
    }

    /** True when nothing is left to send. */
    private async push(): Promise<boolean> {
        clearTimeout(this.timer)
        this.timer = undefined
        const remote = this.remote
        if (!remote) return false
        try {
            if (this.store?.getItem(CLEARING)) {
                await remote.clear()
                this.store.removeItem(CLEARING)
            }
            while (this.outbox().length) {
                const batch = this.outbox().slice(0, POST_MAX)
                await remote.save(batch)
                const sent = new Set(batch.map(e => e.id))
                this.queue = this.outbox().filter(e => !sent.has(e.id))
                this.save()
            }
            return true
        } catch {
            this.timer ??= setTimeout(() => { void this.flush() }, RETRY_MS)
            return false
        }
    }

    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
    snapshot = () => this.version
}

export const journal = new Journal()

/* ─── Summaries the dashboard draws ─────────────────────────────────────────── */

export type Sitting = { from: number; to: number }
export type MoodRun = { from: number; to: number; mood: Mood }

const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }

/** Consecutive minutes in front of the camera; a gap of 3 minutes or more ends a sitting. */
export function sittings(entries: readonly Entry[], from: number, to: number): Sitting[] {
    const out: Sitting[] = []
    for (const e of entries) {
        if (e.k !== 'mood' || e.t < from || e.t >= to || !e.p) continue
        const last = out.at(-1)
        if (last && e.t - last.to < 3 * 60_000) last.to = e.t + 60_000
        else out.push({ from: e.t, to: e.t + 60_000 })
    }
    return out
}

/** Mood points merged into runs, with gaps over two minutes left empty. */
export function moodRuns(entries: readonly Entry[], from: number, to: number): MoodRun[] {
    const out: MoodRun[] = []
    for (const e of entries) {
        if (e.k !== 'mood' || e.t < from || e.t >= to) continue
        const mood: Mood = e.p ? e.m : 'away'
        const last = out.at(-1)
        if (last && last.mood === mood && e.t - last.to < 2 * 60_000) last.to = e.t + 60_000
        else out.push({ from: e.t, to: e.t + 60_000, mood })
    }
    return out
}

export function moodMinutes(runs: MoodRun[]): Record<Mood, number> {
    const total: Record<Mood, number> = { happy: 0, calm: 0, tense: 0, tired: 0, away: 0 }
    for (const r of runs) total[r.mood] += Math.round((r.to - r.from) / 60_000)
    return total
}

/** Minutes seated per day for the last `days` days, oldest first. */
export function seatedByDay(entries: readonly Entry[], now: number, days = 7): { day: number; minutes: number }[] {
    const today = startOfDay(now)
    const out: { day: number; minutes: number }[] = []
    for (let i = days - 1; i >= 0; i--) {
        const day = today - i * 86_400_000
        const minutes = sittings(entries, day, day + 86_400_000).reduce((n, s) => n + (s.to - s.from) / 60_000, 0)
        out.push({ day, minutes: Math.round(minutes) })
    }
    return out
}

function quantile(values: number[], q: number) {
    if (!values.length) return undefined
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
}

export type Health = {
    calls: number
    callMinutes: number
    reconnects: number
    faults: { issue: string; count: number }[]
    replyMs?: { p50: number; p90: number; n: number }
    brain: { n: number; answered: number; p50s?: number; p90s?: number; steps?: number }
    consults: Extract<Entry, { k: 'consult' }>[]
    reminders: Extract<Entry, { k: 'remind' }>[]
}

export function health(entries: readonly Entry[], from: number, to: number): Health {
    const day = entries.filter(e => e.t >= from && e.t < to)
    let calls = 0, callMs = 0, open: number | undefined
    for (const e of day) {
        if (e.k !== 'call') continue
        if (e.a === 'start') { calls++; open = e.t }
        else if (open !== undefined) { callMs += e.t - open; open = undefined }
    }
    // A call still going counts up to now.
    if (open !== undefined) callMs += Math.max(0, Math.min(to, Date.now()) - open)
    const faults = new Map<string, number>()
    for (const e of day) if (e.k === 'fault') faults.set(e.issue, (faults.get(e.issue) ?? 0) + 1)
    const turns = day.flatMap(e => e.k === 'turn' ? [e.ms] : [])
    const consults = day.flatMap(e => e.k === 'consult' ? [e] : [])
    const answered = consults.filter(c => c.s === 'answered')
    const seconds = answered.map(c => c.ms / 1000)
    return {
        calls,
        callMinutes: Math.round(callMs / 60_000),
        reconnects: day.filter(e => e.k === 'reconnect').length,
        faults: [...faults].map(([issue, count]) => ({ issue, count })).sort((a, b) => b.count - a.count),
        replyMs: turns.length ? { p50: quantile(turns, 0.5)!, p90: quantile(turns, 0.9)!, n: turns.length } : undefined,
        brain: {
            n: consults.length, answered: answered.length,
            p50s: quantile(seconds, 0.5), p90s: quantile(seconds, 0.9),
            steps: quantile(answered.map(c => c.steps), 0.5)
        },
        consults: consults.slice(-8).reverse(),
        reminders: day.flatMap(e => e.k === 'remind' ? [e] : []).reverse()
    }
}
