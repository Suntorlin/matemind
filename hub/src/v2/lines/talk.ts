/**
 * How much employees may talk among themselves: one employee starts at most 20 messages to others in an hour,
 * and two lines that asked each other 6 times without the user stop asking. The one who asks then decides it.
 * The user gets no card about it: it asked them to referee work they had not seen.
 * A question that only they can answer still goes to them, in its own words, with ask_user.
 * Only asks count for that. A tell, and an @ in a
 * group (nobody can say if it asks something), have a limit of their own that stops an echo.
 * What the user says in one of the two lines starts both counts again.
 */
import { actorKey, type Actor } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { refuse } from './errors'

export const TALK_PER_HOUR = 20
/** 小哈 asks everybody, and everybody tells 小哈: more, but not without end (replies to replies can fill a group). */
export const TALK_PER_HOUR_XIAOHA = 60
export const TALK_ROUNDS = 6
/** Tells and @ between two lines in 24 hours without the user. */
export const TALK_NOTES = 30
const HOUR = 3_600_000

/** Called before an ask, a tell or an @ in a group is written; throws the refusal. */
/** already: how many others the same message goes to before this one (they are not written yet, and count). */
export function checkTalk(kernel: V2Kernel, actor: Actor, input: { to: string; text: string; requestId: string; ask: boolean; already?: number }): void {
    if (actor.kind !== 'line') return
    const { db, namespace: ns } = kernel, now = kernel.clock.now(), from = String(actor.lineId), to = input.to
    const who = (id: string) => db.query('SELECT s.employee_id AS id, r.position FROM line_specs s LEFT JOIN employee_roles r ON r.employee_id = s.employee_id AND r.namespace = s.namespace WHERE s.line_id = ? AND s.namespace = ?').get(id, ns) as { id: string | null; position: string | null } | null
    const a = who(from), b = who(to)
    // Its own clones are its own work.
    if (!a?.id || !b?.id || a.id === b.id) return
    const xiaoha = a.position === 'overseer' || b.position === 'overseer', limit = xiaoha ? TALK_PER_HOUR_XIAOHA : TALK_PER_HOUR
    // A retry of one that went through gets its first answer again.
    if (db.query(`SELECT 1 FROM line_commands WHERE namespace = ? AND actor_id = ? AND operation IN ('line_open','post') AND request_id = ?`).get(ns, `${actorKey(actor)}@${actor.sessionId}`, input.requestId)) return

    // ask, tell, and @ in a group: each is one queue row from the line of one employee to the line of another.
    const SAID = `q.namespace = ? AND (q.kind IN ('ask','tell') OR (q.kind = 'message' AND q.scope LIKE 'chat:%'))`
    const sent = (db.query(`SELECT count(*) AS n FROM line_queue q JOIN line_specs f ON f.line_id = q.sender_line_id JOIN line_specs t ON t.line_id = q.destination_line_id
        WHERE ${SAID} AND q.created_at > ? AND f.employee_id = ? AND t.employee_id <> f.employee_id`).get(ns, now - HOUR, a.id) as { n: number }).n
    if (sent + (input.already ?? 0) >= limit) refuse('rate_limited', `You sent ${sent} messages to other employees in the last hour; ${limit} is the limit.`, 'Go on with what you know. If you cannot, use ask_user.')
    if (xiaoha) return

    const since = (db.query(`SELECT coalesce(max(created_at), 0) AS at FROM line_queue WHERE destination_line_id IN (?, ?) AND sender_line_id IS NULL AND kind IN ('message','trigger')`).get(from, to) as { at: number }).at
    // The two kinds do not touch each other: a full count of asks stops no tell, and the other way round.
    const n = (db.query(`SELECT count(*) AS n FROM line_queue q WHERE ${SAID} AND q.kind ${input.ask ? '=' : '<>'} 'ask' AND q.created_at >= ? AND ((q.sender_line_id = ? AND q.destination_line_id = ?) OR (q.sender_line_id = ? AND q.destination_line_id = ?))`)
        .get(ns, Math.max(since, now - 24 * HOUR), from, to, to, from) as { n: number }).n
    if (n < (input.ask ? TALK_ROUNDS : TALK_NOTES)) return
    const nameB = nameOf(kernel, b.id) ?? '另一位员工'
    if (!input.ask) refuse('rate_limited', `You and ${nameB} sent each other ${n} messages in 24 hours without the user; ${TALK_NOTES} is the limit. This one was not sent.`, 'Do not send it again. Go on with your own work. Only if you cannot go on without an answer, use kind=ask.')
    refuse('rate_limited', `You and ${nameB} asked each other ${n} times without the user; ${TALK_ROUNDS} is the limit. This question was not sent.`, 'Do not ask again. Decide it yourself with what you know, go on, and write in your hand-in what you decided and why. Only if nobody but the user can decide it, ask that question itself with ask_user.')
}

/**
 * A delivered clone can deliver again after one more word. Its own employee's lines may ask it again at most
 * FOLLOW_UPS times since the user last spoke in either line; the next one is refused. The user gets no card about it (see
 * above). Only the asking side is stopped: a refused hand-in would hang its report nowhere.
 */
export const FOLLOW_UPS = 6
export function checkFollowUp(kernel: V2Kernel, actor: Actor, input: { to: string; text: string; requestId: string }): void {
    if (actor.kind !== 'line') return
    const { db, namespace: ns } = kernel, now = kernel.clock.now(), from = String(actor.lineId), to = input.to
    const dest = db.query(`SELECT w.kind, w.status, s.employee_id AS emp FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.id = ? AND w.namespace = ?`).get(to, ns) as { kind: string; status: string; emp: string | null } | null
    if (!dest || dest.kind !== 'clone' || dest.status !== 'delivered' || !dest.emp) return
    const own = db.query('SELECT employee_id AS emp FROM line_specs WHERE line_id = ? AND namespace = ?').get(from, ns) as { emp: string | null } | null
    if (own?.emp !== dest.emp) return
    if (db.query(`SELECT 1 FROM line_commands WHERE namespace = ? AND actor_id = ? AND operation IN ('post', 'line_open', 'update') AND request_id = ?`).get(ns, `${actorKey(actor)}@${actor.sessionId}`, input.requestId)) return
    const since = (db.query(`SELECT coalesce(max(created_at), 0) AS at FROM line_queue WHERE destination_line_id IN (?, ?) AND sender_line_id IS NULL AND kind IN ('message','trigger')`).get(from, to) as { at: number }).at
    const first = (db.query('SELECT coalesce(min(created_at), 0) AS at FROM deliveries WHERE line_id = ? AND created_at >= ?').get(to, since) as { at: number }).at
    if (!first) return
    const n = (db.query(`SELECT count(*) AS n FROM line_queue WHERE sender_line_id = ? AND destination_line_id = ? AND created_at >= ? AND kind IN ('message','ask','tell')`).get(from, to, first) as { n: number }).n
    if (n < FOLLOW_UPS) return
    refuse('rate_limited', `You asked this clone ${n} times after it handed in, without the user; ${FOLLOW_UPS} is the limit. This was not sent.`, 'Do not ask it again. Take its last delivery and finish what is left yourself. If much is left, open one new clone with everything that is still wrong in one brief. Do not ask the user about this.')
}

/** The employees table is v1's: an instance without it has no names. */
function nameOf(kernel: V2Kernel, id: string): string | null {
    try { return (kernel.db.query('SELECT name FROM employees WHERE id = ?').get(id) as { name: string } | null)?.name ?? null } catch { return null }
}
