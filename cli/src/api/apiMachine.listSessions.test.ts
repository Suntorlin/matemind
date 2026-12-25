import { describe, expect, it } from 'vitest'
import { ApiMachineClient } from './apiMachine'

describe('runner RPC list-sessions (v2 reconnect check)', () => {
    it('answers the sessions the runner tracks; a runner without the handler has no such method', async () => {
        const client = new ApiMachineClient('token', { id: 'm1', metadata: null, metadataVersion: 0, runnerState: null, runnerStateVersion: 0 } as never)
        const rpc = (client as unknown as { rpcHandlerManager: { handleRequest(r: { method: string; params: string }): Promise<string>; hasHandler(m: string): boolean } }).rpcHandlerManager
        expect(rpc.hasHandler('list-sessions')).toBe(false)
        client.setRPCHandlers({
            spawnSession: async () => ({ type: 'error', errorMessage: 'no' }) as never,
            stopSession: () => false,
            requestShutdown: () => {},
            listSessions: () => [{ sessionId: 'sess-1', pid: 42 }],
        })
        expect(JSON.parse(await rpc.handleRequest({ method: 'm1:list-sessions', params: '{}' }))).toEqual({ sessions: [{ sessionId: 'sess-1', pid: 42 }] })
    })
})
