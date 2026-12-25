/** Clock adapters. Drills use VirtualClock; everything else uses systemClock. */
import type { ClockPort } from '@matemind/protocol/v2'

export const systemClock: ClockPort = { now: () => Date.now() }

export class VirtualClock implements ClockPort {
    constructor(private t: number = Date.UTC(2026, 0, 1)) {}
    now(): number {
        return this.t
    }
    advance(ms: number): number {
        if (ms < 0) throw new Error('clock cannot go back')
        this.t += ms
        return this.t
    }
    set(t: number): void {
        if (t < this.t) throw new Error('clock cannot go back')
        this.t = t
    }
}
