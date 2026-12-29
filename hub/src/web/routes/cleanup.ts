import { Hono } from 'hono'
import { z } from 'zod'
import { cleanupSchema } from '../../cleanup/config'
import type { CleanupKeeper } from '../../cleanup/keeper'
import type { WebAppEnv } from '../middleware/auth'
import { answer, bodyOf, ownerOnly } from './backup'

const patchSchema = z.object({ on: z.boolean(), days: cleanupSchema.shape.days.unwrap() }).partial().strict()
const restoreSchema = z.union([z.object({ all: z.literal(true) }).strict(), z.object({ reports: z.array(z.string().min(1).max(200)).min(1).max(1000) }).strict()])

/** 设置 › 用量和报告: the attachments of temporary reports. */
export function createCleanupRoutes(keeper: CleanupKeeper): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    app.use('/settings/cleanup/*', ownerOnly('设置清理'))
    const now = () => ({ cleanup: keeper.view() })
    app.get('/settings/cleanup', async (c) => c.json(...await answer(now)))
    app.patch('/settings/cleanup', async (c) => {
        const p = patchSchema.safeParse(await bodyOf(c))
        return p.success ? c.json(...await answer(() => { keeper.change(p.data); return now() })) : c.json({ error: '有一项写得不对' }, 400)
    })
    app.post('/settings/cleanup/list', async (c) => c.json(...await answer(() => { keeper.list(); return now() })))
    app.post('/settings/cleanup/restore', async (c) => {
        const p = restoreSchema.safeParse(await bodyOf(c))
        return p.success ? c.json(...await answer(() => { const files = keeper.restore('all' in p.data ? 'all' : p.data.reports); return { files, ...now() } })) : c.json({ error: '有一项写得不对' }, 400)
    })
    return app
}
