/**
 * Calendar days for the event projections. All daily rollups (line_event_daily, monitor_rule_daily,
 * health check) use one time zone so "today" means the same thing everywhere.
 */
export const EVENT_DAY_TZ = 'Asia/Shanghai'

const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: EVENT_DAY_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
const partsFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: EVENT_DAY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
})

/** YYYY-MM-DD of an epoch-ms instant in EVENT_DAY_TZ. */
export function dayOf(at: number): string {
    return dayFormat.format(new Date(at))
}

/** Minutes since local midnight in EVENT_DAY_TZ. */
export function minuteOfDay(at: number): number {
    const parts = Object.fromEntries(partsFormat.formatToParts(new Date(at)).map((p) => [p.type, p.value]))
    return Number(parts.hour) * 60 + Number(parts.minute)
}

/** [start, end) epoch-ms bounds of a local day. EVENT_DAY_TZ has no DST, so a day is 24 hours. */
export function dayBounds(day: string): { start: number; end: number } {
    const [y, m, d] = day.split('-').map(Number) as [number, number, number]
    // Find the UTC offset of the zone at noon of that day, then shift midnight by it.
    const noonUtc = Date.UTC(y, m - 1, d, 12)
    const local = new Date(new Date(noonUtc).toLocaleString('en-US', { timeZone: EVENT_DAY_TZ }))
    const utcAsLocal = new Date(new Date(noonUtc).toLocaleString('en-US', { timeZone: 'UTC' }))
    const offsetMs = local.getTime() - utcAsLocal.getTime()
    const start = Date.UTC(y, m - 1, d) - offsetMs
    return { start, end: start + 86_400_000 }
}

/** The day before `day`. */
export function previousDay(day: string): string {
    return dayOf(dayBounds(day).start - 1)
}

/** The last `n` days ending with the day of `now`, oldest first. */
export function lastDays(now: number, n: number): string[] {
    const out: string[] = []
    let d = dayOf(now)
    for (let i = 0; i < n; i++) {
        out.unshift(d)
        d = previousDay(d)
    }
    return out
}
