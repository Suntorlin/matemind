/** Which backups stay in the storage. Pure. A run is named by its start on the clock of the machine: 20261227-043000. */
import { BackupError } from './errors'

export const RUN = /^\d{8}-\d{6}$/
const two = (n: number) => String(n).padStart(2, '0')
export const runName = (at: Date): string => `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
export const dayOfRun = (run: string): string => `${run.slice(0, 4)}-${run.slice(4, 6)}-${run.slice(6, 8)}`
export function dayGiven(text: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new BackupError('config', '日期这样写：2026-12-27')
    return text
}

/** The last run of each day, newest day first. */
export function lastOfDays(runs: Iterable<string>): string[] {
    const days = new Map<string, string>()
    for (const r of [...runs].sort()) days.set(r.slice(0, 8), r)
    return [...days.values()].reverse()
}

/** The newest `days` days that have one. Counted in backups, not in time: a machine that was off for a month loses nothing. */
export const keepDays = (runs: Iterable<string>, days: number): Set<string> => new Set(lastOfDays(runs).slice(0, days))

/** The daily ones, and the first one of each month for a year. */
export function keepMemory(runs: Iterable<string>, days: number): Set<string> {
    const all = [...runs], keep = keepDays(all, days), byDay = lastOfDays(all), newest = byDay[0]
    if (!newest) return keep
    const monthNo = (r: string) => Number(r.slice(0, 4)) * 12 + Number(r.slice(4, 6))
    const first = new Map<string, string>()
    for (const r of byDay) first.set(r.slice(0, 6), r) // newest first, so the earliest day of the month stays
    for (const r of first.values()) if (monthNo(newest) - monthNo(r) < 12) keep.add(r)
    return keep
}
