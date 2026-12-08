import { randomBytes } from 'node:crypto'

import { Hono, type Context } from 'hono'
import { z } from 'zod'

import { EmployeeInputSchema, EmployeeLogKindSchema, EmployeePatchSchema } from '@matemind/protocol/schemas'

import { EmployeeError, type EmployeeService } from '../../sync/employeeService'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'

const wakeSchema = z.object({
    text: z.string().trim().max(20_000).optional(),
    source: z.string().trim().min(1).max(40).optional()
})

const logSchema = z.object({
    sessionId: z.string().min(1),
    kind: EmployeeLogKindSchema,
    text: z.string().trim().min(1).max(2000),
    ref: z.string().trim().min(1).max(500).optional()
})

const cloneSchema = z.object({
    text: z.string().trim().min(1).max(20_000),
    title: z.string().trim().min(1).max(80).optional(),
    key: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'Use letters, digits, _ or -').optional(),
    model: z.string().trim().min(1).max(200).optional(),
    thinkEffort: z.enum(['low', 'medium', 'high', 'max', 'xhigh']).optional(),
    serviceTier: z.enum(['fast', 'flex']).optional(),
    yolo: z.boolean().optional(),
    claudeAccountId: z.string().trim().min(1).max(200).optional()
})

const sessionCloneSchema = cloneSchema.extend({ sessionId: z.string().min(1) })

const sendSchema = z.object({
    sessionId: z.string().min(1),
    to: z.string().trim().min(1).max(80),
    text: z.string().trim().min(1).max(20_000)
})

const scoreSchema = z.object({
    score: z.number().int().min(1).max(5),
    comment: z.string().trim().max(2000).optional()
})

const identitySchema = z.object({
    file: z.enum(['soul', 'agents']),
    content: z.string().max(100_000)
})

const compactionSchema = z.object({
    sessionId: z.string().min(1),
    phase: z.enum(['pre', 'post']),
    trigger: z.string().trim().min(1).max(40),
    summary: z.string().trim().min(1).max(20_000).optional()
})

async function run(c: Context<WebAppEnv>, work: () => unknown | Promise<unknown>): Promise<Response> {
    try {
        return c.json(await work() as object)
    } catch (error) {
        if (error instanceof EmployeeError) return c.json({ error: error.message }, error.status as 400)
        throw error
    }
}

function firstIssue(error: z.ZodError): string {
    const issue = error.issues[0]
    return issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'Invalid body'
}

export function createEmployeeRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    const withEmployees = (c: Context<WebAppEnv>): { engine: SyncEngine; employees: EmployeeService } | Response => {
        const engine = requireSyncEngine(c, getSyncEngine)
        return engine instanceof Response ? engine : { engine, employees: engine.getEmployeeService() }
    }

    app.get('/employees', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return c.json({ employees: ctx.employees.list(c.get('namespace')) })
    })

    app.post('/employees', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = EmployeeInputSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, async () => ({ employee: await ctx.employees.create(c.get('namespace'), parsed.data) }))
    })

    /** The employee a session acts as, plus its state package; the employee_whoami tool. */
    app.get('/employees/whoami', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const sessionId = c.req.query('sessionId')
        if (!sessionId) return c.json({ error: 'sessionId is required' }, 400)
        const namespace = c.get('namespace')
        return run(c, async () => {
            const employee = ctx.employees.employeeForSession(namespace, sessionId)
            const statePackage = await ctx.employees.buildStatePackage(namespace, employee)
            const openIssues = ctx.employees.issues(namespace, employee.id, 'open')
            return { employee, openIssues, statePackage }
        })
    })

    /** The employee_spawn tool: the main session sends a clone off on one job. */
    app.post('/employees/clones', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = sessionCloneSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        const namespace = c.get('namespace')
        const { sessionId, ...input } = parsed.data
        return run(c, async () => {
            const employee = ctx.employees.employeeForSession(namespace, sessionId)
            return await ctx.employees.spawnClone(namespace, employee.id, { ...input, spawnedBy: sessionId })
        })
    })

    /** The employee_sessions tool: every session of the caller's employee, with role, job and result. */
    app.get('/employees/sessions', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const sessionId = c.req.query('sessionId')
        if (!sessionId) return c.json({ error: 'sessionId is required' }, 400)
        const namespace = c.get('namespace')
        return run(c, () => {
            const employee = ctx.employees.employeeForSession(namespace, sessionId)
            return { self: sessionId, sessions: ctx.employees.sessions(namespace, employee.id) }
        })
    })

    /** The employee_send tool: one session of an employee messages another through the work group. */
    app.post('/employees/send', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = sendSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        const { sessionId, to, text } = parsed.data
        return run(c, async () => await ctx.employees.send(c.get('namespace'), sessionId, to, text))
    })

    /** The CLI reports a compaction in an employee session: count it and save the summary into the run log. */
    app.post('/employees/compaction', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = compactionSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        const { sessionId, phase, trigger, summary } = parsed.data
        return run(c, async () => await ctx.employees.noteCompaction(c.get('namespace'), sessionId, { phase, trigger, summary }))
    })

    /** One run-log line from an employee session; the employee_log tool. */
    app.post('/employees/log', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = logSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        const { sessionId, kind, text, ref } = parsed.data
        return run(c, () => ctx.employees.log(c.get('namespace'), sessionId, kind, text, ref))
    })

    app.get('/employees/:id', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const namespace = c.get('namespace')
        const id = c.req.param('id')
        return run(c, () => ({
            employee: ctx.employees.get(namespace, id),
            openIssues: ctx.employees.issues(namespace, id, 'open')
        }))
    })

    app.patch('/employees/:id', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = EmployeePatchSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, () => ({ employee: ctx.employees.update(c.get('namespace'), c.req.param('id'), parsed.data) }))
    })

    app.delete('/employees/:id', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, () => {
            ctx.employees.delete(c.get('namespace'), c.req.param('id'))
            return { ok: true }
        })
    })

    app.post('/employees/:id/wake', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = wakeSchema.safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, async () => await ctx.employees.wake(c.get('namespace'), c.req.param('id'), {
            source: parsed.data.source ?? 'api',
            text: parsed.data.text
        }))
    })

    /** The user sends a clone off on one job from the web. */
    app.post('/employees/:id/clones', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = cloneSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, async () => await ctx.employees.spawnClone(c.get('namespace'), c.req.param('id'), { ...parsed.data, spawnedBy: null }))
    })

    /** The sessions tab: main session, clones, task sessions and scheduled runs; plus the work group, if any. */
    app.get('/employees/:id/sessions', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const namespace = c.get('namespace')
        const id = c.req.param('id')
        return run(c, () => ({ sessions: ctx.employees.sessions(namespace, id), groupId: ctx.employees.workGroupId(namespace, id) }))
    })

    app.get('/employees/:id/issues', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const status = c.req.query('status')
        return run(c, () => ({
            issues: ctx.employees.issues(c.get('namespace'), c.req.param('id'), status === 'open' || status === 'closed' ? status : undefined)
        }))
    })

    /** Mints (or rotates) the employee's inbound webhook token; the old link stops working at once. */
    app.post('/employees/:id/webhook', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, () => {
            const slug = randomBytes(18).toString('base64url')
            const employee = ctx.employees.setWebhookSlug(c.get('namespace'), c.req.param('id'), slug)
            return { employee, hookPath: `/hooks/inbound/webhook/${slug}` }
        })
    })

    /** Revokes the webhook: the employee can no longer be woken from outside. */
    app.delete('/employees/:id/webhook', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, () => ({ employee: ctx.employees.setWebhookSlug(c.get('namespace'), c.req.param('id'), null) }))
    })

    /** The automatic numbers over a period (default: the last 7 days). */
    app.get('/employees/:id/metrics', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const since = Number(c.req.query('since'))
        return run(c, () => ({
            metrics: ctx.employees.metrics(c.get('namespace'), c.req.param('id'), Number.isFinite(since) && since > 0 ? since : Date.now() - 7 * 24 * 60 * 60 * 1000)
        }))
    })

    app.get('/employees/:id/reviews', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, () => ({ reviews: ctx.employees.reviews(c.get('namespace'), c.req.param('id')) }))
    })

    /** Generate this week's review now (the sweep does it every Friday evening by itself). */
    app.post('/employees/:id/reviews', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, async () => ({ review: await ctx.employees.generateWeeklyReview(c.get('namespace'), c.req.param('id'), { force: true }) }))
    })

    /** The user's 1-5 score; 2 and below writes the comment back as a pinned lesson, 4 and up drafts a skill. */
    app.post('/employees/:id/reviews/:reviewId/score', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = scoreSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, async () => ({
            review: await ctx.employees.scoreReview(c.get('namespace'), c.req.param('id'), c.req.param('reviewId'), parsed.data)
        }))
    })

    /** The identity tab: SOUL.md and AGENTS.md, the files the user writes. */
    app.get('/employees/:id/identity', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, async () => await ctx.employees.identity(c.get('namespace'), c.req.param('id')))
    })

    app.put('/employees/:id/identity', async (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        const parsed = identitySchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: firstIssue(parsed.error) }, 400)
        return run(c, async () => {
            await ctx.employees.writeIdentity(c.get('namespace'), c.req.param('id'), parsed.data.file, parsed.data.content)
            return { ok: true }
        })
    })

    /** The memory tab: the MEMORY.md snapshot and the employee's own memory rows. */
    app.get('/employees/:id/memory', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, () => ctx.employees.memorySnapshot(c.get('namespace'), c.req.param('id')))
    })

    /** Rebuild MEMORY.md from the database now (also saves the diff snapshot). */
    app.post('/employees/:id/memory/generate', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, async () => await ctx.employees.generateMemoryView(c.get('namespace'), c.req.param('id'), '手动生成'))
    })

    /** Read the user's MEMORY.md edits back into the database now (the 5-minute sweep, on demand). */
    app.post('/employees/:id/memory/sync', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, async () => await ctx.employees.syncMemoryFile(c.get('namespace'), c.req.param('id')))
    })

    /** The nightly consolidation, on demand: write back, housekeep, regenerate, record changes. */
    app.post('/employees/:id/maintain', (c) => {
        const ctx = withEmployees(c)
        if (ctx instanceof Response) return ctx
        return run(c, async () => await ctx.employees.consolidate(c.get('namespace'), c.req.param('id')))
    })

    return app
}
