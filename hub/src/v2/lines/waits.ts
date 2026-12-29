/**
 * What an item waits for that no table can show: a colleague who answers later, a release, somebody outside. Its employee says it with waiting_on, in the turn that ends with the waiting.
 *
 * Nobody has to take it back: it counts only while that turn is the newest one of the line. The next words, from whoever, end it.
 * It has an end of its own too, so that a thing nobody comes back to is not out of sight for good.
 */
import type { Actor, ItemStanding } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { refuse } from './errors'

export type Wait = NonNullable<ItemStanding['waits']>
type Input = { who: string; what: string; minutes: number }

/** The user is no colleague: what waits for them must stay in their sight. */
const USER = /^(?:用户|user|你|老板|我)$/i
const one = (text: string) => text.replace(/\s+/g, ' ').trim()

export function markWait(kernel: V2Kernel, caller: Actor, input: Input): { ok: true; who: string; until: number } {
    const { db, namespace, clock } = kernel
    if (caller.kind !== 'line') refuse('forbidden', 'This tool is for sessions that hold a line.')
    const line = db.query('SELECT kind FROM work_lines WHERE id = ?').get(caller.lineId) as { kind: string } | null
    if (!line) refuse('not_found', 'Your line is gone.')
    if (line.kind === 'main' || line.kind === 'key') refuse('invalid_transition', 'This is a standing dialogue, not an item. It stands on no list, so there is nothing to mark.', 'Go on without it.')
    const who = one(input.who), what = one(input.what)
    if (!who || !what) refuse('invalid_input', 'who and what need words.')
    if (USER.test(who)) refuse('invalid_input', 'The user cannot be the one you wait for: the item would leave their list.', 'To have them decide use ask_user. If they only have to read your answer, end your turn.')
    const round = db.query(`SELECT id FROM line_rounds WHERE destination_line_id = ? AND status IN ('claimed','sent','running') ORDER BY created_at DESC, rowid DESC LIMIT 1`).get(caller.lineId) as { id: string } | null
    if (!round) refuse('invalid_transition', 'No turn of this line runs.', 'Mark it in the turn that ends with the waiting.')
    const now = clock.now(), until = now + input.minutes * 60_000
    db.query(`INSERT INTO line_waits (line_id, namespace, round_id, who, what, since, until) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (line_id) DO UPDATE SET round_id = excluded.round_id, who = excluded.who, what = excluded.what, since = excluded.since, until = excluded.until`).run(caller.lineId, namespace, round.id, who, what, now, until)
    return { ok: true, who, until }
}

/** The wait of the first of these lines that has one, a wait that is not over yet before one that is. */
export function waitOf(kernel: V2Kernel, lineIds: string[], now: number): Wait | null {
    return kernel.db.query(`SELECT w.who, w.what, w.since, w.until FROM line_waits w JOIN json_each(?1) j ON j.value = w.line_id
        WHERE w.round_id = (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = w.line_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)
        ORDER BY w.until > ?2 DESC, j.key LIMIT 1`).get(JSON.stringify(lineIds), now) as Wait | null
}
