/** Codex and Gemini as employees: the model says who runs, and what they write reads like Claude's. Shapes from the old system. */
import { describe, expect, test } from 'bun:test'
import { runWithOf } from '../plan/route'
import { toolOf, wordsOf } from './agentMessage'
import { toConversation } from './conversation'
import { answerOf } from './conclusion'
import { V1SessionExecutor } from './executors/v1Session'
import { modelList } from './models'
import { modelOf, stepsOf } from './steps'
import { linesHarness } from './testkit'

const codex = (data: object) => JSON.stringify({ role: 'agent', content: { type: 'codex', data }, meta: { sentFrom: 'cli' } })
const event = (data: object) => JSON.stringify({ role: 'agent', content: { type: 'event', id: 'e', data } })
const user = { kind: 'user' } as const

describe('who runs it', () => {
    async function app(models: Record<string, string | null> = {}) {
        const h = await linesHarness()
        for (const a of ['codex', 'gemini']) if (!h.kernel.executors.has(a)) h.kernel.executors.register(a, h.runner)
        h.db.exec('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, name TEXT, directory TEXT, model TEXT, timezone TEXT, machine_id TEXT, agent TEXT)')
        for (const [id, m] of Object.entries({ A: null, C: 'gpt-6.3-astra', ...models })) h.db.query('INSERT INTO employees (id, name, model, machine_id, agent) VALUES (?, ?, ?, ?, ?)').run(id, id, m, 'vm', 'claude')
        await h.s.ensureEmployeeMainLines([{ id: 'A', createdAt: 1 }, { id: 'C', createdAt: 2 }])
        let n = 0
        const open = (e: string, placement?: object) => h.s.open(user, { kind: 'clone', requestId: `o${n++}`, parentId: h.s.store.slotLine('default', e, 'main')!, upstream: 'user', employeeId: e, title: 't', brief: 't', message: { text: 't' }, placement: placement as never })
        const set = (lineId: string, set: object) => h.s.update(user, { requestId: `s${n++}`, lineId, action: 'set', set })
        return { h, open, set }
    }
    test('the model picks the program: of the item, else of the employee; without one Claude', async () => {
        const { h, open, set } = await app(), runs = (l: string) => { const p = h.s.effectivePlacement(l); return [p.agent, p.model] }
        const plain = (await open('A')).lineId, hers = (await open('C')).lineId, g = (await open('A', { model: 'gemini', effort: 'low' })).lineId
        await h.s.drain()
        expect([runs(plain), runs(hers), runs(g)]).toEqual([['claude', 'claude-opus-5-6'], ['codex', 'gpt-6.3-astra'], ['gemini', 'gemini-4-neon']])
        expect(h.runner.spawns.map((s) => s.placement.agent)).toEqual(['claude', 'codex', 'gemini'])
        await set(hers, { model: 'claude-opus-5-5' }); expect(runs(hers)).toEqual(['claude', 'claude-opus-5-5'])
        await set(plain, { model: 'gpt-6.2-sol' }); expect(runs(plain)).toEqual(['codex', 'gpt-6.2-sol'])
    })
    test('a machine that has not got it says so at once, also on a change; one that does not tell is tried', async () => {
        const { h, open, set } = await app()
        h.s.machineAgentsProbe = () => [{ id: 'vm', name: 'vm-1', agents: ['claude', 'codex'] }]
        await expect(open('A', { model: 'gemini-4-neon' })).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringContaining('vm-1 上没装 Gemini') })
        const { lineId } = await open('A', { model: 'gpt-6.3-astra' })
        await expect(set(lineId, { model: 'gemini-4-neon' })).rejects.toMatchObject({ code: 'invalid_input' })
        expect(h.s.effectivePlacement(lineId).model).toBe('gpt-6.3-astra')
        h.s.machineAgentsProbe = () => [{ id: 'vm', name: 'vm-1', agents: null }]
        await expect(open('A', { model: 'gemini-4-neon' })).resolves.toBeTruthy()
    })
    test('a login paid by use (codex:paid) is refused in words and not offered', async () => {
        const { h, open } = await app()
        h.s.machineAgentsProbe = () => [{ id: 'vm', name: 'vm-1', agents: ['claude', 'codex:paid', 'gemini:paid'] }]
        await expect(open('A', { model: 'gpt-6.3-astra' })).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringContaining('vm-1 的 Codex 是按量付费登录（API key），试用期不开放') })
        await expect(open('A', { model: 'gemini' })).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringContaining('Gemini 是按量付费登录') })
        expect(modelList(h.s).machines).toEqual({})
        expect(new Set(modelList(h.s).items.map((m) => m.id.split('-')[0]))).toEqual(new Set(['claude']))
        expect(h.runner.spawns).toHaveLength(0)
    })
    test('the list offers what some machine has', async () => {
        const { h } = await app(), who = () => { const l = modelList(h.s); return [new Set(l.items.map((m) => m.id.split('-')[0])), l.machines] }
        expect(who()).toEqual([new Set(['claude']), {}])
        h.s.machineAgentsProbe = () => [{ id: 'a', name: 'Mac mini', agents: ['claude', 'codex', 'gemini'] }, { id: 'b', name: 'vm-1', agents: ['claude', 'codex'] }, { id: 'c', name: 'old', agents: null }]
        expect(who()).toEqual([new Set(['claude', 'gpt', 'gemini']), { codex: ['Mac mini', 'vm-1'], gemini: ['Mac mini'] }])
    })
    test('the start: a Gemini with its level in the id, and the identity as instructions, not as words', async () => {
        const calls: unknown[][] = [], sent: unknown[][] = []
        const x = new V1SessionExecutor({ spawnSession: async (...a: unknown[]) => { calls.push(a); return { type: 'success', sessionId: `s${calls.length}` } }, sendMessage: async (...a: unknown[]) => { sent.push(a) }, defaultPlacement: () => null } as never, () => '')
        for (const [agent, model] of [['codex', 'gpt-6.3-astra'], ['gemini', 'gemini-4-neon']]) await x.spawn({ operationId: agent, lineId: 'l', attempt: 1, placement: { machineId: 'm', directory: '/w', agent, model, effort: 'max', worktree: false }, statusPack: '## 记忆', systemPrompt: '你是测试员' } as never)
        expect(calls).toEqual([['m', '/w', 'codex', 'gpt-6.3-astra', 'max'], ['m', '/w', 'gemini', 'gemini-4-neon-xhigh', 'max']])
        for (const s of sent) { expect((s[1] as { text: string }).text).toBe('## 记忆'); expect(s[2]).toEqual({ systemPrompt: '你是测试员' }) }
    })
    test('said in words, and not when the work is about them', () => {
        const m = (t: string) => runWithOf(t)?.model
        expect(['这件用 Codex 做', '换成 Gemini', '用 GPT-6.2 Sol 写一版', '用 gpt 6.1 查一下', '让 Codex 来，多想一会', '用 Gemini Carbon 试试'].map(m)).toEqual(['gpt-6.3-astra', 'gemini-4-neon', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.3-astra', 'gemini-4-carbon'])
        expect(runWithOf('让 Codex 来，多想一会')?.effort).toBe('xhigh')
        for (const t of ['用 Gemini 的接口做翻译', '用 Codex 写的那篇改短', '写一篇介绍 Codex 的文章', '用 Gemini API 接一个翻译', '比较 Codex 和 Gemini']) expect([t, m(t)]).toEqual([t, undefined])
    })
})

describe('what they write', () => {
    const row = (id: string, content: string, created_at = 1) => ({ id, session_id: 's', content, created_at })
    test('the answer, a turn that failed, and what is no answer', () => {
        const c = (s: string) => { const m = toConversation('l', row('m', s)); return [m.role, m.text, !!(m as { failed?: boolean }).failed] }
        expect(c(codex({ type: 'message', message: '在的' }))).toEqual(['agent', '在的', false])
        expect(c(codex({ type: 'error', message: 'Codex failed: usage limit' }))).toEqual(['agent', 'Codex failed: usage limit', true])
        expect(c(codex({ type: 'error', message: "Gemini failed: the 'gemini-9' model is not available" }))[2]).toBe(true)
        expect(c(event({ type: 'message', message: 'Gemini prompt failed. Check logs for details.' }))).toEqual(['agent', 'Gemini prompt failed. Check logs for details.', true])
        for (const s of [event({ type: 'ready' }), event({ type: 'message', message: '账号已核验：x' }), codex({ type: 'token_count', info: {} }), codex({ type: 'reasoning', message: '想' }), codex({ type: 'message', message: '[Context compacted]' })]) expect(c(s)).toEqual(['agent', '', false])
        expect(wordsOf({ type: 'output', data: { type: 'assistant', message: { content: [{ type: 'text', text: '甲' }] } } }).text).toBe('甲')
    })
    test('the last words of a round are found, so an answer that was not handed in still is', async () => {
        const h = await linesHarness()
        h.db.exec('CREATE TABLE IF NOT EXISTS messages (id TEXT, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER)')
        ;[codex({ type: 'message', message: '先看看' }), codex({ type: 'message', message: '银杏和松树' }), codex({ type: 'tool-call', name: 'CodexTurnChanges', callId: 'x', input: {} }), event({ type: 'ready' })].forEach((c, i) => h.db.query('INSERT INTO messages VALUES (?, ?, ?, ?, ?)').run(`m${i}`, 's', c, 10 + i, i))
        expect(answerOf(h.db, 'l', { sid: 's', since: 1, until: 20 })?.text).toBe('银杏和松树')
    })
    test('what really answered goes with a round: Claude writes it on its messages, the others in their session', async () => {
        const h = await linesHarness()
        h.db.exec('CREATE TABLE IF NOT EXISTS messages (id TEXT, session_id TEXT, content TEXT, created_at INTEGER, seq INTEGER); CREATE TABLE IF NOT EXISTS sessions (id TEXT, metadata TEXT)')
        const claude = (model: string) => JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'assistant', message: { model, content: [{ type: 'text', text: '好' }] } } } })
        for (const [sid, flavor, asked, content] of [['c', 'claude', 'opus', claude('claude-opus-5-5')], ['x', 'codex', 'gpt-6.2-sol', codex({ type: 'message', message: '好' })], ['g', 'gemini', 'gemini-4-neon-low', codex({ type: 'message', message: '好' })], ['bad', 'claude', 'claude-opus-9-9', claude('<synthetic>')]] as const) {
            h.db.query('INSERT INTO sessions (id, metadata) VALUES (?, ?)').run(sid, JSON.stringify({ flavor, model: asked }))
            h.db.query('INSERT INTO messages VALUES (?, ?, ?, ?, ?)').run(`m-${sid}`, sid, content, 10, 1)
        }
        expect(['c', 'x', 'g', 'bad'].map((sid) => modelOf(h.db, sid, h.db.query('SELECT content FROM messages WHERE session_id = ?').all(sid) as { content: string }[]))).toEqual(['claude-opus-5-5', 'gpt-6.2-sol', 'gemini-4-neon-low', undefined])
    })
    test('steps under the names a page knows; a call written twice is one step; housekeeping is left out', () => {
        const at = (list: string[]) => stepsOf(list.map((content, i) => ({ content, created_at: i }))).map((s) => [s.tool, s.about, s.done])
        expect(at([
            codex({ type: 'reasoning', message: 'Planning' }),
            codex({ type: 'tool-call', name: 'CodexBash', callId: '1', input: { command: '/usr/bin/zsh -lc "TOKEN=abc rg foo"' } }), codex({ type: 'tool-call-result', callId: '1', output: 'x' }),
            codex({ type: 'tool-call', name: 'mcp__matemind__report_create', callId: '2', input: { server: 'matemind', tool: 'report_create', status: 'inProgress', arguments: { title: '两种树' } } }),
            codex({ type: 'tool-call', name: 'WebSearch', callId: '3', input: { action: { type: 'search', query: '东京樱花' } } }), codex({ type: 'tool-call', name: 'WebSearch', callId: '3', input: { action: { type: 'search', query: '东京樱花' } } }),
            codex({ type: 'tool-call', name: 'mcp__matemind__change_title', callId: '4', input: { arguments: { title: 't' } } }), codex({ type: 'tool-call', name: 'CodexTurnChanges', callId: '5', input: {} }),
        ])).toEqual([['think', null, true], ['Bash', 'rg', true], ['mcp__matemind__report_create', '两种树', false], ['WebSearch', '东京樱花', false]])
        expect(at([
            codex({ type: 'tool-call', name: 'node /tmp/secret-sk-12345678.mjs', callId: 'a', input: { CommandLine: 'node /tmp/secret-sk-12345678.mjs' }, status: 'in_progress' }), codex({ type: 'tool-call', name: 'node /tmp/x', callId: 'a', input: { CommandLine: 'node /tmp/x' }, status: 'completed' }), codex({ type: 'tool-call-result', callId: 'a' }),
            codex({ type: 'tool-call', name: 'File ../web/main.tsx', callId: 'b', input: { Path: '/x/web/main.tsx', Replacement: 'y' } }), codex({ type: 'tool-call', name: 'File ../web/main.tsx', callId: 'c', input: { Path: '/x/web/main.tsx' } }),
            codex({ type: 'tool-call', name: 'Run mcp_matemind_line_deliver', callId: 'd', input: { text: 'x' } }), codex({ type: 'tool-call', name: 'Run update_steps', callId: 'e', input: {} }),
        ])).toEqual([['Bash', 'node', true], ['Edit', 'main.tsx', false], ['Read', 'main.tsx', false]])
        // agy on the vm: it reads what the tool takes, then calls it by another name.
        expect(at([
            codex({ type: 'tool-call', name: 'File ../../.gemini/antigravity-cli/mcp/matemind/line_deliver.json', callId: 'f', input: { Path: '/home/me/.gemini/antigravity-cli/mcp/matemind/line_deliver.json' } }),
            codex({ type: 'tool-call', name: 'MCP Tool line_deliver', callId: 'g', input: { Arguments: { text: 'x' }, ServerName: 'matemind', ToolName: 'line_deliver' } }),
            codex({ type: 'tool-call', name: 'MCP Tool report_create', callId: 'h', input: { Arguments: { title: '两种树' }, ServerName: 'matemind', ToolName: 'report_create' } }),
        ])).toEqual([['mcp__matemind__report_create', '两种树', false]])
        // A name that is made of the user's own words says nothing.
        expect(toolOf('curl https://x/?key=abc', {})).toEqual({ tool: 'tool', input: {} })
    })
})
