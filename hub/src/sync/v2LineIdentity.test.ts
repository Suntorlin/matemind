import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { preserveWebSessionMetadata } from '../socket/handlers/cli/sessionHandlers'
import type { EventPublisher } from './eventPublisher'
import { SessionCache } from './sessionCache'
import { SyncEngine } from './syncEngine'

/**
 * P0 from the real-CLI acceptance: a v2 session lost its line identity (metadata.v2Line). The CLI writes its
 * metadata while the hub binds the line (version mismatch), and its own copy has no v2Line.
 */
function setup() {
    const store = new Store(':memory:')
    const cache = new SessionCache(store, { emit: () => {} } as unknown as EventPublisher)
    const session = cache.getOrCreateSession('tag-1', { path: '/tmp/p', host: 'mac' }, null, 'default')
    const pushed: { room: string; body: any }[] = []
    const io = { of: () => ({ to: (room: string) => ({ emit: (_e: string, u: { body: unknown }) => void pushed.push({ room, body: u.body }) }) }) }
    const write = (SyncEngine.prototype as unknown as { writeSessionMetadata: (id: string, fields: object) => Promise<void> }).writeSessionMetadata
    const engine = { io, writeSessionMetadata: write, sessionCache: cache, getSession: (id: string) => cache.getSession(id) ?? cache.refreshSession(id) ?? undefined }
    const setLineIdentity = (identity: { lineId: string; bindingVersion: number } | null) => SyncEngine.prototype.setLineIdentity.call(engine as never, session.id, identity)
    const stored = () => store.sessions.getSession(session.id)!
    /** The CLI writes its own copy of the metadata, through the socket handler's merge. */
    const cliWrites = (metadata: Record<string, unknown>) => {
        const cur = stored()
        return store.sessions.updateSessionMetadata(session.id, preserveWebSessionMetadata(cur.metadata, metadata), cur.metadataVersion, 'default')
    }
    const resumed = (id: string) => write.call(engine as never, session.id, { claudeSessionId: id })
    return { store, cache, session, setLineIdentity, resumed, stored, cliWrites, pushed }
}

describe('v2Line survives the CLI writing its metadata', () => {
    it('the hub pushes the new metadata (with v2Line) to the CLI of the session', async () => {
        const t = setup()
        await t.setLineIdentity({ lineId: 'line-main-x', bindingVersion: 1 })
        expect(t.pushed).toHaveLength(1)
        expect(t.pushed[0]!.room).toBe(`session:${t.session.id}`)
        expect(t.pushed[0]!.body).toMatchObject({ t: 'update-session', sid: t.session.id, metadata: { value: { v2Line: { lineId: 'line-main-x', bindingVersion: 1 } } } })
    })

    it('the CLI wrote first (the cached version is old): setLineIdentity reads again and writes', async () => {
        const t = setup()
        expect(t.cliWrites({ path: '/tmp/p', host: 'mac', summary: { text: 'started' } }).result).toBe('success')
        await t.setLineIdentity({ lineId: 'line-main-x', bindingVersion: 1 })
        expect((t.stored().metadata as { v2Line?: unknown }).v2Line).toEqual({ lineId: 'line-main-x', bindingVersion: 1 })
    })

    it('a conversation taken up again: its id stands from the start, next to the line, also when the CLI writes without it', async () => {
        const t = setup()
        await t.resumed('c-1')
        await t.setLineIdentity({ lineId: 'line-main-x', bindingVersion: 2 })
        expect(t.cliWrites({ path: '/tmp/p', host: 'mac', summary: { text: 'ended before a word' } }).result).toBe('success')
        expect(t.stored().metadata).toMatchObject({ claudeSessionId: 'c-1', v2Line: { lineId: 'line-main-x' } })
    })

    it('after the bind, the CLI writes its copy without v2Line: the hub keeps it', async () => {
        const t = setup()
        await t.setLineIdentity({ lineId: 'line-main-x', bindingVersion: 1 })
        expect(t.cliWrites({ path: '/tmp/p', host: 'mac', summary: { text: 'turn done' } }).result).toBe('success')
        const meta = t.stored().metadata as { v2Line?: unknown; summary?: unknown }
        expect(meta.v2Line).toEqual({ lineId: 'line-main-x', bindingVersion: 1 })
        expect(meta.summary).toEqual({ text: 'turn done' })
    })

    it('another hub write through the session cache (a rename) keeps v2Line', async () => {
        const t = setup()
        await t.setLineIdentity({ lineId: 'line-main-x', bindingVersion: 1 })
        await t.cache.updateSessionMetadata(t.session.id, (m) => ({ ...m!, name: 'renamed' }))
        expect(t.stored().metadata).toMatchObject({ name: 'renamed', v2Line: { lineId: 'line-main-x', bindingVersion: 1 } })
    })

    it('an old v2Line in the CLI copy never replaces the stored one, nor brings back a cleared one', () => {
        expect(preserveWebSessionMetadata({ v2Line: { lineId: 'L2', bindingVersion: 2 } }, { v2Line: { lineId: 'L1', bindingVersion: 1 } })).toEqual({ v2Line: { lineId: 'L2', bindingVersion: 2 } })
        expect(preserveWebSessionMetadata({ path: '/p' }, { path: '/p', v2Line: { lineId: 'L1', bindingVersion: 1 } })).toEqual({ path: '/p' })
    })
})
