/**
 * lines context module: work lines, rounds, deliveries, pause, schedules.
 * Installs the runtime, provides kernel.scheduler (SchedulerPort + open/drain/isPaused for drills)
 * and the default kernel.liveness, registers the outbox handlers lines owns (shared/src/v2/outbox.ts),
 * the MCP tools, the HTTP routes and two ticks.
 */
import type { Actor, AliveSession, MachineId, OutboxPayload, RoundAck, RoundId, RoundReady, SchedulerPort, SessionId } from '@matemind/protocol/v2'
import type { V2Kernel, V2Module } from '../kernel/ports'
import { LINE_OUTBOX_TOPICS } from './ports'
import { registerOutboxReplayCheck } from '../kernel/outboxClaim'
import { registerLineRoutes } from './routes'
import { createLinesRuntime, type LinesRuntime } from './runtime'
import type { OpenLineInput } from './scheduler'
import { ScheduleRunner } from './schedules'
import { registerScheduleTools } from './scheduleTools'
import { registerLineTools } from './tools'

const RULE = (ruleKey: string): Actor => ({ kind: 'rule', ruleKey: ruleKey as never })

/** kernel.scheduler: the contract surface, plus the extras the drill uses when present. */
export function schedulerPort(rt: LinesRuntime): SchedulerPort & {
    open(actor: Actor, input: Record<string, unknown>): Promise<{ lineId: string } & Record<string, unknown>>
    drain(): Promise<void>
    isPaused(lineId: string): boolean
} {
    const s = rt.scheduler
    // Every call answers a small object: the drill serves the result as JSON (undefined is not JSON).
    const ok = async (p: Promise<unknown>) => {
        await p
        return { ok: true as const }
    }
    return {
        tick: () => s.tick(),
        recover: () => s.recover(),
        instanceFrozen: () => s.instanceFrozen(),
        onRoundAck: (ack: RoundAck) => ok(rt.roundAck(ack.sessionId, ack.roundId, ack.bindingVersion, ack.state)) as unknown as Promise<void>,
        onReady: (r: RoundReady) =>
            ok(rt.roundReady({ sessionId: r.sessionId, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: r.outcome, turnMessageId: r.turnMessageId, executedTools: (r as { executedTools?: boolean }).executedTools, ...(r.quota ? { quota: r.quota } : {}) })) as unknown as Promise<void>,
        onSessionReplaced: (from: SessionId, to: SessionId, reason, meta) =>
            ok(s.onSessionReplaced(from, to, reason, { refusedRoundId: meta?.refusedRoundId as RoundId | undefined, executedTools: meta?.executedTools ?? true })) as unknown as Promise<void>,
        onRunnerReconnect: (machineId: MachineId, alive: AliveSession[], snapshotAt?: number) =>
            ok(s.onRunnerReconnect(machineId, alive.map((a) => ({ sessionId: a.sessionId, operationId: a.operationId, lineId: a.lineId })), { snapshotAt })) as unknown as Promise<void>,
        open: async (actor, input) => {
            const res = await s.open(actor, input as unknown as OpenLineInput)
            return { ...res }
        },
        drain: async () => {
            await s.drain()
            return { ok: true } as unknown as void
        },
        isPaused: (lineId) => s.isPaused(lineId),
    }
}

function registerOutboxHandlers(kernel: V2Kernel, rt: LinesRuntime): void {
    const s = rt.scheduler
    const h = kernel.outboxHandlers
    // lines-internal topics
    h.register(LINE_OUTBOX_TOPICS.spawn, (p) => s.startSpawn((p as OutboxPayload<'lines.spawn'>).operationId))
    // Replaying a dead lines.spawn only helps while its operation is still waiting. runSpawn returns
    // without work for an abandoned or failed operation, which would close the fault for nothing.
    registerOutboxReplayCheck(kernel.db, LINE_OUTBOX_TOPICS.spawn, (p) => {
        const id = (p as Partial<OutboxPayload<'lines.spawn'>> | null)?.operationId
        const op = id
            ? (kernel.db
                  .query('SELECT o.status, l.status AS line_status FROM spawn_operations o LEFT JOIN work_lines l ON l.id = o.line_id WHERE o.id = ?')
                  .get(id) as { status: string; line_status: string | null } | null)
            : null
        if (!op) return { ok: false, reason: '这次起会话的记录已不存在' }
        const lineLive = op.line_status !== null && op.line_status !== 'closed' && op.line_status !== 'failed'
        if (op.status !== 'requested' && op.status !== 'started') {
            const retry = lineLive ? '线还在时系统会自动重试。' : ''
            return { ok: false, reason: `这次起会话已经作废（${op.status}），重放没有意义；${retry}请在事项页重开或恢复这条线` }
        }
        if (!lineLive) return { ok: false, reason: '这条线已结束' }
        return { ok: true }
    })
    h.register(LINE_OUTBOX_TOPICS.abort, (p) => s.handleOutbox(LINE_OUTBOX_TOPICS.abort, p))
    h.register(LINE_OUTBOX_TOPICS.archive, (p) => s.handleOutbox(LINE_OUTBOX_TOPICS.archive, p))
    // sent by monitor (rule actions, heals) and inbox
    h.register('line.remind', async (p, meta) => {
        const x = p as OutboxPayload<'line.remind'>
        await s.remind(x.lineId, x.text, `${x.ruleKey}:${meta.id}`)
    })
    h.register('line.pause', async (p, meta) => {
        const x = p as OutboxPayload<'line.pause'>
        if (s.isPaused(x.lineId)) return
        await s.update(RULE(x.by), { requestId: `outbox:${meta.id}`, lineId: x.lineId, action: 'pause', reason: x.reason, until: x.untilAt ?? null })
    })
    h.register('line.close', async (p, meta) => {
        const x = p as OutboxPayload<'line.close'>
        await s.update(RULE('outbox'), { requestId: `outbox:${meta.id}`, lineId: x.lineId, action: 'close', reason: x.reason })
    })
    h.register('line.revive', async (p, meta) => {
        const x = p as OutboxPayload<'line.revive'>
        await s.wakeLine(x.lineId, (x as { reason?: string }).reason || 'Messages are waiting for this line.', meta.id)
    })
    h.register('queue.settle', async (p) => {
        await s.settleQueueItem((p as OutboxPayload<'queue.settle'>).queueId)
    })
    h.register('delivery.resend', async (p, meta) => {
        await s.resendDelivery((p as OutboxPayload<'delivery.resend'>).deliveryId, meta.id)
    })
    h.register('account.rebind', async (p) => {
        // v1 has no account switch port here: a new session for the line is the rebind (wake binding).
        await s.reviveLine((p as OutboxPayload<'account.rebind'>).lineId, { evenIfAlive: true })
    })
    h.register('inbox.answered', async (p, meta) => {
        const x = p as OutboxPayload<'inbox.answered'>
        // Decisions about memory (source memory:…) are the memory context's; it reads user_decision events.
        if (!x.lineId || x.source.startsWith('memory:')) return
        // 「还要让他们接着问吗」 is about that line alone: when it is over there is nothing left to go on with.
        if (/^(?:talk|followup):/.test(x.source) && ['closed', 'failed'].includes(s.line(x.lineId)?.status ?? 'closed')) return
        await s.userAnswered(x.lineId, decisionText(x), `${x.inboxItemId}:${meta.id}`)
    })
}

const OWN_JUDGMENT = '（Matemind 说明：这个决定只管你们两人商量的这件事。原本在等用户定的事，以及推送、部署、花钱、对外发送，仍要等用户定。）'

/**
 * The user's answer as the waiting line reads it: the question and the chosen option in
 * words, the option key in brackets, the note on its own line. Without question/choiceLabel: the short form.
 */
export function decisionText(x: { choice: string; note: string | null; question?: string; choiceLabel?: string | null; source?: string }): string {
    // 「按自己的判断做」 of a card of talk.ts: one employee then also decided what the user still had to.
    const far = x.choice === 'own' && x.source?.startsWith('talk:') ? `\n${OWN_JUDGMENT}` : ''
    const note = `${x.note && x.note !== x.choice ? `\n${x.note}` : ''}${far}`
    if (!x.question && !x.choiceLabel) return `[decision] ${x.choice}${note}`
    const choice = x.choiceLabel && x.choiceLabel !== x.choice ? `${x.choiceLabel}（${x.choice}）` : x.choice
    return `[decision] ${x.question ? `问题：${x.question}\n` : ''}你的决定：${choice}${note}`
}

export const linesModule: V2Module = {
    name: 'lines',
    install(kernel, wiring) {
        // Drills run the production path (dispatch at once) by default; MATEMIND_DRILL_DISPATCH=tick makes
        // them claim and run the outbox in tick only.
        const rt = createLinesRuntime(kernel, { eagerDispatch: process.env.MATEMIND_DRILL_DISPATCH !== 'tick' })
        wiring.provide('liveness', rt.presence)
        wiring.provide('scheduler', schedulerPort(rt))
        const schedules = new ScheduleRunner(kernel, rt)
        registerOutboxHandlers(kernel, rt)
        registerLineTools(kernel, rt, wiring.mcp)
        registerScheduleTools(kernel, rt, schedules, wiring.mcp)
        registerLineRoutes(kernel, rt, schedules, wiring.router)
        // AD-36: the first tick runs recover() once (claimed rounds caught up from the ledger, lines with
        // pending work dispatched), like the drill serve does at its start. A failure is logged; ticks go on.
        let recovered = false
        wiring.onTick('lines', async () => {
            if (!recovered) {
                recovered = true
                await rt.scheduler.recover().catch((error) => console.warn('[lines] recover on the first tick failed', error))
            }
            if (rt.employeeSource) await rt.scheduler.ensureEmployeeMainLines(rt.employeeSource())
            await rt.scheduler.tick()
        })
        // It asks the CLI of each idle session: the other ticks do not wait for the answers.
        wiring.onTick('sleep', async (now) => void rt.sleeper?.tick(now).catch((error) => console.warn('[lines] sleep check failed', error)))
        wiring.onTick('schedules', async (now) => {
            // Trial instance switch: nothing fires while schedules are paused; tick() only passes over the times that come.
            await schedules.tick(now)
        })
    },
}

export { getLinesRuntime, createLinesRuntime, type LinesRuntime } from './runtime'
