import { describe, expect, it } from 'vitest'
import { backside, clockLabel, slotMood } from './backside'
import type { Entry } from './journal'
import type { Mood } from './wellbeing'

const M = 60_000
const day = new Date(2026, 11, 16, 0, 0, 0).getTime()
const at = (h: number, m = 0) => day + h * 3600_000 + m * M
const ok = { calling: false, reconnecting: false, brainRoom: true }

/** One mood point per minute while seated, like the camera writes them. */
function seated(entries: Entry[], from: number, to: number, mood: (t: number) => Mood = () => 'calm') {
    for (let t = from; t < to; t += M) entries.push({ t, k: 'mood', m: mood(t), p: 1 })
}

/** The day in the v4 design: 08:34–10:10, 10:19–11:39, 11:44–12:25, five events, one brain timeout. */
function designDay(): Entry[] {
    const moods: [number, number, Mood][] = [
        [at(8, 34), at(9, 20), 'calm'], [at(9, 20), at(9, 35), 'tense'], [at(9, 35), at(10, 10), 'calm'],
        [at(10, 19), at(10, 35), 'happy'], [at(10, 35), at(11, 20), 'calm'], [at(11, 20), at(11, 36), 'tired'],
        [at(11, 44), at(12, 10), 'calm'], [at(12, 10), at(12, 25), 'tired']
    ]
    const entries: Entry[] = []
    const sits: [number, number][] = [[at(8, 34), at(10, 10)], [at(10, 19), at(11, 39)], [at(11, 44), at(12, 25)]]
    for (const [a, b] of sits) seated(entries, a, b, t => moods.find(([x, y]) => t >= x && t < y)?.[2] ?? 'calm')
    entries.push(
        { t: at(9, 4), k: 'consult', q: '现在有什么事等我处理？', s: 'answered', ms: 8000, steps: 3 },
        { t: at(9, 59), k: 'remind', why: 'seated' },
        { t: at(10, 4), k: 'consult', q: '数字员工里谁在干活？', s: 'answered', ms: 9000, steps: 4 },
        { t: at(11, 4), k: 'consult', q: '帮我看看昨天那个任务验收了没有', s: 'timed_out', ms: 150000, steps: 12 },
        { t: at(11, 14), k: 'remind', why: 'tired' }
    )
    return entries.sort((a, b) => a.t - b.t)
}

describe('backside: journal → what the back of 小哈 draws', () => {
    it('a normal day: clock, longest sitting, film, pins, share and events', () => {
        const b = backside(designDay(), at(12, 25), ok)
        // Clock: 96 dots of 7.5 minutes from 08:00. Seated 96 + 80 + 41 minutes.
        expect(b.clock.dots).toHaveLength(96)
        const idx = (s: string) => b.clock.dots.flatMap((d, i) => d === s ? [i] : [])
        expect(idx('longest')).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]) // 08:37:30 … 10:07:30
        expect(idx('sit')).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35])
        expect(b.clock.dots[18]).toBe('past') // 10:15, the break: left empty
        expect(b.clock.dots[0]).toBe('past')
        expect(b.clock.dots[36]).toBe('future') // 12:30
        expect(b.clock).toMatchObject({ seatedMin: 217, longestMin: 96, label: '3h37' })
        expect(b.clock.now).toBeCloseTo(265 / 720)
        // Film: 08:30 + 12 × 20 minutes, the face is the mood seen most in each slot.
        expect(new Date(b.film.from).getHours() * 60 + new Date(b.film.from).getMinutes()).toBe(8 * 60 + 30)
        expect(b.film.moods).toEqual(['calm', 'calm', 'tense', 'calm', 'calm', 'happy', 'calm', 'calm', 'tired', 'calm', 'calm', 'tired'])
        expect(b.film.nowSlot).toBe(11)
        expect(b.film.hours.map(h => h * 240)).toEqual([30, 90, 150, 210])
        expect(b.film.pins.map(p => [p.kind, Math.round(p.x * 240)])).toEqual([['ask', 34], ['rem', 89], ['ask', 94], ['fail', 154], ['rem', 164]])
        expect(b.share).toEqual([{ mood: 'calm', minutes: 155 }, { mood: 'happy', minutes: 16 }, { mood: 'tense', minutes: 15 }, { mood: 'tired', minutes: 31 }])
        // Events newest first; the timeout is the one alert.
        expect(b.events.map(e => e.kind)).toEqual(['rem', 'fail', 'ask', 'rem', 'ask'])
        expect(b.alerts).toEqual([{ kind: 'brain', t: at(11, 4), status: 'timed_out', n: 1 }])
    })

    it('only 10 minutes open: a few dots lit, the rest of the film is away, nothing to flag', () => {
        const e: Entry[] = []
        seated(e, at(9, 2), at(9, 12))
        const b = backside(e, at(9, 12), ok)
        expect(b.clock.dots.filter(d => d === 'longest')).toHaveLength(1) // 09:07:30
        expect(b.clock.dots.filter(d => d === 'sit')).toHaveLength(0)
        expect(b.clock.label).toBe('0h10')
        expect(b.film.moods).toEqual(['calm', ...Array(11).fill('away')])
        expect(b.film.nowSlot).toBe(0)
        expect(b.events).toEqual([])
        expect(b.alerts).toEqual([])
    })

    it('no data at all: empty clock, all faces away, no share, no events', () => {
        const b = backside([], at(14), ok)
        expect(b.clock.dots.filter(d => d === 'sit' || d === 'longest')).toHaveLength(0)
        expect(b.clock.dots.filter(d => d === 'past')).toHaveLength(48)
        expect(b.clock).toMatchObject({ seatedMin: 0, longestMin: 0, label: '0h00', now: 0.5 })
        expect(b.film.moods.every(m => m === 'away')).toBe(true)
        expect(b.share).toEqual([])
        expect(b.events).toEqual([])
        // Outside 08:00–20:00 there is no "now" line.
        expect(backside([], at(21), ok).clock.now).toBeUndefined()
    })

    it('timeouts and other trouble turn into alerts, most urgent first', () => {
        const e: Entry[] = [
            { t: at(10), k: 'fault', issue: 'disconnected' },
            { t: at(10, 1), k: 'consult', q: 'a', s: 'timed_out', ms: 150000, steps: 9 },
            { t: at(10, 5), k: 'consult', q: 'b', s: 'failed', ms: 3000, steps: 1 },
            { t: at(10, 6), k: 'turn', ms: 1800 }
        ]
        const b = backside(e, at(10, 30), { calling: true, reconnecting: true, brainRoom: false })
        expect(b.alerts).toEqual([
            { kind: 'room' }, { kind: 'line' }, { kind: 'fault', issue: 'disconnected', count: 1 },
            { kind: 'brain', t: at(10, 5), status: 'failed', n: 2 }, { kind: 'slow', p50: 1800 }
        ])
        expect(b.events.map(x => x.kind)).toEqual(['fail', 'fail'])
    })

    it('a long day slides the film so the last face is now', () => {
        const e: Entry[] = []
        seated(e, at(8), at(15))
        const b = backside(e, at(15, 5), ok)
        expect(new Date(b.film.from).getHours() * 60 + new Date(b.film.from).getMinutes()).toBe(11 * 60 + 10)
        expect(b.film.nowSlot).toBe(11)
    })

    it('ignores yesterday', () => {
        const e: Entry[] = []
        seated(e, at(-3), at(-2))
        e.push({ t: at(-2), k: 'consult', q: 'x', s: 'timed_out', ms: 1, steps: 1 })
        const b = backside(e, at(9), ok)
        expect(b.clock.seatedMin).toBe(0)
        expect(b.alerts).toEqual([])
    })
})

describe('slotMood', () => {
    it('takes the most common mood, ties to the one that needs a look, nobody → away', () => {
        const e: Entry[] = []
        seated(e, at(9), at(9, 10), () => 'calm')
        seated(e, at(9, 10), at(9, 20), () => 'tired')
        expect(slotMood(e, at(9), at(9, 20))).toBe('tired')
        expect(slotMood(e, at(10), at(10, 20))).toBe('away')
        expect(slotMood([{ t: at(9), k: 'mood', m: 'happy', p: 0 }], at(9), at(9, 20))).toBe('away')
    })

    it('formats seated minutes for the dot numerals', () => {
        expect(clockLabel(190)).toBe('3h10')
        expect(clockLabel(5)).toBe('0h05')
        expect(clockLabel(0)).toBe('0h00')
    })
})
