import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'

import { Store } from '../../store'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createReportNotesRoutes } from './reportNotes'

function setup(options: { active: boolean; namespace?: string; sessionId?: string | null }) {
    const store = new Store(':memory:')
    const session = store.sessions.getOrCreateSession('report-notes', {}, null, 'default')
    const report = store.reports.createReport({
        namespace: 'default',
        sessionId: options.sessionId === null ? undefined : session.id,
        title: '周报',
        markdown: '# 周报'
    })
    const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
    const sent: Array<{ sessionId: string; text: string }> = []
    const resumed: string[] = []
    const engine = {
        getSession: () => ({ active: options.active }),
        resumeSession: async (id: string) => {
            resumed.push(id === session.id ? 'session-1' : id)
            return { type: 'success', sessionId: 'session-2' }
        },
        sendMessage: async (sessionId: string, message: { text: string }) => {
            sent.push({ sessionId, text: message.text })
        }
    } as unknown as SyncEngine
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', options.namespace ?? 'default')
        await next()
    })
    app.route('/api', createReportNotesRoutes({ store, getSyncEngine: () => engine }))
    const post = (text: string) => app.request(`http://localhost/api/report-shares/${share.token}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
    })
    return { post, sent, resumed, sessionId: session.id }
}

describe('report notes to the session', () => {
    it('sends the notes to the report session as one message', async () => {
        const { post, sent, resumed, sessionId } = setup({ active: true })
        const response = await post('1. 【结论】再加一个数字')
        expect(response.status).toBe(200)
        expect(resumed).toEqual([])
        expect(sent).toHaveLength(1)
        expect(sent[0]?.sessionId).toBe(sessionId)
        expect(sent[0]?.text).toContain('周报')
        expect(sent[0]?.text).toContain('1. 【结论】再加一个数字')
    })

    it('resumes a stopped session first', async () => {
        const { post, sent, resumed } = setup({ active: false })
        expect((await post('note')).status).toBe(200)
        expect(resumed).toEqual(['session-1'])
        expect(sent[0]?.sessionId).toBe('session-2')
    })

    it('refuses another namespace and a report without a session', async () => {
        const other = setup({ active: true, namespace: 'someone-else' })
        expect((await other.post('note')).status).toBe(404)
        expect(other.sent).toHaveLength(0)

        const none = setup({ active: true, sessionId: null })
        expect((await none.post('note')).status).toBe(409)
    })
})
