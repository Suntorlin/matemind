import type { Employee, SessionSummary, TaskView } from '@/types/api'
import { bareTitle, employeeIdOfSession } from '@/lib/employee-fold'
import { foldedNeed, taskNeeds, waitingSession, WORK_FOLD_DAYS, WORK_STALE_DAYS } from '@matemind/protocol'

/**
 * The workbench model: real sessions, employees and tasks folded into "things" (work items) with four states.
 *
 * need     the user must act: an open task decision, a report that waits for the verdict, a draft that waits for
 *          confirmation, or a live session that waits on an approval or a question.
 * running  a task in a run phase (or a guide that drafts, or an active task with no run yet), or a live clone that
 *          thinks.
 * idle     a live clone that does not think: online, waiting for the next message. Not done.
 * done     a task finished, or a clone that stopped, in the last 7 days (the same days as the 7-day chart).
 *
 * Open tasks that have not changed for STALE_DAYS are left out; `stale` counts them.
 */

export type WorkState = 'need' | 'running' | 'idle' | 'done'
export type WorkKind = 'decision' | 'verdict' | 'draft' | 'request' | 'task' | 'clone'

export type WorkItem = {
    id: string
    kind: WorkKind
    /** Employee id, or null when no employee owns the work (an old task without a lead employee). */
    ownerId: string | null
    /** Question (need) or name of the work; empty when `titleKey` says it. */
    title: string
    /** A locale key that stands for the title (generated titles such as "report waits for your review"). */
    titleKey: string | null
    /** What the work is about, after the owner name in the subtitle; empty when `workKey` says it. */
    work: string
    workKey: string | null
    state: WorkState
    /** The time to show and sort by: asked at (need), started (running), last active (idle), finished (done). */
    at: number
    /** A clone or a task session does the work and thinks now. */
    thinking: boolean
    /** The task group to open (group id = task id). */
    taskId: string | null
    /** The session to open when there is no task. */
    sessionId: string | null
    /** Clone that does this work. */
    clone: boolean
    /** Task phase or guide state, for the time view. */
    phase: string | null
    /** An open decision: its options, the recommended one first. */
    decision: { taskId: string; decisionId: string; options: string[]; context: string | null } | null
    /** Stuck signal time from the task observer. */
    stuckAt: number | null
}

export const STALE_DAYS = WORK_STALE_DAYS
const DAY = 86_400_000
const DONE_DAYS = 7

const RUN_PHASES = new Set(['planning', 'running', 'integrating', 'reviewing', 'fixing', 'delivering'])

/** The locale key of a task phase or guide state (the time view's phase column). */
export function phaseKey(phase: string): string {
    return `workbench.phase.${phase === 'starting' ? 'drafting' : phase}`
}

function isCloneSession(session: SessionSummary): boolean {
    return session.metadata?.tags?.includes('employee-clone') ?? false
}

function startOfDay(now: number): number {
    const date = new Date(now)
    date.setHours(0, 0, 0, 0)
    return date.getTime()
}

/** The employee of a task: its lead session's employee, else the first member session that has one. */
export function taskOwner(task: TaskView, sessionsById: Map<string, SessionSummary>): string | null {
    const ids = [task.leadSessionId, ...task.members.map((member) => member.sessionId)].filter((id): id is string => Boolean(id))
    for (const id of ids) {
        const session = sessionsById.get(id)
        const employeeId = session ? employeeIdOfSession(session) : null
        if (employeeId) return employeeId
    }
    return null
}

/** The first line of a task name or goal, without a "目标：" prefix. */
export function taskTitle(task: TaskView): string {
    const text = (task.name || task.goal || '').split('\n')[0]?.trim() ?? ''
    return text.replace(/^(目标|任务)[:：]\s*/, '')
}

export type WorkbenchModel = {
    items: WorkItem[]
    /** Open tasks left out because nothing changed for STALE_DAYS. */
    stale: number
    /** Live clones per employee id, for the clone folds. */
    liveClones: Map<string, SessionSummary[]>
}

export function buildWorkbench(input: {
    sessions: readonly SessionSummary[]
    employees: readonly Employee[]
    tasks: readonly TaskView[]
    now: number
}): WorkbenchModel {
    const { now } = input
    // 「已完成」 and the 7-day chart count the same days: from 00:00 six days ago until now.
    const doneSince = startOfDay(now) - (DONE_DAYS - 1) * DAY
    const sessionsById = new Map(input.sessions.map((session) => [session.id, session]))
    const employeeById = new Map(input.employees.map((employee) => [employee.id, employee]))
    const items: WorkItem[] = []
    const base = { titleKey: null, workKey: null, thinking: false, taskId: null, sessionId: null, clone: false, phase: null, decision: null, stuckAt: null }
    let stale = 0

    for (const task of input.tasks) {
        const ownerId = taskOwner(task, sessionsById)
        const title = taskTitle(task)
        const needs = taskNeeds(task, now)
        if (needs.stale) {
            stale += 1
            continue
        }
        const thinking = task.members.some((member) => sessionsById.get(member.sessionId)?.thinking)
        const common = { ...base, ownerId, taskId: task.id, thinking }

        for (const decision of needs.decisions) {
            const labels = decision.options.map((option) => option.label)
            const options = decision.recommended && labels.includes(decision.recommended)
                ? [decision.recommended, ...labels.filter((label) => label !== decision.recommended)]
                : labels
            items.push({
                ...common,
                id: `decision:${task.id}:${decision.id}`,
                kind: 'decision',
                title: decision.question,
                work: title,
                state: 'need',
                at: decision.askedAt,
                thinking: false,
                decision: { taskId: task.id, decisionId: decision.id, options, context: decision.context }
            })
        }

        const phase = task.run?.phase ?? null
        const stuck = task.run?.signals.filter((signal) => signal.kind === 'stuck').sort((a, b) => b.at - a.at)[0]
        if (needs.review) {
            const { kind, at } = needs.review
            items.push({ ...common, id: `task:${task.id}`, kind, title: '', titleKey: 'workbench.item.' + kind, work: title, state: 'need', at, thinking: false, phase: kind === 'draft' ? 'drafting' : phase })
        } else if (task.status === 'guiding') {
            items.push({ ...common, id: `task:${task.id}`, kind: 'task', title, work: '', workKey: 'workbench.work.drafting', state: 'running', at: task.createdAt, phase: 'drafting' })
        } else if (task.status === 'active' && phase && RUN_PHASES.has(phase)) {
            const started = Math.min(task.createdAt, ...(task.run?.subtasks.map((subtask) => subtask.startedAt ?? Infinity) ?? []))
            items.push({ ...common, id: `task:${task.id}`, kind: 'task', title, work: '', workKey: phaseKey(phase), state: 'running', at: started, phase, stuckAt: stuck?.at ?? null })
        } else if (task.status === 'active' && !task.run) {
            items.push({ ...common, id: `task:${task.id}`, kind: 'task', title, work: '', workKey: 'workbench.work.notStarted', state: 'running', at: task.updatedAt, phase: null })
        } else if (task.status === 'done' && task.completedAt && task.completedAt >= doneSince) {
            items.push({ ...common, id: `task:${task.id}`, kind: 'task', title, work: '', workKey: 'workbench.work.task', state: 'done', at: task.completedAt, thinking: false, phase })
        }
    }

    const liveClones = new Map<string, SessionSummary[]>()
    for (const session of input.sessions) {
        const ownerId = employeeIdOfSession(session)
        const employee = ownerId ? employeeById.get(ownerId) : undefined
        const waiting = waitingSession(session)
        const clone = isCloneSession(session)
        const name = (employee ? bareTitle(session, employee) : session.metadata?.name?.trim()) || ''
        const nameKey = name ? null : 'workbench.session'
        if (waiting) {
            const questions = session.pendingQuestionsCount ?? 0
            items.push({
                ...base,
                id: `request:${session.id}`,
                kind: 'request',
                ownerId,
                title: '',
                titleKey: questions > 0 && questions === session.pendingRequestsCount ? 'workbench.item.question' : 'workbench.item.approval',
                work: name,
                workKey: nameKey,
                state: 'need',
                at: session.updatedAt,
                sessionId: session.id,
                clone
            })
        }
        if (!clone || !ownerId) continue
        if (session.active) {
            liveClones.set(ownerId, [...(liveClones.get(ownerId) ?? []), session])
            if (!waiting) {
                items.push({ ...base, id: `clone:${session.id}`, kind: 'clone', ownerId, title: name, titleKey: nameKey, work: '', workKey: 'workbench.clone', state: session.thinking ? 'running' : 'idle', at: session.thinking ? session.createdAt : session.updatedAt, thinking: session.thinking, sessionId: session.id, clone: true, phase: 'clone' })
            }
        } else if (session.updatedAt >= doneSince) {
            items.push({ ...base, id: `clone:${session.id}`, kind: 'clone', ownerId, title: name, titleKey: nameKey, work: '', workKey: 'workbench.clone', state: 'done', at: session.updatedAt, sessionId: session.id, clone: true, phase: 'clone' })
        }
    }

    return { items, stale, liveClones }
}

export const OLD_DAYS = WORK_FOLD_DAYS

/** A question that has waited more than OLD_DAYS: it folds to the end of "需要你". */
export function isOld(item: WorkItem, now: number): boolean {
    return item.state === 'need' && foldedNeed(item.at, now)
}

/**
 * "需要你" is a queue to clear: the longest wait first (the earliest askedAt on top). Other lists: the newest first.
 */
export function sortItems(items: WorkItem[], state: WorkState | 'all'): WorkItem[] {
    return [...items].sort((a, b) => (state === 'need' ? a.at - b.at : b.at - a.at))
}

/**
 * inHand (负载) is need + running: the work that moves or waits on the user. An idle clone (online, waiting for the
 * next message) is not load; `idle` counts it apart, so 需要你 + 进行中 + 待命 + 已完成 adds up to 全部.
 */
export type EmployeeStats = { inHand: number; need: number; running: number; idle: number; clones: number; clonesRunning: number }

export function employeeStats(ownerId: string | null, model: WorkbenchModel): EmployeeStats {
    const mine = model.items.filter((item) => item.ownerId === ownerId)
    const clones = ownerId ? model.liveClones.get(ownerId) ?? [] : []
    return {
        inHand: mine.filter((item) => item.state === 'need' || item.state === 'running').length,
        need: mine.filter((item) => item.state === 'need').length,
        running: mine.filter((item) => item.state === 'running').length,
        idle: mine.filter((item) => item.state === 'idle').length,
        // 分身在跑 counts clones at work (thinking); an open clone that waits for input is not running.
        clones: clones.filter((session) => session.thinking).length,
        clonesRunning: clones.filter((session) => session.thinking).length
    }
}

/** Last 7 days, one entry per day (oldest first): tasks and clones handed out, and finished. */
export function weekCounts(input: { sessions: readonly SessionSummary[]; tasks: readonly TaskView[]; now: number }): Array<{ start: number; added: number; done: number }> {
    const today = startOfDay(input.now)
    const days = Array.from({ length: 7 }, (_, index) => ({ start: today - (6 - index) * DAY, added: 0, done: 0 }))
    const slot = (at: number | null) => (at === null || at < days[0].start ? -1 : Math.min(6, Math.floor((at - days[0].start) / DAY)))
    for (const task of input.tasks) {
        const added = slot(task.createdAt)
        if (added >= 0) days[added].added += 1
        const done = task.status === 'done' ? slot(task.completedAt) : -1
        if (done >= 0) days[done].done += 1
    }
    for (const session of input.sessions) {
        // Same clones as the list: only those whose employee is known.
        if (!isCloneSession(session) || !employeeIdOfSession(session)) continue
        const added = slot(session.createdAt)
        if (added >= 0) days[added].added += 1
        // A clone has no finish time: the last update of a stopped clone stands for it.
        const done = session.active ? -1 : slot(session.updatedAt)
        if (done >= 0) days[done].done += 1
    }
    return days
}

/** Median minutes from creation to done of the tasks finished in [from, to). */
export function doneMedianMinutes(tasks: readonly TaskView[], from: number, to: number): number | null {
    const spans = tasks
        .filter((task) => task.status === 'done' && task.completedAt !== null && task.completedAt >= from && task.completedAt < to)
        .map((task) => ((task.completedAt ?? 0) - task.createdAt) / 60_000)
        .sort((a, b) => a - b)
    if (spans.length === 0) return null
    const middle = Math.floor(spans.length / 2)
    return Math.round(spans.length % 2 ? spans[middle] : (spans[middle - 1] + spans[middle]) / 2)
}

export { startOfDay, DAY }
