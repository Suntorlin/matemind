import { describe, expect, it } from 'vitest'
import type { Employee, SessionSummary, TaskView } from '@/types/api'
import { buildWorkbench, employeeStats, isOld, sortItems, taskTitle, weekCounts } from './workItems'

const NOW = new Date(2026, 11, 9, 15, 0).getTime()
const H = 3_600_000

const employee = { id: 'e1', name: 'Matemind', emoji: '🤖' } as Employee

function session(id: string, patch: Partial<SessionSummary> = {}, tags: string[] = []): SessionSummary {
    return {
        id, createdAt: NOW - H, active: true, thinking: false, activeAt: NOW, updatedAt: NOW - H,
        metadata: { path: '/', name: `🤖 Matemind · ${id}`, employeeId: 'e1', tags }, todoProgress: null, pendingRequestsCount: 0, ...patch
    }
}

function task(id: string, patch: Partial<TaskView> = {}): TaskView {
    return {
        id, name: `目标：做 ${id}`, tag: '', status: 'active', goal: null, nonGoals: [], acceptance: [], repoPath: null, machineId: null,
        machineName: null, leadSessionId: 'lead', members: [{ sessionId: 'lead', role: 'lead' }], guide: { state: 'confirmed', error: null, request: null },
        files: [], draft: null, load: null, run: null, createdAt: NOW - 2 * H, updatedAt: NOW - H, completedAt: null, ...patch
    }
}

const run = (patch: Partial<NonNullable<TaskView['run']>>): NonNullable<TaskView['run']> => ({
    phase: 'running', subtasks: [], decisions: [], signals: [], integration: null, review: null, report: null, ...patch
})

describe('buildWorkbench', () => {
    it('turns open decisions, reports and drafts into need items, recommended option first', () => {
        const tasks = [
            task('a', { run: run({ decisions: [
                { id: 'd1', question: '推送吗？', context: null, options: [{ label: '不推' }, { label: '推送' }], recommended: '推送', askedBy: null, subtaskId: null, askedAt: NOW - 3 * H, answer: null },
                { id: 'd2', question: '答过了', context: null, options: [], recommended: null, askedBy: null, subtaskId: null, askedAt: NOW, answer: { label: 'x', by: 'user', memoryId: null, at: NOW } }
            ] }) }),
            task('b', { run: run({ phase: 'reporting' }) }),
            task('c', { status: 'guiding', guide: { state: 'ready', error: null, request: null } })
        ]
        const model = buildWorkbench({ sessions: [session('lead')], employees: [employee], tasks, now: NOW })
        const need = model.items.filter((item) => item.state === 'need')
        expect(need.map((item) => item.kind).sort()).toEqual(['decision', 'draft', 'verdict'])
        expect(need.find((item) => item.kind === 'decision')?.decision?.options).toEqual(['推送', '不推'])
        expect(model.items.every((item) => item.ownerId === 'e1')).toBe(true)
        expect(model.items.find((item) => item.id === 'task:a')?.state).toBe('running')
    })

    it('leaves out open tasks idle for 14 days, and closed tasks keep no decisions', () => {
        const tasks = [
            task('old', { updatedAt: NOW - 15 * 24 * H }),
            task('done', { status: 'done', completedAt: NOW - H, run: run({ phase: 'accepted', decisions: [
                { id: 'd', question: 'q', context: null, options: [], recommended: null, askedBy: null, subtaskId: null, askedAt: NOW, answer: null }
            ] }) })
        ]
        const model = buildWorkbench({ sessions: [], employees: [employee], tasks, now: NOW })
        expect(model.stale).toBe(1)
        expect(model.items.map((item) => [item.kind, item.state])).toEqual([['task', 'done']])
        expect(model.items[0].ownerId).toBeNull()
    })

    it('shows live clones as running, waiting sessions as need, and clones stopped in the last 7 days as done', () => {
        const sessions = [
            session('c1', { thinking: true }, ['employee-clone']),
            session('idle', { thinking: false }, ['employee-clone']),
            session('c2', { pendingRequestsCount: 1, pendingQuestionsCount: 1 }, ['employee-clone']),
            session('c3', { active: false, updatedAt: NOW - H }, ['employee-clone']),
            session('c4', { active: false, updatedAt: NOW - 30 * H }, ['employee-clone']),
            session('c5', { active: false, updatedAt: NOW - 8 * 24 * H }, ['employee-clone'])
        ]
        const model = buildWorkbench({ sessions, employees: [employee], tasks: [], now: NOW })
        const byId = Object.fromEntries(model.items.map((item) => [item.id, item]))
        expect(byId['clone:c1'].state).toBe('running')
        expect(byId['clone:idle']?.state).toBe('idle')
        expect(byId['clone:c1'].title).toBe('c1')
        expect(byId['request:c2'].titleKey).toBe('workbench.item.question')
        expect(byId['clone:c2']).toBeUndefined()
        expect(byId['clone:c3'].state).toBe('done')
        // Same days as the 7-day chart, so the header count and the chart agree.
        expect(byId['clone:c4'].state).toBe('done')
        expect(byId['clone:c5']).toBeUndefined()
        expect(model.liveClones.get('e1')?.length).toBe(3)
    })

    it('counts idle clones apart from the load, so the states add up to all', () => {
        const sessions = [
            session('c1', { thinking: true }, ['employee-clone']),
            session('i1', { thinking: false }, ['employee-clone']),
            session('i2', { thinking: false }, ['employee-clone']),
            session('c2', { pendingRequestsCount: 1 }, ['employee-clone']),
            session('c3', { active: false, updatedAt: NOW - H }, ['employee-clone'])
        ]
        const model = buildWorkbench({ sessions, employees: [employee], tasks: [], now: NOW })
        const stats = employeeStats('e1', model)
        expect(stats).toMatchObject({ need: 1, running: 1, idle: 2, inHand: 2 })
        const done = model.items.filter((item) => item.state === 'done').length
        expect(stats.need + stats.running + stats.idle + done).toBe(model.items.length)
    })
})

describe('helpers', () => {
    it('marks questions older than 7 days as old', () => {
        const item = { state: 'need', at: NOW - 8 * 24 * H } as never
        expect(isOld(item, NOW)).toBe(true)
        expect(isOld({ state: 'need', at: NOW - 6 * 24 * H } as never, NOW)).toBe(false)
        expect(isOld({ state: 'running', at: NOW - 30 * 24 * H } as never, NOW)).toBe(false)
    })

    it('puts the longest wait first in need (earliest askedAt on top), and the newest first elsewhere', () => {
        const items = [{ at: 2 }, { at: 1 }, { at: 3 }] as never[]
        expect(sortItems(items, 'need').map((item: { at: number }) => item.at)).toEqual([1, 2, 3])
        expect(sortItems(items, 'running').map((item: { at: number }) => item.at)).toEqual([3, 2, 1])
    })

    it('strips the goal prefix from a task title', () => {
        expect(taskTitle(task('x'))).toBe('做 x')
    })

    it('counts the last 7 days with today last', () => {
        const week = weekCounts({ sessions: [], tasks: [task('t', { createdAt: NOW - H, status: 'done', completedAt: NOW })], now: NOW })
        expect(week).toHaveLength(7)
        expect(week[6]).toMatchObject({ added: 1, done: 1 })
    })
})
