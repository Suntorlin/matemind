import { Hono, type MiddlewareHandler } from 'hono'
import { DEFAULT_NAMESPACE } from '@matemind/protocol/v2'
import { z } from 'zod'
import { configSchema, githubSchema, storageSchema } from '../../backup/config'
import { BackupError } from '../../backup/errors'
import type { BackupKeeper, BackupPatch } from '../../backup/keeper'
import type { WebAppEnv } from '../middleware/auth'

const s = configSchema.shape
const patchSchema = z.object({
    enabled: z.boolean(), storage: storageSchema.partial(), at: s.at.unwrap(), attachments: s.attachments.unwrap(), database: z.boolean(), memory: z.boolean(),
    keepDatabaseDays: s.keepDatabaseDays.unwrap(), keepMemoryDays: s.keepMemoryDays.unwrap(),
    accessKeyId: z.string().trim().min(1).max(500), secretAccessKey: z.string().trim().min(1).max(500), keySaved: z.literal(true),
    github: z.object({ enabled: z.boolean(), repo: githubSchema.shape.repo.unwrap(), login: githubSchema.shape.login.unwrap() }).partial().strict(), githubToken: z.string().trim().min(1).max(500),
}).partial().strict()

/** Runs it and gives the answer with its status. A refusal comes in our own words; anything else stays in the log. */
export async function answer(run: () => Promise<object> | object): Promise<[object, 200 | 400 | 500]> {
    try { return [await run(), 200] } catch (e) {
        if (e instanceof BackupError) return [{ error: e.message }, 400]
        console.error('[settings]', e instanceof Error ? e.message : e)
        return [{ error: '后台出错了，看看它的记录' }, 500]
    }
}
/** For settings of the whole hub: only its owner, and nothing of it is cached. */
export const ownerOnly = (what: string): MiddlewareHandler<WebAppEnv> => async (c, next) => { c.header('cache-control', 'no-store'); return c.get('namespace') === DEFAULT_NAMESPACE ? next() : c.json({ error: `只有这个后台的主人能${what}` }, 403) }
export const bodyOf = (c: { req: { json: () => Promise<unknown> } }): Promise<unknown> => c.req.json().catch(() => null)

/** 设置 › 备份. The access key goes in and never comes out; the encryption key comes out of one route only, a POST that nothing caches. */
export function createBackupRoutes(keeper: BackupKeeper): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()
    // A backup holds the data of everybody on this hub.
    app.use('/settings/backup/*', ownerOnly('设置备份'))

    app.get('/settings/backup', async (c) => c.json(...await answer(async () => ({ backup: await keeper.view() }))))
    app.patch('/settings/backup', async (c) => {
        const p = patchSchema.safeParse(await bodyOf(c))
        if (!p.success) return c.json({ error: '有一项写得不对' }, 400)
        return c.json(...await answer(async () => { await keeper.change(p.data as BackupPatch); return { backup: await keeper.view() } }))
    })
    app.post('/settings/backup/test', async (c) => c.json(...await answer(async () => { await keeper.test(); return { ok: true } })))
    app.post('/settings/backup/run', async (c) => c.json(...await answer(async () => { keeper.run('backup'); return { backup: await keeper.view() } })))
    app.post('/settings/backup/github/run', async (c) => c.json(...await answer(async () => { keeper.run('github'); return { backup: await keeper.view() } })))
    app.post('/settings/backup/key', async (c) => {
        const confirmed = ((await bodyOf(c)) as { confirmed?: unknown } | null)?.confirmed === true
        return c.json(...await answer(async () => { const k = await keeper.key(confirmed); return { ...k, backup: await keeper.view() } }))
    })
    return app
}
