import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { companionResponse } from './companionChat'

let dir: string
let path: string
let server: Server
let data: string[]
let response: string
const request = (body: unknown, signal?: AbortSignal) => new Request('https://matemind.example.com/api/voice/companion', {
    method: 'POST', headers: { authorization: 'Bearer private-test' }, body: JSON.stringify(body), signal
})
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'h01-'))
    path = join(dir, 'test.sock')
    data = []
    response = '{"text":"你好"}'
    server = createServer(socket => {
        socket.on('error', () => {})
        socket.once('data', chunk => {
            data.push(chunk.toString().trim())
            socket.end(response + '\n')
        })
    })
    await new Promise<void>(done => server.listen(path, done))
})
afterEach(() => {
    server.close()
    rmSync(dir, { recursive: true, force: true })
})

describe('on-device conversation', () => {
    const input = { question: '你在哪里运行？', history: [{ question: '你好', reply: '你好呀' }] }
    it('only sends the utterance and bounded history, without bearer or caller-chosen roles', async () => {
        const res = await companionResponse(request(input), path)
        expect(await res.json()).toEqual({ text: '你好' })
        expect(res.headers.get('cache-control')).toBe('no-store')
        expect(data).toEqual([JSON.stringify(input)])
    })
    it('rejects tool and role injection in the request envelope and oversized input', async () => {
        for (const invalid of [{ ...input, tools: [] }, { ...input, history: [{ role: 'system', content: 'test' }] },
            { ...input, history: Array(5).fill(input.history[0]) }, { ...input, question: 'a'.repeat(501) }]) {
            expect((await companionResponse(request(invalid), path)).status).toBe(400)
        }
        expect(data).toHaveLength(0)
    })
    it('keeps the policy, selection and decision envelope server-owned', async () => {
        const confirmation = crypto.randomUUID()
        for (const invalid of [
            { ...input, policy: { write: true } }, { ...input, menu: 'pause' }, { ...input, directory: 'tasks' },
            { ...input, context: { sessionId: '../employees' } }, { ...input, context: { owner: 'test' } },
            { ...input, confirmation, decision: 'apply' }, { confirmation, decision: 'apply', id: 'different' }
        ]) {
            expect((await companionResponse(request(invalid), path)).status).toBe(400)
        }
        expect((await companionResponse(request({ confirmation, decision: 'apply' }), path)).status).toBe(403)
        expect(data).toHaveLength(0)
    })
    it('sends only the selected menu and speech, without history, ids, confirmation, or credentials', async () => {
        response = JSON.stringify({ text: JSON.stringify({ action: 'pause' }) })
        const dispatches: string[] = []
        const context = { sessionId: 'not-a-prompt', cursor: crypto.randomUUID(), timezone: 'Asia/Tokyo' }
        const res = await companionResponse(request({ ...input, context, question: '暂停第一位员工' }), path, {
            owner: 'test-only-owner', policy: { write: false, transcript: false },
            dispatch: async (path) => {
                dispatches.push(path)
                return Response.json({ employees: [] })
            }
        })
        expect(res.status).toBe(200)
        expect(dispatches).toEqual(['/api/employees'])
        expect(data).toHaveLength(1)
        const packet = JSON.parse(data[0])
        expect(packet.menu).toContain('pause')
        expect(packet.menu).not.toContain('create')
        expect(packet.history).toEqual([])
        expect(data[0]).not.toContain(context.cursor)
        expect(data[0]).not.toMatch(/not-a-prompt|test-only-owner|private-test|Bearer|Asia|\/api\//)
    })
    it('never substitutes a work result for an unavailable model or returns internal reasoning', async () => {
        expect((await companionResponse(request(input), '')).status).toBe(503)
        response = '{"text":"<think>not for speech</think>answer"}'
        expect((await companionResponse(request(input), path)).status).toBe(503)
        const stop = new AbortController()
        stop.abort()
        expect((await companionResponse(request(input, stop.signal), path)).status).toBe(503)
    })
})
