/**
 * Drill clock. Contract: export createDrillClock(): ClockPort.
 * Virtual time lives in $MATEMIND_DRILL_DIR/clock.json (outside the DB) so it survives kill -9:
 * a restarted hub resumes at the same virtual instant. Only POST /__drill/clock/advance moves it.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { ClockPort } from '@matemind/protocol/v2'

export const DRILL_EPOCH = Date.UTC(2026, 11, 22)

export class DrillClock implements ClockPort {
    private t: number
    constructor(private readonly path: string | null) {
        this.t = path && existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as { now: number }).now : DRILL_EPOCH
    }
    now(): number {
        return this.t
    }
    advance(ms: number): number {
        if (!(ms >= 0)) throw new Error('clock cannot go back')
        this.t += ms
        if (this.path) {
            writeFileSync(this.path + '.tmp', JSON.stringify({ now: this.t }))
            renameSync(this.path + '.tmp', this.path)
        }
        return this.t
    }
}

let current: DrillClock | null = null
export function createDrillClock(): DrillClock {
    const dir = process.env.MATEMIND_DRILL_DIR
    current = new DrillClock(dir ? `${dir}/clock.json` : null)
    return current
}
export function drillClock(): DrillClock | null {
    return current
}
