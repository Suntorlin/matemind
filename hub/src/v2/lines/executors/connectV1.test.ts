import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { bootV2 } from '../../boot'
import { VirtualClock } from '../../kernel/clock'
import { getLinesRuntime, linesModule } from '../module'
import { SEED_DANGER } from '../../monitor/ran'
import { connectLinesToV1, toolCallData, type V1SyncEngineLike } from './connectV1'
import { EVENT_DATA_MAX_BYTES } from '@matemind/protocol/v2'

describe('connectLinesToV1', () => {
    test('a group @ reaches the mentioned line as a chat round; a line writing to the group shows on the timeline', async () => {
        const db = new Database(':memory:')
        const v2 = await bootV2({ db, clock: new VirtualClock(Date.UTC(2026, 11, 22)), modules: [linesModule] })
        db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run() // AD-35
        const sent: { sessionId: string; payload: any }[] = []
        const timeline: any[] = []
        const identities: { sessionId: string; identity: unknown }[] = []
        const owners: Record<string, ReturnType<V1SyncEngineLike['v2SessionOwner']>> = {}
        let router: Parameters<V1SyncEngineLike['setGroupMentionRouter']>[0] = null
        let sink: Parameters<V1SyncEngineLike['setRoundSink']>[0] = null
        let facts: Parameters<V1SyncEngineLike['setV2FactSink']>[0] = null
        const engine: V1SyncEngineLike = {
            spawnSession: async () => ({ type: 'error', message: 'not in this test' }),
            sendMessage: async (sessionId, payload) => void sent.push({ sessionId, payload }),
            roundRpc: async () => null,
            archiveSession: async () => {},
            sessionExists: () => true,
            defaultPlacement: () => null,
            setRoundSink: (s) => (sink = s),
            setV2FactSink: (f) => (facts = f),
            setLineIdentity: async (sessionId, identity) => void identities.push({ sessionId, identity }),
            v2SessionOwner: (sid) => owners[sid] ?? null,
            v2Employees: () => [],
            isGroupMember: (g, sid) => g === 'g2' && sid === 'sess-e',
            setGroupMentionRouter: (r) => (router = r),
            addGroupMessage: async (m) => void timeline.push(m),
        }
        connectLinesToV1(v2.kernel, engine)
        const rt = getLinesRuntime(v2.kernel)
        await rt.usages.ensureEmployeeMain('E', 'sess-e', 'Eve')
        expect(identities).toEqual([{ sessionId: 'sess-e', identity: { lineId: expect.any(String), bindingVersion: 1 } }])
        sink!.sessionAlive('sess-e', false)

        await router!({ groupId: 'g1', namespace: 'default', messageId: 'm1', text: '@Eve check the build', targetSessionIds: ['sess-e', 'sess-unknown'], senderLabel: 'sam' })
        await rt.scheduler.drain()
        expect(sent).toHaveLength(1)
        const round = sent[0]!.payload.meta.round
        expect(round.items[0]).toMatchObject({ replyTarget: 'group:g1/msg:m1', text: '[sam] @Eve check the build' })
        expect(sent[0]!.payload.text).toContain('send to=group/g1')

        // The CLI ends the turn: ready with the round settles it.
        await sink!.roundReady({ sessionId: 'sess-e', roundId: round.roundId, bindingVersion: round.bindingVersion, outcome: 'success', turnMessageId: 'x' })
        expect(rt.scheduler.store.round(round.roundId)!.status).toBe('completed')

        // Guard facts go into the event stream with the line of the session; repeats are deduped.
        facts!.toolCall('sess-e', 'Bash', 'git push', 'm9:0')
        facts!.toolCall('sess-e', 'Bash', 'git push', 'm9:0')
        facts!.approvalWait('sess-e', 'req1', 'Bash')
        facts!.accountState('sess-e', 'acc1', 'quota', 'm10', 1800000000000)
        facts!.machineState('mac', false, 1)
        // A long Chinese command: written, cut to what an event holds.
        const long = `git commit -m "${'给菜单加上过敏提示，'.repeat(40)}"`
        facts!.toolCall('sess-e', 'Bash', long, 'm11:0')
        const kept = JSON.parse(db.query<{ data: string }, []>(`SELECT data FROM line_events WHERE dedupe_key = 'tool_call:m11:0'`).get()!.data) as { command: string }
        expect(kept.command.length).toBeGreaterThan(100)
        expect(long.startsWith(kept.command)).toBe(true)
        db.query(`DELETE FROM line_events WHERE dedupe_key = 'tool_call:m11:0'`).run()
        const types = db.query<{ type: string; line_id: string | null }, []>(`SELECT type, line_id FROM line_events WHERE type IN ('tool_call','approval_wait','account_state','machine_state') ORDER BY id`).all()
        expect(types.map((t) => t.type)).toEqual(['tool_call', 'approval_wait', 'account_state', 'machine_state'])
        expect(JSON.parse(db.query<{ data: string }, []>(`SELECT data FROM line_events WHERE type = 'account_state'`).get()!.data)).toEqual({ accountId: 'acc1', state: 'quota', resetsAt: 1800000000000 })
        expect(types[0]!.line_id).toBe(rt.scheduler.store.lineBySession('sess-e')!.id)

        // Words for a session that ended (notes on a report): they go to its line, which goes on with its conversation.
        expect(await sink!.tellLine!('sess-e', 'two notes')).toBe(true)
        expect(db.query<{ text: string; destination_line_id: string }, []>(`SELECT text, destination_line_id FROM line_queue ORDER BY created_at DESC, rowid DESC LIMIT 1`).get()).toEqual({ text: 'two notes', destination_line_id: types[0]!.line_id! })
        expect(await sink!.tellLine!('sess-nobody', 'x')).toBe(false)
        // Only a session its line has left is one nobody may start beside it.
        expect([sink!.leftByLine!('sess-e'), sink!.leftByLine!('sess-nobody')]).toEqual([false, false])
        db.query(`INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at, unbound_at) VALUES ('b0', ?, 'sess-old', 0, 'open', 1, 2)`).run(types[0]!.line_id!)
        expect(sink!.leftByLine!('sess-old')).toBe(true)

        // Eve answers in the group.
        const actor = rt.scheduler.actorForSession('sess-e')!
        await rt.usages.chatSay(actor, { requestId: 'r1', groupId: 'g1', text: 'build is green' })
        expect(timeline).toEqual([expect.objectContaining({ groupId: 'g1', type: 'chat', actorSessionId: null, actorName: 'Eve', payload: { text: 'build is green' } })])
        // A group Eve is in but was never mentioned in: she can still write there.
        await rt.usages.chatSay(actor, { requestId: 'r2', groupId: 'g2', text: 'hello g2' })
        await expect(rt.usages.chatSay(actor, { requestId: 'r3', groupId: 'g3', text: 'no' })).rejects.toMatchObject({ code: 'forbidden' })
    })
})

describe('toolCallData', () => {
    const SID = '11111111-2222-4333-8444-555555555555'
    const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v))

    test('a short command stays as it is; a long one keeps 200 characters', () => {
        expect(toolCallData(SID, 'Bash', 'git push origin main')).toEqual({ sessionId: SID, tool: 'Bash', command: 'git push origin main' })
        expect(toolCallData(SID, 'Bash', 'x'.repeat(5000)).command).toBe('x'.repeat(200))
        expect(toolCallData(SID, 'Bash', '').command).toBe('')
    })

    test.each([
        ['Chinese', '给菜单加上过敏提示，'],
        ['emoji', '🚀👩‍💻'],
        ['quotes and backslashes', '"\\"'],
        ['line breaks and control characters', '\n\t\u0001'],
        ['a mix', 'echo "修复🚀"\n'],
    ])('%s: the whole JSON fits, the room is used, no character is cut in half', (_name, piece) => {
        const command = piece.repeat(500)
        for (const tool of ['Bash', 'mcp__matemind__line_deliver', '工具'.repeat(300)]) {
            const data = toolCallData(SID, tool, command)
            expect(bytes(data)).toBeLessThanOrEqual(EVENT_DATA_MAX_BYTES)
            expect(command.startsWith(data.command)).toBe(true)
            // Half a surrogate pair does not survive UTF-8.
            for (const kept of [data.command, data.tool]) expect(Buffer.from(kept).toString()).toBe(kept)
            expect(data.command.length >= 195 || bytes(data) > EVENT_DATA_MAX_BYTES - 12).toBe(true)
        }
    })

    test('a release behind the cut is kept, and nothing else changes', () => {
        const danger = () => SEED_DANGER, note = `echo "${'改了什么'.repeat(80)}" >> log`
        expect(toolCallData(SID, 'Bash', `${note}\ngit push origin main`, danger).command).toBe('…; git push origin main')
        expect(toolCallData(SID, 'Bash', note, danger)).toEqual(toolCallData(SID, 'Bash', note))
        expect(bytes(toolCallData(SID, 'Bash', `${note}; git push origin "${'分支'.repeat(200)}"`, danger))).toBeLessThanOrEqual(EVENT_DATA_MAX_BYTES)
    })

    test('an emoji on the 200th character is left out, not halved', () => {
        expect(toolCallData(SID, 'Bash', 'x'.repeat(199) + '🚀').command).toBe('x'.repeat(199))
    })
})

describe('connectLinesToV1 gives sessions their lines', () => {
    test("an employee's main session gets the main line at once; a plain session gets a session line after the delay; a spawned one is left alone", async () => {
        const db = new Database(':memory:')
        const v2 = await bootV2({ db, clock: new VirtualClock(Date.UTC(2026, 11, 22)), modules: [linesModule] })
        db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run() // AD-35
        let sink: Parameters<V1SyncEngineLike['setRoundSink']>[0] = null
        const owners: Record<string, ReturnType<V1SyncEngineLike['v2SessionOwner']>> = {
            main1: { active: true, archived: false, employeeId: 'E', isMain: true, title: 'Eve' },
            plain1: { active: true, archived: false, employeeId: null, isMain: false, title: 'scratch' },
            worker1: { active: true, archived: false, employeeId: 'E', isMain: false, title: 'v1 clone' },
        }
        const engine: V1SyncEngineLike = {
            spawnSession: async () => ({ type: 'error', message: 'x' }),
            sendMessage: async () => {},
            roundRpc: async () => null,
            archiveSession: async () => {},
            sessionExists: () => true,
            defaultPlacement: () => null,
            setRoundSink: (s) => (sink = s),
            setV2FactSink: () => {},
            setLineIdentity: async () => {},
            v2SessionOwner: (sid) => owners[sid] ?? null,
            v2Employees: () => [],
            isGroupMember: () => false,
            setGroupMentionRouter: () => {},
            addGroupMessage: async () => {},
        }
        connectLinesToV1(v2.kernel, engine, { adoptDelayMs: 5 })
        const rt = getLinesRuntime(v2.kernel)
        // It handed its item over a moment ago and says its last words.
        owners.leaving1 = { ...owners.plain1! }
        v2.kernel.outbox.enqueue('lines.archive', { topic: 'lines.archive', agent: 'claude', sessionId: 'leaving1' }, { delayMs: 30_000 })
        for (const sid of ['main1', 'plain1', 'worker1', 'leaving1']) sink!.sessionAlive(sid, false)
        await new Promise((r) => setTimeout(r, 30))
        expect(rt.scheduler.store.lineBySession('main1')?.kind).toBe('main')
        expect(rt.scheduler.store.lineBySession('plain1')?.kind).toBe('session')
        expect(rt.scheduler.store.lineBySession('worker1')).toBeNull()
        expect(rt.scheduler.store.lineBySession('leaving1')).toBeNull()
        expect(rt.usages.resolve({ kind: 'user' }, 'employee/E')).toBe(rt.scheduler.store.lineBySession('main1')!.id)
        // Keep-alives repeat: nothing new is opened.
        sink!.sessionAlive('main1', false)
        sink!.sessionAlive('plain1', true)
        await new Promise((r) => setTimeout(r, 30))
        expect(db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM work_lines').get()!.n).toBe(2)
    })
})

