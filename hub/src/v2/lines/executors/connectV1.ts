/**
 * Hub glue for the v1 session layer: registers one V1SessionExecutor per agent, subscribes the
 * lines runtime to the sync engine's round events, and routes group @ through chat lines.
 * Called once by the hub at boot: connectLinesToV1(app.kernel, syncEngine).
 */
import type { V2Kernel } from '../../kernel/ports'
import type { GroupMentionRoute } from '../../../sync/groupService'
import type { RoundProtocolSink, V2FactSink } from '../../../sync/syncEngine'
import { renderRound } from '../render'
import { getLinesRuntime } from '../runtime'
import { V1SessionExecutor, type V1SessionLayer } from './v1Session'
import { Sleeper, sleepModeOf, sleepOptionsOf, type SleepPort } from '../sleep'

export interface V1SyncEngineLike extends V1SessionLayer {
    setRoundSink(sink: RoundProtocolSink | null): void
    setV2FactSink(sink: V2FactSink | null): void
    setLineIdentity(sessionId: string, identity: { lineId: string; bindingVersion: number } | null): Promise<void>
    isGroupMember(groupId: string, sessionId: string): boolean
    v2Employees(): { id: string; createdAt: number }[]
    v2SessionOwner(sessionId: string): { active: boolean; archived: boolean; employeeId: string | null; isMain: boolean; title: string | null } | null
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
    const adopt = async (sid: string) => {
        pendingAdopt.delete(sid)
        if (s.store.lineBySession(sid)) return
        const owner = engine.v2SessionOwner(sid)
        if (!owner || !owner.active || owner.archived) return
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

    engine.setRoundSink({
        sessionAlive: (sid, thinking) => {
            maybeAdopt(sid)
            rt.sessionAlive(sid, thinking)
        },
        sessionEnded: (sid) => rt.sessionEnded(sid),
        // No keep-alive for 30 s: offline, and its runner is asked at once. A session the runner no longer lists
        // (kill -9, crash) is gone now; one it still lists stays (a network blip). Without an answer, tick's
        // sessionEndedProbe lets the line go after 5 minutes of silence.
        sessionOffline: (sid) => {
            rt.sessionOffline(sid)
            const machineId = machineOfSession(sid)
            if (machineId) void checkRunnerSessions(kernel, executor as never, machineId).catch((error) => console.warn('[lines] runner check failed', error))
        },
        sessionReplaced: async (from, to, reason) => {
            rt.sessionEnded(from)
            // v1 does not say whether tools ran before the switch: treat a started round as possibly run.
            await kernel.scheduler.onSessionReplaced(from as never, to as never, reason, { executedTools: true })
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
        rt.sleeper = new Sleeper(kernel, rt, { ...port, machineOf: (sid) => port.machineOf(sid) ?? machineOfSession(sid) }, sleepModeOf(process.env.MATEMIND_IDLE_RELEASE), sleepOptionsOf(process.env.MATEMIND_IDLE_RELEASE_MINUTES))
    }

    // Every active employee has a main line, also one created later through the v1 API.
    rt.employeeSource = () => engine.v2Employees()

    // Facts the monitor's guards read, in the event stream (contract .7).
    const ev = kernel.events
    const lineOf = (sid: string) => (s.store.lineBySession(sid)?.id ?? null) as never
    engine.setV2FactSink({
        toolCall: (sid, tool, command, key) =>
            void ev.append({ type: 'tool_call', lineId: lineOf(sid), data: { sessionId: sid, tool, command }, actor: 'system:v1', dedupeKey: `tool_call:${key}` }),
        approvalWait: (sid, requestId, tool) =>
            void ev.append({ type: 'approval_wait', lineId: lineOf(sid), data: { sessionId: sid, requestId, tool }, actor: 'system:v1', dedupeKey: `approval_wait:${sid}:${requestId}` }),
        accountState: (_sid, accountId, state, key) =>
            void ev.append({ type: 'account_state', lineId: null, data: { accountId, state, resetsAt: null }, actor: 'system:v1', dedupeKey: `account_state:${key}` }),
        machineState: (machineId, online, at) =>
            void ev.append({ type: 'machine_state', lineId: null, data: { machineId, online }, actor: 'system:v1', dedupeKey: `machine_state:${machineId}:${online}:${at}` }),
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
