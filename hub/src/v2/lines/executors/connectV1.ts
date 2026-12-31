/**
 * Hub glue for the v1 session layer: registers one V1SessionExecutor per agent, subscribes the
 * lines runtime to the sync engine's round events, and routes group @ through chat lines.
 * Called once by the hub at boot: connectLinesToV1(app.kernel, syncEngine).
 */
import { randomUUID } from 'node:crypto'
import { EVENT_DATA_MAX_BYTES } from '@matemind/protocol/v2'
import type { V2Kernel } from '../../kernel/ports'
import type { GroupMentionRoute } from '../../../sync/groupService'
import type { RoundProtocolSink, V2FactSink } from '../../../sync/syncEngine'
import { untilFree } from '../../../store/locked'
import { dangerParamsOf, excerptOf, type DangerParams } from '../../monitor/ran'
import { renderRound } from '../render'
import { getLinesRuntime } from '../runtime'
import { quotaWaitOf } from '../quotaWait'
import { V1SessionExecutor, type V1SessionLayer } from './v1Session'
import { settleLateStart, timedOutStartOf, type SessionStart } from '../lateStart'
import { giveBack, passOn, releaseOf, type SaidInSession } from '../released'
import { endsWithIt } from '../breakOff'
import { Sleeper, sleepModeOf, sleepOptionsOf, type SleepPort } from '../sleep'

const COMMAND_MAX_CHARS = 200
const TOOL_MAX_BYTES = 160

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

/** The start of a text that takes at most maxBytes inside a JSON string (escapes counted) and maxChars. Never half a character. */
function clipForJson(text: string, maxBytes: number, maxChars = Infinity): string {
    let bytes = 0
    let end = 0
    for (const ch of text) {
        bytes += jsonBytes(ch) - 2 // without the quotes
        if (bytes > maxBytes || end + ch.length > maxChars) break
        end += ch.length
    }
    return text.slice(0, end)
}

/**
 * The data of a tool_call event, cut so that the whole JSON fits: Chinese, quotes and line breaks take more bytes than characters.
 * danger: with it a push or a release behind the cut comes to the front (monitor/ran.ts).
 */
export function toolCallData(sessionId: string, tool: string, command: string, danger?: () => DangerParams): { sessionId: string; tool: string; command: string } {
    const data = { sessionId, tool: clipForJson(tool, TOOL_MAX_BYTES), command: '' }
    const clip = (text: string) => clipForJson(text, EVENT_DATA_MAX_BYTES - jsonBytes(data), COMMAND_MAX_CHARS), cut = clip(command)
    return { ...data, command: danger && cut !== command ? clip(excerptOf(command, cut, danger())) : cut }
}

export interface V1SyncEngineLike extends V1SessionLayer {
    setRoundSink(sink: RoundProtocolSink | null): void
    setV2FactSink(sink: V2FactSink | null): void
    setLineIdentity(sessionId: string, identity: { lineId: string; bindingVersion: number } | null): Promise<void>
    isGroupMember(groupId: string, sessionId: string): boolean
    v2Employees(): { id: string; createdAt: number }[]
    v2SessionOwner(sessionId: string): { active: boolean; archived: boolean; employeeId: string | null; isMain: boolean; title: string | null } | null
    /** How the session began. Without it no session is matched to a start that was given up (lateStart.ts). */
    v2SessionStart?(sessionId: string): SessionStart | null
    /** What the user typed into a session after this time (released.ts). */
    v2SaidSince?(sessionId: string, since: number): SaidInSession[]
    /** True when the session is known to have ended (archived, or inactive for a while). */
    v2SessionEnded?(sessionId: string): boolean
    /** Is this machine online? A session for an offline machine waits for it (never another machine). */
    v2MachineOnline?(machineId: string): boolean
    v2MachineAgents?(): { id: string; name: string; active: boolean; agents: string[] | null }[]
    /** 休眠: what the sleeper asks of the session layer. machineOf falls back to the machine of the line's last start. */
    sleep?: Omit<SleepPort, 'machineOf'> & { machineOf(sessionId: string): string | null }
    /** Told when a runner comes back (offline → online). */
    setRunnerBackSink?(sink: ((machineId: string) => void) | null): void
    setGroupMentionRouter(router: ((route: GroupMentionRoute) => Promise<void>) | null): void
    addGroupMessage(options: {
        groupId: string
        namespace: string
        type: 'chat' | 'command' | 'task_state' | 'note_state' | 'system'
        payload: unknown
        source?: string
        actorSessionId?: string | null
        actorName?: string | null
    }): Promise<unknown>
}

/** A session that came online gets a line, unless a line spawned it (that one binds within seconds). */
export const ADOPT_DELAY_MS = 30_000

/** A runner that came back: wait this long before its session list is checked (the sessions' sockets reconnect first). */
export const RUNNER_CHECK_DELAY_MS = 30_000

/**
 * D: a runner came back. After RUNNER_CHECK_DELAY_MS its session list (RPC list-sessions) goes to onRunnerReconnect
 * with the time it was read as snapshotAt. A runner that cannot list its sessions is not checked at all.
 */
export async function checkRunnerSessions(kernel: V2Kernel, executor: { listAlive(machineId: never): Promise<{ sessionId: string; operationId?: string }[]> }, machineId: string): Promise<boolean> {
    const snapshotAt = kernel.clock.now()
    let alive: { sessionId: string; operationId?: string }[]
    try {
        alive = await executor.listAlive(machineId as never)
    } catch {
        return false
    }
    await kernel.scheduler.onRunnerReconnect(machineId as never, alive as never, snapshotAt)
    return true
}

export function connectLinesToV1(kernel: V2Kernel, engine: V1SyncEngineLike, opts: { adoptDelayMs?: number; runnerCheckDelayMs?: number } = {}): void {
    const rt = getLinesRuntime(kernel)
    const s = rt.scheduler
    const executor = new V1SessionExecutor(engine, renderRound)
    for (const agent of ['claude', 'codex', 'cursor', 'gemini', 'opencode']) {
        if (!kernel.executors.has(agent)) kernel.executors.register(agent, executor)
    }
    const adoptDelay = opts.adoptDelayMs ?? ADOPT_DELAY_MS
    const pendingAdopt = new Set<string>()
    /** What was last said in the log about a session without a line: said once, not every 30 s. */
    const logged = new Map<string, string>()
    const note = (sid: string, text: string) => {
        if (logged.get(sid) !== text) console.warn(`[lines] session ${sid} ${text}`)
        logged.set(sid, text)
    }
    /** One after the other: two sessions may come for one line. */
    let comers: Promise<unknown> = Promise.resolve()
    const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = comers.then(fn)
        comers = next.catch(() => {})
        return next
    }
    /** What the user said in a session no line has. */
    const passWords = async (sid: string, lineId: string, since: number): Promise<void> => {
        const sent = await passOn(s, lineId, engine.v2SaidSince?.(sid, since) ?? [])
        if (sent) console.warn(`[lines] ${sent} message(s) the user wrote in session ${sid} went to line ${lineId} or its employee`)
    }
    /** A session that worked for a line before (released.ts). */
    const released = async (sid: string): Promise<boolean> => {
        const from = releaseOf(kernel.db, sid)
        if (!from) return false
        const why = await giveBack(s, from, sid)
        note(sid, why ? `was let go by line ${from.lineId} and stays without one: ${why}` : `is back with line ${from.lineId}`)
        if (why) await passWords(sid, from.lineId, from.at)
        return true
    }
    const settleLate = async (sid: string): Promise<boolean> => {
        const start = engine.v2SessionStart?.(sid)
        if (!start?.machineId) return false
        const onDefault = engine.defaultPlacement()?.machineId === start.machineId
        const op = timedOutStartOf(kernel.db, start, onDefault ? [start.machineId, 'default'] : [start.machineId])
        if (!op) return false
        const how = await settleLateStart(s, op, sid, start.empty, {
            begin: (operationId, sessionId) => executor.beginLate(operationId, sessionId),
            end: (sessionId, agent) => void kernel.db.transaction(() => kernel.outbox.enqueue('lines.archive', { topic: 'lines.archive', agent, sessionId }))(),
        })
        note(sid, `came after its start ${op.id} (line ${op.line_id}) was given up: ${how}`)
        if (how === 'left') await passWords(sid, op.line_id, 0)
        return true
    }
    const adopt = async (sid: string) => {
        pendingAdopt.delete(sid)
        if (s.store.lineBySession(sid)) return
        const owner = engine.v2SessionOwner(sid)
        if (!owner || !owner.active || owner.archived) return
        // Its line let it go and it is about to be ended (it handed its item over and says its last words): no plain session of the user.
        if (s.isEnding(sid)) return
        // One a line had before, or a start of a line that was given up too early: it belongs to that line, never to the user.
        if (!owner.employeeId && await inTurn(async () => !!s.store.lineBySession(sid) || await released(sid) || await settleLate(sid))) return
        if (owner.employeeId && owner.isMain) await rt.usages.ensureEmployeeMain(owner.employeeId, sid, owner.title ?? undefined)
        else if (!owner.employeeId) await rt.usages.adoptUserSession(sid, owner.title ?? undefined)
        // Other employee sessions (v1 clones and workers) get no line: v2 opens its own.
    }
    const maybeAdopt = (sid: string) => {
        if (pendingAdopt.has(sid) || s.store.lineBySession(sid)) return
        const owner = engine.v2SessionOwner(sid)
        if (!owner || owner.archived) return
        pendingAdopt.add(sid)
        // An employee's main session is known at once; a plain session waits in case a spawn binds it.
        const delay = owner.employeeId && owner.isMain ? 0 : adoptDelay
        const t = setTimeout(() => void adopt(sid).catch((error) => console.warn('[lines] adopt failed', error)), delay)
        ;(t as { unref?: () => void }).unref?.()
    }

    /** The machine that runs a line's session: where its last bound spawn ran ('default' = the default machine). */
    const machineOfSession = (sid: string): string | null => {
        const line = s.store.lineBySession(sid)
        if (!line) return null
        const m = kernel.db
            .query<{ machine_id: string | null }, [string]>(`SELECT machine_id FROM spawn_operations WHERE line_id = ? AND status = 'bound' ORDER BY attempt DESC LIMIT 1`)
            .get(line.id)?.machine_id
        if (!m) return null
        return m === 'default' ? (engine.defaultPlacement()?.machineId ?? null) : m
    }

    /** The line this session works or worked for. */
    const lineThatHad = (sid: string): string | null =>
        kernel.db.query<{ line_id: string }, [string]>('SELECT line_id FROM line_bindings WHERE session_id = ? ORDER BY bound_at DESC LIMIT 1').get(sid)?.line_id ?? null

    engine.setRoundSink({
        sessionAlive: (sid, thinking) => {
            maybeAdopt(sid)
            rt.sessionAlive(sid, thinking)
        },
        sessionEnded: (sid) => {
            // Words the user wrote just before a session without a line ended.
            const from = s.store.lineBySession(sid) ? null : releaseOf(kernel.db, sid)
            if (from) void inTurn(() => passWords(sid, from.lineId, from.at)).catch((error) => console.warn('[lines] words were not passed on', error))
            logged.delete(sid)
            rt.sessionEnded(sid)
        },
        // No keep-alive for 30 s: offline, and its runner is asked at once. A session the runner no longer lists
        // (kill -9, crash) is gone now; one it still lists stays (a network blip). Without an answer, tick's
        // sessionEndedProbe lets the line go after 5 minutes of silence.
        sessionOffline: (sid) => {
            rt.sessionOffline(sid)
            const machineId = machineOfSession(sid)
            if (machineId) void checkRunnerSessions(kernel, executor as never, machineId).catch((error) => console.warn('[lines] runner check failed', error))
        },
        tellLine: async (sid, text) => {
            const lineId = lineThatHad(sid)
            if (!lineId) return false
            await s.post({ kind: 'user' }, { requestId: randomUUID(), to: [lineId], kind: 'message', text, workLineId: lineId, scope: `private:${lineId}` })
            return true
        },
        leftByLine: (sid) => !s.store.lineBySession(sid) && lineThatHad(sid) !== null,
        sessionReplaced: async (from, to, reason) => {
            rt.sessionEnded(from)
            // v1 does not say whether tools ran before the switch: treat a started round as possibly run.
            await kernel.scheduler.onSessionReplaced(from as never, to as never, reason, { executedTools: true })
        },
        waitsForQuota: (sid) => {
            const line = s.store.lineBySession(sid)
            return !!line && s.store.pendingFor(line.id).some((q) => quotaWaitOf(q.error) !== null)
        },
        // Same entry as the drill: the socket goes through kernel.scheduler (contract .9).
        roundAck: async (sid, roundId, version, state) => {
            await kernel.scheduler.onRoundAck({ sessionId: sid as never, roundId: roundId as never, bindingVersion: version, state })
        },
        roundReady: async (e) => {
            // v1 does not report whether tools ran: unknown (R2 treats a started round as possibly run).
            await kernel.scheduler.onReady({ ...e, sessionId: e.sessionId as never, roundId: e.roundId as never, executedTools: undefined as never })
        },
    })

    // A bound session that ended while the hub was down sends no session-end: tick asks the v1 store.
    if (engine.v2SessionEnded) s.sessionEndedProbe = (sid) => engine.v2SessionEnded!(sid)
    if (engine.v2MachineAgents) s.machineAgentsProbe = () => engine.v2MachineAgents!()
    if (engine.v2MachineOnline) s.machineOnlineProbe = (m) => engine.v2MachineOnline!(m)
    s.defaultMachineProbe = () => engine.defaultPlacement()?.machineId ?? null
    // D: a runner that came back has its sessions checked against the lines (after its sessions reconnect).
    engine.setRunnerBackSink?.((machineId) => {
        const t = setTimeout(() => void checkRunnerSessions(kernel, executor as never, machineId).catch((error) => console.warn('[lines] runner check failed', error)), opts.runnerCheckDelayMs ?? RUNNER_CHECK_DELAY_MS)
        ;(t as { unref?: () => void }).unref?.()
    })

    if (engine.sleep) {
        const port = engine.sleep
        s.backgroundProbe = async (sid) => endsWithIt(await port.check(sid))
        rt.sleeper = new Sleeper(kernel, rt, { ...port, machineOf: (sid) => port.machineOf(sid) ?? machineOfSession(sid) }, sleepModeOf(process.env.MATEMIND_IDLE_RELEASE), sleepOptionsOf(process.env.MATEMIND_IDLE_RELEASE_MINUTES))
    }

    // Every active employee has a main line, also one created later through the v1 API.
    rt.employeeSource = () => engine.v2Employees()

    // Facts the monitor's guards read, in the event stream (contract .7).
    const ev = kernel.events
    const lineOf = (sid: string) => (s.store.lineBySession(sid)?.id ?? null) as never
    const fact = (event: Parameters<typeof ev.append>[0]) => void untilFree(() => ev.append(event)).catch((error) => console.warn('[lines] a fact was not written', error))
    engine.setV2FactSink({
        toolCall: (sid, tool, command, key) =>
            fact({ type: 'tool_call', lineId: lineOf(sid), data: toolCallData(sid, tool, command, () => dangerParamsOf(kernel.db)), actor: 'system:v1', dedupeKey: `tool_call:${key}` }),
        approvalWait: (sid, requestId, tool) =>
            fact({ type: 'approval_wait', lineId: lineOf(sid), data: { sessionId: sid, requestId, tool }, actor: 'system:v1', dedupeKey: `approval_wait:${sid}:${requestId}` }),
        accountState: (_sid, accountId, state, key, resetsAt) =>
            fact({ type: 'account_state', lineId: null, data: { accountId, state, resetsAt }, actor: 'system:v1', dedupeKey: `account_state:${key}` }),
        machineState: (machineId, online, at) =>
            fact({ type: 'machine_state', lineId: null, data: { machineId, online }, actor: 'system:v1', dedupeKey: `machine_state:${machineId}:${online}:${at}` }),
    })

    // The CLI sends its line identity with v2 MCP calls; it reads it from the session metadata.
    // A failure is logged, never swallowed: without v2Line the CLI sends no line identity (ask_user goes to v1).
    s.onBound(async (e) => {
        await engine
            .setLineIdentity(e.sessionId, { lineId: e.lineId, bindingVersion: e.bindingVersion })
            .catch((error) => console.warn(`[lines] could not write the line identity of session ${e.sessionId} (line ${e.lineId})`, error))
        if (e.previousSessionId && e.previousSessionId !== e.sessionId) {
            await engine.setLineIdentity(e.previousSessionId, null).catch((error) => console.warn(`[lines] could not clear the line identity of session ${e.previousSessionId}`, error))
        }
    })

    // A group @ → the chat line of the group; each mentioned session's line joins it and gets one queue row.
    engine.setGroupMentionRouter(async (route) => {
        const lines = route.targetSessionIds.map((sid) => s.store.lineBySession(sid)?.id ?? null).filter((id): id is string => !!id)
        if (lines.length === 0) return
        const chat = await rt.usages.ensureChat(route.groupId)
        for (const l of lines) rt.usages.joinChat(chat, l)
        await rt.usages.chatPost({ groupId: route.groupId, messageId: route.messageId, text: route.text, mentions: lines, senderLabel: route.senderLabel })
    })

    rt.usages.setGroupMemberCheck((groupId, sessionId) => engine.isGroupMember(groupId, sessionId))


    // A line writes into a group (send to=group/<id>): the text shows on the group timeline. No actor session, so
    // the group service does not route its @ again (the lines context already did).
    rt.usages.onGroupSay((e) => {
        const label = s.store.spec(e.fromLineId)?.title ?? `line/${e.fromLineId}`
        void engine
            .addGroupMessage({ groupId: e.groupId, namespace: kernel.namespace, type: 'chat', source: `line:${e.fromLineId}`, actorSessionId: null, actorName: label, payload: { text: e.text } })
            .catch((error) => console.warn('[lines] group mirror failed', error))
    })
}
