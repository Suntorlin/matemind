import type { Employee, SessionSummary, TaskView } from '@/types/api'
import { isTaskOpen } from '@/lib/tasks'

/**
 * Folding a digital employee's sessions into one row of the session list.
 *
 * The employee's main session is the parent row. Task sessions, clones and earlier main sessions fold under it,
 * whatever folder they run in. A child that waits on the user stays visible under the parent while it is folded.
 *
 * The list shows only current work: sub-sessions that are online, grouped by their open task. Offline sub-sessions
 * are history (many tasks stay "active" long after their last session stopped); the employee page shows them.
 */

/** A child's section under the parent: one per open task, then online clones, then other online sessions. Only online children. */
export type FoldSectionKind = 'task' | 'clones' | 'live'

export type FoldChildState = 'waiting' | 'running' | 'queued' | 'done' | 'stopped' | 'idle'

export type FoldChild = {
    session: SessionSummary
    /** One character for the small avatar: 规 / 执 / 合 / 评 / 返 / 修 / 分 / 主 / 任. */
    role: string
    state: FoldChildState
}

export type FoldSection = {
    key: string
    kind: FoldSectionKind
    /** The task of a task section. */
    task: TaskView | null
    children: FoldChild[]
    /** Done subtasks / all subtasks of a task section. */
    progress: { done: number; total: number } | null
    /** Open tasks and any section with a child waiting on the user start open. */
    defaultOpen: boolean
}

export type EmployeeFamily = {
    employee: Employee
    /** The parent row's session; a stub session when the employee has no main session in the list. */
    parent: SessionSummary
    /** True when `parent` is a stub that stands for the employee page. */
    stub: boolean
    /** Children of the sections: the current work. */
    children: FoldChild[]
    sections: FoldSection[]
    /** Children that are history (finished tasks, stopped clones, earlier mains). Only the employee page lists them. */
    history: FoldChild[]
    /** Children that wait on the user (live approval requests). */
    attention: FoldChild[]
    /** Children online now (process up, busy or idle): the parent row counts as online. */
    online: number
    /** Children at work now (thinking). Only these say 在跑; an online child waiting for input does not. */
    running: number
}

export type EmployeeFold = {
    /** The list without folded children; stub parents included. */
    sessions: SessionSummary[]
    /** Families keyed by the parent row's session id. */
    families: Map<string, EmployeeFamily>
    /** Parent row id of every folded child. */
    parentOf: Map<string, string>
}

export const EMPLOYEE_STUB_PREFIX = 'employee-stub:'

const CLONE_TAG = 'employee-clone'
const ROLE_PREFIXES: Array<[RegExp, string]> = [
    [/^规划/, '规'],
    [/^执行/, '执'],
    [/^合并/, '合'],
    [/^评审/, '评'],
    [/^返工/, '返'],
    [/^修复/, '修']
]
/** Titles the task service gives its sessions: "执行 · …", "返工 1 · …". */
const TASK_TITLE = /^(规划|执行|合并|评审|返工|修复)(\s*\d+)?\s*·/

export function isEmployeeStub(sessionId: string): boolean {
    return sessionId.startsWith(EMPLOYEE_STUB_PREFIX)
}

/**
 * The orb seed of a session: an employee's main session takes the employee id, so the employee has one colour
 * everywhere (session list, chat header, workbench, employee page). Other sessions keep their own id.
 */
export function sessionOrbSeed(sessionId: string, employees: readonly Pick<Employee, 'id' | 'mainSessionId'>[]): string {
    return employees.find((employee) => employee.mainSessionId === sessionId)?.id ?? sessionId
}

export function employeeIdOfSession(session: SessionSummary): string | null {
    const direct = session.metadata?.employeeId
    if (direct) return direct
    const tag = session.metadata?.tags?.find((value) => /^employee:[^:]+$/.test(value))
    return tag ? tag.slice('employee:'.length) : null
}

/**
 * Whether an employee shows as offline (grey orb) everywhere: not on duty (paused or retired), or no live session under
 * its name. Every session counts: the main session, clones, task sessions and any other session tagged with the employee.
 */
export function employeeIsOffline(
    employee: Pick<Employee, 'id' | 'mainSessionId'> & { status?: Employee['status'] },
    sessions: readonly Pick<SessionSummary, 'id' | 'active' | 'metadata'>[],
    status: Employee['status'] | undefined = employee.status
): boolean {
    if (status !== 'active') return true
    return !sessions.some((session) => session.active && (session.id === employee.mainSessionId || employeeIdOfSession(session as SessionSummary) === employee.id))
}

function titleOf(session: SessionSummary): string {
    return session.metadata?.name?.trim() ?? ''
}

/** The title without the employee prefix the hub adds to clones: "🧭 Scout · 模型验证" → "模型验证". */
export function bareTitle(session: SessionSummary, employee: Employee): string {
    const title = titleOf(session)
    const prefix = `${employee.emoji ? `${employee.emoji} ` : ''}${employee.name} · `
    return title.startsWith(prefix) ? title.slice(prefix.length) : title
}

function isClone(session: SessionSummary): boolean {
    return session.metadata?.tags?.includes(CLONE_TAG) ?? false
}

function roleOf(session: SessionSummary, employee: Employee, kind: FoldSectionKind): string {
    if (kind === 'clones' || isClone(session)) return '分'
    const title = bareTitle(session, employee)
    for (const [pattern, role] of ROLE_PREFIXES) if (pattern.test(title)) return role
    return kind === 'task' ? '任' : '主'
}

function liveWaiting(session: SessionSummary): boolean {
    return session.active && session.pendingRequestsCount > 0
}

function childState(session: SessionSummary, task: TaskView | null): FoldChildState {
    if (liveWaiting(session)) return 'waiting'
    // 在跑 means at work: an open session that waits for input is online, not running.
    if (session.active && session.thinking) return 'running'
    if (session.active) return 'idle'
    const subtask = task?.run?.subtasks.find((item) => item.sessionId === session.id)
    if (subtask?.state === 'waiting') return 'queued'
    if (subtask?.state === 'stopped' || subtask?.state === 'stuck') return 'stopped'
    if (subtask?.state === 'done') return 'done'
    if (task && !isTaskOpen(task)) return 'done'
    // A planner that went quiet after the plan: the task has moved on, so its part is done.
    if (task?.run && task.run.phase !== 'planning' && !subtask) return 'done'
    return 'idle'
}

const byRecency = (a: SessionSummary, b: SessionSummary) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)
const byCreation = (a: SessionSummary, b: SessionSummary) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)

function pickParent(employee: Employee, own: SessionSummary[], taskOf: Map<string, TaskView>): SessionSummary | null {
    if (employee.mainSessionId) {
        const main = own.find((session) => session.id === employee.mainSessionId)
        if (main) return main
    }
    const earlier = own
        .filter((session) => !isClone(session) && !taskOf.has(session.id) && !TASK_TITLE.test(titleOf(session)))
        .sort(byRecency)
    return earlier[0] ?? null
}

function stubSession(employee: Employee, own: SessionSummary[]): SessionSummary {
    const latest = [...own].sort(byRecency)[0]
    return {
        id: `${EMPLOYEE_STUB_PREFIX}${employee.id}`,
        createdAt: latest?.createdAt ?? employee.createdAt,
        active: false,
        thinking: false,
        activeAt: latest?.activeAt ?? employee.updatedAt,
        updatedAt: latest?.updatedAt ?? employee.updatedAt,
        metadata: {
            name: `${employee.emoji ? `${employee.emoji} ` : ''}${employee.name}`,
            path: employee.directory,
            machineId: employee.machineId,
            employeeId: employee.id
        },
        todoProgress: null,
        pendingRequestsCount: 0
    }
}

/** The newest task a session belongs to, so a session in two tasks lands in one section. */
function taskBySession(tasks: readonly TaskView[]): Map<string, TaskView> {
    const map = new Map<string, TaskView>()
    for (const task of [...tasks].sort((a, b) => a.createdAt - b.createdAt)) {
        for (const member of task.members) map.set(member.sessionId, task)
        for (const subtask of task.run?.subtasks ?? []) if (subtask.sessionId) map.set(subtask.sessionId, task)
    }
    return map
}

function buildSections(
    employee: Employee,
    children: SessionSummary[],
    taskOf: Map<string, TaskView>
): { sections: FoldSection[]; history: FoldChild[] } {
    const openTasks = new Map<string, { task: TaskView; sessions: SessionSummary[] }>()
    const clones: SessionSummary[] = []
    const live: SessionSummary[] = []
    const history: SessionSummary[] = []
    for (const session of children) {
        const task = taskOf.get(session.id) ?? null
        if (!session.active) {
            history.push(session)
        } else if (task && isTaskOpen(task)) {
            const entry = openTasks.get(task.id) ?? { task, sessions: [] }
            entry.sessions.push(session)
            openTasks.set(task.id, entry)
        } else if (isClone(session)) {
            clones.push(session)
        } else {
            // Online, but in no open task: a finished task's session or an earlier main that still runs.
            live.push(session)
        }
    }

    const toChild = (session: SessionSummary, kind: FoldSectionKind, task: TaskView | null): FoldChild =>
        ({ session, role: roleOf(session, employee, kind), state: childState(session, task) })
    const sections: FoldSection[] = []
    const finish = (section: Omit<FoldSection, 'defaultOpen'>): FoldSection => ({ ...section, defaultOpen: true })

    const openEntries = [...openTasks.values()].sort((a, b) => b.task.createdAt - a.task.createdAt)
    for (const { task, sessions } of openEntries) {
        const subtasks = task.run?.subtasks ?? []
        sections.push(finish({
            key: `task:${task.id}`,
            kind: 'task',
            task,
            // Planner → executors → merge → review: the order they were started in.
            children: [...sessions].sort(byCreation).map((session) => toChild(session, 'task', task)),
            progress: subtasks.length > 0
                ? { done: subtasks.filter((subtask) => subtask.state === 'done').length, total: subtasks.length }
                : null
        }))
    }
    if (clones.length > 0) {
        sections.push(finish({ key: 'clones', kind: 'clones', task: null, children: clones.sort(byRecency).map((session) => toChild(session, 'clones', null)), progress: null }))
    }
    if (live.length > 0) {
        sections.push(finish({ key: 'live', kind: 'live', task: null, children: live.sort(byRecency).map((session) => toChild(session, 'live', taskOf.get(session.id) ?? null)), progress: null }))
    }
    return {
        sections,
        history: history.sort(byRecency).map((session) => toChild(session, 'live', taskOf.get(session.id) ?? null))
    }
}

/**
 * Folds each employee's sessions under one parent row. Sessions of no employee, and employees with a single session,
 * pass through unchanged.
 */
export function foldEmployeeSessions(
    sessions: readonly SessionSummary[],
    employees: readonly Employee[],
    tasks: readonly TaskView[]
): EmployeeFold {
    const byEmployee = new Map<string, SessionSummary[]>()
    for (const session of sessions) {
        const employeeId = employeeIdOfSession(session)
        if (!employeeId) continue
        byEmployee.set(employeeId, [...(byEmployee.get(employeeId) ?? []), session])
    }
    const taskOf = taskBySession(tasks)
    const families = new Map<string, EmployeeFamily>()
    const parentOf = new Map<string, string>()
    const folded = new Set<string>()
    const stubs: SessionSummary[] = []

    for (const employee of employees) {
        const own = byEmployee.get(employee.id)
        if (!own || own.length === 0) continue
        const found = pickParent(employee, own, taskOf)
        const parent = found ?? stubSession(employee, own)
        const childSessions = own.filter((session) => session.id !== parent.id)
        if (childSessions.length === 0) continue
        const { sections, history } = buildSections(employee, childSessions, taskOf)
        const children = sections.flatMap((section) => section.children)
        const family: EmployeeFamily = {
            employee,
            parent,
            stub: !found,
            children,
            sections,
            history,
            attention: children.filter((child) => child.state === 'waiting'),
            online: childSessions.filter((session) => session.active).length,
            running: childSessions.filter((session) => session.active && session.thinking).length
        }
        families.set(parent.id, family)
        for (const session of childSessions) {
            parentOf.set(session.id, parent.id)
            folded.add(session.id)
        }
        if (!found) stubs.push(parent)
    }

    return {
        sessions: [...sessions.filter((session) => !folded.has(session.id)), ...stubs],
        families,
        parentOf
    }
}

/** A parent row counts as online while its own session or any child is online. */
export function familyOnline(session: SessionSummary, family: EmployeeFamily | undefined): boolean {
    return session.active || (family?.online ?? 0) > 0
}

// ─── Fold state (per employee, kept in localStorage) ─────────────────────────────

export type FamilyFoldState = { expanded?: boolean; sections?: Record<string, boolean> }
export type FoldStateMap = Record<string, FamilyFoldState>

const STORAGE_KEY = 'matemind.employeeFold.v1'

export function loadFoldState(): FoldStateMap {
    try {
        const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(STORAGE_KEY)
        const parsed = raw ? JSON.parse(raw) as unknown : null
        return parsed && typeof parsed === 'object' ? parsed as FoldStateMap : {}
    } catch {
        return {}
    }
}

export function persistFoldState(state: FoldStateMap): void {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
        // Private mode or a full quota: the fold state just does not survive a reload.
    }
}

/**
 * One row under a parent: a section header, a child, a waiting child while folded (bubble), or the link to the
 * employee page that holds the history.
 */
export type FamilyRow =
    | { kind: 'section'; section: FoldSection; open: boolean }
    | { kind: 'child'; child: FoldChild; bubble: boolean }
    | { kind: 'history'; count: number }

function selectedHistoryChild(family: EmployeeFamily, selectedSessionId?: string | null): FoldChild | undefined {
    return selectedSessionId ? family.history.find((child) => child.session.id === selectedSessionId) : undefined
}

/** True when the parent row has something to unfold: current work, or a history session that is open now. */
export function canExpandFamily(family: EmployeeFamily, selectedSessionId?: string | null): boolean {
    return family.children.length > 0 || Boolean(selectedHistoryChild(family, selectedSessionId))
}

/**
 * The rows under one parent. Folded: only the children that wait on the user (they bubble up). Unfolded: each
 * section header, the children of the open sections, and a link to the history. A selected child unfolds its
 * family and its section; a selected history session shows under the sections until another session is opened.
 */
export function familyRows(family: EmployeeFamily, state: FamilyFoldState | undefined, selectedSessionId?: string | null): FamilyRow[] {
    const selectedSection = selectedSessionId
        ? family.sections.find((section) => section.children.some((child) => child.session.id === selectedSessionId))
        : undefined
    const selectedHistory = selectedHistoryChild(family, selectedSessionId)
    if (!isFamilyExpanded(family, state, selectedSessionId)) {
        return family.attention.map((child) => ({ kind: 'child', child, bubble: true }))
    }
    const rows: FamilyRow[] = []
    for (const section of family.sections) {
        const open = section === selectedSection ? true : state?.sections?.[section.key] ?? section.defaultOpen
        rows.push({ kind: 'section', section, open })
        if (open) for (const child of section.children) rows.push({ kind: 'child', child, bubble: false })
    }
    if (selectedHistory) rows.push({ kind: 'child', child: selectedHistory, bubble: false })
    if (family.history.length > 0) rows.push({ kind: 'history', count: family.history.length })
    return rows
}

export function isFamilyExpanded(family: EmployeeFamily, state: FamilyFoldState | undefined, selectedSessionId?: string | null): boolean {
    if (!canExpandFamily(family, selectedSessionId)) return false
    const selected = Boolean(selectedSessionId && (
        family.children.some((child) => child.session.id === selectedSessionId) || selectedHistoryChild(family, selectedSessionId)
    ))
    // Opening a child unfolds its family even when the user folded it earlier.
    if (selected) return true
    return state?.expanded ?? false
}

/** Parents with a waiting child go first; the rest keep their order. */
export function attentionFirst(sessions: SessionSummary[], families: Map<string, EmployeeFamily>): SessionSummary[] {
    const waiting = sessions.filter((session) => (families.get(session.id)?.attention.length ?? 0) > 0)
    if (waiting.length === 0) return sessions
    return [...waiting, ...sessions.filter((session) => !waiting.includes(session))]
}
