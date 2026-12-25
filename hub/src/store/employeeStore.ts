import type { Database } from 'bun:sqlite'

import {
    countOpenEmployeeIssues,
    expireStaleEmployeeIssues,
    insertEmployeeBusySpan,
    setEmployeeOrder,
    listEmployeeBusySpans,
    type EmployeeBusySpan,
    closeEmployeeIssue,
    deleteEmployee,
    employeeOverview,
    touchEmployeeLog,
    getEmployee,
    getEmployeeByMainSession,
    getEmployeeByName,
    getEmployeeBySlug,
    getEmployeeIssue,
    getEmployeeMemoryView,
    getEmployeeReview,
    getEmployeeReviewForPeriod,
    getEmployeeSession,
    insertEmployee,
    insertEmployeeReview,
    insertEmployeeSession,
    listAllEmployees,
    listEmployeeIssues,
    listEmployeeLessons,
    listEmployeeReviews,
    listEmployeeSessions,
    listEmployees,
    listOverdueEmployeeIssues,
    markEmployeeIssueEscalated,
    moveEmployeeSession,
    openEmployeeIssue,
    saveEmployeeMemoryView,
    scoreEmployeeReview,
    setEmployeeSessionResult,
    updateEmployee,
    type EmployeeDbPatch,
    type EmployeeOverviewDbRow,
    type NewEmployee
} from './employees'
import type { StoredEmployee, StoredEmployeeIssue, StoredEmployeeMemoryView, StoredEmployeeReview, StoredEmployeeSession } from './types'

export class EmployeeStore {
    constructor(private readonly db: Database) {}

    insert(input: NewEmployee): StoredEmployee { return insertEmployee(this.db, input) }
    get(id: string, namespace: string): StoredEmployee | null { return getEmployee(this.db, id, namespace) }
    byMainSession(sessionId: string, namespace: string): StoredEmployee | null { return getEmployeeByMainSession(this.db, sessionId, namespace) }
    getByName(name: string, namespace: string): StoredEmployee | null { return getEmployeeByName(this.db, name, namespace) }
    list(namespace: string): StoredEmployee[] { return listEmployees(this.db, namespace) }
    setOrder(namespace: string, ids: string[]): void { setEmployeeOrder(this.db, namespace, ids) }
    listAll(): StoredEmployee[] { return listAllEmployees(this.db) }
    update(id: string, namespace: string, patch: EmployeeDbPatch): StoredEmployee | null { return updateEmployee(this.db, id, namespace, patch) }
    delete(id: string, namespace: string): boolean { return deleteEmployee(this.db, id, namespace) }
    touchLog(id: string, namespace: string, at: number): void { touchEmployeeLog(this.db, id, namespace, at) }
    overview(namespace: string, todayStart: (timezone: string) => number): EmployeeOverviewDbRow[] { return employeeOverview(this.db, namespace, todayStart) }
    openIssue(namespace: string, employeeId: string, text: string): StoredEmployeeIssue { return openEmployeeIssue(this.db, namespace, employeeId, text) }
    closeIssue(namespace: string, employeeId: string, text: string, note?: string): StoredEmployeeIssue | null { return closeEmployeeIssue(this.db, namespace, employeeId, text, note) }
    issue(id: string, namespace: string): StoredEmployeeIssue | null { return getEmployeeIssue(this.db, id, namespace) }
    issues(namespace: string, employeeId: string, status?: 'open' | 'closed'): StoredEmployeeIssue[] { return listEmployeeIssues(this.db, namespace, employeeId, status) }
    overdueIssues(namespace: string, olderThanMs: number, now?: number): StoredEmployeeIssue[] { return listOverdueEmployeeIssues(this.db, namespace, olderThanMs, now) }
    expireStaleIssues(ttlMs: number, now?: number): StoredEmployeeIssue[] { return expireStaleEmployeeIssues(this.db, ttlMs, now) }
    openIssueCount(namespace: string, employeeId: string): number { return countOpenEmployeeIssues(this.db, namespace, employeeId) }
    markIssueEscalated(id: string, namespace: string, now?: number): void { markEmployeeIssueEscalated(this.db, id, namespace, now) }
    memoryView(employeeId: string, namespace: string): StoredEmployeeMemoryView | null { return getEmployeeMemoryView(this.db, employeeId, namespace) }
    saveMemoryView(namespace: string, employeeId: string, content: string, now?: number): void { saveEmployeeMemoryView(this.db, namespace, employeeId, content, now) }
    getBySlug(slug: string): StoredEmployee | null { return getEmployeeBySlug(this.db, slug) }
    insertReview(input: { namespace: string; employeeId: string; periodStart: number; periodEnd: number; reportPath: string | null; metrics: string }): StoredEmployeeReview { return insertEmployeeReview(this.db, input) }
    review(id: string, namespace: string): StoredEmployeeReview | null { return getEmployeeReview(this.db, id, namespace) }
    reviewForPeriod(namespace: string, employeeId: string, periodStart: number): StoredEmployeeReview | null { return getEmployeeReviewForPeriod(this.db, namespace, employeeId, periodStart) }
    reviews(namespace: string, employeeId: string, limit?: number): StoredEmployeeReview[] { return listEmployeeReviews(this.db, namespace, employeeId, limit) }
    scoreReview(id: string, namespace: string, input: { score: number; comment: string | null; lesson: string | null; skillPath: string | null }): StoredEmployeeReview | null { return scoreEmployeeReview(this.db, id, namespace, input) }
    lessons(namespace: string, employeeId: string, limit?: number): StoredEmployeeReview[] { return listEmployeeLessons(this.db, namespace, employeeId, limit) }
    /** Clone and task sessions: the job, the sender and the reported result of each. */
    insertSession(input: Parameters<typeof insertEmployeeSession>[1]): StoredEmployeeSession { return insertEmployeeSession(this.db, input) }
    session(sessionId: string, namespace: string): StoredEmployeeSession | null { return getEmployeeSession(this.db, sessionId, namespace) }
    sessions(namespace: string, employeeId: string, limit?: number): StoredEmployeeSession[] { return listEmployeeSessions(this.db, namespace, employeeId, limit) }
    setSessionResult(sessionId: string, namespace: string, result: string, now?: number): void { setEmployeeSessionResult(this.db, sessionId, namespace, result, now) }
    moveSession(fromSessionId: string, toSessionId: string, namespace: string): void { moveEmployeeSession(this.db, fromSessionId, toSessionId, namespace) }
    addBusySpan(input: EmployeeBusySpan & { namespace: string; employeeId: string }): void { insertEmployeeBusySpan(this.db, input) }
    busySpans(namespace: string, employeeId: string, role: string, since: number, until: number): EmployeeBusySpan[] {
        return listEmployeeBusySpans(this.db, namespace, employeeId, role, since, until)
    }
}
