/**
 * MCP tools owned by the lines context: whoami, line_open, line_update, line_deliver, send.
 * Each handler maps the v2 tool input to scheduler calls and turns refusals into the Refusal shape.
 */
import { MCP_V2_TOOLS, type Actor, type Refusal } from '@matemind/protocol/v2'
import type { McpRouter } from '../api/mcp'
import type { V2Kernel } from '../kernel/ports'
import { LineRefusal, refuse } from './errors'
import { wordsOfItem } from '../plan/store'
import { userNamed } from './handoff'
import type { LinesRuntime } from './runtime'
import type { UpdateInput } from './scheduler'
import { markWait } from './waits'

/** Run a handler; a LineRefusal becomes the uniform Refusal body. */
export async function refusing<T>(fn: () => Promise<T>): Promise<T | Refusal> {
    try {
        return await fn()
    } catch (error) {
        if (error instanceof LineRefusal) return error.toRefusal()
        throw error
    }
}

/** The same for an answer that is there at once (V2Router.read). */
export function refusingNow<T>(fn: () => T): T | Refusal {
    try {
        return fn()
    } catch (error) {
        if (error instanceof LineRefusal) return error.toRefusal()
        throw error
    }
}

/** "line/<id>" or a bare id → line id. */
function lineRef(ref: string): string {
    return ref.startsWith('line/') ? ref.slice(5) : ref
}

const minutes = (m: number | undefined) => (m ? m * 60_000 : undefined)

export function registerLineTools(kernel: V2Kernel, rt: LinesRuntime, mcp: McpRouter): void {
    const s = rt.scheduler
    const u = rt.usages

    const callerLineId = (caller: Actor): string => {
        if (caller.kind !== 'line') refuse('forbidden', 'This tool is for sessions that hold a line.')
        return caller.lineId
    }

    mcp.handle('whoami', async (caller) =>
        refusing(async () => {
            const lineId = callerLineId(caller)
            const line = s.line(lineId)
            if (!line) refuse('not_found', 'Your line is gone.')
            const spec = s.store.spec(lineId)
            const coords = JSON.parse(spec?.coordinates ?? '{}') as Record<string, string>
            return {
                line_id: lineId,
                kind: line.kind,
                employee: spec?.employee_id ?? null,
                coordinates: Object.entries(coords)
                    .map(([k, v]) => `@${k}:${v}`)
                    .join(','),
                tools: Object.keys(MCP_V2_TOOLS),
            }
        }),
    )

    mcp.handle('line_open', async (caller, i) =>
        refusing(async () => {
            const light = i.kind === 'ask' || i.kind === 'tell'
            const assigneeLineId = i.assignee ? u.resolve(caller, i.assignee) : null
            if (light && !assigneeLineId) refuse('invalid_input', `A ${i.kind} needs an assignee.`, 'Set assignee to employee/<id> or line/<id>.')
            const res = await s.open(caller, {
                kind: i.kind,
                requestId: i.request_id,
                parentId: i.parent ? lineRef(i.parent) : undefined,
                assigneeLineId,
                linkedAskLineId: i.linked_ask ? lineRef(i.linked_ask) : null,
                title: i.title,
                brief: i.brief,
                goal: i.goal ?? null,
                acceptance: i.acceptance ?? null,
                placement: i.placement,
                coordinates: i.coordinates,
                deadlineAt: i.deadline_minutes ? kernel.clock.now() + i.deadline_minutes * 60_000 : null,
                message: { text: i.brief },
            })
            return { line_id: res.lineId, status: res.status, session_id: s.line(res.lineId)?.current_session_id ?? null }
        }),
    )

    mcp.handle('line_update', async (caller, i) =>
        refusing(async () => {
            const lineId = lineRef(i.line_id)
            const base = { requestId: i.request_id, lineId }
            if (i.op === 'hand_over') {
                const to = /^employee\/([^/]+)$/.exec(i.to)?.[1]
                if (!to) refuse('invalid_input', 'to must be employee/<id>.', 'find kind=employee lists them.')
                // Only what the user said counts for the next time, not what an employee thought.
                const from = s.store.spec(lineId)?.employee_id ?? null, said = userNamed(kernel.db, lineId, to)
                await s.assignItem(caller, { requestId: i.request_id, lineId, employeeId: to, mainLineId: u.resolve(caller, i.to), note: i.note })
                if (from && said) kernel.duties?.moved(wordsOfItem(kernel.db, kernel.namespace, lineId), from, to)
                return { line_id: lineId, status: s.line(lineId)!.status, paused: s.isPaused(lineId), next: '这件事已经换过去了，你写的 note 用户也看得到。你这一轮到此结束：不要再调用工具，最后说一句换给了谁、不合适能换回来。' }
            }
            let input: UpdateInput
            switch (i.op) {
                case 'pause':
                    input = { ...base, action: 'pause', reason: i.reason, force: i.force, until: i.until_minutes ? kernel.clock.now() + i.until_minutes * 60_000 : null }
                    break
                case 'resume':
                    input = { ...base, action: 'resume', holdId: i.hold_id }
                    break
                case 'close':
                    input = { ...base, action: 'close', force: i.cascade, reason: i.note }
                    break
                case 'block':
                    input = { ...base, action: 'block', text: i.reason }
                    break
                case 'unblock':
                    input = { ...base, action: 'unblock' }
                    break
                case 'set':
                    input = {
                        ...base,
                        action: 'set',
                        set: { title: i.title, goal: i.goal, acceptance: i.acceptance, deadlineAt: i.deadline_minutes ? kernel.clock.now() + i.deadline_minutes * 60_000 : undefined },
                    }
                    break
                case 'accept':
                    input = { ...base, action: 'accept', deliveryId: i.delivery_id }
                    break
                case 'rework':
                    input = { ...base, action: 'rework', deliveryId: i.delivery_id, text: i.note }
                    break
            }
            const out = await s.update(caller, input)
            const line = s.line(lineId)!
            return {
                line_id: lineId,
                status: line.status,
                paused: s.isPaused(lineId),
                ...(typeof out.holdId === 'string' ? { hold_id: out.holdId } : {}),
                ...(out.userSpeaks ? { next: '用户刚在这件里说了话，还没答完，所以它先不结束。等它答完再关；不关也行，闲一天系统会收起。' } : {}),
            }
        }),
    )

    mcp.handle('line_deliver', async (caller, i) =>
        refusing(async () => {
            const res = await s.deliver(caller, {
                requestId: i.request_id,
                lineId: i.line_id ? lineRef(i.line_id) : undefined,
                kind: i.kind,
                status: i.status,
                text: i.text,
                reportId: i.report_id ?? null,
                links: i.links,
                verdict: i.verdict ?? null,
            })
            const d = s.store.delivery(res.deliveryId)!
            return { delivery_id: res.deliveryId, to: d.to_line_id ? `line/${d.to_line_id}` : 'inbox' }
        }),
    )

    mcp.handle('waiting_on', async (caller, i) => refusing(async () => markWait(kernel, caller, i)))

    mcp.handle('send', async (caller, i) =>
        refusing(async () => {
            if (i.kind === 'result') {
                if (!i.thread) refuse('invalid_input', 'kind=result needs the thread of the ask.')
                const askLineId = lineRef(i.thread)
                await u.answer(caller, { requestId: i.request_id, askLineId, text: i.text })
                return { thread: askLineId, queue_ids: [], line_id: askLineId }
            }
            // An ask waits for an answer, so 小哈 gets it on its main line like any employee (it only became a note, and nobody answered).
            if (i.to === 'user' || (i.to === 'xiaoha' && i.kind !== 'ask')) {
                const res = await u.notifyUser(caller, { requestId: i.request_id, text: i.text, to: i.to })
                return { thread: res.deliveryId, queue_ids: [], line_id: null }
            }
            if (i.to.startsWith('group/')) {
                const groupId = i.to.slice(6)
                const res = await u.chatSay(caller, { requestId: i.request_id, groupId, text: i.text })
                return { thread: `group/${groupId}`, queue_ids: res.queueIds, line_id: res.chatLineId }
            }
            const res =
                i.kind === 'ask'
                    ? await u.ask(caller, { requestId: i.request_id, to: i.to, text: i.text, deadlineMs: minutes(i.deadline_minutes) })
                    : await u.tell(caller, { requestId: i.request_id, to: i.to, text: i.text })
            return { thread: res.lineId, queue_ids: res.queueIds, line_id: res.lineId }
        }),
    )
}
