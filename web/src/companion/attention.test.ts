import { describe, expect, it } from 'vitest'
import { attentionItems, hasUnseen, SeenMark, SEEN_KEY } from './attention'
import type { Entry } from './journal'

const now = new Date(2026, 11, 16, 12, 0).getTime()
const at = (h: number, m = 0) => new Date(2026, 11, 16, h, m).getTime()

describe('attention', () => {
    it('counts one item per kind, dated by its latest entry', () => {
        const entries: Entry[] = [
            { t: at(9), k: 'fault', issue: 'network' },
            { t: at(10), k: 'fault', issue: 'network' },
            { t: at(11), k: 'consult', q: 'x', s: 'failed', ms: 1000, steps: 1 },
            { t: at(11, 30), k: 'consult', q: 'y', s: 'answered', ms: 1000, steps: 1 },
        ]
        expect(attentionItems(entries, now)).toEqual([
            { alert: { kind: 'fault', issue: 'network', count: 2 }, t: at(10) },
            { alert: { kind: 'brain', t: at(11), status: 'failed', n: 1 }, t: at(11) },
        ])
    })

    it('ignores yesterday and adds live call state only when given', () => {
        const entries: Entry[] = [{ t: at(9) - 86_400_000, k: 'fault', issue: 'network' }]
        expect(attentionItems(entries, now)).toEqual([])
        const live = { calling: true, reconnecting: true, brainRoom: true }
        expect(attentionItems(entries, now, live).map(i => i.alert.kind)).toEqual(['line'])
    })

    it('flags slow replies at the time of the last turn', () => {
        const entries: Entry[] = [{ t: at(8), k: 'turn', ms: 2000 }, { t: at(9), k: 'turn', ms: 1800 }]
        expect(attentionItems(entries, now)).toEqual([{ alert: { kind: 'slow', p50: 2000 }, t: at(9) }])
    })

    it('is unseen only when something is newer than the seen mark', () => {
        const items = [{ alert: { kind: 'room' as const }, t: at(10) }]
        expect(hasUnseen(items, 0)).toBe(true)
        expect(hasUnseen(items, at(10))).toBe(false)
        expect(hasUnseen(items, at(9))).toBe(true)
        expect(hasUnseen([], 0)).toBe(false)
    })

    it('keeps the seen mark on this device and never moves it back', () => {
        const map = new Map<string, string>()
        const store = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) } }
        const mark = new SeenMark(store)
        let calls = 0
        mark.subscribe(() => calls++)
        expect(mark.get()).toBe(0)
        mark.mark(at(10))
        mark.mark(at(9))
        expect(mark.get()).toBe(at(10))
        expect(map.get(SEEN_KEY)).toBe(String(at(10)))
        expect(new SeenMark(store).get()).toBe(at(10))
        expect(calls).toBe(2)
    })
})
