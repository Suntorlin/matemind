import { describe, expect, it } from 'vitest'
import { health, Journal, moodMinutes, moodRuns, seatedByDay, sittings, type Entry } from './journal'

const M = 60_000
function memory() {
    const data = new Map<string, string>()
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } }
}
const day = new Date(2026, 11, 16, 0, 0, 0).getTime()
const at = (h: number, m = 0) => day + h * 3600_000 + m * M

describe('journal summaries for the status page', () => {
    it('stores locally, keeps 14 days, survives a reload and clears', () => {
        const store = memory()
        const log = new Journal(store)
        log.add({ t: day - 15 * 86_400_000, k: 'reconnect' })
        log.add({ t: day, k: 'reconnect' })
        expect(new Journal(store).all()).toHaveLength(1)
        log.clear()
        expect(new Journal(store).all()).toHaveLength(0)
    })

    it('turns minute points into sittings, mood runs and minutes', () => {
        const entries: Entry[] = []
        for (let m = 0; m < 30; m++) entries.push({ t: at(9, m), k: 'mood', m: m < 20 ? 'calm' : 'tired', p: 1 })
        // A 10-minute break, then 5 minutes happy.
        for (let m = 40; m < 45; m++) entries.push({ t: at(9, m), k: 'mood', m: 'happy', p: 1 })
        entries.push({ t: at(9, 46), k: 'mood', m: 'calm', p: 0 })
        expect(sittings(entries, day, day + 86_400_000).map(s => (s.to - s.from) / M)).toEqual([30, 5])
        const runs = moodRuns(entries, day, day + 86_400_000)
        expect(runs.map(r => r.mood)).toEqual(['calm', 'tired', 'happy', 'away'])
        expect(moodMinutes(runs)).toMatchObject({ calm: 20, tired: 10, happy: 5, away: 1 })
        const week = seatedByDay(entries, at(18))
        expect(week).toHaveLength(7)
        expect(week.at(-1)!.minutes).toBe(35)
    })

    it('reads health: calls, reconnects, faults, reply delay and brain outcomes', () => {
        const entries: Entry[] = [
            { t: at(10), k: 'call', a: 'start' }, { t: at(10, 30), k: 'call', a: 'end' },
            { t: at(10, 5), k: 'reconnect' }, { t: at(10, 6), k: 'fault', issue: 'disconnected' },
            { t: at(10, 1), k: 'turn', ms: 400 }, { t: at(10, 2), k: 'turn', ms: 600 }, { t: at(10, 3), k: 'turn', ms: 1900 },
            { t: at(10, 4), k: 'consult', q: '有什么等我处理', s: 'answered', ms: 8000, steps: 3 },
            { t: at(10, 9), k: 'consult', q: '谁在干活', s: 'timed_out', ms: 150000, steps: 12 },
            { t: at(10, 20), k: 'remind', why: 'seated' }
        ]
        const h = health(entries, day, day + 86_400_000)
        expect(h).toMatchObject({ calls: 1, callMinutes: 30, reconnects: 1, faults: [{ issue: 'disconnected', count: 1 }] })
        expect(h.replyMs).toEqual({ p50: 600, p90: 1900, n: 3 })
        expect(h.brain).toMatchObject({ n: 2, answered: 1, p50s: 8, steps: 3 })
        expect(h.consults.map(c => c.q)).toEqual(['谁在干活', '有什么等我处理'])
        expect(h.reminders).toHaveLength(1)
    })
})
