/**
 * Reference hub for the drill framework. NOT production code.
 *
 * It implements the work-line injection protocol of the v3 plan (§2–§4) in the smallest form:
 * line_commands idempotency, line_queue with three relations, line_rounds as the execution gate,
 * CLI round ledger recovery table, pause holds over the ancestor chain, spawn_operations, deliveries.
 * Purpose: give the framework a target before the real v2 hub runs, and let mutants
 * (MATEMIND_REFHUB_BUG) prove that every invariant can fail.
 *
 * It exposes the same /__drill surface the real hub mounts under MATEMIND_DRILL=1 (hub/src/v2/drill).
 * Env: MATEMIND_DRILL_DIR, MATEMIND_DRILL_PORT, MATEMIND_DRILL_RUNNER_URL, MATEMIND_REFHUB_BUG
 */
import { Database } from 'bun:sqlite'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { appendJsonl } from '../lib/ledger'

const DIR = process.env.MATEMIND_DRILL_DIR!
const PORT = Number(process.env.MATEMIND_DRILL_PORT)
const RUNNER = process.env.MATEMIND_DRILL_RUNNER_URL!
const BUG = new Set((process.env.MATEMIND_REFHUB_BUG ?? '').split(',').filter(Boolean))

const RESEND_MS = 25_000
const MAX_SENDS = 3
const RUNNING_CHECK_MS = 10 * 60_000
const UNREACHABLE_BACKOFF_MS = 60_000

/* ------------------------------------------------------------------ clock */
const clockPath = `${DIR}/clock.json`
let NOW: number = existsSync(clockPath) ? JSON.parse(readFileSync(clockPath, 'utf8')).now : Date.UTC(2026, 11, 22, 0, 0, 0)
function setNow(v: number) {
    NOW = v
    writeFileSync(clockPath + '.tmp', JSON.stringify({ now: NOW }))
    renameSync(clockPath + '.tmp', clockPath)
}
const now = () => NOW

/* ------------------------------------------------------------- kill points */
const killpoints = new Map<string, { once: boolean }>()
function hook(name: string, phase: 'before_commit' | 'after_commit') {
    if (BUG.has('no-hooks')) return // mutant: the scheduler never calls the drill hooks
    const k = `${name}:${phase}`
    const kp = killpoints.get(k)
    if (!kp) return
    if (kp.once) killpoints.delete(k)
    console.log(`[refhub] killpoint ${k}`)
    appendJsonl(`${DIR}/ledgers/kills.jsonl`, { hook: k, pid: process.pid, at: Date.now() })
    process.kill(process.pid, 'SIGKILL')
}

/* ------------------------------------------------------------------- db */
const db = new Database(`${DIR}/refhub.db`, { create: true })
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;')
db.exec(`
CREATE TABLE IF NOT EXISTS work_lines (id TEXT PRIMARY KEY, kind TEXT NOT NULL, parent_id TEXT, root_id TEXT NOT NULL,
  current_session_id TEXT, status TEXT NOT NULL, machine_id TEXT, assignee_line_id TEXT, deadline_at INTEGER,
  timeout_notified_at INTEGER, ask_msg TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS line_bindings (line_id TEXT NOT NULL, session_id TEXT NOT NULL, version INTEGER NOT NULL,
  reason TEXT NOT NULL, bound_at INTEGER NOT NULL, unbound_at INTEGER, UNIQUE(line_id, version));
CREATE UNIQUE INDEX IF NOT EXISTS uq_bind_active ON line_bindings(line_id) WHERE unbound_at IS NULL;
CREATE TABLE IF NOT EXISTS line_commands (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, operation TEXT NOT NULL,
  request_id TEXT NOT NULL, result_json TEXT, created_at INTEGER NOT NULL, UNIQUE(actor_id, operation, request_id));
CREATE TABLE IF NOT EXISTS line_queue (id TEXT PRIMARY KEY, command_id TEXT NOT NULL, work_line_id TEXT NOT NULL,
  destination_line_id TEXT NOT NULL, control_line_id TEXT NOT NULL, sender_line_id TEXT, scope TEXT NOT NULL,
  thread TEXT, kind TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, round_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(command_id, destination_line_id));
CREATE TABLE IF NOT EXISTS line_rounds (id TEXT PRIMARY KEY, destination_line_id TEXT NOT NULL, session_id TEXT NOT NULL,
  binding_version INTEGER NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_id TEXT, lease_until INTEGER, outcome TEXT, created_at INTEGER NOT NULL, sent_at INTEGER, finished_at INTEGER);
CREATE TABLE IF NOT EXISTS line_pause_holds (id TEXT PRIMARY KEY, line_id TEXT NOT NULL, force INTEGER NOT NULL,
  started_at INTEGER NOT NULL, until_at INTEGER, released_at INTEGER);
CREATE TABLE IF NOT EXISTS spawn_operations (id TEXT PRIMARY KEY, line_id TEXT NOT NULL, attempt INTEGER NOT NULL,
  machine_id TEXT NOT NULL, status TEXT NOT NULL, session_id TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, command_id TEXT, line_id TEXT NOT NULL, to_line_id TEXT,
  kind TEXT NOT NULL, text TEXT NOT NULL, late INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
`)

// Execution gate in the schema. The no-gate mutant drops it too, so only the scenarios can catch a double round.
if (!BUG.has('no-gate')) {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uq_rounds_session ON line_rounds(session_id) WHERE status IN ('claimed','sent','running');
CREATE UNIQUE INDEX IF NOT EXISTS uq_rounds_dest ON line_rounds(destination_line_id) WHERE status IN ('claimed','sent','running');`)
}

/** Plan §3: an injected round with no evidence for this long is marked uncertain and the sender is told. */
const LOST_EXECUTOR_MS = 72 * 3600_000

let idSeq = 0
const nid = (p: string) => `${p}_${now().toString(36)}_${(++idSeq).toString(36)}_${Math.random().toString(36).slice(2, 7)}`
const one = <T = any>(sql: string, ...a: any[]) => db.query(sql).get(...a) as T | null
const all = <T = any>(sql: string, ...a: any[]) => db.query(sql).all(...a) as T[]
const run = (sql: string, ...a: any[]) => db.query(sql).run(...a)
function tx<T>(name: string, fn: () => T): T {
    const r = db.transaction(() => {
        const v = fn()
        hook(name, 'before_commit')
        return v
    })()
    hook(name, 'after_commit')
    return r
}

/* --------------------------------------------------------------- executor */
class Unreachable extends Error {}
class Gone extends Error {}
async function ex(path: string, body: unknown): Promise<any> {
    let r: Response
    try {
        r = await fetch(RUNNER + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    } catch {
        throw new Unreachable(path)
    }
    if (r.status === 410) throw new Gone(path)
    if (r.status >= 500) throw new Unreachable(path)
    return r.json()
}
const unreachableUntil = new Map<string, number>()

/* ------------------------------------------------------------------ model */
type Actor = { kind: 'line' | 'user' | 'system'; lineId?: string; sessionId?: string; bindingVersion?: number }
type Refusal = { ok: false; code: string; message: string }
const refuse = (code: string, message: string): Refusal => ({ ok: false, code, message })
const actorKey = (a: Actor) => (a.kind === 'line' ? `line:${a.lineId}` : a.kind)

function activeBinding(lineId: string) {
    return one<{ session_id: string; version: number }>('SELECT session_id, version FROM line_bindings WHERE line_id=? AND unbound_at IS NULL', lineId)
}
function checkBinding(a: Actor): Refusal | null {
    if (a.kind !== 'line') return null
    if (BUG.has('no-binding-check')) return null
    const b = activeBinding(a.lineId!)
    if (!b || b.session_id !== a.sessionId || b.version !== a.bindingVersion) return refuse('stale_binding', `binding moved for ${a.lineId}`)
    return null
}
function ancestors(lineId: string): string[] {
    const out: string[] = []
    let cur: string | null = lineId
    while (cur) {
        out.push(cur)
        cur = one<{ parent_id: string | null }>('SELECT parent_id FROM work_lines WHERE id=?', cur)?.parent_id ?? null
    }
    return out
}
function isPaused(lineId: string): boolean {
    if (BUG.has('pause-no-descendants')) return !!one('SELECT 1 FROM line_pause_holds WHERE line_id=? AND released_at IS NULL', lineId)
    const chain = ancestors(lineId)
    return !!one(`SELECT 1 FROM line_pause_holds WHERE released_at IS NULL AND line_id IN (${chain.map(() => '?').join(',')})`, ...chain)
}
/** Idempotency first (plan §3 step 1). Returns cached result or runs fn inside the same transaction. */
function command<T>(name: string, a: Actor, op: string, requestId: string, fn: (cmdId: string) => T): T {
    return tx(name, () => {
        const hit = one<{ result_json: string }>('SELECT result_json FROM line_commands WHERE actor_id=? AND operation=? AND request_id=?', actorKey(a), op, requestId)
        if (hit && !BUG.has('no-idempotency')) return JSON.parse(hit.result_json) as T
        const cmdId = nid('cmd')
        const res = fn(cmdId)
        if ((res as any)?.ok !== false)
            run('INSERT OR REPLACE INTO line_commands (id, actor_id, operation, request_id, result_json, created_at) VALUES (?,?,?,?,?,?)', cmdId, actorKey(a), op, requestId, JSON.stringify(res), now())
        return res
    })
}
function enqueue(cmdId: string, i: { work: string; dest: string; control: string; sender: string | null; kind: string; text: string; thread?: string | null }) {
    const id = nid('q')
    run(
        `INSERT INTO line_queue (id, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, thread, kind, text, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?)`,
        id, cmdId, i.work, i.dest, i.control, i.sender, `private:${i.dest}`, i.thread ?? null, i.kind, i.text, now(), now(),
    )
    return id
}
function insertLine(kind: string, parentId: string | null, extra: { machineId?: string; assignee?: string; deadlineAt?: number; askMsg?: string }) {
    const id = nid(kind)
    const root = parentId ? one<{ root_id: string }>('SELECT root_id FROM work_lines WHERE id=?', parentId)!.root_id : id
    const light = kind === 'ask' || kind === 'tell'
    run(
        `INSERT INTO work_lines (id, kind, parent_id, root_id, status, machine_id, assignee_line_id, deadline_at, ask_msg, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        id, kind, parentId, root, light ? 'running' : 'opening', extra.machineId ?? 'm1', extra.assignee ?? null, extra.deadlineAt ?? null, extra.askMsg ?? null, now(), now(),
    )
    if (!light) run(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, created_at) VALUES (?,?,1,?, 'requested', ?)`, nid('op'), id, extra.machineId ?? 'm1', now())
    return id
}
const marker = (text: string) => /\[m:([A-Za-z0-9_.-]+)\]/.exec(text)?.[1] ?? null

/* ------------------------------------------------------------ write paths */
const api = {
    bootstrapMain(b: { machineId?: string; requestId: string }) {
        return command('line.open', { kind: 'system' }, 'line_open', b.requestId, () => ({ ok: true, lineId: insertLine('main', null, { machineId: b.machineId }) }))
    },
    open(b: { actor: Actor; kind: string; parentId: string; brief: string; requestId: string; machineId?: string }) {
        return command('line.open', b.actor, 'line_open', b.requestId, (cmdId) => {
            const bad = checkBinding(b.actor)
            if (bad) return bad
            const lineId = insertLine(b.kind, b.parentId, { machineId: b.machineId })
            enqueue(cmdId, { work: lineId, dest: lineId, control: lineId, sender: b.parentId, kind: 'trigger', text: b.brief })
            return { ok: true, lineId }
        })
    },
    post(b: { actor: Actor; to: string; kind: 'message' | 'ask' | 'tell'; text: string; deadlineAt?: number; requestId: string }) {
        return command('line_queue.enqueue', b.actor, 'post', b.requestId, (cmdId) => {
            const bad = checkBinding(b.actor)
            if (bad) return bad
            const sender = b.actor.kind === 'line' ? b.actor.lineId! : null
            if (b.kind === 'ask') {
                const askLine = insertLine('ask', sender, { assignee: b.to, deadlineAt: b.deadlineAt, askMsg: marker(b.text) ?? undefined })
                const q = enqueue(cmdId, { work: askLine, dest: b.to, control: askLine, sender, kind: 'ask', text: b.text, thread: askLine })
                return { ok: true, queueIds: [q], lineId: askLine }
            }
            const q = enqueue(cmdId, { work: b.to, dest: b.to, control: b.to, sender, kind: b.kind, text: b.text })
            return { ok: true, queueIds: [q] }
        })
    },
    answer(b: { actor: Actor; thread: string; text: string; requestId: string }) {
        return command('delivery.write', b.actor, 'deliver', b.requestId, (cmdId) => {
            const bad = checkBinding(b.actor)
            if (bad) return bad
            const ask = one<any>('SELECT * FROM work_lines WHERE id=?', b.thread)
            if (!ask) return refuse('not_found', 'no ask')
            if (ask.assignee_line_id !== b.actor.lineId) return refuse('forbidden', 'only the assignee answers')
            const late = !!ask.timeout_notified_at
            const text = late ? `${b.text} [late]` : b.text
            const did = nid('dlv')
            run('INSERT INTO deliveries (id, command_id, line_id, to_line_id, kind, text, late, created_at) VALUES (?,?,?,?,?,?,?,?)', did, cmdId, ask.id, ask.parent_id, 'answer', text, late ? 1 : 0, now())
            if (ask.parent_id) enqueue(cmdId, { work: ask.id, dest: ask.parent_id, control: ask.parent_id, sender: b.actor.lineId!, kind: 'result', text, thread: ask.id })
            run(`UPDATE work_lines SET status='closed', updated_at=? WHERE id=?`, now(), ask.id)
            return { ok: true, deliveryId: did }
        })
    },
    deliver(b: { actor: Actor; lineId: string; kind: string; text: string; requestId: string }) {
        return command('delivery.write', b.actor, 'deliver', b.requestId, (cmdId) => {
            const bad = checkBinding(b.actor)
            if (bad) return bad
            if (b.actor.lineId !== b.lineId) return refuse('forbidden', 'deliver your own line')
            const line = one<any>('SELECT * FROM work_lines WHERE id=?', b.lineId)!
            const did = nid('dlv')
            run('INSERT INTO deliveries (id, command_id, line_id, to_line_id, kind, text, created_at) VALUES (?,?,?,?,?,?,?)', did, cmdId, line.id, line.parent_id, b.kind, b.text, now())
            if (line.parent_id) enqueue(cmdId, { work: line.id, dest: line.parent_id, control: line.parent_id, sender: line.id, kind: 'result', text: b.text, thread: line.id })
            run(`UPDATE work_lines SET status='delivered', updated_at=? WHERE id=?`, now(), line.id)
            return { ok: true, deliveryId: did }
        })
    },
    async pause(b: { actor: Actor; lineId: string; force?: boolean; untilAt?: number; requestId: string }) {
        const res = command('pause.hold', b.actor, 'pause', b.requestId, () => {
            const id = nid('hold')
            run('INSERT INTO line_pause_holds (id, line_id, force, started_at, until_at) VALUES (?,?,?,?,?)', id, b.lineId, b.force ? 1 : 0, now(), b.untilAt ?? null)
            return { ok: true, holdId: id }
        })
        if (b.force) {
            for (const r of all<any>(`SELECT * FROM line_rounds WHERE status IN ('sent','running')`)) {
                if (ancestors(r.destination_line_id).includes(b.lineId)) await ex('/abortRound', { sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version }).catch(() => {})
            }
        }
        return res
    },
    resume(b: { actor: Actor; holdId: string; requestId: string }) {
        return command('pause.release', b.actor, 'resume', b.requestId, () => releaseHold(b.holdId))
    },
}
function releaseHold(holdId: string) {
    const h = one<any>('SELECT * FROM line_pause_holds WHERE id=?', holdId)
    if (!h || h.released_at) return { ok: true, released: false, deadlineShiftMs: 0 }
    run('UPDATE line_pause_holds SET released_at=? WHERE id=?', now(), holdId)
    const shift = now() - h.started_at
    for (const l of all<any>('SELECT id FROM work_lines WHERE deadline_at IS NOT NULL AND timeout_notified_at IS NULL')) {
        if (ancestors(l.id).includes(h.line_id) && !isPaused(l.id)) run('UPDATE work_lines SET deadline_at=deadline_at+? WHERE id=?', shift, l.id)
    }
    return { ok: true, released: true, deadlineShiftMs: shift }
}

/* -------------------------------------------------------- executor events */
function onAck(b: { sessionId: string; roundId: string; bindingVersion: number; state: string }) {
    const r = one<any>('SELECT * FROM line_rounds WHERE id=? AND session_id=? AND binding_version=?', b.roundId, b.sessionId, b.bindingVersion)
    if (!r) return { ok: true, ignored: 'no match' }
    // mutant: a callback that beats the inject answer (round still claimed) is dropped (scenario 21c)
    if (BUG.has('claimed-ignores-callbacks') && r.status === 'claimed') return { ok: true, ignored: 'claimed' }
    if (b.state === 'done') return finishRound(r, 'success')
    if ((b.state === 'running' || b.state === 'received') && (r.status === 'sent' || r.status === 'claimed')) {
        tx('round.ack', () => {
            run(`UPDATE line_rounds SET status='running', lease_until=? WHERE id=?`, now() + RUNNING_CHECK_MS, r.id)
            run(`UPDATE line_queue SET status='running', updated_at=? WHERE round_id=? AND status='enqueued'`, now(), r.id)
        })
    }
    return { ok: true }
}
function onReady(b: { sessionId: string; roundId: string | null; bindingVersion: number; outcome: string }) {
    if (!b.roundId && !BUG.has('ready-no-round-match')) return { ok: true, ignored: 'human turn' }
    const r = BUG.has('ready-no-round-match')
        ? one<any>(`SELECT * FROM line_rounds WHERE session_id=? AND status IN ('sent','running') ORDER BY created_at DESC LIMIT 1`, b.sessionId)
        : one<any>('SELECT * FROM line_rounds WHERE id=? AND session_id=? AND binding_version=?', b.roundId, b.sessionId, b.bindingVersion)
    if (!r) return { ok: true, ignored: 'no match' }
    if (BUG.has('claimed-ignores-callbacks') && r.status === 'claimed') return { ok: true, ignored: 'claimed' }
    return finishRound(r, b.outcome)
}
function finishRound(r: any, outcome: string) {
    if (!['claimed', 'sent', 'running'].includes(r.status)) return { ok: true, ignored: `round ${r.status}` }
    return tx('round.complete', () => {
        if (outcome === 'success') {
            run(`UPDATE line_rounds SET status='completed', outcome='success', finished_at=? WHERE id=?`, now(), r.id)
            run(`UPDATE line_queue SET status='completed', updated_at=? WHERE round_id=? AND status IN ('enqueued','running')`, now(), r.id)
        } else if (outcome === 'aborted') {
            run(`UPDATE line_rounds SET status='aborted', outcome='aborted', finished_at=? WHERE id=?`, now(), r.id)
            run(`UPDATE line_queue SET status='pending', round_id=NULL, updated_at=? WHERE round_id=? AND status IN ('enqueued','running')`, now(), r.id)
        } else {
            run(`UPDATE line_rounds SET status='failed', outcome='failed', finished_at=? WHERE id=?`, now(), r.id)
            for (const q of all<any>(`SELECT * FROM line_queue WHERE round_id=? AND status IN ('enqueued','running')`, r.id)) {
                run(`UPDATE line_queue SET status='failed', updated_at=? WHERE id=?`, now(), q.id)
                notify(q, 'failed')
            }
        }
        return { ok: true }
    })
}
function notify(q: any, what: 'failed' | 'uncertain' | 'timeout') {
    const m = marker(q.text)
    if (!q.sender_line_id || !m) return
    enqueue(nid('cmd'), { work: q.work_line_id, dest: q.sender_line_id, control: q.sender_line_id, sender: null, kind: 'notice', text: `[${what}:${m}] about ${q.destination_line_id}` })
}
async function onReplaced(b: { from: string; to: string; reason: string; meta?: { refusedRoundId?: string; executedTools: boolean } }) {
    const line = one<any>('SELECT * FROM work_lines WHERE current_session_id=?', b.from)
    if (!line) return { ok: true, ignored: 'no line' }
    const active = one<any>(`SELECT * FROM line_rounds WHERE session_id=? AND status IN ('claimed','sent','running')`, b.from)
    let verdict: string | null = null
    if (active) {
        if (b.meta?.refusedRoundId === active.id) verdict = b.meta?.executedTools ? 'uncertain' : 'retry'
        else {
            const st = await ex('/queryRound', { sessionId: b.from, roundId: active.id }).catch(() => ({ state: 'unknown', executedTools: true }))
            verdict = st.state === 'done' ? 'completed' : st.state === 'unknown' ? 'retry' : st.executedTools ? 'uncertain' : 'retry'
        }
        if (BUG.has('replay-after-tools') && verdict === 'uncertain') verdict = 'retry'
    }
    return tx('binding.rebind', () => {
        const cur = activeBinding(line.id)
        const v = (cur?.version ?? 0) + 1
        run('UPDATE line_bindings SET unbound_at=? WHERE line_id=? AND unbound_at IS NULL', now(), line.id)
        run('INSERT INTO line_bindings (line_id, session_id, version, reason, bound_at) VALUES (?,?,?,?,?)', line.id, b.to, v, b.reason, now())
        run('UPDATE work_lines SET current_session_id=?, updated_at=? WHERE id=?', b.to, now(), line.id)
        if (active) {
            if (verdict === 'completed') {
                run(`UPDATE line_rounds SET status='completed', outcome='success', finished_at=? WHERE id=?`, now(), active.id)
                run(`UPDATE line_queue SET status='completed', updated_at=? WHERE round_id=? AND status IN ('enqueued','running')`, now(), active.id)
            } else if (verdict === 'retry') {
                run(`UPDATE line_rounds SET status='aborted', outcome='aborted', finished_at=? WHERE id=?`, now(), active.id)
                run(`UPDATE line_queue SET status='pending', round_id=NULL, updated_at=? WHERE round_id=? AND status IN ('enqueued','running')`, now(), active.id)
            } else {
                run(`UPDATE line_rounds SET status='uncertain', finished_at=? WHERE id=?`, now(), active.id)
                for (const q of all<any>(`SELECT * FROM line_queue WHERE round_id=? AND status IN ('enqueued','running')`, active.id)) {
                    run(`UPDATE line_queue SET status='uncertain', updated_at=? WHERE id=?`, now(), q.id)
                    notify(q, 'uncertain')
                }
            }
        }
        return { ok: true, version: v, verdict }
    })
}
async function onReconnect(b: { machineId: string; alive: { sessionId: string; lineId?: string }[] }) {
    unreachableUntil.clear()
    const aliveIds = new Set(b.alive.map((a) => a.sessionId))
    const bound = new Set(all<any>('SELECT current_session_id FROM work_lines WHERE current_session_id IS NOT NULL').map((x) => x.current_session_id))
    for (const a of b.alive) if (!bound.has(a.sessionId)) await ex('/archive', { sessionId: a.sessionId }).catch(() => {})
    // Lines on this machine whose session is not alive any more (the CLI crashed): settle its rounds
    // by the ledger evidence, then rebind the line to a fresh session.
    for (const line of all<any>(`SELECT * FROM work_lines WHERE machine_id=? AND current_session_id IS NOT NULL AND status NOT IN ('closed','failed')`, b.machineId)) {
        if (aliveIds.has(line.current_session_id)) continue
        await settleLostSession(line.current_session_id)
        tx('binding.rebind', () => {
            run('UPDATE line_bindings SET unbound_at=? WHERE line_id=? AND unbound_at IS NULL', now(), line.id)
            run('UPDATE work_lines SET current_session_id=NULL, updated_at=? WHERE id=?', now(), line.id)
            const n = (one<{ n: number }>('SELECT max(attempt) n FROM spawn_operations WHERE line_id=?', line.id)?.n ?? 0) + 1
            run(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, created_at) VALUES (?,?,?,?, 'requested', ?)`, nid('op'), line.id, n, line.machine_id, now())
        })
    }
    await reconcileRounds()
    return { ok: true, alive: aliveIds.size }
}

/* ------------------------------------------------------------------- tick */
async function reconcileRounds(all_ = true) {
    for (const r of all<any>(`SELECT * FROM line_rounds WHERE status IN ('claimed','sent','running')`)) {
        // mutant: a round left claimed (inject happened, `sent` never written) is never looked at again
        if (BUG.has('claimed-stuck') && r.status === 'claimed') continue
        if (!all_ && r.status === 'sent' && (r.lease_until ?? 0) > now()) continue
        let st: { state: string; executedTools?: boolean }
        try {
            st = await ex('/queryRound', { sessionId: r.session_id, roundId: r.id })
        } catch (e) {
            if (e instanceof Gone) st = { state: 'gone' }
            else if (r.status !== 'claimed' && now() - (r.sent_at ?? r.created_at) >= LOST_EXECUTOR_MS) st = { state: 'gone' }
            else continue // unreachable: keep waiting, never expire before the 72 h fallback
        }
        if (st.state === 'gone') {
            if (r.status === 'claimed') finishRound(r, 'aborted') // never injected: back to pending
            else markUncertain(r) // executor lost with the round in flight: do not replay
            continue
        }
        if (st.state === 'done') finishRound(r, 'success')
        else if (st.state === 'failed') finishRound(r, 'failed')
        else if (st.state === 'running' || st.state === 'received') {
            if (r.status !== 'running') onAck({ sessionId: r.session_id, roundId: r.id, bindingVersion: r.binding_version, state: 'running' })
        } else if (st.state === 'unknown') {
            if (r.status === 'claimed' || r.attempts < MAX_SENDS) await sendRound(r.id)
            else finishRound(r, 'aborted')
        }
    }
}
/** Plan §3 recovery table for a session that is gone: done → completed; never started → back to pending; started → uncertain. */
async function settleLostSession(sessionId: string) {
    for (const r of all<any>(`SELECT * FROM line_rounds WHERE session_id=? AND status IN ('claimed','sent','running')`, sessionId)) {
        const st = await ex('/queryRound', { sessionId, roundId: r.id }).catch(() => ({ state: 'unknown', executedTools: true }))
        if (st.state === 'done') finishRound(r, 'success')
        else if (st.state === 'unknown' || (st.state === 'received' && !st.executedTools)) finishRound(r, 'aborted')
        else if (st.state === 'failed') finishRound(r, 'failed')
        else markUncertain(r)
    }
}
function markUncertain(r: any) {
    tx('round.complete', () => {
        run(`UPDATE line_rounds SET status='uncertain', finished_at=? WHERE id=?`, now(), r.id)
        for (const q of all<any>(`SELECT * FROM line_queue WHERE round_id=? AND status IN ('enqueued','running')`, r.id)) {
            run(`UPDATE line_queue SET status='uncertain', updated_at=? WHERE id=?`, now(), q.id)
            notify(q, 'uncertain')
        }
    })
}
async function sendRound(roundId: string) {
    const r = one<any>('SELECT * FROM line_rounds WHERE id=?', roundId)!
    const items = all<any>(`SELECT * FROM line_queue WHERE round_id=? ORDER BY created_at`, roundId)
    const attemptId = nid('att')
    try {
        await ex('/inject', {
            sessionId: r.session_id,
            round: {
                roundId: r.id,
                attemptId,
                bindingVersion: r.binding_version,
                items: items.map((q) => ({ queueId: q.id, workLineId: q.work_line_id, kind: q.kind, thread: q.thread ?? undefined, text: q.text })),
            },
        })
    } catch (e) {
        if (r.status === 'claimed' || BUG.has('drop-on-unreachable')) {
            tx('round.abort', () => {
                run(`UPDATE line_rounds SET status='aborted', outcome='unreachable', finished_at=? WHERE id=?`, now(), r.id)
                run(`UPDATE line_queue SET status=?, round_id=NULL, updated_at=? WHERE round_id=?`, BUG.has('drop-on-unreachable') ? 'failed' : 'pending', now(), r.id)
            })
        }
        unreachableUntil.set(r.session_id, now() + UNREACHABLE_BACKOFF_MS)
        return
    }
    tx('round.send', () => {
        const cur = one<any>('SELECT status FROM line_rounds WHERE id=?', r.id)!
        if (cur.status === 'claimed' || cur.status === 'sent')
            run(`UPDATE line_rounds SET status='sent', attempts=attempts+1, last_attempt_id=?, sent_at=?, lease_until=? WHERE id=?`, attemptId, now(), now() + RESEND_MS, r.id)
    })
}
async function tick() {
    const report = { claimed: 0, spawned: 0, notices: 0, resumed: 0 }
    // auto-resume holds
    for (const h of all<any>('SELECT id FROM line_pause_holds WHERE released_at IS NULL AND until_at IS NOT NULL AND until_at<=?', now())) {
        tx('pause.release', () => releaseHold(h.id))
        report.resumed++
    }
    // ask deadlines: notice only, line status unchanged
    for (const l of all<any>(`SELECT * FROM work_lines WHERE kind='ask' AND status='running' AND deadline_at IS NOT NULL AND deadline_at<=? AND timeout_notified_at IS NULL`, now())) {
        if (isPaused(l.id)) continue
        tx('ask.timeout', () => {
            run('UPDATE work_lines SET timeout_notified_at=? WHERE id=?', now(), l.id)
            if (l.parent_id && l.ask_msg) enqueue(nid('cmd'), { work: l.id, dest: l.parent_id, control: l.parent_id, sender: null, kind: 'notice', text: `[timeout:${l.ask_msg}] no answer yet from ${l.assignee_line_id}` })
            if (BUG.has('ask-timeout-cancels')) run(`UPDATE line_queue SET status='canceled' WHERE work_line_id=? AND status='pending'`, l.id)
        })
        report.notices++
    }
    // spawn
    for (const op of all<any>(`SELECT * FROM spawn_operations WHERE status IN ('requested','started')`)) {
        const line = one<any>('SELECT * FROM work_lines WHERE id=?', op.line_id)!
        if (isPaused(line.id) && !BUG.has('spawn-ignores-pause')) continue
        let sid: string
        try {
            sid = (await ex('/spawn', { operationId: op.id, lineId: op.line_id, attempt: op.attempt, placement: { machineId: op.machine_id, agent: 'drill' } })).sessionId
        } catch {
            continue
        }
        tx('spawn.bind', () => {
            run(`UPDATE spawn_operations SET status='bound', session_id=? WHERE id=?`, sid, op.id)
            const v = (one<{ v: number }>('SELECT max(version) v FROM line_bindings WHERE line_id=?', line.id)?.v ?? 0) + 1
            run('INSERT INTO line_bindings (line_id, session_id, version, reason, bound_at) VALUES (?,?,?,?,?)', line.id, sid, v, v === 1 ? 'open' : 'wake', now())
            run(`UPDATE work_lines SET current_session_id=?, status=CASE WHEN status='opening' THEN 'running' ELSE status END, updated_at=? WHERE id=?`, sid, now(), line.id)
        })
        report.spawned++
    }
    // lease checks on sent / running rounds
    for (const r of all<any>(`SELECT * FROM line_rounds WHERE status IN ('sent','running') AND lease_until<=?`, now())) {
        if (r.status === 'sent' && r.attempts < MAX_SENDS) await sendRound(r.id)
        else await reconcileRounds(false)
    }
    // claim
    const dests = all<any>(`SELECT DISTINCT destination_line_id AS d FROM line_queue WHERE status='pending'`)
    for (const { d } of dests) {
        const line = one<any>('SELECT * FROM work_lines WHERE id=?', d)
        if (!line?.current_session_id) continue
        const sid = line.current_session_id as string
        if ((unreachableUntil.get(sid) ?? 0) > now()) continue
        const b = activeBinding(d)
        if (!b) continue
        if (one(`SELECT 1 FROM line_rounds WHERE (session_id=? OR destination_line_id=?) AND status IN ('claimed','sent','running')`, sid, d) && !BUG.has('no-gate')) continue
        const pend = all<any>(`SELECT * FROM line_queue WHERE destination_line_id=? AND status='pending' ORDER BY created_at, id`, d).filter(
            (q) => !isPaused(q.control_line_id) && !isPaused(q.destination_line_id),
        )
        if (pend.length === 0) continue
        const scope = pend[0].scope
        const batch = pend.filter((q) => q.scope === scope)
        const rid = nid('r')
        try {
            tx('round.claim', () => {
                run(`INSERT INTO line_rounds (id, destination_line_id, session_id, binding_version, scope, status, lease_until, created_at) VALUES (?,?,?,?,?, 'claimed', ?, ?)`, rid, d, sid, b.version, scope, now() + RESEND_MS, now())
                for (const q of batch) run(`UPDATE line_queue SET status='enqueued', round_id=?, updated_at=? WHERE id=? AND status='pending'`, rid, now(), q.id)
            })
        } catch {
            continue // gate index refused
        }
        report.claimed++
        await sendRound(rid)
    }
    return report
}

/* ------------------------------------------------------------------ state */
function snapshot() {
    return {
        now: now(),
        lines: all<any>('SELECT id, kind, parent_id, status, current_session_id, deadline_at, timeout_notified_at FROM work_lines'),
        bindings: all<any>('SELECT * FROM line_bindings WHERE unbound_at IS NULL'),
        activeRounds: all<any>(`SELECT * FROM line_rounds WHERE status IN ('claimed','sent','running')`),
        uncertainRounds: all<any>(`SELECT * FROM line_rounds WHERE status='uncertain'`),
        openQueue: all<any>(`SELECT id, destination_line_id, control_line_id, kind, status, text FROM line_queue WHERE status IN ('pending','enqueued','running')`).map((q) => ({
            ...q,
            paused: isPaused(q.control_line_id) || isPaused(q.destination_line_id),
        })),
        activeHolds: all<any>('SELECT * FROM line_pause_holds WHERE released_at IS NULL'),
        openSpawns: all<any>(`SELECT * FROM spawn_operations WHERE status IN ('requested','started')`),
        deliveries: all<any>('SELECT id, line_id, to_line_id, kind, late FROM deliveries'),
        roundItems: all<any>(`SELECT q.round_id, r.status AS round_status, r.scope AS round_scope, q.id AS queue_id, q.scope, NULL AS reply_target,
                                     q.destination_line_id, q.status, substr(q.text, 1, 80) AS text
                              FROM line_queue q JOIN line_rounds r ON r.id = q.round_id ORDER BY r.created_at, q.created_at`),
    }
}

/* ----------------------------------------------------------------- server */
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
let ready = false
Bun.serve({
    port: PORT,
    hostname: '127.0.0.1',
    async fetch(req) {
        const p = new URL(req.url).pathname
        const b: any = req.method === 'POST' ? await req.json().catch(() => ({})) : {}
        if (!ready && p !== '/__drill/health') return json({ error: 'starting' }, 503)
        try {
            switch (p) {
                case '/__drill/health':
                    return json({ ok: ready, pid: process.pid, impl: 'refhub', bugs: [...BUG] })
                case '/__drill/clock':
                    return json({ now: now() })
                case '/__drill/clock/advance':
                    setNow(now() + Number(b.ms))
                    return json({ now: now() })
                case '/__drill/tick':
                    return json(await tick())
                case '/__drill/recover':
                    await reconcileRounds()
                    return json({ ok: true })
                case '/__drill/machine':
                    return json({ ok: true }) // refhub has no monitor; nothing reads machine state
                case '/__drill/killpoint':
                    killpoints.set(`${b.name}:${b.when}`, { once: b.once !== false })
                    return json({ ok: true })
                case '/__drill/state':
                    return json(snapshot())
                case '/__drill/executor/ack':
                    return json(onAck(b))
                case '/__drill/executor/ready':
                    return json(onReady(b))
                case '/__drill/executor/replaced':
                    return json(await onReplaced(b))
                case '/__drill/executor/reconnect':
                    return json(await onReconnect(b))
                case '/__drill/api/bootstrap_main':
                    return json(api.bootstrapMain(b))
                case '/__drill/api/open':
                    return json(api.open(b))
                case '/__drill/api/post':
                    return json(api.post(b))
                case '/__drill/api/answer':
                    return json(api.answer(b))
                case '/__drill/api/deliver':
                    return json(api.deliver(b))
                case '/__drill/api/pause':
                    return json(await api.pause(b))
                case '/__drill/api/resume':
                    return json(api.resume(b))
                case '/__drill/api/line':
                    return json({ line: one('SELECT * FROM work_lines WHERE id=?', b.lineId), binding: activeBinding(b.lineId) })
            }
        } catch (e) {
            console.error('[refhub] error', p, e)
            return json({ error: String(e) }, 500)
        }
        return json({ error: 'not found' }, 404)
    },
})
// startup recovery (plan §3 recovery table), then accept traffic
await reconcileRounds().catch((e) => console.error('[refhub] recover failed', e))
ready = true
console.log(`refhub ready ${PORT} pid ${process.pid}`)
