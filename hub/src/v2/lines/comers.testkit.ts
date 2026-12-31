/** A hub, a runner that gives up on starts, and sessions that come online by themselves (lateStart.test.ts, released.test.ts). */
import { Database } from 'bun:sqlite'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { connectLinesToV1, type V1SyncEngineLike } from './executors/connectV1'
import type { SessionStart } from './lateStart'
import { getLinesRuntime, linesModule } from './module'
import type { SaidInSession } from './released'

export const NOW = Date.UTC(2026, 0, 1, 3, 30), USER = { kind: 'user' } as const
export const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms))
export const timeout = (pid: number) => `account-1: Error: operation has timed out; account-2: Session webhook timeout for PID ${pid}`

/** A hub whose runner gives up on the starts in `answers`, one after the other. */
export async function world(answers: ({ type: 'error'; message: string } | { type: 'success'; sessionId: string })[]) {
    const db = new Database(':memory:'), clock = new VirtualClock(NOW)
    const v2 = await bootV2({ db, clock, modules: [linesModule] })
    db.query(`INSERT OR IGNORE INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    let sink: Parameters<V1SyncEngineLike['setRoundSink']>[0] = null, spawns = 0
    const sent: { sessionId: string; source?: string; text: string }[] = [], archived: string[] = [], said: Record<string, SaidInSession[]> = {}, starts: Record<string, SessionStart> = {}
    const engine: V1SyncEngineLike = {
        spawnSession: async () => answers[spawns++] ?? { type: 'error', message: 'no more answers' },
        sendMessage: async (sessionId, p) => void sent.push({ sessionId, source: p.meta?.source as string | undefined, text: p.text }),
        roundRpc: async () => null,
        archiveSession: async (sid) => void archived.push(sid),
        sessionExists: () => true,
        defaultPlacement: () => ({ machineId: 'vm', directory: '/w' }),
        setRoundSink: (s) => (sink = s),
        setV2FactSink: () => {},
        setLineIdentity: async () => {},
        v2SessionOwner: (sid) => (starts[sid] ? { active: true, archived: archived.includes(sid), employeeId: null, isMain: false, title: null } : null),
        v2SessionStart: (sid) => starts[sid] ?? null,
        v2SaidSince: (sid, since) => (said[sid] ?? []).filter((w) => w.at > since),
        v2Employees: () => [],
        isGroupMember: () => false,
        setGroupMentionRouter: () => {},
        addGroupMessage: async () => {},
    }
    connectLinesToV1(v2.kernel, engine, { adoptDelayMs: 5 })
    const rt = getLinesRuntime(v2.kernel), s = rt.scheduler
    const open = async () => (await s.open(USER, { kind: 'clone', requestId: 'c1', parentId: null, upstream: 'user', title: '写周报', brief: '写周报', message: { text: '写周报' } })).lineId
    return {
        db, clock, s, rt, said, sent, archived, open, end: async (sid: string) => { sink!.sessionEnded(sid); await tick(); }, spawns: () => spawns,
        settle: async () => { await s.drain(); await tick(); await s.drain() },
        /** A session comes online. */
        come: async (sid: string, pid: number | null, more: Partial<SessionStart> = {}) => {
            starts[sid] = { machineId: 'vm', pid, byRunner: true, createdAt: clock.now(), empty: true, ...more }
            sink!.sessionAlive(sid, false)
            await tick(); await s.drain()
        },
        items: () => db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM work_lines WHERE kind = 'session'`).get()!.n,
        ended: () => db.query<{ sid: string }, []>(`SELECT json_extract(payload, '$.sessionId') AS sid FROM outbox WHERE topic = 'lines.archive'`).all().map((r) => r.sid),
        ops: () => db.query<{ status: string; session_id: string | null }, []>('SELECT status, session_id FROM spawn_operations ORDER BY attempt').all(),
    }
}
