/**
 * inbox context: the attention gate (收件箱). Everything that needs the user is one InboxItem:
 * decision, delivery, violation, fault, digest. Other contexts write through kernel.inbox.put;
 * this module serves the list, the actions, and the ask_user tool.
 */
import { actorKey } from '@matemind/protocol/v2'
import type { V2Module } from '../kernel/ports'
import { act, getItem, listItems } from './store'
import { writeLog } from './log'

export const inboxModule: V2Module = {
    name: 'inbox',
    install(kernel, wiring) {
        wiring.router.read('inboxList', ({ query }) => listItems(kernel, query))
        wiring.router.handle('inboxAct', async ({ params, body }) => {
            const id = params.id ?? ''
            // 撤回 of a decision undoes what the answer did, not only the item (desk context).
            if (body.action === 'reopen' && kernel.askGate && getItem(kernel, id)?.kind === 'decision') {
                const back = await kernel.askGate.takeBack(id)
                if (!back.ok) return back
            }
            return act(kernel, id, body)
        })

        wiring.mcp.handle('log', async (caller, input) => writeLog(kernel, caller, input))

        wiring.mcp.handle('ask_user', async (caller, input) => {
            const dedupeKey = `ask:${actorKey(caller)}:${input.request_id}`
            // Idempotent on request_id for the life of the item, not only while it is open.
            const seen = kernel.db.query('SELECT id FROM inbox_items WHERE namespace = ? AND dedupe_key = ?').get(kernel.namespace, dedupeKey) as { id: string } | null
            if (seen) return { inbox_item_id: seen.id }
            const held = await kernel.askGate?.check(caller, input)
            if (held) return held
            const lineId = caller.kind === 'line' ? caller.lineId : null
            const spec = lineId ? (kernel.db.query('SELECT employee_id, title FROM line_specs WHERE line_id = ?').get(lineId) as { employee_id: string | null; title: string | null } | null) : null
            const id = kernel.db.transaction(() =>
                kernel.inbox.put({
                    kind: 'decision',
                    title: input.question.slice(0, 120),
                    lineId,
                    employeeId: spec?.employee_id ?? null,
                    dedupeKey,
                    payload: { question: input.question, options: input.options, source: actorKey(caller) },
                }),
            )()
            // The card stands either way. A refusal is the one answer of which the CLI passes the words on to the employee.
            return kernel.askGate?.asked(caller, id, input) ?? { inbox_item_id: id }
        })
    },
}
