/** The workbench and the voice reader must count the same things. This
 * projection needs only summaries, not transcripts, task files or messages. */
const DAY = 86_400_000
export const WORK_STALE_DAYS = 14
export const WORK_FOLD_DAYS = 7

export function visibleWorkTasks<T extends { id: string }>(
    tasks: T[], groups: readonly { group: { id: string; archivedAt?: number | null } }[]
) {
    const archived = new Set(groups.filter(g => g.group.archivedAt).map(g => g.group.id))
    return archived.size ? tasks.filter(task => !archived.has(task.id)) : tasks
}

export function taskNeeds<D extends { answer: unknown }>(task: {
    status: string
    updatedAt: number
    guide: { state: string }
    run?: { phase: string; decisions: readonly D[]; report?: { at: number } | null } | null
}, now: number) {
    const open = task.status === 'active' || task.status === 'guiding'
    const stale = open && now - task.updatedAt > WORK_STALE_DAYS * DAY
    const visible = open && !stale
    const decisions = visible ? task.run?.decisions.filter(d => d.answer === null) ?? [] : []
    const review = !visible ? undefined
        : task.status === 'active' && task.run?.phase === 'reporting'
            ? { kind: 'verdict' as const, at: task.run.report?.at ?? task.updatedAt }
            : task.status === 'guiding' && task.guide.state === 'ready'
                ? { kind: 'draft' as const, at: task.updatedAt } : undefined
    return { stale, decisions, review }
}

export function waitingSession(session: { active: boolean; pendingRequestsCount: number }) {
    // A single session can have multiple requests. It still has one row.
    return session.active && session.pendingRequestsCount > 0
}

export function foldedNeed(at: number, now: number) {
    return now - at > WORK_FOLD_DAYS * DAY
}

/** Oldest first within each section. The workbench folds older items at the end. */
export function compareNeeds(a: { at: number }, b: { at: number }, now: number) {
    return Number(foldedNeed(a.at, now)) - Number(foldedNeed(b.at, now)) || a.at - b.at
}
