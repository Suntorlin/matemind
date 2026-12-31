/**
 * Test kit of the desk: the real modules on an in-memory database, a fake runner, no paid API.
 * The memory module runs offline (apiKey null); a test scripts the judge when it needs one.
 */
import { Database } from 'bun:sqlite'
import { Hono } from 'hono'
import type { Actor, JudgeQuestion } from '@matemind/protocol/v2'
import { bootV2 } from '../boot'
import { eventsModule } from '../events/module'
import { inboxModule } from '../inbox/module'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { ScriptedJudge } from '../memory/judge'
import { createMemoryModule } from '../memory/module'
import { monitorModule } from '../monitor/module'
import { createDeskModule } from './module'
import { deskPorts } from './wiring'

/** The columns of the v1 reports table that the desk reads. */
const REPORTS_SQL = `
CREATE TABLE reports (id TEXT PRIMARY KEY, namespace TEXT NOT NULL DEFAULT 'default', session_id TEXT, task_id TEXT, title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'unknown', markdown TEXT NOT NULL DEFAULT '', metadata TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX idx_reports_namespace_updated ON reports(namespace, updated_at DESC);
CREATE INDEX idx_reports_session_namespace ON reports(session_id, namespace);`

export const DECIDE = (question: string, ...options: string[]) => ['```decide', question, ...options.map((o) => `- ${o}`), '```'].join('\n')

export async function deskApp(opts: { at?: number; gate?: 'on' | 'shadow' | 'off'; gateTimeoutMs?: number; judge?: (q: JudgeQuestion) => number; waitMs?: number; /** Most tests ask in a few words. */ hints?: boolean } = {}) {
    const db = new Database(':memory:')
    db.exec(REPORTS_SQL)
    const clock = new VirtualClock(opts.at ?? new Date(2026, 11, 22, 9, 0).getTime())
    const memory = createMemoryModule({ apiKey: null, renderDir: null })
    const app = await bootV2({ db, clock, modules: [eventsModule, inboxModule, memory, linesModule, monitorModule, createDeskModule(deskPorts(() => memory.service), { gate: opts.gate ?? 'on', gateTimeoutMs: opts.gateTimeoutMs, waitMs: opts.waitMs ?? 0, hints: opts.hints ?? false })] })
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    const { judge: script } = opts
    const judge = new ScriptedJudge((q) => { const p = script?.(q) ?? 0; return { yes: p, no: 1 - p } })
    if (script) app.kernel.judge = judge
    const runner = new FakeRunner()
    app.kernel.executors.register('claude', runner)
    const rt = getLinesRuntime(app.kernel)
    runner.presence = (id: string) => rt.presence.presence(id)
    const web = new Hono()
    app.router.mount(web)
    const s = rt.scheduler

    const http = async (method: string, path: string, body?: unknown) => {
        const res = await web.request(`/api/v2${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } })
        return { status: res.status, body: (await res.json().catch(() => null)) as any }
    }
    let seq = 0
    return {
        app, kernel: app.kernel, db, clock, runner, rt, s, http, judge, memory: memory.service!,
        rid: () => `r${++seq}`,
        /** An employee with a live main session. */
        async employee(id: string, name = id) {
            const session = runner.add()
            await rt.sessionOnline(session.id)
            const line = await rt.usages.ensureEmployeeMain(id, session.id, name)
            return { session, mainId: typeof line === 'string' ? line : (db.query("SELECT line_id FROM line_slots WHERE employee_id = ? AND slot_key = 'main'").get(id) as { line_id: string }).line_id }
        },
        /** An item (clone) under a main line, with a live busy session, so posted messages stay in the queue. */
        async item(mainId: string, title: string) {
            const { lineId } = await s.open({ kind: 'user' }, { kind: 'clone', requestId: `open-${++seq}`, parentId: mainId, upstream: 'user', title, brief: title, message: { text: title } } as never)
            await s.drain()
            const sessionId = s.line(lineId)!.current_session_id!
            rt.sessionBusy(sessionId)
            return { lineId: lineId as string, sessionId, actor: s.actorForSession(sessionId) as Actor }
        },
        /** report_create on a session; `deliver` also hands it over through line_deliver. */
        report(id: string, title: string, markdown: string, o: { sessionId?: string | null; at?: number } = {}) {
            const at = o.at ?? clock.now()
            db.query('INSERT INTO reports (id, session_id, title, markdown, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, o.sessionId ?? null, title, markdown, at, at)
        },
        asks: async () => (await http('GET', '/asks')).body.items as import('@matemind/protocol/v2').Ask[],
        queued: (lineId: string) => db.query("SELECT text, status FROM line_queue WHERE destination_line_id = ? ORDER BY rowid").all(lineId) as { text: string; status: string }[],
        /** The trial freeze: every main line is held. */
        freeze() {
            for (const { id } of db.query("SELECT id FROM work_lines WHERE kind = 'main'").all() as { id: string }[]) {
                db.query("INSERT INTO line_pause_holds (id, line_id, reason, by_actor, started_at) VALUES (?, ?, 'trial', 'user', ?)").run(`hold-${id}`, id, clock.now())
            }
        },
        thaw: () => db.query('UPDATE line_pause_holds SET released_at = ?').run(clock.now()),
    }
}
