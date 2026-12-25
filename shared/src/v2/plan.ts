import type { PlanGroup, PlanPart } from './desk'

/** New work of its own: not a rule or a question, and not words for an item that is there already. */
export const isOwnWork = (p: Pick<PlanPart, 'kind' | 'lineId'>): boolean => p.kind === 'do' && !p.lineId

/**
 * The parts of a plan as the lines they become, in their order. The parts of one thing that one employee has are one line
 *; every other part is a line of its own. Nobody named = the
 * supervisor. The page counts with this and the hub starts with it, so both say the same number.
 */
export function linesOf<T extends Pick<PlanPart, 'id' | 'kind' | 'lineId' | 'employeeId'>>(parts: T[], groups: Pick<PlanGroup, 'partIds'>[], supervisorId: string | null): T[][] {
    const out: T[][] = [], at = new Map<string, T[]>()
    for (const p of parts) {
        const g = isOwnWork(p) ? groups.findIndex((x) => x.partIds.includes(p.id)) : -1
        const key = g < 0 ? null : `${g} ${p.employeeId ?? supervisorId ?? ''}`, there = key === null ? undefined : at.get(key)
        if (there) { there.push(p); continue }
        const line = [p]
        if (key !== null) at.set(key, line)
        out.push(line)
    }
    return out
}
