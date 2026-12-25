import { health, moodMinutes, moodRuns, sittings, type Entry } from './journal'
import type { Mood } from './wellbeing'

/**
 * 小哈的背面：把本机记录变成要画的东西（纯函数，不碰 DOM）。
 * 时钟：08:00–20:00 共 96 个点，每点 7.5 分钟。心情条：12 张表情，每张 20 分钟。
 * 只读 journal 里已有的记录，不加字段。
 */

const MIN = 60_000
export const CLOCK = { from: 8 * 60, span: 12 * 60, dots: 96 } as const
export const FILM = { slots: 12, slotMin: 20 } as const
const FILM_MIN = FILM.slots * FILM.slotMin

export type DotState = 'sit' | 'longest' | 'past' | 'future'
export type PinKind = 'ask' | 'rem' | 'fail'
export type Pin = { t: number; kind: PinKind; x: number }
export type Happening =
    | { t: number; kind: 'ask' | 'fail'; q: string; status: string }
    | { t: number; kind: 'rem'; why: 'seated' | 'tired' | 'night' }
export type Alert =
    | { kind: 'room' }
    | { kind: 'line' }
    | { kind: 'fault'; issue: string; count: number }
    | { kind: 'brain'; t: number; status: string; n: number }
    | { kind: 'slow'; p50: number }
export type Live = { calling: boolean; reconnecting: boolean; brainRoom: boolean }

export type Backside = {
    clock: {
        dots: DotState[]
        /** Where "now" sits on the 08:00–20:00 dial, 0–1; undefined outside it. */
        now?: number
        seatedMin: number
        longestMin: number
        /** Dot-matrix text in the middle, like "3h10". */
        label: string
    }
    film: {
        from: number
        moods: Mood[]
        /** The slot that holds "now": its face blinks. */
        nowSlot: number
        /** Full hours under the film, 0–1 across it. */
        hours: number[]
        pins: Pin[]
    }
    share: { mood: Exclude<Mood, 'away'>; minutes: number }[]
    events: Happening[]
    alerts: Alert[]
}

const at = (day: number, minutes: number) => day + minutes * MIN
const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
const floor10 = (t: number) => Math.floor(t / (10 * MIN)) * 10 * MIN
const hhmm = (t: number) => new Date(t).toTimeString().slice(0, 5)

export function clockLabel(minutes: number) {
    const m = Math.round(minutes)
    return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`
}

/** Mood of a 20-minute slot: the most common mood seen while present; nobody seen → away. Ties go to the one that needs a look. */
const TIE: Exclude<Mood, 'away'>[] = ['tense', 'tired', 'happy', 'calm']
export function slotMood(entries: readonly Entry[], from: number, to: number): Mood {
    const count = { tense: 0, tired: 0, happy: 0, calm: 0 }
    for (const e of entries) if (e.k === 'mood' && e.p && e.m !== 'away' && e.t >= from && e.t < to) count[e.m]++
    let best: Mood = 'away', n = 0
    for (const m of TIE) if (count[m] > n) { best = m; n = count[m] }
    return best
}

/** `live` is known only inside a running call; without it (the orb's panel) the call-only alerts are left out. */
export function backside(entries: readonly Entry[], now: number, live?: Live): Backside {
    const day = startOfDay(now)
    const end = now + MIN
    const today = entries.filter(e => e.t >= day && e.t < end)
    const sits = sittings(today, day, end)
    const seatedMin = Math.round(sits.reduce((n, s) => n + (s.to - s.from) / MIN, 0))
    const longest = sits.reduce<typeof sits[number] | undefined>((a, s) => !a || s.to - s.from > a.to - a.from ? s : a, undefined)

    // Clock: 96 dots from 08:00, clockwise from 12 o'clock.
    const dial0 = at(day, CLOCK.from)
    const step = (CLOCK.span / CLOCK.dots) * MIN
    const dots: DotState[] = []
    for (let i = 0; i < CLOCK.dots; i++) {
        const t = dial0 + i * step
        const seated = sits.some(s => t >= s.from && t < s.to)
        dots.push(seated ? (longest && t >= longest.from && t < longest.to ? 'longest' : 'sit') : t < now ? 'past' : 'future')
    }
    const nowOnDial = (now - dial0) / (CLOCK.span * MIN)

    // Film: 12 faces of 20 minutes, from the first thing seen today; slides so "now" stays in the last 4 hours.
    const first = today.find(e => e.k === 'mood' || e.k === 'consult' || e.k === 'remind')?.t ?? now
    let from = floor10(first)
    if (now >= from + FILM_MIN * MIN) from = floor10(now) + 10 * MIN - FILM_MIN * MIN
    const moods: Mood[] = []
    for (let s = 0; s < FILM.slots; s++) {
        const a = from + s * FILM.slotMin * MIN
        moods.push(a > now ? 'away' : slotMood(today, a, Math.min(a + FILM.slotMin * MIN, end)))
    }
    const nowSlot = Math.min(FILM.slots - 1, Math.max(0, Math.floor((now - from) / (FILM.slotMin * MIN))))
    const hours: number[] = []
    for (let h = Math.ceil(from / 3600_000) * 3600_000; h <= from + FILM_MIN * MIN; h += 3600_000) hours.push((h - from) / (FILM_MIN * MIN))

    const events: Happening[] = []
    for (const e of today) {
        if (e.k === 'consult') events.push({ t: e.t, kind: e.s === 'answered' ? 'ask' : 'fail', q: e.q, status: e.s })
        else if (e.k === 'remind') events.push({ t: e.t, kind: 'rem', why: e.why })
    }
    const pins = events.filter(e => e.t >= from && e.t < from + FILM_MIN * MIN)
        .map(e => ({ t: e.t, kind: e.kind, x: (e.t - from) / (FILM_MIN * MIN) }))

    const minutes = moodMinutes(moodRuns(today, day, end))
    const share = (['calm', 'happy', 'tense', 'tired'] as const).map(mood => ({ mood, minutes: minutes[mood] })).filter(s => s.minutes > 0)

    return {
        clock: { dots, now: nowOnDial >= 0 && nowOnDial < 1 ? nowOnDial : undefined, seatedMin, longestMin: longest ? Math.round((longest.to - longest.from) / MIN) : 0, label: clockLabel(seatedMin) },
        film: { from, moods, nowSlot, hours, pins },
        share,
        events: events.reverse().slice(0, 30),
        alerts: alerts(today, day, end, live)
    }
}

/** Everything that needs a look, most urgent first. Empty means the light stays cyan. */
export function alerts(today: readonly Entry[], day: number, end: number, live?: Live): Alert[] {
    const h = health(today, day, end)
    const out: Alert[] = []
    if (live && !live.brainRoom) out.push({ kind: 'room' })
    if (live?.calling && live.reconnecting) out.push({ kind: 'line' })
    for (const f of h.faults) out.push({ kind: 'fault', issue: f.issue, count: f.count })
    const missed = today.flatMap(e => e.k === 'consult' && e.s !== 'answered' ? [e] : [])
    const last = missed.at(-1)
    if (last) out.push({ kind: 'brain', t: last.t, status: last.s, n: missed.length })
    if (h.replyMs && h.replyMs.p50 >= 1500) out.push({ kind: 'slow', p50: h.replyMs.p50 })
    return out
}

export { hhmm }
