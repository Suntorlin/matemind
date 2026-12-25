/**
 * desk context: what the user must decide (要你定), the check before an employee may ask, the morning
 * handover and the life of a memory. HTTP contract: shared/src/v2/desk.ts. Installed after memory,
 * inbox and lines; it reaches them only through DeskPorts. /compose/plan and /compose/run are not here
 * (hub/src/v2/plan).
 */
import { newId } from '../kernel/ids'
import type { V2Module } from '../kernel/ports'
import { Asks } from './asks'
import { AskGate, gateMode, gateStats, listHeld, type GateMode } from './gate'
import { buildHandover } from './handover'
import { listMarks, mark } from './marks'
import { mute } from './mute'
import { overview } from './overview'
import type { DeskPortsFactory } from './ports'
import { memoryStages } from './stages'
import { isRefusal, refusal } from './util'

export type DeskOptions = {
    /** The check before an employee may ask the user. Default: MATEMIND_ASK_GATE, else shadow. */
    gate?: GateMode
    gateTimeoutMs?: number
}

export function createDeskModule(portsOf: DeskPortsFactory, options: DeskOptions = {}): V2Module {
    return {
        name: 'desk',
        install(kernel, wiring) {
            const ports = portsOf(kernel)
            const asks = new Asks(kernel, ports)
            wiring.router.handle('askList', async () => ({ items: asks.list(), later: asks.later() }))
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
            wiring.router.handle('askOfItem', async ({ params, query }) => ({ items: asks.ofItem(params.lineId ?? '', query.reports?.split(',').filter(Boolean) ?? []) }))
            wiring.router.handle('itemMarks', async () => ({ items: listMarks(kernel) }))
            wiring.router.handle('itemMark', async ({ body }) => ({ items: mark(kernel, body) }))
            wiring.router.handle('askAnswer', async ({ params, body }) => asks.answer(params.id ?? '', body))
            wiring.router.handle('askReopen', async ({ params, body }) => asks.reopen(params.id ?? '', body.requestId))
            wiring.router.handle('askMark', async ({ body }) => asks.mark(body))
            wiring.provide('roundNotes', { note: (lineId, roundId) => asks.noteFor(lineId, roundId) })
            wiring.router.handle('askMute', async ({ params, body }) => mute(kernel, ports, asks, params.id ?? '', body.requestId))
            wiring.router.handle('handoverGet', async () => ({ handover: buildHandover(kernel, ports, asks) }))
            wiring.router.handle('memoryStages', async () => memoryStages(kernel))
            wiring.router.handle('overviewGet', async () => overview(kernel, ports, asks))
            const gate = new AskGate(kernel, ports, options.gate ?? gateMode(), options.gateTimeoutMs)
            wiring.provide('askGate', { check: (caller, input) => gate.check(caller, input), takeBack: (id) => asks.reopen(`inbox:${id}`, newId('back', kernel.clock.now())) })
            wiring.router.handle('askHeld', async ({ query }) => ({ items: listHeld(kernel, query.since) }))
            // Not in the contract: how often the check holds a question and how often it is forced (?since=ms).
            wiring.router.raw('GET', '/asks/gate', (req) => Response.json(gateStats(kernel, gate.mode, Number(new URL(req.url).searchParams.get('since')) || 0)))
            wiring.onTick('desk.answers', (now) => asks.resend(now))
        },
    }
}
