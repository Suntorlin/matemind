import { describe, expect, it } from 'bun:test'
import { Store } from './index'

describe('groups.replaceSession', () => {
    it('moves a main session seat to its successor: membership, role (note executor) and note session', () => {
        const store = new Store(':memory:')
        const oldMain = store.sessions.getOrCreateSession('old-main', { path: '/a' }, null, 'default')
        const newMain = store.sessions.getOrCreateSession('new-main', { path: '/a' }, null, 'default')
        const other = store.sessions.getOrCreateSession('other', { path: '/b' }, null, 'default')
        const group = store.groups.createGroup({
            namespace: 'default',
            name: '市场周会',
            noteSessionId: oldMain.id,
            members: [
                { memberType: 'session', sessionId: oldMain.id, role: 'note_executor' },
                { memberType: 'session', sessionId: other.id, role: 'member' }
            ]
        })

        const moved = store.groups.replaceSession({ namespace: 'default', fromSessionId: oldMain.id, toSessionId: newMain.id })

        expect(moved).toEqual([group.id])
        const members = store.groups.getGroupMembersByNamespace(group.id, 'default').map((m) => [m.sessionId, m.role]).sort()
        expect(members).toEqual([[newMain.id, 'note_executor'], [other.id, 'member']].sort())
        expect(store.groups.getGroupByNamespace(group.id, 'default')?.noteSessionId).toBe(newMain.id)
        // Nothing to move the second time.
        expect(store.groups.replaceSession({ namespace: 'default', fromSessionId: oldMain.id, toSessionId: newMain.id })).toEqual([])
    })
})
