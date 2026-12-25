import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { chat } from './adapters/chat'
import { embedTexts } from './adapters/embed'
import { askJev, resolveJevApiKey } from './adapters/jev'
import { DrillPaidCallError } from './adapters/paidGuard'
import { createMemoryModule } from './module'
import { JevJudge, OpenRouterEmbedder, SpendLedger } from './judge'
import { makeService, migratedDb } from './testkit'

/** MATEMIND_DRILL=1: the memory module sends no external request and reads no real key. */
describe('drill mode: no paid calls', () => {
    const realFetch = globalThis.fetch
    const before = process.env.MATEMIND_DRILL
    let calls: string[] = []

    beforeEach(() => {
        process.env.MATEMIND_DRILL = '1'
        calls = []
        globalThis.fetch = (async (input: string | URL | Request) => {
            calls.push(String(input))
            return new Response('{}', { status: 500 })
        }) as typeof fetch
    })
    afterEach(() => {
        globalThis.fetch = realFetch
        if (before === undefined) delete process.env.MATEMIND_DRILL
        else process.env.MATEMIND_DRILL = before
    })

    test('the whole memory flow runs on fakes and never calls fetch', async () => {
        const db = migratedDb()
        const memory = createMemoryModule()
        const clock = new VirtualClock(new Date(2026, 11, 22, 4, 0).getTime())
        const app = await bootV2({ db, clock, modules: [memory] })
        const now = clock.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ld', 'default', 'clone', 'ld', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, brief, coordinates) VALUES ('ld', 'default', 'matemind', '演练', '部署后验证', '{}')").run()
        db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, created_at) VALUES ('dd1', 'default', 'ld', 'result', '做完了。经验：部署后要在真实页面刷新确认，不能只看健康检查。', ?)").run(now)
        // The user really said it: an agent's word alone is not enough (oneStore.test.ts).
        db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES ('c-said', 'default', 'user', 'post', 'c-said', 'h', ?)").run(now)
        db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES ('q-said', 'default', 'c-said', 'ld', 'ld', 'ld', NULL, 'line', 'message', '以后部署完都要在真实页面刷新确认。', 'completed', ?, ?)").run(now, now)
        const caller = { kind: 'line' as const, lineId: 'ld' as never, sessionId: 's' as never, bindingVersion: 1 }

        expect((await app.mcp.call('memory_write', caller, { text: '以后部署完都要在真实页面刷新确认。', origin: 'user_said', request_id: 'd1' })).status).toBe(200)
        expect((await app.mcp.call('memory_search', caller, { query: '真实页面' })).status).toBe(200)
        expect(await app.kernel.statusPack.render('ld')).toContain('还有 1 条可查')
        await app.kernel.outboxHandlers.get('memory.ingest')({ sourceRef: 'delivery:dd1', lineId: 'ld' }, { id: 'obd', attempt: 1 })
        await app.tick()
        clock.advance(120_000)
        await app.tick()

        expect(calls).toEqual([])
        expect((db.query('SELECT COUNT(*) AS n FROM memory_spend').get() as { n: number }).n).toBe(0)
        expect((db.query("SELECT COUNT(*) AS n FROM memory_jobs WHERE job = 'nightly' AND status = 'done'").get() as { n: number }).n).toBe(1)
    })

    test('no real key is read and every paid adapter refuses before any request', async () => {
        expect(() => resolveJevApiKey()).toThrow('演练模式禁止付费调用')
        const spy = (async () => { calls.push('spy'); return new Response('{}') }) as unknown as typeof fetch
        await expect(askJev({ apiKey: 'k', state: {}, questions: {}, fetchFn: spy })).rejects.toBeInstanceOf(DrillPaidCallError)
        await expect(embedTexts({ apiKey: 'k', texts: ['x'], fetchFn: spy })).rejects.toBeInstanceOf(DrillPaidCallError)
        await expect(chat({ apiKey: 'k', system: 's', user: 'u', maxTokens: 10, fetchFn: spy })).rejects.toBeInstanceOf(DrillPaidCallError)
        expect(calls).toEqual([])
    })

    test('the judge and embeddings ports refuse in drill mode, with no request', async () => {
        const { service } = makeService({ embed: false })
        const ledger = new SpendLedger(service.store, 8)
        const spy = (async () => { calls.push('spy'); return new Response('{}') }) as unknown as typeof fetch
        const judge = new JevJudge('sk-real', ledger, spy)
        const embedder = new OpenRouterEmbedder('sk-real', ledger, spy)
        await expect(judge.ask([{ id: 'keep', type: 'yes_no', candidate: 'x', instructions: 'y' }])).rejects.toThrow('演练模式禁止付费调用')
        await expect(embedder.embed(['x'])).rejects.toThrow('演练模式禁止付费调用')
        expect(calls).toEqual([])
        expect(ledger.spent()).toBe(0)
    })

    test('a real key wired in drill mode stops the boot', async () => {
        await expect(bootV2({ db: migratedDb(), modules: [createMemoryModule({ apiKey: 'sk-real' })] })).rejects.toThrow('演练模式禁止付费调用')
    })
})

describe('outside drill mode: only the configured key', () => {
    test('no key configured = null (offline), nothing else is searched', () => {
        const saved = { home: process.env.MATEMIND_HOME, jev: process.env.JEV_API_KEY, or: process.env.OPENROUTER_API_KEY, drill: process.env.MATEMIND_DRILL }
        delete process.env.MATEMIND_DRILL
        delete process.env.JEV_API_KEY
        delete process.env.OPENROUTER_API_KEY
        process.env.MATEMIND_HOME = '/nonexistent-matemind-home'
        try {
            expect(resolveJevApiKey()).toBeNull()
            expect(resolveJevApiKey('explicit')).toBe('explicit')
        } finally {
            for (const [key, env] of [['home', 'MATEMIND_HOME'], ['jev', 'JEV_API_KEY'], ['or', 'OPENROUTER_API_KEY'], ['drill', 'MATEMIND_DRILL']] as const) {
                const value = saved[key]
                if (value === undefined) delete process.env[env]
                else process.env[env] = value
            }
        }
    })
})

describe('kernel ports are read on every call', () => {
    test('a judge and embeddings provided by a module installed later (the drill) replace the memory ones', async () => {
        const asked: string[] = []
        const embedded: string[] = []
        const fakes = {
            name: 'fake-drill',
            install(_kernel: unknown, wiring: { provide: (port: 'judge' | 'embeddings', impl: unknown) => void }) {
                wiring.provide('judge', { async ask(questions: Array<{ id: string; type: string }>) { asked.push(...questions.map((q) => q.id)); return questions.map((q) => ({ id: q.id, probabilities: q.type === 'yes_no' ? { yes: q.id === 'keep' ? 0.9 : 0 } : {} })) } })
                wiring.provide('embeddings', { async embed(texts: string[]) { embedded.push(...texts); return texts.map(() => new Float32Array([1, 0, 0])) } })
            }
        }
        const db = migratedDb()
        const memory = createMemoryModule({ apiKey: null })
        await bootV2({ db, modules: [memory, fakes as never] })
        await memory.service!.write({ text: '部署后要在真实页面刷新确认。', origin: 'user_said', coordinates: { user: 'default' }, actor: 't' })
        expect(asked).toContain('keep')
        expect(embedded).toContain('部署后要在真实页面刷新确认。')
    })
})
