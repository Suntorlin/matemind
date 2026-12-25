import { describe, expect, it } from 'vitest'
import type { Employee, SessionSummary, TaskView } from '@/types/api'
import { attentionFirst, canExpandFamily, familyOnline, familyRows, foldEmployeeSessions, isEmployeeStub, isFamilyExpanded, sessionOrbSeed } from './employee-fold'

function employee(overrides: Partial<Employee> = {}): Employee {
    return {
        id: 'e1',
        namespace: 'default',
        name: 'Scout',
        emoji: '🧭',
        status: 'active',
        homePath: 'Matemind/员工/Scout',
        machineId: 'm1',
        directory: '/dev/sa',
        agent: 'claude',
        model: null,
        permissionMode: null,
        accountGroup: null,
        timezone: 'Asia/Tokyo',
        mainSessionId: 'main',
        mainSessionStartedAt: 1,
        mainSessionCompactions: 0,
        dailyResetHour: 4,
        compactThreshold: 0.75,
        webhookSlug: null,
        createdAt: 1,
        updatedAt: 1,
        ...overrides
    }
}

let clock = 1000
function session(id: string, overrides: Partial<SessionSummary> & { name?: string; tags?: string[]; employeeId?: string | null; path?: string } = {}): SessionSummary {
    const { name, tags, employeeId = 'e1', path = '/dev/sa', ...rest } = overrides
    clock += 10
    return {
        id,
        createdAt: clock,
        active: false,
        thinking: false,
        activeAt: clock,
        updatedAt: clock,
        metadata: { path, name, tags, ...(employeeId ? { employeeId } : {}) },
        todoProgress: null,
        pendingRequestsCount: 0,
        ...rest
    }
}

function task(id: string, status: TaskView['status'], members: string[], subtasks: Array<{ sessionId: string; state: 'waiting' | 'running' | 'done' }> = []): TaskView {
    return {
        id,
        name: `任务 ${id}`,
        tag: id,
        status,
        goal: null,
        nonGoals: [],
        acceptance: [],
        repoPath: null,
        machineId: null,
        machineName: null,
        leadSessionId: members[0] ?? null,
        members: members.map((sessionId) => ({ sessionId, role: 'worker' })),
        guide: { state: 'confirmed', error: null, request: null },
        files: [],
        draft: null,
        load: null,
        run: subtasks.length > 0 ? {
            phase: 'running',
            subtasks: subtasks.map((item, index) => ({
                id: `s${index}`, title: '', brief: '', criteria: [], dependsOn: [], fix: false, state: item.state,
                sessionId: item.sessionId, branch: null, summary: null, startedAt: null, doneAt: null
            })),
            decisions: [], signals: [], integration: null, review: null, report: null
        } : null,
        createdAt: clock,
        updatedAt: clock,
        completedAt: null
    }
}

describe('foldEmployeeSessions', () => {
    it('says 在跑 only for a child that is thinking; an open idle child is online, not running', () => {
        const sessions = [
            session('busy', { name: '🧭 Loafy · 忙', tags: ['employee:e1', 'employee-clone'], active: true, thinking: true }),
            session('idle', { name: '🧭 Loafy · 闲', tags: ['employee:e1', 'employee-clone'], active: true }),
            session('main', { name: 'Loafy', active: true })
        ]
        const family = foldEmployeeSessions(sessions, [employee()], []).families.get('main')!
        expect(family.online).toBe(2)
        expect(family.running).toBe(1)
        const states = Object.fromEntries(family.sections.flatMap((section) => section.children).map((child) => [child.session.id, child.state]))
        expect(states).toEqual({ busy: 'running', idle: 'idle' })
    })

    it('keeps the main session as the parent; online children are sections by task, offline ones are history', () => {
        const sessions = [
            session('mine', { employeeId: null, name: '我自己的会话' }),
            session('old-main', { name: 'Scout' }),
            session('plan', { name: '规划 · 套餐上线' }),
            session('exec', { name: '执行 · 接口', active: true, path: '/dev/sa-worktrees/task-1' }),
            session('clone', { name: '🧭 Scout · 模型验证', tags: ['employee:e1', 'employee-clone'], active: true }),
            session('old-clone', { name: '🧭 Scout · 旧分身', tags: ['employee:e1', 'employee-clone'] }),
            session('main', { name: 'Scout' })
        ]
        const fold = foldEmployeeSessions(sessions, [employee()], [task('t1', 'active', ['plan', 'exec'], [{ sessionId: 'exec', state: 'running' }])])

        expect(fold.sessions.map((s) => s.id)).toEqual(['mine', 'main'])
        const family = fold.families.get('main')!
        expect(family.stub).toBe(false)
        // exec and clone are open but not thinking: online, not running.
        expect(family.online).toBe(2)
        expect(family.running).toBe(0)
        expect(family.sections.map((section) => [section.kind, section.children.map((child) => child.session.id), section.defaultOpen])).toEqual([
            ['task', ['exec'], true],
            ['clones', ['clone'], true]
        ])
        expect(family.history.map((child) => [child.session.id, child.role])).toEqual([['old-clone', '分'], ['plan', '规'], ['old-main', '主']])
        expect(fold.parentOf.get('old-main')).toBe('main')
        expect(family.sections[0].children.map((child) => child.role)).toEqual(['执'])
        expect(family.sections[0].progress).toEqual({ done: 0, total: 1 })
        expect(family.sections[1].children[0].role).toBe('分')
        expect(fold.parentOf.get('exec')).toBe('main')
    })

    it('uses the latest earlier main when the employee has no main session', () => {
        const sessions = [session('a', { name: 'Scout' }), session('b', { name: 'Scout' }), session('exec', { name: '执行 · x' })]
        const fold = foldEmployeeSessions(sessions, [employee({ mainSessionId: null })], [])
        expect(fold.families.has('b')).toBe(true)
        expect(fold.families.get('b')!.sections).toEqual([])
        expect(fold.families.get('b')!.history.map((child) => child.session.id)).toEqual(['exec', 'a'])
    })

    it('adds a stub parent when only task sessions and clones are in the list', () => {
        const sessions = [session('exec', { name: '执行 · x' }), session('clone', { tags: ['employee:e1', 'employee-clone'] })]
        const fold = foldEmployeeSessions(sessions, [employee({ mainSessionId: null })], [])
        const stub = fold.sessions.find((s) => isEmployeeStub(s.id))!
        expect(stub.metadata?.path).toBe('/dev/sa')
        expect(fold.sessions).toHaveLength(1)
        expect(fold.families.get(stub.id)!.stub).toBe(true)
    })

    it('leaves an employee with a single session alone', () => {
        const fold = foldEmployeeSessions([session('main', { name: 'Scout' })], [employee()], [])
        expect(fold.sessions.map((s) => s.id)).toEqual(['main'])
        expect(fold.families.size).toBe(0)
    })

    it('puts sessions of a closed task in the history, unless they are still online', () => {
        const sessions = [session('main'), session('rev', { name: '评审 · x' }), session('fix', { name: '修复 · x', active: true })]
        const fold = foldEmployeeSessions(sessions, [employee()], [task('t1', 'done', ['rev', 'fix'])])
        const family = fold.families.get('main')!
        expect(family.history.map((child) => [child.session.id, child.state])).toEqual([['rev', 'done']])
        expect(family.sections.map((section) => [section.kind, section.children.map((child) => child.session.id)])).toEqual([['live', ['fix']]])
    })
})

describe('familyRows', () => {
    const sessions = [
        session('main'),
        session('plan', { name: '规划 · x', active: true }),
        session('clone', { tags: ['employee-clone'], active: true, pendingRequestsCount: 2 }),
        session('old', { name: 'Scout' })
    ]
    const fold = foldEmployeeSessions(sessions, [employee()], [task('t1', 'active', ['plan'])])
    const family = fold.families.get('main')!

    it('shows only the waiting children while folded', () => {
        const rows = familyRows(family, undefined)
        expect(rows).toEqual([{ kind: 'child', child: family.attention[0], bubble: true }])
        expect(family.attention.map((child) => child.session.id)).toEqual(['clone'])
    })

    const label = (row: ReturnType<typeof familyRows>[number]) => row.kind === 'section'
        ? `${row.section.kind}:${row.open}`
        : row.kind === 'history' ? `history:${row.count}` : row.child.session.id

    it('shows the sections and a link to the history when unfolded', () => {
        const rows = familyRows(family, { expanded: true })
        expect(rows.map(label)).toEqual(['task:true', 'plan', 'clones:true', 'clone', 'history:1'])
    })

    it('keeps a section the user closed closed', () => {
        const rows = familyRows(family, { expanded: true, sections: { 'task:t1': false } })
        expect(rows[0]).toMatchObject({ kind: 'section', open: false })
        expect(rows[1]).toMatchObject({ kind: 'section' })
    })

    it('unfolds the family and the section of the selected child, even when the user folded it', () => {
        const rows = familyRows(family, { expanded: false, sections: { 'task:t1': false } }, 'plan')
        expect(rows.map(label)).toEqual(['task:true', 'plan', 'clones:true', 'clone', 'history:1'])
    })

    it('shows a selected history session above the history link', () => {
        const rows = familyRows(family, undefined, 'old')
        expect(rows.map(label)).toEqual(['task:true', 'plan', 'clones:true', 'clone', 'old', 'history:1'])
    })

    it('has nothing to unfold when every child is history', () => {
        const quiet = foldEmployeeSessions([session('main'), session('gone', { name: 'Scout' })], [employee()], []).families.get('main')!
        expect(canExpandFamily(quiet)).toBe(false)
        expect(isFamilyExpanded(quiet, { expanded: true })).toBe(false)
        expect(familyRows(quiet, { expanded: true })).toEqual([])
    })

    it('counts a parent online while a child runs, and puts waiting parents first', () => {
        expect(familyOnline(family.parent, family)).toBe(true)
        const other = session('other', { employeeId: null })
        expect(attentionFirst([other, family.parent], fold.families).map((s) => s.id)).toEqual(['main', 'other'])
    })
})

describe('sessionOrbSeed', () => {
    const staff = [{ id: 'emp-1', mainSessionId: 'main-1' }, { id: 'emp-2', mainSessionId: null }]
    it('gives an employee main session the employee id, so the employee has one colour everywhere', () => {
        expect(sessionOrbSeed('main-1', staff)).toBe('emp-1')
    })
    it('keeps the session id for other sessions', () => {
        expect(sessionOrbSeed('clone-9', staff)).toBe('clone-9')
        expect(sessionOrbSeed('main-1', [])).toBe('main-1')
    })
})
