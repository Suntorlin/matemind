import { Hono } from 'hono'
import { z } from 'zod'
import type { Store } from '../../store'
import type { CompanionJournalEntry } from '../../store/companionJournalStore'
import type { WebAppEnv } from '../middleware/auth'

/** Longest question text kept for a `consult` point; the rest is cut off on the server too. */
const QUESTION_MAX = 80
const MAX_ENTRIES = 2000

const id = z.string().trim().min(1).max(64)
const t = z.number().int().nonnegative()
const ms = z.number().finite().nonnegative()

/** The 8 kinds of web/src/companion/journal.ts `Entry`, each with an `id`. Unknown fields are dropped. */
const entrySchema = z.discriminatedUnion('k', [
    z.object({ id, t, k: z.literal('mood'), m: z.enum(['happy', 'calm', 'tense', 'tired', 'away']), p: z.union([z.literal(0), z.literal(1)]) }),
    z.object({ id, t, k: z.literal('call'), a: z.enum(['start', 'end']) }),
    z.object({ id, t, k: z.literal('reconnect') }),
    z.object({ id, t, k: z.literal('fault'), issue: z.string().max(200) }),
    z.object({ id, t, k: z.literal('turn'), ms }),
    z.object({
        id, t, k: z.literal('consult'),
        q: z.string().max(2000).transform((q) => Array.from(q).slice(0, QUESTION_MAX).join('')),
        s: z.string().max(40),
        ms,
        steps: z.number().int().nonnegative()
    }),
    z.object({ id, t, k: z.literal('remind'), why: z.enum(['seated', 'tired', 'night']) }),
    z.object({ id, t, k: z.literal('camera'), a: z.enum(['on', 'off']) })
])

/** The envelope must be right; a single point that does not match its kind is dropped and not counted. */
const postSchema = z.object({ entries: z.array(z.unknown()).max(MAX_ENTRIES) })

const rangeSchema = z.object({
    from: z.coerce.number().int().optional(),
    to: z.coerce.number().int().optional()
})

/**
 * 小哈's run journal, kept per account in the local Hub database so every device sees the same dashboard.
 * Nothing here calls an outside service.
 */
export function createCompanionJournalRoutes(store: Store, now: () => number = Date.now): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.get('/companion/journal', (c) => {
        const parsed = rangeSchema.safeParse(c.req.query())
        if (!parsed.success) return c.json({ error: 'Invalid range' }, 400)
        const from = parsed.data.from ?? 0
        const to = parsed.data.to ?? Number.MAX_SAFE_INTEGER
        return c.json({ entries: store.companionJournal.list(c.get('namespace'), from, to) })
    })

    app.post('/companion/journal', async (c) => {
        const parsed = postSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        const entries: CompanionJournalEntry[] = []
        for (const raw of parsed.data.entries) {
            const entry = entrySchema.safeParse(raw)
            if (entry.success) entries.push(entry.data as CompanionJournalEntry)
        }
        return c.json({ saved: store.companionJournal.add(c.get('namespace'), entries, now()) })
    })

    app.delete('/companion/journal', (c) => {
        return c.json({ deleted: store.companionJournal.clear(c.get('namespace')) })
    })

    return app
}
