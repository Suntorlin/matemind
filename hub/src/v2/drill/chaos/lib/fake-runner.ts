/**
 * Fake runner: a separate process that plays the runner and every CLI session.
 * It survives hub kill -9. Each session keeps an on-disk round ledger (the CLI round ledger of plan §3).
 * It never acts on its own timers: the controller drives it with POST /__ctl/step, so runs are deterministic.
 *
 * Hub → runner (ExecutorPort over HTTP): /spawn /listAlive /inject /queryRound /abortRound /archive
 * Runner → hub (outbox, retried each step): /__drill/executor/{ack,ready,replaced,reconnect} and session API calls.
 *
 * Usage: bun fake-runner.ts <port> <dir> <hubUrl>
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { appendJsonl } from './ledger'
import type { InjectRound, RoundItem, RoundLedgerState, SessionMode } from './types'
import { parseMarkers, replyMarker } from './types'

const [portArg, dir, hubUrlArg] = process.argv.slice(2)
if (!portArg || !dir || !hubUrlArg) throw new Error('usage: fake-runner <port> <dir> <hubUrl>')
const port = Number(portArg)
let hubUrl = hubUrlArg
mkdirSync(`${dir}/ledgers`, { recursive: true })

interface LedgerRow {
    state: RoundLedgerState | 'aborted'
    bindingVersion: number
    attempts: string[]
    items: RoundItem[]
    sideEffectsDone: boolean
}
interface FakeSession {
    id: string
    lineId: string
    machineId: string
    operationId?: string
    alive: boolean
    archived: boolean
    online: boolean
    mode: SessionMode
    ledger: Record<string, LedgerRow>
    work: string[] // round ids in arrival order
    gen: number
}
interface OutMsg {
    seq: number
    path: string
    body: unknown
    tag: string
}
interface State {
    sessions: Record<string, FakeSession>
    ops: Record<string, string> // operationId -> sessionId
    machinesOffline: string[]
    outbox: OutMsg[]
    seq: number
    now: number
    holdOutbox: boolean
    /** Message markers whose injects are lost on the way (scenario 21d). */
    dropInject?: string[]
    /** Message markers whose injects are accepted (200) but never reach the ledger (scenario 21e). */
    swallowInject?: string[]
    /** When true, ready callbacks for rounds leave executedTools out ("don't know", contract .26.13). */
    omitExecutedTools?: boolean
    /** roundId → marker, for swallowed rounds (so queryRound can fail for them). */
    swallowedRounds?: Record<string, string>
    /** Markers whose swallowed rounds cannot be looked up: queryRound answers 503 while the session stays online (21f). */
    failQuery?: string[]
}

const statePath = `${dir}/runner-state.json`
let S: State = existsSync(statePath)
    ? JSON.parse(readFileSync(statePath, 'utf8'))
    : { sessions: {}, ops: {}, machinesOffline: [], outbox: [], seq: 0, now: 0, holdOutbox: false }
function save() {
    writeFileSync(statePath + '.tmp', JSON.stringify(S))
    renameSync(statePath + '.tmp', statePath)
}
const execPath = `${dir}/ledgers/exec.jsonl`
const observedPath = `${dir}/ledgers/observed.jsonl`

function reachable(s: FakeSession) {
    return s.alive && !s.archived && s.online && !S.machinesOffline.includes(s.machineId)
}
function newSession(lineId: string, machineId: string, operationId?: string): FakeSession {
    S.seq++
    const id = `s${S.seq}-${lineId.slice(0, 18)}`
    const s: FakeSession = { id, lineId, machineId, operationId, alive: true, archived: false, online: true, mode: 'normal', ledger: {}, work: [], gen: 0 }
    S.sessions[id] = s
    return s
}
/**
 * hold-inject-return: /inject writes the ledger as usual but its HTTP answer waits until released, so the hub
 * sits in `claimed` while the CLI's ack and ready reach it first. In memory: a runner restart drops it.
 */
let holdInjectReturn = false
let injectWaiters: (() => void)[] = []

/** executedTools for a ready: left out when the controller asks for "don't know". */
function et(v: boolean): { executedTools?: boolean } {
    return S.omitExecutedTools ? {} : { executedTools: v }
}

function out(path: string, body: unknown, tag: string) {
    S.seq++
    S.outbox.push({ seq: S.seq, path, body, tag })
}
function exec(ev: string, s: FakeSession, roundId: string, attemptId: string, item: RoundItem) {
    for (const msg of parseMarkers(item.text).m) {
        appendJsonl(execPath, { t: S.now, ev, msg, recipient: s.lineId, sessionId: s.id, roundId, attemptId })
    }
}

async function flushOutbox(): Promise<{ sent: number; failed: number }> {
    let sent = 0
    let failed = 0
    if (S.holdOutbox) return { sent, failed: S.outbox.length }
    const keep: OutMsg[] = []
    for (const m of S.outbox) {
        if (keep.length > 0) {
            keep.push(m) // keep order: once one fails, hold the rest
            continue
        }
        try {
            const r = await fetch(hubUrl + m.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m.body) })
            if (r.status >= 500) throw new Error(`hub ${r.status}`)
            const reply = (await r.json().catch(() => null)) as { ok?: boolean } | null
            // every callback and its answer, for debugging; refusals are what scenarios usually need
            appendJsonl(`${dir}/ledgers/callbacks.jsonl`, { t: S.now, tag: m.tag, path: m.path, ok: reply?.ok !== false, reply })
            sent++
        } catch {
            failed++
            keep.push(m)
        }
    }
    S.outbox = keep
    save()
    return { sent, failed }
}

function actorOf(s: FakeSession, row: LedgerRow) {
    return { kind: 'line', lineId: s.lineId, sessionId: s.id, bindingVersion: row.bindingVersion }
}

/** One deterministic step: each reachable session advances its head round by one phase. */
function stepSessions(): string[] {
    const did: string[] = []
    for (const s of Object.values(S.sessions).sort((a, b) => a.id.localeCompare(b.id))) {
        if (!reachable(s)) continue
        const rid = s.work[0]
        if (!rid) continue
        const row = s.ledger[rid]!
        const attemptId = row.attempts[row.attempts.length - 1] ?? ''
        if (row.state === 'received') {
            if (s.mode === 'quota_refuse') {
                for (const it of row.items) exec('refused', s, rid, attemptId, it)
                row.state = 'failed'
                s.work.shift()
                switchAccount(s, rid, false)
                did.push(`${s.id}:quota_refuse:${rid}`)
                continue
            }
            row.state = 'running'
            out('/__drill/executor/ack', { sessionId: s.id, roundId: rid, bindingVersion: row.bindingVersion, state: 'running' }, `ack:${rid}`)
            for (const it of row.items) {
                exec('start', s, rid, attemptId, it)
                appendJsonl(observedPath, { t: S.now, sessionId: s.id, lineId: s.lineId, item: it })
            }
            if (!row.sideEffectsDone) {
                for (const it of row.items) if (sideEffect(s, row, rid, attemptId, it)) row.sideEffectsDone = true
            }
            did.push(`${s.id}:run:${rid}`)
            if (s.mode === 'quota_after_tools') {
                // a tool ran (external side effect), then the account hit its limit
                if (!row.sideEffectsDone) for (const it of row.items) exec('side_effect', s, rid, attemptId, it)
                row.sideEffectsDone = true
                row.state = 'failed'
                s.work.shift()
                switchAccount(s, rid, true)
                did.push(`${s.id}:quota_after_tools:${rid}`)
            }
            continue
        }
        if (row.state === 'running') {
            if (s.mode === 'hang') continue
            for (const it of row.items) exec('end', s, rid, attemptId, it)
            row.state = 'done'
            s.work.shift()
            S.seq++
            out(
                '/__drill/executor/ready',
                { sessionId: s.id, roundId: rid, bindingVersion: row.bindingVersion, outcome: 'success', turnMessageId: `turn-${S.seq}`, ...et(true) },
                `ready:${rid}`,
            )
            did.push(`${s.id}:done:${rid}`)
            continue
        }
        s.work.shift() // aborted / failed rows leave the work list
    }
    save()
    return did
}

/**
 * What a session does with an item. Intent is marked in the text by the drill client ([ask], [brief]),
 * so the runner does not depend on how the hub labels item kinds.
 */
function sideEffect(s: FakeSession, row: LedgerRow, rid: string, attemptId: string, it: RoundItem): boolean {
    const marks = parseMarkers(it.text)
    let did = false
    for (const msg of marks.m) {
        const isAsk = it.text.includes('[ask]')
        const isBrief = it.text.includes('[brief]')
        const group = /^group:([^/]+)/.exec(it.replyTarget ?? '')?.[1]
        if (group && it.text.includes('[reply]')) {
            // answer into the group the message came from; the hub's mirror log shows where it landed
            did = true
            exec('side_effect', s, rid, attemptId, it)
            out(
                '/__drill/api/group/say',
                { actor: actorOf(s, row), groupId: group, text: `${replyMarker(msg)} [by:${s.lineId}] reply`, requestId: `grp-${msg}-${s.lineId.slice(0, 8)}` },
                `group:${msg}`,
            )
        } else if (isAsk) {
            did = true
            exec('side_effect', s, rid, attemptId, it)
            const thread = it.thread ?? it.workLineId
            out(
                '/__drill/api/answer',
                { actor: actorOf(s, row), thread, text: `${replyMarker(msg)} [by:${s.lineId}] answer`, requestId: `ans-${msg}` },
                `answer:${msg}`,
            )
        } else if (isBrief) {
            did = true
            exec('side_effect', s, rid, attemptId, it)
            out(
                '/__drill/api/deliver',
                { actor: actorOf(s, row), lineId: s.lineId, kind: 'result', text: `${replyMarker(msg)} [by:${s.lineId}] done`, requestId: `dlv-${msg}` },
                `deliver:${msg}`,
            )
        }
    }
    return did
}

function switchAccount(s: FakeSession, refusedRoundId: string | null, executedTools: boolean) {
    const n = newSession(s.lineId, s.machineId)
    n.mode = 'normal'
    s.alive = false
    out(
        '/__drill/executor/replaced',
        refusedRoundId
            ? { from: s.id, to: n.id, reason: 'account', meta: { refusedRoundId, executedTools, quota: true } }
            : { from: s.id, to: n.id, reason: 'account' },
        `replaced:${s.id}`,
    )
    return n
}

/** Manual account switch. graceful: the running round finishes first (ready), then the session is replaced. */
function manualSwitch(s: FakeSession, graceful: boolean) {
    const rid = s.work[0]
    if (graceful && rid) {
        const row = s.ledger[rid]!
        const attemptId = row.attempts[row.attempts.length - 1] ?? ''
        if (row.state === 'running') {
            for (const it of row.items) exec('end', s, rid, attemptId, it)
            row.state = 'done'
            s.work.shift()
            S.seq++
            out(
                '/__drill/executor/ready',
                { sessionId: s.id, roundId: rid, bindingVersion: row.bindingVersion, outcome: 'success', turnMessageId: `turn-${S.seq}`, ...et(row.sideEffectsDone) },
                `ready:${rid}`,
            )
        }
    }
    return switchAccount(s, null, false)
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(req) {
        const url = new URL(req.url)
        const p = url.pathname
        const body: any = req.method === 'POST' ? await req.json().catch(() => ({})) : {}
        // ---------------- hub → runner (ExecutorPort)
        if (p === '/spawn') {
            const existing = S.ops[body.operationId]
            if (existing) return json({ sessionId: existing, reused: true })
            const machineId = body.placement?.machineId ?? 'm1'
            if (S.machinesOffline.includes(machineId)) return json({ error: 'unreachable' }, 503)
            const s = newSession(body.lineId, machineId, body.operationId)
            S.ops[body.operationId] = s.id
            save()
            return json({ sessionId: s.id })
        }
        if (p === '/listAlive') {
            const alive = Object.values(S.sessions)
                .filter((s) => s.alive && !s.archived && s.machineId === body.machineId)
                .map((s) => ({ sessionId: s.id, operationId: s.operationId, lineId: s.lineId }))
            return json({ alive })
        }
        if (p === '/inject') {
            const s = S.sessions[body.sessionId]
            if (!s || !s.alive || s.archived) return json({ error: 'gone' }, 410)
            if (!reachable(s)) return json({ error: 'unreachable' }, 503)
            const r = body.round as InjectRound
            // drop-inject: this round never gets through (the RPC fails, the session stays online, the ledger stays unknown)
            if ((S.dropInject ?? []).some((m) => r.items.some((it) => parseMarkers(it.text).m.includes(m)))) {
                appendJsonl(`${dir}/ledgers/dropped.jsonl`, { t: S.now, sessionId: s.id, roundId: r.roundId, attemptId: r.attemptId })
                return json({ error: 'inject lost' }, 503)
            }
            // swallow-inject: accepted (200) but lost before the CLI wrote its ledger; the session stays online
            const swallowed = (S.swallowInject ?? []).find((m) => r.items.some((it) => parseMarkers(it.text).m.includes(m)))
            if (swallowed) {
                S.swallowedRounds = { ...(S.swallowedRounds ?? {}), [r.roundId]: swallowed }
                save()
                appendJsonl(`${dir}/ledgers/dropped.jsonl`, { t: S.now, sessionId: s.id, roundId: r.roundId, attemptId: r.attemptId, swallowed: true })
                return json({ ok: true })
            }
            const row = s.ledger[r.roundId]
            if (row) {
                row.attempts.push(r.attemptId)
                const st = row.state
                if (st === 'received' || st === 'running' || st === 'done')
                    out('/__drill/executor/ack', { sessionId: s.id, roundId: r.roundId, bindingVersion: row.bindingVersion, state: st }, `ack-repeat:${r.roundId}`)
                save()
                return json({ ok: true, repeat: true, state: st })
            }
            // execution gate seen from the CLI: a new round while another one is still open in this session
            const busy = s.work.some((w) => s.ledger[w] && (s.ledger[w]!.state === 'received' || s.ledger[w]!.state === 'running'))
            if (busy) for (const it of r.items) exec('overlap', s, r.roundId, r.attemptId, it)
            s.ledger[r.roundId] = { state: 'received', bindingVersion: r.bindingVersion, attempts: [r.attemptId], items: r.items, sideEffectsDone: false }
            s.work.push(r.roundId)
            for (const it of r.items) exec('received', s, r.roundId, r.attemptId, it)
            save()
            if (holdInjectReturn) await new Promise<void>((res) => injectWaiters.push(res))
            return json({ ok: true })
        }
        if (p === '/queryRound') {
            const s = S.sessions[body.sessionId]
            if (!s) return json({ error: 'gone' }, 410)
            // machine down, or session alive but disconnected: nobody can read the ledger
            if (S.machinesOffline.includes(s.machineId) || (s.alive && s.online === false)) return json({ error: 'unreachable' }, 503)
            const sw = S.swallowedRounds?.[body.roundId]
            if (sw && (S.failQuery ?? []).includes(sw)) return json({ error: 'ledger unreadable' }, 503)
            // a dead session (alive=false) still has its ledger on disk: the runner reads it
            const row = s.ledger[body.roundId]
            const st = row ? (row.state === 'aborted' ? 'failed' : row.state) : 'unknown'
            return json({ state: st, executedTools: row?.sideEffectsDone ?? false })
        }
        if (p === '/abortRound') {
            const s = S.sessions[body.sessionId]
            const row = s?.ledger[body.roundId]
            if (s && row && row.bindingVersion === body.bindingVersion && (row.state === 'received' || row.state === 'running')) {
                row.state = 'aborted'
                s.work = s.work.filter((x) => x !== body.roundId)
                S.seq++
                out(
                    '/__drill/executor/ready',
                    { sessionId: s.id, roundId: body.roundId, bindingVersion: row.bindingVersion, outcome: 'aborted', turnMessageId: `turn-${S.seq}`, ...et(row.sideEffectsDone) },
                    `ready-abort:${body.roundId}`,
                )
                save()
                return json({ ok: true, aborted: true })
            }
            return json({ ok: true, aborted: false })
        }
        if (p === '/archive') {
            const s = S.sessions[body.sessionId]
            if (s) {
                s.archived = true
                s.alive = false
                save()
            }
            return json({ ok: true })
        }
        // ---------------- controller
        if (p === '/__ctl/step') {
            if (typeof body.now === 'number') S.now = body.now
            const flushedBefore = await flushOutbox()
            const did = stepSessions()
            const flushed = await flushOutbox()
            return json({ did, sent: flushedBefore.sent + flushed.sent, pendingOut: S.outbox.length })
        }
        if (p === '/__ctl/switch') {
            const s = S.sessions[body.sessionId]
            if (!s) return json({ error: 'no session' }, 404)
            const n = manualSwitch(s, body.graceful !== false)
            save()
            return json({ ok: true, newSessionId: n.id, pendingOut: S.outbox.length })
        }
        if (p === '/__ctl/human-turn') {
            // the user typed straight into the session: a turn ends with no round identity
            const s = S.sessions[body.sessionId]
            if (!s) return json({ error: 'no session' }, 404)
            S.seq++
            out('/__drill/executor/ready', { sessionId: s.id, roundId: null, bindingVersion: 0, outcome: 'success', turnMessageId: `human-${S.seq}`, executedTools: false }, `ready-human:${s.id}`)
            const r = await flushOutbox()
            return json({ ok: true, ...r })
        }
        if (p === '/__ctl/flush-one') {
            const first = S.outbox[0]
            if (!first) return json({ sent: 0 })
            const hold = S.outbox.slice(1)
            S.outbox = [first]
            const r = await flushOutbox()
            S.outbox = [...S.outbox, ...hold]
            save()
            return json({ ...r, tag: first.tag, pendingOut: S.outbox.length })
        }
        if (p === '/__ctl/flush') {
            const r = await flushOutbox()
            return json({ ...r, pendingOut: S.outbox.length })
        }
        if (p === '/__ctl/hub') {
            hubUrl = body.url
            return json({ ok: true })
        }
        if (p === '/__ctl/omit-executed-tools') {
            S.omitExecutedTools = !!body.on
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/fail-query') {
            S.failQuery = (body.msgs as string[]) ?? []
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/swallow-inject') {
            S.swallowInject = (body.msgs as string[]) ?? []
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/drop-inject') {
            S.dropInject = (body.msgs as string[]) ?? []
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/hold-inject-return') {
            holdInjectReturn = !!body.hold
            const waiting = injectWaiters.length
            if (!holdInjectReturn) {
                for (const w of injectWaiters) w()
                injectWaiters = []
            }
            return json({ ok: true, waiting })
        }
        if (p === '/__ctl/hold-outbox') {
            S.holdOutbox = !!body.hold
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/session') {
            const s = S.sessions[body.sessionId]
            if (!s) return json({ error: 'no session' }, 404)
            if (body.online !== undefined) s.online = !!body.online
            // alive=false: the session process died. inject/query answer 410 (gone); reconnect no longer lists it.
            if (body.alive !== undefined) s.alive = !!body.alive
            if (body.mode !== undefined) s.mode = body.mode
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/drop-callbacks') {
            // simulate a lost connection: callbacks with this tag prefix vanish
            const before = S.outbox.length
            S.outbox = S.outbox.filter((m) => !m.tag.startsWith(body.tagPrefix))
            save()
            return json({ dropped: before - S.outbox.length })
        }
        if (p === '/__ctl/machine') {
            S.machinesOffline = S.machinesOffline.filter((m) => m !== body.machineId)
            if (body.online === false) S.machinesOffline.push(body.machineId)
            save()
            return json({ ok: true })
        }
        if (p === '/__ctl/reconnect') {
            if (typeof body.now === 'number') S.now = body.now
            // snapshotAt: when the alive list was read (contract .26.16), on the drill's virtual clock
            const snapshotAt = S.now
            const alive = Object.values(S.sessions)
                .filter((s) => s.alive && !s.archived && s.machineId === body.machineId)
                .map((s) => ({ sessionId: s.id, operationId: s.operationId, lineId: s.lineId }))
            out('/__drill/executor/reconnect', { machineId: body.machineId, alive, snapshotAt }, `reconnect:${body.machineId}`)
            const r = await flushOutbox()
            return json({ ok: true, ...r })
        }
        if (p === '/__ctl/state') return json(S)
        if (p === '/health') return json({ ok: true })
        return json({ error: 'not found' }, 404)
    },
})
console.log(`fake-runner listening ${port}`)
