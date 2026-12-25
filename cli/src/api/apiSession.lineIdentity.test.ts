import { describe, expect, it } from 'vitest'
import { ApiSessionClient } from './apiSession'

/** P0: the CLI learns its v2 line identity also from the ack of its own metadata write. */
describe('line identity from the update-metadata ack', () => {
    it('the ack carries v2Line (kept by the hub): lineIdentity() has the line', async () => {
        let done: Promise<unknown> = Promise.resolve()
        const self = {
            sessionId: 's1',
            metadata: { path: '/p', host: 'mac' },
            metadataVersion: 1,
            v2Line: null,
            rounds: { bindingVersion: null, currentRoundId: null },
            metadataLock: { inLock: (fn: () => Promise<unknown>) => (done = fn()) },
            socket: { emitWithAck: async () => ({ result: 'success', version: 2, metadata: { path: '/p', host: 'mac', v2Line: { lineId: 'line-main-x', bindingVersion: 3 } } }) },
        } as Record<string, unknown>
        self.readLineIdentity = (ApiSessionClient.prototype as unknown as { readLineIdentity: (raw: unknown) => void }).readLineIdentity.bind(self)
        ApiSessionClient.prototype.updateMetadata.call(self as never, (m) => ({ ...m, summary: { text: 'x', updatedAt: 1 } }) as never)
        await done
        const id = ApiSessionClient.prototype.lineIdentity.call(self as never)
        expect(id.lineId).toBe('line-main-x')
        expect(id.bindingVersion).toBe(3)
    })
})
