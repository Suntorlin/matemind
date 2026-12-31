/**
 * What an item waits for that no table can show: a colleague who answers later, a release, somebody outside. Its employee says it with waiting_on, in the turn that ends with the waiting.
 *
 * Nobody has to take it back: it counts only while that turn is the newest one of the line. The next words, from whoever, end it.
 * It has an end of its own too, so that a thing nobody comes back to is not out of sight for good.
 *
 * Whom it waits for is free words, so no table says whose end would end it. Two things can be told for certain: the lines it sent out
 * itself, and a line it names by its number. When one of them hands in elsewhere, ends or stands still, the one who waits is woken once
 * (newsOf; else the user has to ask about something nobody is at any more). Any other name stays a word.
 */
import type { Actor, ItemStanding } from '@matemind/protocol/v2'
import { ownWords } from '../kernel/ownWords'
import type { V2Kernel } from '../kernel/ports'
import { SETTLE_MS, titleOf } from './closeNotice'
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
    const wakes = targetsOf(kernel, { line_id: caller.lineId, who, what }).filter((t) => !OVER.has(t.status))
    // Its tool shows `who` back to it: so it hears which ends will wake it, and does not look every few minutes.
    return { ok: true, who: wakes.length ? `${who}（${wakes.slice(0, 5).map((t) => `line/${t.id}`).join('、')} 交付、结束或停住时会叫醒你）` : who, until }
}

/** The wait of the first of these lines that has one, a wait that is not over yet before one that is. */
export function waitOf(kernel: V2Kernel, lineIds: string[], now: number): Wait | null {
    return kernel.db.query(`SELECT w.who, w.what, w.since, w.until FROM line_waits w JOIN json_each(?1) j ON j.value = w.line_id
        WHERE w.round_id = (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = w.line_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)
        ORDER BY w.until > ?2 DESC, j.key LIMIT 1`).get(JSON.stringify(lineIds), now) as Wait | null
}

/* --------------------------------------------- what it waits for is over */

/** Nobody moved on it for this long, and nothing says that it waits itself: it stands still. */
export const STILL_MS = 10 * 60_000
const OVER = new Set(['closed', 'failed'])
interface Marked { line_id: string; who: string; what: string }
interface Target { id: string; kind: string; status: string; closed_at: number | null; title: string | null; /** It was sent out by the one who waits: its hand-in comes by itself. */ own: boolean }
/** One thing that happened. key: told once, however often it is looked at. */
interface News { key: string; at: number; text: string }

/** A line by its number, whole or the first 8 characters, as the lists show it. Eight letters of something else hardly ever name one. */
const NUMBER = /(?<![0-9a-f-])([0-9a-f]{8})(-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?(?![0-9a-f])/g

function targetsOf(kernel: V2Kernel, w: Marked): Target[] {
    const { db, namespace } = kernel, COLS = 'w.id, w.kind, w.status, w.closed_at, coalesce(s.title, s.brief) AS title'
    const own = db.query(`SELECT ${COLS}, 1 AS own FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.parent_id = ? AND w.upstream = 'line' AND w.kind IN ('clone','task','subtask','review','ask')`).all(w.line_id) as Target[]
    const named = [...`${w.who} ${w.what}`.matchAll(NUMBER)].flatMap((m) => {
        const hits = db.query(`SELECT ${COLS}, 0 AS own FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.namespace = ? AND w.id >= ? AND w.id < ? AND w.kind NOT IN ('main','key','chat') LIMIT 2`).all(namespace, m[0], `${m[0]}~`) as Target[]
        return hits.length === 1 ? hits : [] // two lines begin like that: nobody can say which
    })
    const seen = new Set([w.line_id])
    return [...own, ...named].flatMap((t) => (seen.has(t.id) ? [] : (seen.add(t.id), [{ ...t, own: !!t.own }])))
}

const AT_WORK = `(EXISTS (SELECT 1 FROM line_rounds r WHERE r.destination_line_id = w.id AND r.status IN ('claimed','sent','running'))
    OR EXISTS (SELECT 1 FROM line_queue q WHERE q.destination_line_id = w.id AND q.status IN ('pending','enqueued','running'))
    OR EXISTS (SELECT 1 FROM spawn_operations o WHERE o.line_id = w.id AND o.status IN ('requested','started')))`

function newsAbout(kernel: V2Kernel, waiter: string, since: number, t: Target, held: (lineId: string) => boolean): News | null {
    const { db, clock } = kernel, now = clock.now(), ref = `《${titleOf(t.title)}》（line/${t.id}）`
    const given = db.query('SELECT id, text, to_line_id, created_at AS at FROM deliveries WHERE line_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(t.id) as { id: string; text: string; to_line_id: string | null; at: number } | null
    // What was handed to the one who waits came as a message of its own.
    if (given && given.at > since && given.to_line_id !== waiter) return { key: `given:${given.id}`, at: given.at, text: `${ref}交付了：${ownWords(given.text).replace(/\s+/g, ' ').trim().slice(0, 200)}` }
    if (OVER.has(t.status)) {
        const asked = (db.query('SELECT max(created_at) AS at FROM line_queue WHERE sender_line_id = ? AND destination_line_id = ?').get(waiter, t.id) as { at: number | null }).at ?? 0
        // It had handed in, and was put away afterwards: no news.
        if (t.own && ((t.closed_at ?? 0) <= since || (given && given.at >= asked))) return null
        const by = (db.query("SELECT actor FROM line_events WHERE line_id = ? AND type = 'line_status' AND json_extract(data, '$.to') IN ('closed','failed') ORDER BY id DESC LIMIT 1").get(t.id) as { actor: string } | null)?.actor ?? ''
        if (by === `line:${waiter}`) return null
        const how = t.status === 'failed' ? '没做成，已经停了' : by === 'user' ? '被用户关了，不要重开' : by === `line:${t.id}` ? '自己结束了' : by.startsWith('line:') ? `被同事关了（${by.replace(':', '/')}）` : '被系统收起了'
        return { key: `over:${t.id}:${t.closed_at ?? 0}`, at: Math.max(t.closed_at ?? 0, since), text: `${ref}${how}${given ? '' : '，没有交付'}` }
    }
    // An ask has no session of its own, and has a time limit that speaks up. One that handed in rests.
    if (t.kind === 'ask' || (t.own && t.status === 'delivered')) return null
    const last = db.query('SELECT id, status, finished_at AS at FROM line_rounds WHERE destination_line_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(t.id) as { id: string; status: string; at: number | null } | null
    if (!last?.at || !stands(kernel, t.id, now, held(t.id))) return null
    const from = Math.max(last.at, since)
    if (now - from < STILL_MS) return null
    const why = held(t.id) ? '它被暂停着，恢复之前不会动' : last.status === 'completed' ? (given ? '上一轮做完了，没有新的交付' : '上一轮做完了，没有交付') : last.status === 'failed' ? '上一轮失败了' : '上一轮没做完就断了'
    return { key: `still:${last.id}`, at: from + STILL_MS, text: `${ref}停住 ${Math.floor((now - last.at) / 60_000)} 分钟了，没有人在动：${why}` }
}

/** Neither it nor anything it sent out is at work, it does not say that it waits, and the user has no question of it before them. */
function stands(kernel: V2Kernel, id: string, now: number, held: boolean): boolean {
    const { db } = kernel
    if (db.query("SELECT 1 FROM line_rounds WHERE destination_line_id = ? AND status IN ('claimed','sent','running')").get(id)) return false
    if (held) return true
    if (db.query(`SELECT 1 FROM work_lines w WHERE w.id = ? AND ${AT_WORK}`).get(id) || waitOf(kernel, [id], now)?.until! > now) return false
    if (db.query("SELECT 1 FROM inbox_items WHERE line_id = ? AND kind = 'decision' AND status IN ('open','seen') LIMIT 1").get(id) || kernel.openAsks?.lines('soon').includes(id)) return false
    return !(db.query("SELECT id FROM work_lines WHERE parent_id = ? AND status IN ('opening','running','blocked')").all(id) as { id: string }[]).some((c) => !stands(kernel, c.id, now, false))
}

/** Who waits, sits idle, and has news of what it waits for that it was not told yet. All of it in one: a wait is ended once. */
export function newsOf(kernel: V2Kernel, told: (key: string) => boolean, held: (lineId: string) => boolean): { lineId: string; keys: string[]; text: string }[] {
    const { db, namespace, clock } = kernel, now = clock.now()
    const waits = db.query(`SELECT o.line_id, o.who, o.what, o.since FROM line_waits o JOIN work_lines w ON w.id = o.line_id
        WHERE o.namespace = ? AND o.until > ? AND w.status IN ('opening','running','blocked','delivered') AND NOT ${AT_WORK}
          AND o.round_id = (SELECT r.id FROM line_rounds r WHERE r.destination_line_id = o.line_id ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)`).all(namespace, now) as (Marked & { since: number })[]
    return waits.flatMap((w) => {
        const news = targetsOf(kernel, w).flatMap((t) => newsAbout(kernel, w.line_id, w.since, t, held) ?? []).map((n) => ({ ...n, key: `waited:${w.line_id}:${n.key}` })).filter((n) => !told(n.key))
        // More may follow at once: they go together.
        if (!news.length || now - Math.min(...news.map((n) => n.at)) < SETTLE_MS) return []
        return [{ lineId: w.line_id, keys: news.map((n) => n.key), text: [`你在等「${w.who}」：${w.what}。等的有动静了：`, ...news.map((n) => `- ${n.text}`), '全文和经过用 get 看。能往下做就做；停住的可以发一句话问它，或者自己接手；还要等就重新标 waiting_on。'].join('\n') }]
    })
}
