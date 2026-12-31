/**
 * desk context: what the user must decide (要你定), the check before an employee may ask, the morning
 * handover and the life of a memory. HTTP contract: shared/src/v2/desk.ts. Installed after memory,
 * inbox and lines; it reaches them only through DeskPorts. /compose/plan and /compose/run are not here
 * (hub/src/v2/plan).
 */
import { newId } from '../kernel/ids'
import type { V2Kernel, V2Module } from '../kernel/ports'
import { Asks } from './asks'
import { askWaitMs } from './fresh'
import { AskGate, gateMode, gateStats, heldWithItem, type GateMode } from './gate'
import { buildHandover } from './handover'
import { lackNote } from './lacks'
import { listMarks, mark } from './marks'
import { mute } from './mute'
import { overview } from './overview'
import type { DeskPortsFactory } from './ports'
import { ReportGate } from './reportGate'
import { memoryStages } from './stages'
import { StaleAsks } from './stale'
import { isRefusal, refusal } from './util'

export type DeskOptions = {
    /** The check before an employee may ask the user. Default: MATEMIND_ASK_GATE, else shadow. */
    gate?: GateMode
    gateTimeoutMs?: number
    /** How long a new question of a report waits before it goes to the user. Default: MATEMIND_ASK_WAIT_MIN, else 15 minutes. 0 = off. */
    waitMs?: number
    /** Tell an employee what its question lacks (lacks.ts). Default: yes. */
    hints?: boolean
}

/** The memory context has them; without them the round still goes with the rest of its notes. */
function projectNote(kernel: V2Kernel, lineId: string, roundId: string): string {
    try { return kernel.statusPack.roundNote?.(lineId, roundId) ?? '' } catch (error) { console.warn('[desk] no rules of a project with this round:', error); return '' }
}

export function createDeskModule(portsOf: DeskPortsFactory, options: DeskOptions = {}): V2Module {
    return {
        name: 'desk',
        install(kernel, wiring) {
            const ports = portsOf(kernel)
            const asks = new Asks(kernel, ports, options.waitMs ?? askWaitMs())
            wiring.router.read('askList', () => ({ items: asks.list(), later: asks.later() }))
            wiring.router.handle('askStates', async ({ query }) => ({ items: asks.states([...new Set(query.ids.split(',').filter(Boolean))].slice(0, 200)) }))
            wiring.router.handle('messageTakeBack', async ({ params, body }) => {
                const id = params.id ?? ''
                // An answer is taken back where it was given: only there its question opens again.
                if (kernel.db.query('SELECT 1 FROM report_ask_answers WHERE queue_id = ?').get(id)) return refusal('forbidden', '这是你定的答案，要在那个问题里撤回。')
                // the scheduler takes it back as a command (line_commands, event). Without a requestId in the
                // body (older clients), the queue id is the key: taking the same words back twice is one command.
                const requestId = (body as { requestId?: string } | undefined)?.requestId ?? `take-back:${id}`
                const res = await ports.lines.takeBack(id, requestId)
                if (!isRefusal(res)) return res
                return res.code === 'invalid_transition'
                    ? refusal('invalid_transition', '他已经看到了，撤不回来。', '再说一句，告诉他改了什么。')
                    : res.code === 'not_found'
                      ? refusal('not_found', '没有找到这句话，可能已经撤回了。')
                      : res
            })
            wiring.router.read('askOfItem', ({ params, query }) => ({ items: asks.ofItem(params.lineId ?? '', query.reports?.split(',').filter(Boolean) ?? []) }))
            wiring.router.read('itemMarks', () => ({ items: listMarks(kernel) }))
            wiring.router.handle('itemMark', async ({ body }) => ({ items: mark(kernel, body) }))
            wiring.router.handle('askAnswer', async ({ params, body }) => asks.answer(params.id ?? '', body))
            wiring.router.handle('askReopen', async ({ params, body }) => asks.reopen(params.id ?? '', body.requestId))
            wiring.router.handle('askMark', async ({ body }) => asks.mark(body))
            wiring.provide('roundNotes', { note: (lineId, roundId) => [asks.noteFor(lineId, roundId), asks.guesses.noteFor(lineId, roundId), asks.moot.noteFor(roundId), projectNote(kernel, lineId, roundId)].filter(Boolean).join('\n') })
            wiring.mcp.handle('ask_answered', async (caller, input) => {
                const went = asks.moot.mark(caller, input)
                if (went) return went
                const res = asks.guesses.mark(caller, input)
                // Their words settled this one: the others of the item are read again, in the same turn.
                const more = isRefusal(res) && res.message.startsWith('已经定了') && caller.kind === 'line' ? asks.moot.after(String(caller.lineId), input.ask) : ''
                return more && isRefusal(res) ? { ...res, next: [res.next, more].filter(Boolean).join('\n') } : res
            })
            wiring.provide('openAsks', { lines: (soon) => (soon ? asks.open() : asks.shown()).flatMap((a) => a.lineId ?? []) })
            wiring.router.handle('askMute', async ({ params, body }) => mute(kernel, ports, asks, params.id ?? '', body.requestId))
            wiring.router.handle('handoverGet', async () => ({ handover: buildHandover(kernel, ports, asks) }))
            wiring.router.handle('memoryStages', async () => memoryStages(kernel))
            wiring.router.handle('overviewGet', async () => overview(kernel, ports, asks))
            const gate = new AskGate(kernel, ports, options.gate ?? gateMode(), options.gateTimeoutMs, (id) => asks.guesses.itemOf(id))
            wiring.provide('askGate', { check: (caller, input) => gate.check(caller, input), asked: (caller, id, input) => {
                const said = asks.guesses.asked(caller, id), old = asks.moot.asked(caller, id), lineId = caller.kind === 'line' ? String(caller.lineId) : null
                const lacks = options.hints !== false && input && lineId ? lackNote(kernel, input, [...new Set([lineId, ...asks.guesses.itemOf(lineId)])]) : ''
                const more = [old, lacks].filter(Boolean), go = '接着做不用等这题的部分；没有就结束这一轮。'
                // With only a gap to fill, 「不要再问一遍」 would say the opposite of the hint.
                return more.length ? { ...(said ?? refusal('conflict', old ? '题已经发给用户了，在等他定，不要再问一遍。' : '题已经发给用户了，在等他定。', go)), next: [...more, said?.next ?? go].join('\n') } : said
            }, takeBack: (id) => asks.reopen(`inbox:${id}`, newId('back', kernel.clock.now())) })
            wiring.router.handle('askHeld', async ({ query }) => ({ items: heldWithItem(kernel, query.since) }))
            // Not in the contract: how often the check holds a question and how often it is forced (?since=ms).
            wiring.router.raw('GET', '/asks/gate', (req) => Response.json(gateStats(kernel, gate.mode, Number(new URL(req.url).searchParams.get('since')) || 0)))
            // Not in the contract either: what employees read as an answer in the words of the user, which of it was taken as one, and what stands now.
            wiring.router.raw('GET', '/asks/shadow', () => {
                const items = asks.guesses.shadow(), would = items.filter((s) => s.would === 'close')
                return Response.json({ total: items.length, wouldClose: would.length, right: would.filter((s) => s.right === true).length, wrong: would.filter((s) => s.right === false).length, items })
            })
            wiring.onTick('desk.answers', (now) => asks.resend(now))
            wiring.onTick('desk.fresh', (now) => asks.fresh.tick(now))
            const reportGate = new ReportGate(kernel, gate, { open: () => asks.open(), came: (a) => ({ since: asks.fresh.since(a.id), shown: !asks.fresh.until(a) }), sendBack: (ask, gone, note) => asks.closeStale(ask, gone, false, note), flush: () => asks.flush() })
            // Not waited for either: the judge may be slow.
            wiring.onTick('desk.reportGate', (now) => { reportGate.tick(now).catch((error) => console.error('[v2 desk] new questions of reports were not checked, the user gets them:', error)) })
            wiring.onTick('desk.repeats', (now) => asks.repeats.tick(now))
            const stale = new StaleAsks(kernel, ports, { open: () => asks.open(), itemOf: (id) => asks.guesses.itemOf(id), inItem: (id) => asks.guesses.inItem(id), said: (id) => asks.guesses.saidIn(id), close: (ask, gone, tell) => void asks.closeStale(ask, gone, tell) })
            // Not waited for: a slow judge must not hold up the tick of everybody else.
            wiring.onTick('desk.stale', (now) => { stale.tick(now).catch((error) => console.error('[v2 desk] questions out of date were not looked at:', error)) })
        },
    }
}
