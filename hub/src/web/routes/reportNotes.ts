import { Hono } from 'hono'
import { z } from 'zod'

import type { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSyncEngine } from './guards'

const notesBodySchema = z.object({
    text: z.string().trim().min(1).max(20_000)
})

/**
 * The notes a reader wrote on a shared report page go to the session that made the report, as one message.
 * The route sits behind the JWT wall: the share link alone lets anyone read the report, but only the
 * signed-in owner can send to the session. A session that has stopped is resumed first.
 */
export function createReportNotesRoutes(options: {
    store: Store
    getSyncEngine: () => SyncEngine | null
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.post('/report-shares/:token/notes', async (c) => {
        const engine = requireSyncEngine(c, options.getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const parsed = notesBodySchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const namespace = c.get('namespace')
        const share = options.store.reports.getShareByToken(c.req.param('token'))
        const report = share ? options.store.reports.getReport(share.reportId) : null
        if (!share || !report || report.namespace !== namespace || share.revokedAt !== null) {
            return c.json({ error: 'Report not found' }, 404)
        }
        if (!report.sessionId) {
            return c.json({ error: 'This report has no session', code: 'no_session' }, 409)
        }

        let sessionId = report.sessionId
        const text = `用户在报告「${report.title}」的页面上写了批注和选择，请逐条处理：\n\n${parsed.data.text}`
        // It ended, or its line works in a newer session: the line takes the notes and goes on with its conversation.
        if (!engine.getSession(sessionId)?.active) {
            const taken = await engine.tellLine(sessionId, text).catch((error: unknown) => error instanceof Error ? error : new Error(String(error)))
            if (taken instanceof Error) return c.json({ error: taken.message, code: 'refused' }, 409)
            if (taken) return c.json({ ok: true, sessionId })
        }
        if (!engine.getSession(sessionId)?.active) {
            const resumed = await engine.resumeSession(sessionId, namespace)
            if (resumed.type === 'error') {
                return c.json({ error: resumed.message, code: resumed.code }, resumed.code === 'session_not_found' ? 404 : 409)
            }
            sessionId = resumed.sessionId
        }

        await engine.sendMessage(sessionId, {
            text,
            sentFrom: 'webapp'
        })
        return c.json({ ok: true, sessionId })
    })

    return app
}
