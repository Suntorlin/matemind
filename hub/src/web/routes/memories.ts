import { randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { projectNameFor } from '../../memory/harvest'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import type { V2App } from '../../v2/boot'
import { requireSyncEngine } from './guards'

const LevelSchema = z.enum(['fact', 'experience', 'principle'])

const proposeSchema = z.object({
    text: z.string().trim().min(1).max(2000),
    said: z.boolean().optional(),
    sessionId: z.string().trim().min(1).max(255).optional(),
    project: z.string().trim().min(1).max(255).optional()
})

const editSchema = z.object({
    text: z.string().trim().min(1).max(2000).optional(),
    level: LevelSchema.optional(),
    scope: z.string().trim().max(255).optional(),
    pinned: z.boolean().optional()
}).refine((value) => value.text !== undefined || value.level !== undefined || value.scope !== undefined || value.pinned !== undefined, 'Nothing to change')

const csv = <T extends string>(values: readonly [T, ...T[]]) => z.string().optional()
    .transform((raw) => raw ? raw.split(',').map((part) => part.trim()).filter(Boolean) : undefined)
    .pipe(z.array(z.enum(values)).optional())

const searchSchema = z.object({
    q: z.string().trim().min(1).max(500),
    limit: z.coerce.number().int().min(1).max(30).optional(),
    level: csv(['fact', 'experience', 'principle'] as const),
    status: csv(['active', 'pending', 'candidate', 'archived'] as const),
    project: z.string().trim().min(1).max(200).optional(),
    tag: z.string().trim().toLowerCase().min(1).max(40).optional(),
    /** The calling session: an employee session searches the shared pool plus its own memories only. */
    sessionId: z.string().trim().min(1).max(255).optional(),
    /** The web page's explicit filter: an employee id, or 'shared' for the shared pool only. */
    employee: z.string().trim().min(1).max(64).optional()
})

const idsSchema = z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50) })
const mergeSchema = z.object({ ids: z.array(z.string().trim().min(1).max(64)).min(2).max(20), text: z.string().max(2000).optional() })

const confirmAllSchema = z.object({ ids: z.array(z.string().trim().min(1).max(64)).max(500).optional() })

const settingsSchema = z.object({
    mode: z.enum(['off', 'record']).optional(),
    projects: z.array(z.string().trim().min(1).max(255)).max(50).optional()
})

/** What memory_propose tells the agent, by the action of memory_write. */
const PROPOSED: Record<string, string> = {
    created: '记下了，已经生效。', candidate: '记下了，先当候选：再提到，或者有人用上，就会生效。', merged: '已经有这一条，合在一起了。',
    superseded: '记下了，取代了旧的那条。', conflict: '和已有的一条说法相反，已经交给用户定。',
    'dropped:not_worth': '没有记：它不像以后还用得上的规则、事实或经验。', 'dropped:secret': '没有记：里面像有密钥。', 'dropped:progress': '没有记：这是一次性的进展或选择。', dropped: '没有记。'
}

/**
 * The memory tools of an agent, for the one memory store of v2. The CLI still calls the first-version addresses, so they
 * answer from here: no session has to restart. A session without a work line sees what is shared plus its employee's own.
 */
async function agentMemory(v2: V2App, namespace: string, session: { id: string; employeeId: string | null }, call: { tool: 'memory_search' | 'memory_write'; input: Record<string, unknown> }): Promise<{ status: number; body: Record<string, unknown> }> {
    const caller = v2.mcp.callerOfSession(session.id)
    const scope = `@user:${namespace}${session.employeeId ? `,@employee:${session.employeeId}` : ''}`
    const res = caller ? await v2.mcp.call(call.tool, caller, call.input) : await v2.mcp.call(call.tool, { kind: 'system', component: `session:${session.id}` }, { ...call.input, scope })
    return res as { status: number; body: Record<string, unknown> }
}

/** Memories captured from sessions, judged by Jev; the web page and the agents' memory_propose tool use these. */
export function createMemoriesRoutes(getSyncEngine: () => SyncEngine | null, v2?: V2App): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/memories', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return c.json(await engine.getMemoryService().snapshot(c.get('namespace')))
    })

    app.post('/memories/propose', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = proposeSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const namespace = c.get('namespace')
        let project = parsed.data.project ?? null
        let sessionLabel: string | null = null
        let employeeId: string | null = null
        if (parsed.data.sessionId) {
            const session = engine.getSessionByNamespace(parsed.data.sessionId, namespace)
            const metadata = (session?.metadata ?? null) as { path?: unknown; name?: unknown; summary?: { text?: unknown }; employeeId?: unknown } | null
            if (!project && typeof metadata?.path === 'string') project = projectNameFor(metadata.path)
            const title = typeof metadata?.name === 'string' && metadata.name.trim()
                ? metadata.name.trim()
                : typeof metadata?.summary?.text === 'string' ? metadata.summary.text.trim() : ''
            sessionLabel = title ? `会话 · ${title}` : '会话'
            // An employee session's memories go into that employee's own pool.
            if (typeof metadata?.employeeId === 'string' && metadata.employeeId) employeeId = metadata.employeeId
        }
        if (v2 && parsed.data.sessionId) {
            const res = await agentMemory(v2, namespace, { id: parsed.data.sessionId, employeeId }, {
                tool: 'memory_write', input: { text: parsed.data.text, origin: parsed.data.said ? 'user_said' : 'agent', source: [`session:${parsed.data.sessionId}`], request_id: `propose-${randomUUID()}` }
            })
            if (res.status >= 400) return c.json({ error: String(res.body.message ?? 'Memory not written') }, 502)
            const action = String(res.body.action)
            return c.json({ result: { action, id: res.body.id, message: PROPOSED[action] ?? action } })
        }
        const result = await engine.getMemoryService().propose({
            namespace,
            text: parsed.data.text,
            said: parsed.data.said ?? false,
            source: 'propose',
            sourceLabel: sessionLabel,
            sessionId: parsed.data.sessionId ?? null,
            project,
            employeeId
        })
        return c.json({ result })
    })

    app.patch('/memories/settings', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = settingsSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        return c.json({ settings: await engine.getMemoryService().updateSettings(parsed.data) })
    })

    app.post('/memories/import', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return c.json(await engine.getMemoryService().importMemoryMd(c.get('namespace')))
    })

    app.post('/memories/harvest', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return c.json(await engine.getMemoryService().harvestClaude(c.get('namespace')))
    })

    app.post('/memories/read-messages', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return c.json(await engine.getMemoryService().readUserMessages(c.get('namespace')))
    })

    app.post('/memories/confirm-all', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = confirmAllSchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const namespace = c.get('namespace')
        const confirmed = engine.getMemoryService().confirmAll(namespace, parsed.data.ids)
        return c.json({ confirmed })
    })

    app.get('/memories/search', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = searchSchema.safeParse({
            q: c.req.query('q'),
            limit: c.req.query('limit'),
            level: c.req.query('level'),
            status: c.req.query('status'),
            project: c.req.query('project'),
            tag: c.req.query('tag'),
            sessionId: c.req.query('sessionId'),
            employee: c.req.query('employee')
        })
        if (!parsed.success) return c.json({ error: 'Invalid query' }, 400)
        const { q, limit, level, status, project, tag, sessionId, employee } = parsed.data
        const namespace = c.get('namespace')
        // Employee scoping: a session sees shared plus its own employee's memories; a session of no employee sees
        // shared only. Its employee is the one the hub knows for that session: an `employee` the caller adds is not
        // believed (12-25: employee=<colleague> read the colleague's own). Without a sessionId (the web page, the user)
        // there is no fence unless the employee filter asks for one.
        let employeeId: string | null | undefined
        if (sessionId) {
            const metadata = engine.getSessionByNamespace(sessionId, namespace)?.metadata as { employeeId?: unknown } | null | undefined
            employeeId = typeof metadata?.employeeId === 'string' && metadata.employeeId ? metadata.employeeId : null
        } else if (employee) employeeId = employee === 'shared' ? null : employee
        if (v2 && sessionId) {
            // Agents name a tag of their own; only a registered topic filters, any other word helps the search.
            const topic = !!tag && v2.kernel.db.query("SELECT 1 FROM facet_values WHERE facet_key = 'topic' AND lower(value) = ? AND status = 'active'").get(tag) !== null
            const res = await agentMemory(v2, namespace, { id: sessionId, employeeId: employeeId ?? null }, { tool: 'memory_search', input: { query: topic || !tag ? q : `${q} ${tag}`, limit: limit ?? 8, ...(topic ? { facet: `topic:${tag}` } : {}) } })
            if (res.status >= 400) return c.json({ error: String(res.body.message ?? 'Memory search failed') }, 502)
            const found = res.body.hits as { id: string; text: string; coordinates: string; maturity: string; status?: string; score: number }[]
            const names = new Map(engine.getEmployeeService().list(namespace).map((e) => [e.id, e.name]))
            return c.json({ hits: found.map((hit) => {
                const at = Object.fromEntries(hit.coordinates.split(',').map((part) => { const [layer, ...value] = part.replace(/^@/, '').split(':'); return [layer, value.join(':')] }))
                return { id: hit.id, text: hit.text, level: hit.maturity, status: hit.status ?? 'active', scope: [at.employee ? names.get(at.employee) ?? at.employee : '', at.domain ?? ''].filter(Boolean).join(', '), tags: [], score: hit.score }
            }), more: res.body.more })
        }
        const hits = await engine.getMemoryService().search(namespace, q, limit, { levels: level, statuses: status, project, tag, employeeId })
        return c.json({ hits: hits.map((hit) => ({ ...hit.memory, score: hit.score })) })
    })

    app.post('/memories/maintain', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return c.json(await engine.getMemoryService().maintain(c.get('namespace')))
    })

    app.get('/memories/:id/related', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const hits = await engine.getMemoryService().related(c.get('namespace'), c.req.param('id'))
        return c.json({ hits: hits.map((hit) => ({ ...hit.memory, score: hit.score, same: hit.same })) })
    })

    app.post('/memories/merge/preview', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = mergeSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const preview = await engine.getMemoryService().previewMerge(c.get('namespace'), parsed.data.ids)
        return preview ? c.json(preview) : c.json({ error: 'Need two memories that are not archived' }, 404)
    })

    app.post('/memories/merge', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = mergeSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const merged = await engine.getMemoryService().mergeMany(c.get('namespace'), parsed.data.ids, parsed.data.text)
        return merged ? c.json(merged) : c.json({ error: 'Need two memories that are not archived' }, 404)
    })

    app.post('/memories/merge/:eventId/undo', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const memory = engine.getMemoryService().undoMerge(c.get('namespace'), c.req.param('eventId'))
        return memory ? c.json({ memory }) : c.json({ error: 'Merge not found' }, 404)
    })

    app.post('/memories/archive', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = idsSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        return c.json({ archived: engine.getMemoryService().archiveMany(c.get('namespace'), parsed.data.ids) })
    })

    app.patch('/memories/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const parsed = editSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const memory = engine.getMemoryService().edit(c.get('namespace'), c.req.param('id'), parsed.data)
        return memory ? c.json({ memory }) : c.json({ error: 'Memory not found' }, 404)
    })

    app.post('/memories/:id/confirm', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const memory = engine.getMemoryService().confirm(c.get('namespace'), c.req.param('id'))
        return memory ? c.json({ memory }) : c.json({ error: 'Memory not found' }, 404)
    })

    app.post('/memories/:id/dismiss', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return engine.getMemoryService().dismiss(c.get('namespace'), c.req.param('id'))
            ? c.json({ ok: true })
            : c.json({ error: 'Memory not found' }, 404)
    })

    app.delete('/memories/:id', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        return engine.getMemoryService().remove(c.get('namespace'), c.req.param('id'))
            ? c.json({ ok: true })
            : c.json({ error: 'Memory not found' }, 404)
    })

    return app
}
