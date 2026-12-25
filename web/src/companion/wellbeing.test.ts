import { describe as group, expect, it } from 'vitest'
import { describe, empathy, WellbeingTracker, type FaceSample } from './wellbeing'

const face = (at: number, patch: Partial<FaceSample> = {}): FaceSample => ({
    at, present: true, x: 0, y: 0, smile: 0, frown: 0, eyesClosed: 0, jawOpen: 0, ...patch
})
/** Feed 5 samples per second from `from` to `to` (ms). */
function feed(t: WellbeingTracker, from: number, to: number, patch: (at: number) => Partial<FaceSample> = () => ({})) {
    let last
    for (let at = from; at < to; at += 200) last = t.push(face(at, patch(at)))
    return last!
}

group('wellbeing from face signals', () => {
    it('counts the sitting and resets it after a break of three minutes', () => {
        const t = new WellbeingTracker()
        expect(feed(t, 0, 20 * 60_000).seatedMinutes).toBe(19)
        // Two minutes away: still the same sitting.
        for (let at = 20 * 60_000; at < 22 * 60_000; at += 1000) t.push(face(at, { present: false }))
        expect(feed(t, 22 * 60_000, 23 * 60_000).seatedMinutes).toBe(22)
        // Four minutes away: a new sitting.
        for (let at = 23 * 60_000; at < 27 * 60_000; at += 1000) t.push(face(at, { present: false }))
        expect(feed(t, 27 * 60_000, 28 * 60_000).seatedMinutes).toBe(0)
    })

    it('shows a mood only after it holds for five seconds', () => {
        const t = new WellbeingTracker()
        feed(t, 0, 10_000)
        expect(feed(t, 10_000, 13_000, () => ({ smile: 0.8 })).mood).toBe('calm')
        expect(feed(t, 13_000, 25_000, () => ({ smile: 0.8 })).mood).toBe('happy')
        expect(feed(t, 25_000, 70_000, () => ({ frown: 0.6 })).mood).toBe('tense')
        // Leaving the camera reads as away, not as a mood.
        let s
        for (let at = 70_000; at < 90_000; at += 200) s = t.push(face(at, { present: false }))
        expect(s!.mood).toBe('away')
        expect(s!.present).toBe(false)
    })

    it('reads fatigue from long eye closure and yawns; normal blinking is not fatigue', () => {
        const blinking = new WellbeingTracker()
        const normal = feed(blinking, 0, 60_000, at => ({ eyesClosed: at % 4000 < 200 ? 1 : 0 }))
        expect(normal.blinksPerMinute).toBe(15)
        expect(normal.perclos).toBeLessThan(0.1)
        expect(normal.mood).not.toBe('tired')
        const drowsy = new WellbeingTracker()
        expect(feed(drowsy, 0, 60_000, at => ({ eyesClosed: at % 3000 < 800 ? 1 : 0 })).mood).toBe('tired')
        const yawning = new WellbeingTracker()
        const s = feed(yawning, 0, 60_000, at => ({ jawOpen: at % 20_000 < 2_000 ? 0.8 : 0 }))
        expect(s.yawns).toBe(3)
        expect(s.mood).toBe('tired')
    })

    it('reminds after 50 minutes, sooner when tired, at night after 20; never twice within 20 minutes', () => {
        const t = new WellbeingTracker()
        feed(t, 0, 40 * 60_000)
        expect(t.reminder(40 * 60_000, 15)).toBeUndefined()
        feed(t, 40 * 60_000, 51 * 60_000)
        const first = t.reminder(51 * 60_000, 15)
        expect(first).toMatch(/^【身体信号】用户已连续坐了 50 分钟/)
        expect(t.reminder(60 * 60_000, 15)).toBeUndefined()

        const tired = new WellbeingTracker()
        feed(tired, 0, 16 * 60_000, at => ({ eyesClosed: at % 3000 < 800 ? 1 : 0 }))
        expect(tired.reminder(16 * 60_000, 15)).toMatch(/看起来有点累/)

        const night = new WellbeingTracker()
        feed(night, 0, 21 * 60_000)
        expect(night.reminder(21 * 60_000, 23)).toMatch(/深夜/)
        expect(new WellbeingTracker().reminder(0, 23)).toBeUndefined()
    })

    it('snooze holds reminders back; the avatar mirrors a smile and shows concern for fatigue', () => {
        const t = new WellbeingTracker()
        feed(t, 0, 55 * 60_000)
        t.snooze(55 * 60_000, 60 * 60_000)
        expect(t.reminder(100 * 60_000, 15)).toBeUndefined()
        expect(t.reminder(116 * 60_000, 15)).toBeUndefined()
        expect(empathy('happy')).toBe('happy')
        expect(empathy('tired')).toBe('concerned')
        expect(empathy(undefined)).toBe('neutral')
        expect(describe(undefined).status).toBe('camera_off')
        expect(describe(t.state(55 * 60_000)).instruction).toMatch(/不要说成诊断/)
    })
})
