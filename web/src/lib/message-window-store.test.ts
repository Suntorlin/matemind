import { afterEach, describe, expect, it } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { DecryptedMessage } from '@/types/api'
import { clearMessageWindow, fetchLatestMessages, getMessageWindowState, ingestIncomingMessages, setAtBottom, setFollowingRunningTurn } from './message-window-store'

function message(seq: number): DecryptedMessage {
    return {
        id: `m${seq}`,
        seq,
        localId: null,
        content: { role: 'agent', content: { type: 'text', text: String(seq) } },
        createdAt: seq
    }
}

function apiReturning(...pages: DecryptedMessage[][]): ApiClient {
    let call = 0
    return {
        getMessages: async () => ({ messages: pages[call++] ?? [], page: { hasMore: true } })
    } as unknown as ApiClient
}

describe('fetchLatestMessages', () => {
    const sessionId = 'session-gap'

    afterEach(() => clearMessageWindow(sessionId))

    it('merges a latest page that overlaps the window', async () => {
        await fetchLatestMessages(apiReturning([message(1), message(2), message(3)]), sessionId)
        await fetchLatestMessages(apiReturning([message(3), message(4)]), sessionId)

        expect(getMessageWindowState(sessionId).messages.map((m) => m.seq)).toEqual([1, 2, 3, 4])
    })

    it('starts over when the latest page begins past the window (reconnect after a long gap)', async () => {
        await fetchLatestMessages(apiReturning([message(1), message(2), message(3)]), sessionId)
        await fetchLatestMessages(apiReturning([message(50), message(51)]), sessionId)

        const state = getMessageWindowState(sessionId)
        expect(state.messages.map((m) => m.seq)).toEqual([50, 51])
        expect(state.hasMore).toBe(true)
    })

    it('reads again after an in-flight read when asked with afterInFlight', async () => {
        let calls = 0
        const api = {
            getMessages: async () => {
                calls += 1
                const page = calls === 1 ? [message(1)] : [message(1), message(2)]
                await new Promise((resolve) => setTimeout(resolve, 5))
                return { messages: page, page: { hasMore: false } }
            }
        } as unknown as ApiClient

        const first = fetchLatestMessages(api, sessionId)
        // A plain call during the read is dropped; the afterInFlight call queues one more read.
        await fetchLatestMessages(api, sessionId, { silent: true })
        await fetchLatestMessages(api, sessionId, { silent: true, afterInFlight: true })
        await first

        expect(calls).toBe(2)
        expect(getMessageWindowState(sessionId).messages.map((m) => m.seq)).toEqual([1, 2])
    })
})

describe('incoming messages away from the bottom', () => {
    const sessionId = 'session-follow'

    afterEach(() => {
        setFollowingRunningTurn(sessionId, false)
        clearMessageWindow(sessionId)
    })

    it('are held back until the user returns to the bottom', async () => {
        await fetchLatestMessages(apiReturning([message(1)]), sessionId)
        setAtBottom(sessionId, false)

        ingestIncomingMessages(sessionId, [message(2)])

        const state = getMessageWindowState(sessionId)
        expect(state.messages.map((m) => m.seq)).toEqual([1])
        expect(state.pendingCount).toBe(1)
    })

    it('show at once while the running turn has its steps open', async () => {
        await fetchLatestMessages(apiReturning([message(1)]), sessionId)
        setAtBottom(sessionId, false)
        setFollowingRunningTurn(sessionId, true)

        ingestIncomingMessages(sessionId, [message(2)])
        expect(getMessageWindowState(sessionId).messages.map((m) => m.seq)).toEqual([1, 2])

        setFollowingRunningTurn(sessionId, false)
        ingestIncomingMessages(sessionId, [message(3)])
        expect(getMessageWindowState(sessionId).messages.map((m) => m.seq)).toEqual([1, 2])
        expect(getMessageWindowState(sessionId).pendingCount).toBe(1)
    })
})
