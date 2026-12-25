import { Hono, type Context } from 'hono'
import { z } from 'zod'

import { MATEMIND_FIND_KIND_NAMES, MATEMIND_MESSAGE_KINDS, MATEMIND_STATS_VIEWS, type MatemindFindKind } from '@matemind/protocol/matemindProtocol'

import { Work } from '../../companion/workspace'
import { ProtocolError, ProtocolService, type ProtocolHost, type ProtocolSession } from '../../protocol/protocolService'
import type { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'
import { readInstanceFlags } from '../../v2/kernel/flags'

type Dispatch = (path: string, init: RequestInit) => Promise<Response>

const sessionQuery = z.object({ sessionId: z.string().min(1).max(128) })
const findQuery = sessionQuery.extend({
    kind: z.enum(MATEMIND_FIND_KIND_NAMES as [MatemindFindKind, ...MatemindFindKind[]]),
    query: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
})
const getQuery = sessionQuery.extend({
    ref: z.string().min(1).max(200),
    turns: z.coerce.number().int().min(0).max(10).optional()
})
const statsQuery = sessionQuery.extend({ view: z.enum(MATEMIND_STATS_VIEWS) })
const sendBody = sessionQuery.extend({
    to: z.string().trim().min(1).max(200),
    kind: z.enum(MATEMIND_MESSAGE_KINDS).default('tell'),
    text: z.string().trim().min(1).max(20_000),
    thread: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
    deadline_minutes: z.number().int().min(1).max(24 * 60).optional()
})
const guardBody = sessionQuery.extend({ tool: z.string().min(1).max(80) })
const askUserBody = sessionQuery.extend({
    question: z.string().trim().min(1).max(300),
    options: z.array(z.string().trim().min(1).max(200)).min(2).max(4),
    recommended: z.string().max(80).optional()
})

function sessionView(session: ReturnType<SyncEngine['getSessionsByNamespace']>[number]): ProtocolSession {
    const metadata = session.metadata
    return {
        id: session.id,
        active: session.active,
        thinking: session.thinking,
        pendingRequests: Object.keys(session.agentState?.requests ?? {}).length,
        title: metadata?.name ?? metadata?.summary?.text ?? '',
        path: metadata?.path ?? null,
        machineId: metadata?.machineId ?? null,
        employeeId: metadata?.employeeId ?? null,
        tags: metadata?.tags ?? [],
        archived: Boolean(metadata?.archivedBy),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        inboundTainted: metadata?.inboundTainted === true
    }
}

const userText = z.object({ role: z.literal('user'), content: z.object({ type: z.literal('text'), text: z.string() }) })

/** The real hub behind the protocol service. One per engine: the service keeps the open threads in memory. */
export function hubProtocolHost(engine: SyncEngine, store: Store, dispatch: Dispatch): ProtocolHost {
    const employees = engine.getEmployeeService()
    return {
        now: () => Date.now(),
        brainEmployeeId: () => process.env.MATEMIND_VOICE_BRAIN_EMPLOYEE?.trim() || null,
        sessions: (namespace) => engine.getSessionsByNamespace(namespace).map(sessionView),
        session: (namespace, sessionId) => {
            const session = engine.getSessionByNamespace(sessionId, namespace)
            return session ? sessionView(session) : null
        },
        machines: (namespace) => engine.getMachinesByNamespace(namespace).map((machine) => ({
            id: machine.id, name: machine.metadata?.displayName ?? machine.metadata?.host ?? machine.id, active: machine.active
        })),
        groups: (namespace) => engine.getGroupsByNamespace(namespace).map(({ group, members, note }) => ({
            id: group.id,
            name: group.name,
            kind: group.kind,
            employeeId: group.employeeId,
            archived: group.archivedAt !== null,
            status: group.status,
            goal: group.goal,
            leadSessionId: group.leadSessionId,
            members: members
                .filter((member) => member.memberType === 'session' && typeof member.sessionId === 'string')
                .map((member) => ({ sessionId: member.sessionId as string, role: member.role })),
            note: note?.content ?? null,
            updatedAt: group.updatedAt
        })),
        employees: (namespace) => employees.list(namespace).map((employee) => ({
            id: employee.id, name: employee.name, status: employee.status, mainSessionId: employee.mainSessionId, machineId: employee.machineId
        })),
        employeeSession: (namespace, sessionId) => {
            const row = store.employees.session(sessionId, namespace)
            return row ? { employeeId: row.employeeId, role: row.role, spawnedBy: row.spawnedBy, title: row.title } : null
        },
        employeeBrief: async (namespace, employeeId) => {
            const employee = employees.get(namespace, employeeId)
            const issues = employees.issues(namespace, employeeId, 'open')
            const statePackage = await employees.buildStatePackage(namespace, employee)
            return [statePackage, issues.length ? `Open issues: ${issues.length}` : ''].filter(Boolean).join('\n')
        },
        wakeEmployee: async (namespace, employeeId) => (await employees.wake(namespace, employeeId, { source: 'matemind-protocol' })).sessionId,
        reviewSessionIds: () => new Set<string>(),
        inScheduledRun: (sessionId) => store.schedules.latestRunForSession(sessionId) !== null,
        schedules: () => [], // v2 schedules live in the lines context (/api/v2/schedules)
        scheduleRuns: (namespace, scheduleId, limit) => store.schedules.runs(namespace, scheduleId, limit).map((run) => ({
            status: run.status, startedAt: run.startedAt, summary: run.summary
        })),
        reports: (namespace, limit) => store.reports.listReportsByNamespace(namespace, { limit }).map((report) => ({
            id: report.id, title: report.title, status: report.status, sessionId: report.sessionId, markdown: report.markdown, updatedAt: report.updatedAt
        })),
        report: (namespace, reportId) => {
            const report = store.reports.getReportByNamespace(reportId, namespace)
            return report ? { id: report.id, title: report.title, status: report.status, sessionId: report.sessionId, markdown: report.markdown, updatedAt: report.updatedAt } : null
        },
        turns: (sessionId, limit) => engine.getConversationTurnsPage(sessionId, { limit, beforeTurnIndex: null }).turns.map((turn) => ({
            userPreview: turn.userPreview, assistantPreview: turn.assistantPreview, status: turn.status, updatedAt: turn.updatedAt
        })),
        recentUserTexts: (sessionId, limit) => engine.getMessagesPage(sessionId, { limit: limit * 3, beforeSeq: null }).messages
            .slice()
            .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
            .map((message) => userText.safeParse(message.content))
            .filter((parsed) => parsed.success)
            .map((parsed) => parsed.data.content.text)
            .slice(-limit),
        attention: async (namespace, authorization) => {
            const work = new Work({
                owner: `protocol:${namespace}`,
                policy: { write: false, transcript: false },
                dispatch: async (path, init) => {
                    const headers = new Headers(init.headers)
                    headers.set('authorization', authorization)
                    return await dispatch(path, { ...init, headers })
                }
            }, AbortSignal.timeout(10_000))
            return (await work.needs()).map((need) => ({ kind: need.kind, label: need.label, detail: need.detail, at: need.at }))
        },
        createGroup: (namespace, name, description) => engine.createGroup({ namespace, name, description }).group.id,
        addMember: (namespace, groupId, sessionId) => { engine.addGroupMember(groupId, namespace, sessionId) },
        post: async (namespace, groupId, line) => {
            const { routedTo } = await engine.addGroupMessage({
                groupId,
                namespace,
                type: 'command',
                source: `session:${line.actorSessionId}`,
                actorSessionId: line.actorSessionId,
                actorName: line.actorName,
                targetSessionIds: line.targetSessionIds,
                payload: { text: line.text }
            })
            const delivered: string[] = []
            const failed: Array<{ sessionId: string; error: string }> = []
            for (const sessionId of line.targetSessionIds) {
                if (routedTo.includes(sessionId)) delivered.push(sessionId)
                else failed.push({ sessionId, error: 'not in this group' })
            }
            return { delivered, failed }
        },
        say: async (namespace, groupId, line) => {
            await engine.addGroupMessage({
                groupId,
                namespace,
                type: 'chat',
                source: `session:${line.actorSessionId}`,
                actorSessionId: line.actorSessionId,
                actorName: line.actorName,
                payload: { text: line.text }
            })
        },
        resume: async (namespace, sessionId) => {
            const result = await engine.resumeSession(sessionId, namespace)
            return result.type === 'success' ? result.sessionId : null
        },
        sendDirect: async (sessionId, text) => {
            if (!engine.getSession(sessionId)?.active) return false
            await engine.sendMessage(sessionId, { text, sentFrom: 'webapp', meta: { source: 'matemind-protocol' } })
            return true
        },
        push: async (namespace, notice) => {
            await engine.notifyUser(namespace, { ...notice, tag: `matemind-protocol:${notice.url}` })
        }
    }
}

function firstIssue(error: z.ZodError): string {
    const issue = error.issues[0]
    return issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid input'
}

/**
 * The Matemind protocol v1 routes. The CLI's MCP tools call them with the session id of the calling session; the hub
 * resolves the role from its own records, so a session cannot claim more rights than it has.
 */
export function createProtocolRoutes(getSyncEngine: () => SyncEngine | null, store: Store, dispatch: Dispatch): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    let current: { engine: SyncEngine; service: ProtocolService } | null = null

    const serviceFor = (engine: SyncEngine): ProtocolService => {
        if (current?.engine !== engine) {
            current = { engine, service: new ProtocolService(hubProtocolHost(engine, store, dispatch)) }
        }
        return current.service
    }

    const run = async (c: Context<WebAppEnv>, work: (service: ProtocolService, namespace: string) => unknown | Promise<unknown>): Promise<Response> => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        try {
            return c.json(await work(serviceFor(engine), c.get('namespace')) as object)
        } catch (error) {
            if (error instanceof ProtocolError) return c.json(error.body, error.status as 400)
            throw error
        }
    }

    const invalid = (c: Context<WebAppEnv>, error: z.ZodError) =>
        c.json({ error: firstIssue(error), code: 'invalid', next: 'Fix the input and call the tool again.' }, 400)

    app.get('/protocol/whoami', async (c) => {
        const parsed = sessionQuery.safeParse(c.req.query())
        if (!parsed.success) return invalid(c, parsed.error)
        const brief = c.req.query('brief') === '1'
        return run(c, async (service, namespace) => {
            const result = await service.whoami(namespace, parsed.data.sessionId, brief)
            // publicShares false: this instance has no public report links (MATEMIND_PUBLIC_SHARES_DISABLED); the CLI's
            // share-link reminder stands aside.
            return { role: { base: result.role.base, contexts: result.role.contexts }, employeeId: result.role.employeeId, tools: result.tools, text: result.text, publicShares: !readInstanceFlags().publicSharesDisabled }
        })
    })

    app.post('/protocol/guard', async (c) => {
        const parsed = guardBody.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return invalid(c, parsed.error)
        return run(c, (service, namespace) => {
            service.guard(namespace, parsed.data.sessionId, parsed.data.tool)
            return { ok: true }
        })
    })

    /** ask_user outside a task: a push notification; the agent then ends its turn with the question. */
    app.post('/protocol/ask_user', async (c) => {
        const parsed = askUserBody.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return invalid(c, parsed.error)
        const { sessionId, question, options, recommended } = parsed.data
        const text = `${question}\n${options.map((option, index) => `${index + 1}. ${option}${option === recommended ? '（推荐）' : ''}`).join('\n')}`
        return run(c, async (_service, namespace) => {
            await getSyncEngine()?.notifyUser(namespace, { title: '需要你定', body: text, url: `/sessions/${sessionId}`, tag: `matemind-ask:${sessionId}` })
            return { ok: true }
        })
    })

    return app
}
