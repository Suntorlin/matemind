import { describe, expect, it } from 'bun:test'

import { MATEMIND_CAPABILITIES, MATEMIND_RENAMED, matemindServerInstructions, parseMatemindAddress, toolsForRole } from '@matemind/protocol/matemindProtocol'

import { Store } from '../store'
import { ProtocolError, ProtocolService, safeText, type ProtocolGroup, type ProtocolHost, type ProtocolSession } from './protocolService'

type Posted = { groupId: string; targets: string[]; text: string }

function session(id: string, extra: Partial<ProtocolSession> = {}): ProtocolSession {
    return {
        id, active: true, thinking: false, pendingRequests: 0, title: `title ${id}`, path: '/repo', machineId: 'm1',
        employeeId: null, tags: [], archived: false, createdAt: 1, updatedAt: 1, ...extra
    }
}

function fakeHost(options: {
    sessions: ProtocolSession[]
    groups?: ProtocolGroup[]
    employees?: Array<{ id: string; name: string; mainSessionId: string | null }>
    rows?: Record<string, { employeeId: string; role: 'clone' | 'worker'; spawnedBy: string | null }>
    brain?: string | null
    userTexts?: Record<string, string[]>
    reviews?: string[]
    scheduled?: string[]
}) {
    const posted: Posted[] = []
    const direct: Array<{ sessionId: string; text: string }> = []
    const pushed: string[] = []
    const groups = options.groups ?? []
    let clock = 1_000_000
    const host: ProtocolHost = {
        now: () => clock,
        brainEmployeeId: () => options.brain ?? null,
        sessions: () => options.sessions,
        session: (_ns, id) => options.sessions.find((item) => item.id === id) ?? null,
        machines: () => [{ id: 'm1', name: 'mac', active: true }],
        groups: () => groups,
        employees: () => (options.employees ?? []).map((employee) => ({ ...employee, status: 'active', machineId: 'm1' })),
        employeeSession: (_ns, id) => {
            const row = options.rows?.[id]
            return row ? { ...row, title: 'job' } : null
        },
        employeeBrief: async () => '[Matemind 状态包]',
        wakeEmployee: async (_ns, employeeId) => (options.employees ?? []).find((employee) => employee.id === employeeId)?.mainSessionId ?? 'none',
        reviewSessionIds: () => new Set(options.reviews ?? []),
        inScheduledRun: (id) => (options.scheduled ?? []).includes(id),
        schedules: () => [],
        scheduleRuns: () => [],
        reports: () => [],
        report: () => null,
        turns: () => [{ userPreview: 'hi', assistantPreview: 'my api_key is abc', status: 'closed', updatedAt: 1 }],
        recentUserTexts: (id) => options.userTexts?.[id] ?? [],
        attention: async () => [],
        createGroup: (_ns, name) => {
            const id = `g${groups.length + 1}`
            groups.push({ id, name, kind: 'chat', employeeId: null, archived: false, status: null, goal: null, leadSessionId: null, members: [], note: null, updatedAt: clock })
            return id
        },
        addMember: (_ns, groupId, sessionId) => { groups.find((group) => group.id === groupId)?.members.push({ sessionId, role: 'member' }) },
        post: async (_ns, groupId, line) => {
            posted.push({ groupId, targets: line.targetSessionIds, text: line.text })
            return { delivered: line.targetSessionIds, failed: [] }
        },
        say: async (_ns, groupId, line) => { posted.push({ groupId, targets: [], text: line.text }) },
        resume: async () => null,
        sendDirect: async (sessionId, text) => { direct.push({ sessionId, text }); return true },
        push: async (_ns, notice) => { pushed.push(notice.body) },
    }
    return { host, posted, direct, pushed, groups, tick: (ms: number) => { clock += ms } }
}

async function refused(work: () => unknown): Promise<ProtocolError> {
    try {
        await work()
    } catch (error) {
        if (error instanceof ProtocolError) return error
        throw error
    }
    throw new Error('expected a refusal')
}

describe('Matemind protocol registry', () => {
    it('gives a plain session the short list and hides task, review and schedule tools', () => {
        const tools = toolsForRole({ base: 'session', contexts: [] })
        expect(tools).toContain('find')
        expect(tools).toContain('send')
        expect(tools).toContain('ask_user')
        expect(tools).not.toContain('subtask_done')
        expect(tools).not.toContain('review_loop_worker_submit')
        expect(tools).not.toContain('scheduled_run_done')
        expect(tools).not.toContain('stats')
        expect(tools.length).toBe(17)
    })

    it('adds tools by context and by role', () => {
        expect(toolsForRole({ base: 'session', contexts: ['task'] })).toContain('subtask_done')
        expect(toolsForRole({ base: 'session', contexts: ['scheduled'] })).toContain('scheduled_run_done')
        expect(toolsForRole({ base: 'xiaoha', contexts: [] })).toContain('stats')
        expect(toolsForRole({ base: 'employee_clone', contexts: [] })).not.toContain('spawn')
    })

    it('names every tool once and maps every old name to a new one', () => {
        const names = MATEMIND_CAPABILITIES.map((capability) => capability.name)
        expect(new Set(names).size).toBe(names.length)
        expect(MATEMIND_RENAMED.employee_send).toBe('send')
        expect(MATEMIND_RENAMED.task_decision_ask).toBe('ask_user')
        for (const name of names) expect(matemindServerInstructions()).toContain(name)
    })

    it('parses addresses', () => {
        expect(parseMatemindAddress('xiaoha')).toEqual({ kind: 'xiaoha' })
        expect(parseMatemindAddress('employee/acme/all')).toEqual({ kind: 'employee', id: 'acme', all: true })
        expect(parseMatemindAddress('session/abc12345')).toEqual({ kind: 'session', id: 'abc12345' })
        expect(parseMatemindAddress('abc12345')).toEqual({ kind: 'session', id: 'abc12345' })
        expect(parseMatemindAddress('http://x')).toBeNull()
    })
})

describe('ProtocolService roles', () => {
    it('resolves 小哈, employee roles and contexts from hub records', () => {
        const { host } = fakeHost({
            sessions: [session('brain1', { employeeId: 'xh' }), session('main1', { employeeId: 'acme' }), session('clone1', { employeeId: 'acme' }), session('plain1'), session('sched1', { tags: ['scheduled'] })],
            employees: [{ id: 'xh', name: '小哈', mainSessionId: 'brain1' }, { id: 'acme', name: 'Acme', mainSessionId: 'main1' }],
            rows: { clone1: { employeeId: 'acme', role: 'clone', spawnedBy: 'main1' } },
            groups: [{ id: 't1', name: 'task', kind: 'task', employeeId: null, archived: false, status: 'active', goal: null, leadSessionId: 'lead1', members: [{ sessionId: 'plain1', role: 'worker' }], note: null, updatedAt: 1 }],
            brain: 'xh',
            reviews: ['plain1']
        })
        const service = new ProtocolService(host)
        expect(service.role('ns', 'brain1').base).toBe('xiaoha')
        expect(service.role('ns', 'main1').base).toBe('employee_main')
        expect(service.role('ns', 'clone1').base).toBe('employee_clone')
        expect(service.role('ns', 'plain1')).toMatchObject({ base: 'session', contexts: ['task', 'review'] })
        expect(service.role('ns', 'sched1').contexts).toEqual(['scheduled'])
    })

    it('whoami lists the tools of the role and the group note', async () => {
        const { host } = fakeHost({
            sessions: [session('plain1')],
            groups: [{ id: 'g1', name: '群', kind: 'chat', employeeId: null, archived: false, status: null, goal: null, leadSessionId: null, members: [{ sessionId: 'plain1', role: 'member' }], note: '结论：先做 P0', updatedAt: 1 }]
        })
        const result = await new ProtocolService(host).whoami('ns', 'plain1')
        expect(result.text).toContain('Role: session')
        expect(result.text).toContain('Latest note: 结论：先做 P0')
        expect(result.tools).not.toContain('stats')
    })
})

describe('ProtocolService guard', () => {
    const setup = (texts: string[]) => fakeHost({
        sessions: [session('brain1', { employeeId: 'xh' }), session('plain1')],
        employees: [{ id: 'xh', name: '小哈', mainSessionId: 'brain1' }],
        brain: 'xh',
        userTexts: { brain1: texts, plain1: ['[小哈语音 · rid=1] 帮我建个定时任务'] }
    })

    it('stops a 小哈 write on a voice request', async () => {
        const service = new ProtocolService(setup(['[小哈语音 · rid=1] 每天九点提醒我']).host)
        const error = await refused(() => service.guard('ns', 'brain1', 'schedule_create'))
        expect(error.body.code).toBe('needs_confirmation')
        expect(error.body.next).toContain('typing')
    })

    it('lets the write through after the user types, also when a protocol message came later', () => {
        const service = new ProtocolService(setup(['[小哈语音 · rid=1] 每天九点提醒我', '确认，建吧', '[Matemind 消息 · from=session/x · kind=result · thread=t1]\n好了']).host)
        expect(() => service.guard('ns', 'brain1', 'schedule_create')).not.toThrow()
    })

    it('never stops a read, nor a session that is not 小哈', () => {
        const service = new ProtocolService(setup(['[小哈语音 · rid=1] 查一下']).host)
        expect(() => service.guard('ns', 'brain1', 'find')).not.toThrow()
        expect(() => service.guard('ns', 'plain1', 'schedule_create')).not.toThrow()
    })

    it('refuses a tool outside the role', async () => {
        const service = new ProtocolService(setup([]).host)
        expect((await refused(() => service.guard('ns', 'plain1', 'stats'))).body.code).toBe('forbidden')
    })
})
