import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import { resolveJevApiKey as resolveV1Key } from '../../memory/jev'
import { bootV2 } from '../boot'
import { paidCallsFrozen, readInstanceFlags } from '../kernel/flags'
import { chat } from './adapters/chat'
import { embedTexts } from './adapters/embed'
import { askJev } from './adapters/jev'
import { askFrozen, FrozenPaidCallError } from './adapters/paidGuard'
import { memoryModule } from './module'

/** A frozen instance spends nothing, although a real key is configured, and every feature still answers. */
const SWITCHES = ['MATEMIND_TRIAL_FROZEN', 'MATEMIND_LINES_AUTOSPAWN_DISABLED', 'MATEMIND_OUTBOUND_DISABLED', 'MATEMIND_DRILL', 'JEV_API_KEY', 'MATEMIND_V2_MEMORY_OFFLINE', 'MATEMIND_PAID_CALLS_DISABLED'] as const
const FROZEN: [string, Record<string, string>][] = [
    ['MATEMIND_TRIAL_FROZEN=1', { MATEMIND_TRIAL_FROZEN: '1' }],
    ['no autospawn and no outbound', { MATEMIND_LINES_AUTOSPAWN_DISABLED: '1', MATEMIND_OUTBOUND_DISABLED: '1' }],
    // the trial freeze lifted, money off on its own switch.
    ['MATEMIND_PAID_CALLS_DISABLED=1 with the trial freeze off', { MATEMIND_PAID_CALLS_DISABLED: '1' }],
]

test('which switches count as frozen', () => {
    const of = (env: Record<string, string>) => paidCallsFrozen(readInstanceFlags(env))
    expect([of({}), of({ MATEMIND_LINES_AUTOSPAWN_DISABLED: '1' }), of({ MATEMIND_OUTBOUND_DISABLED: '1' }), ...FROZEN.map(([, env]) => of(env))]).toEqual([false, false, false, true, true, true])
    // The freeze lifted does not turn money on while the switch says no; the switch alone does not freeze work.
    expect(of({ MATEMIND_PAID_CALLS_DISABLED: '1', MATEMIND_TRIAL_FROZEN: '0' })).toBe(true)
    expect(readInstanceFlags({ MATEMIND_PAID_CALLS_DISABLED: '1' }).trialFrozen).toBe(false)
})

for (const [name, env] of FROZEN) {
    describe(`frozen by ${name}`, () => {
        const saved = Object.fromEntries(SWITCHES.map((k) => [k, process.env[k]]))
        const realFetch = globalThis.fetch
        let calls: string[] = []
        beforeEach(() => {
            for (const k of SWITCHES) delete process.env[k]
            Object.assign(process.env, env, { JEV_API_KEY: 'sk-test-not-real' })
            calls = []
            globalThis.fetch = (async (input: string | URL | Request) => { calls.push(String(input)); return new Response('{}', { status: 500 }) }) as typeof fetch
        })
        afterEach(() => {
            globalThis.fetch = realFetch
            for (const k of SWITCHES) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
        })

        async function app() {
            const db = new Database(':memory:')
            db.exec("CREATE TABLE employees (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', name TEXT NOT NULL, emoji TEXT, status TEXT NOT NULL DEFAULT 'active', home_path TEXT NOT NULL DEFAULT '', machine_id TEXT NOT NULL DEFAULT 'm', created_at INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0, sort_order INTEGER, pinned INTEGER)")
            const v2 = await bootV2({ db })
            const web = new Hono()
            v2.router.mount(web)
            const http = async (path: string, body?: unknown) => {
                const res = await web.request(`/api/v2${path}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : undefined)
                return { status: res.status, body: (await res.json()) as any }
            }
            return { v2, db, http, service: memoryModule.service! }
        }

        test('every paid adapter refuses, and the v1 memory code finds no key', async () => {
            await expect(askJev({ apiKey: 'k', state: {}, questions: {} })).rejects.toBeInstanceOf(FrozenPaidCallError)
            await expect(embedTexts({ apiKey: 'k', texts: ['x'] })).rejects.toBeInstanceOf(FrozenPaidCallError)
            await expect(chat({ apiKey: 'k', system: 's', user: 'u', maxTokens: 10 })).rejects.toBeInstanceOf(FrozenPaidCallError)
            expect(resolveV1Key('sk-settings')).toBeNull()
            expect(calls).toEqual([])
        })

        test('memory search with words answers by keyword', async () => {
            const t = await app()
            await t.service.write({ text: '部署后要在真实页面刷新确认。', origin: 'user_said', coordinates: { user: 'default' }, actor: 'user' })
            const { status, body } = await t.http(`/memory/search?q=${encodeURIComponent('真实页面')}`)
            expect(status).toBe(200)
            expect(body.hits.map((h: any) => [h.entry.text, h.via])).toEqual([['部署后要在真实页面刷新确认。', ['keyword']]])
            expect(calls).toEqual([])
        })

        test('the plan is made by rules', async () => {
            const t = await app()
            const { status, body } = await t.http('/compose/plan', { text: '把首页的按钮改大一点，再查一下昨晚的报错' })
            expect(status).toBe(200)
            expect(body.parts.length).toBeGreaterThan(0)
            expect(calls).toEqual([])
        })

        test('the ask gate lets the question through to the user', async () => {
            const t = await app()
            t.db.exec("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('L', 'default', 'clone', 'L', 'running', 0, 0); INSERT INTO line_specs (line_id, namespace, employee_id, title) VALUES ('L', 'default', 'e1', 'x')")
            const caller = { kind: 'line' as const, lineId: 'L' as never, sessionId: 's' as never, bindingVersion: 1 }
            const res = await t.v2.mcp.call('ask_user', caller, { question: '先看哪块？\n今天只做得完一块。', options: [{ id: 'a', label: '甲', recommended: true }, { id: 'b', label: '乙' }], request_id: 'q1' })
            expect(res.status).toBe(200)
            expect(t.db.query('SELECT cause FROM ask_gate_log').all()).toEqual([{ cause: 'judge_failed' }])
            expect(calls).toEqual([])
        })

        test('writes, decisions and the background ticks run; a one-time decision is not made a rule', async () => {
            const t = await app()
            const made = await t.service.recordDecision({ question: '用哪张封面？', options: ['A', 'B'], choice: 'A', decidedBy: 'user', coordinates: { user: 'default' } })
            expect(made.outcome).toEqual({ action: 'dropped', reason: 'progress' })
            await t.v2.tick()
            expect(calls).toEqual([])
            expect((t.db.query('SELECT COUNT(*) AS n FROM memory_spend').get() as { n: number }).n).toBe(0)
        })
    })
}

describe('all main lines on trial hold, no switch', () => {
    test('a paid call is refused until one is let go', async () => {
        const saved = Object.fromEntries(SWITCHES.map((k) => [k, process.env[k]])), realFetch = globalThis.fetch
        let calls = 0
        for (const k of SWITCHES) delete process.env[k]
        globalThis.fetch = (async () => { calls++; return new Response('{}', { status: 500 }) }) as unknown as typeof fetch
        const db = new Database(':memory:')
        try {
            await bootV2({ db })
            db.exec(`INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('main-a', 'default', 'main', 'main-a', 'running', 1, 1)`)
            db.exec(`INSERT INTO line_pause_holds (id, line_id, reason, by_actor, force, started_at) VALUES ('h', 'main-a', 'trial', 'test', 0, 1)`)
            const ask = () => askJev({ apiKey: 'k', state: {}, questions: {} })
            await expect(ask()).rejects.toBeInstanceOf(FrozenPaidCallError)
            expect(calls).toBe(0)
            db.exec(`UPDATE line_pause_holds SET released_at = 2`)
            await ask().then(() => undefined, (e) => expect(e).not.toBeInstanceOf(FrozenPaidCallError))
            expect(calls).toBeGreaterThan(0)
        } finally {
            askFrozen(() => false)
            globalThis.fetch = realFetch
            for (const k of SWITCHES) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]
        }
    })
})
