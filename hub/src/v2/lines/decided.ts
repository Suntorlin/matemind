/**
 * What the user decided before, for an employee that looks it up.
 * They decide in three places: on a card, on a question of a report, and in plain words in the dialogue. A search
 * finds all of them, whatever line they belong to.
 *
 * All of it is a lead, never a go-ahead: the same words in another thing mostly get another answer. So each one carries its date, its report and its item, the newest stands first, and one that was decided again
 * says so. Read when asked, nothing is stored. Read-only on the tables of the inbox, the desk and memory.
 *
 * Who sees what is as before: decisions by the coordinates of their record, the user's words only within the employee they were said to.
 * A key or a password in them is blacked out.
 */
import type { Database } from 'bun:sqlite'
import type { CoordinateSet } from '@matemind/protocol/v2'
import { alike, sameAsked } from '../desk/older'
import { GO_AHEAD, changesMind, hasWords, passedOn, sharedTerms, tellingWords, withoutFiles, withoutSteps } from '../desk/words'
import { ownWords } from '../kernel/ownWords'
import { secretSpans } from '../plan/history'
import { bareLabel, headOf } from './conclusion'

export const LEAD = '线索，不算同意'
export const CHANGED = '后来改了'
export const DECIDED_NOTE = `用户在这件事里定过的和说过的，新的在前。${LEAD}：先看日期和当时问的是什么，同一个动作、同一个东西才照做；前后不一致，靠后的算；标了「${CHANGED}」的不算数。`

const CUT = { title: 60, question: 160, choice: 200, words: 300 } as const
/** Read for one search. The oldest fall out first. */
const POOL = { decisions: 3000, words: 1000 } as const
const PICK = { decisions: 4, words: 3 } as const
const OF_ITEM = { decisions: 12, words: 12 } as const
/** How much of what is asked must stand in a decision, rare words counting more. */
const FITS = 0.34
/** Words this soon after a decision, and this short, are likely about it. */
const SOON = { ms: 30 * 60_000, chars: 40 } as const

type From = '提问卡' | '报告选择题' | '旧记录' | '对话'
export interface Past {
    ref: string
    from: From
    at: number
    /** Of the report. */
    title: string | null
    /** Null: plain words in the dialogue. */
    question: string | null
    options: string[]
    choice: string
    lineId: string | null
    employeeId: string | null
    coordinates: CoordinateSet
    /** The words the thing began with. */
    opening?: true
    /** Decided again since, and differently: how. */
    changed?: string
    /** What the user wrote in the same thing after it that may turn it. */
    later?: string
}

const hasTable = (db: Database, name: string) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Keys and passwords out, on one line, cut. */
function shown(text: string, max: number): string {
    let out = '', at = 0
    for (const [from, to] of secretSpans(text).sort((a, b) => a[0] - b[0])) {
        if (to <= at) continue
        out += from > at ? `${text.slice(at, from)}〔密钥，略〕` : ''
        at = to
    }
    const line = flat(out + text.slice(at))
    return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
const pad = (n: number) => String(n).padStart(2, '0')
function dayAndTime(at: number): string {
    const d = new Date(at)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/* --------------------------------------------------------------- the thing a line is part of */

/** The line at the top of a thing: below the main dialogue, or without anything above it. A main dialogue is its own. */
function rootsOf(db: Database): (lineId: string) => string {
    const up = db.query('SELECT l.kind, l.parent_id AS up, p.kind AS above FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id WHERE l.id = ?'), kept = new Map<string, string>()
    return (lineId) => {
        const had = kept.get(lineId)
        if (had) return had
        let id = lineId
        for (let depth = 0; depth < 32; depth++) {
            const at = up.get(id) as { kind: string; up: string | null; above: string | null } | null
            if (!at || at.kind === 'main' || at.kind === 'key' || !at.up || at.above === 'main' || at.above === 'key') break
            id = at.up
        }
        kept.set(lineId, id)
        return id
    }
}
const isMain = (db: Database, lineId: string) => ['main', 'key'].includes((db.query('SELECT kind FROM work_lines WHERE id = ?').get(lineId) as { kind: string } | null)?.kind ?? '')

/** The employee a line belongs to. A helper that names none belongs to the one at the top. */
export const ownerOf = (db: Database, lineId: string): string | null =>
    (db.query('SELECT coalesce(s.employee_id, r.employee_id) AS id FROM line_specs s JOIN work_lines w ON w.id = s.line_id LEFT JOIN line_specs r ON r.line_id = w.root_id WHERE s.line_id = ?').get(lineId) as { id: string | null } | null)?.id ?? null

/** Every line of the thing this one is part of: what is above it, and the helpers. Only those of the same employee: a colleague who helps with one step does not read the rest. */
function linesOfItem(db: Database, lineId: string): string[] {
    const root = rootsOf(db)(lineId), owner = ownerOf(db, lineId)
    if (isMain(db, root)) return [root]
    return (db.query('WITH RECURSIVE tree(id) AS (SELECT ? UNION SELECT l.id FROM work_lines l JOIN tree t ON l.parent_id = t.id) SELECT id FROM tree LIMIT 500').all(root) as { id: string }[]).map((r) => r.id).filter((id) => id === lineId || ownerOf(db, id) === owner)
}

/* --------------------------------------------------------------- cards and questions of reports */

type Row = {
    id: string; question: string; options: string; choice: string; coordinates: string; ref: string | null; at: number
    istatus: string | null; payload: string | null; iline: string | null
    aid: string | null; report_id: string | null; qkey: string | null; achoice: string | null; note: string | null; gone: number | null; aline: string | null; title: string | null
}
type Payload = { question?: string; options?: { id: string; label: string }[]; answer?: string; source?: string }
const parsed = <T>(text: string | null, or: T): T => { try { return text ? JSON.parse(text) as T : or } catch { return or } }

function answerOfCard(p: Payload): { choice: string; note: string } | null {
    if (!p.answer) return null
    const option = p.options?.find((o) => p.answer === o.id || p.answer!.startsWith(`${o.id}：`))
    return option ? { choice: bareLabel(option.label), note: p.answer.slice(option.id.length).replace(/^：/, '') } : { choice: p.answer, note: '' }
}

/** What stands, newest first. One that was taken back is out, unless the same question was answered again: then it is there as changed. */
function standing(db: Database, namespace: string, lines: string[] | null): Past[] {
    const reports = hasTable(db, 'reports'), only = lines ? JSON.stringify(lines) : null
    const rows = db.query(`SELECT d.id, d.question, d.options, d.choice, d.coordinates, d.source_ref AS ref, d.created_at AS at,
            i.status AS istatus, i.payload, i.line_id AS iline,
            a.id AS aid, a.report_id, a.question_key AS qkey, a.choice AS achoice, a.note, a.withdrawn_at AS gone, a.line_id AS aline, ${reports ? 'r.title' : 'NULL'} AS title
        FROM decision_records d
        LEFT JOIN inbox_items i ON i.id = CASE WHEN d.source_ref LIKE 'inbox:%' THEN substr(d.source_ref, 7) END
        LEFT JOIN report_ask_answers a ON a.id = CASE WHEN d.source_ref LIKE 'report_answer:%' THEN substr(d.source_ref, 15) END
        ${reports ? 'LEFT JOIN reports r ON r.id = a.report_id' : ''}
        WHERE d.namespace = ?1 AND d.decided_by = 'user' AND (?2 IS NULL OR coalesce(i.line_id, a.line_id) IN (SELECT value FROM json_each(?2)))
        ORDER BY d.created_at DESC, d.rowid DESC LIMIT ?3`).all(namespace, only, POOL.decisions) as Row[]
    const out: Past[] = [], newest = new Map<string, Past>()
    for (const r of rows) {
        const base = { ref: `decision:${r.id}`, question: r.question, options: parsed<string[]>(r.options, []), coordinates: parsed<CoordinateSet>(r.coordinates, {}) }
        const employeeId = base.coordinates.employee ?? null
        if (r.ref?.startsWith('inbox:')) {
            if (r.istatus !== 'done') continue
            const now = newest.get(r.ref), said = now ? null : answerOfCard(parsed<Payload>(r.payload, {}))
            const past: Past = { ...base, from: '提问卡', at: r.at, title: null, choice: said ? [said.choice, said.note].filter(Boolean).join('。') : bareLabel(r.choice), lineId: r.iline, employeeId }
            if (!now) newest.set(r.ref, past)
            else if (alike(past.choice, now.choice) < 1) past.changed = now.choice
            else continue
            out.push(past)
        } else if (r.ref?.startsWith('report_answer:')) {
            if (!r.aid) continue
            const key = `${r.report_id} ${r.qkey}`, now = newest.get(key)
            const past: Past = { ...base, from: '报告选择题', at: r.at, title: r.title, choice: [r.achoice && bareLabel(r.achoice), r.note].filter(Boolean).join('。'), lineId: r.aline, employeeId }
            if (r.gone === null) { if (!now) newest.set(key, past) }
            else if (now && alike(past.choice, now.choice) < 1) past.changed = now.choice
            else continue
            out.push(past)
        } else out.push({ ...base, from: '旧记录', at: r.at, title: null, choice: bareLabel(r.choice), lineId: null, employeeId })
    }
    // The record of a card is written a moment after the press, and not at all when that step failed.
    const kept = new Set(rows.map((r) => r.ref))
    const cards = db.query(`SELECT i.id, i.payload, i.line_id AS line, i.updated_at AS at, s.employee_id AS employee FROM inbox_items i LEFT JOIN line_specs s ON s.line_id = i.line_id
        WHERE i.namespace = ?1 AND i.kind = 'decision' AND i.status = 'done' AND i.line_id IS NOT NULL AND (?2 IS NULL OR i.line_id IN (SELECT value FROM json_each(?2))) ORDER BY i.updated_at DESC, i.rowid DESC LIMIT ?3`).all(namespace, only, POOL.decisions) as { id: string; payload: string; line: string; at: number; employee: string | null }[]
    for (const c of cards) {
        if (kept.has(`inbox:${c.id}`)) continue
        const p = parsed<Payload>(c.payload, {}), said = answerOfCard(p)
        if (!said || !p.question || p.source?.startsWith('memory:')) continue
        // Without an owner nobody can tell who may read it: only its own item does (lines).
        if (!c.employee && !lines) continue
        out.push({ ref: `inbox:${c.id}`, from: '提问卡', at: c.at, title: null, question: p.question, options: (p.options ?? []).map((o) => o.label), choice: [said.choice, said.note].filter(Boolean).join('。'), lineId: c.line, employeeId: c.employee, coordinates: { user: namespace, ...(c.employee ? { employee: c.employee } : {}) } })
    }
    return out.sort((a, b) => b.at - a.at)
}

/** The same question of the same thing answered twice: with another answer the older one is changed, with the same one it says nothing new.
 *  A main dialogue is about many things, and 「这批要不要上线？」 is asked there for each of them: there only the same report counts. Newest first. */
function settleRepeats(db: Database, all: Past[], rootOf: (lineId: string) => string): Past[] {
    const byRoot = new Map<string, Past[]>(), out: Past[] = []
    for (const p of all) {
        const root = p.lineId && rootOf(p.lineId), newer = root ? byRoot.get(root) ?? [] : [], main = newer.length > 0 && isMain(db, root!)
        const again = p.question === null || p.changed ? undefined : newer.find((n) => n.question !== null && !n.changed && (!main || (p.title !== null && p.title === n.title)) && sameAsked({ question: headOf(p.question!), options: p.options.map(bareLabel) }, { question: headOf(n.question), options: () => n.options.map(bareLabel) }))
        if (again && alike(again.choice, p.choice) === 1) continue
        const kept = again ? { ...p, changed: again.choice } : p
        if (root) byRoot.set(root, [...newer, kept])
        out.push(kept)
    }
    return out
}

/* --------------------------------------------------------------- the dialogue */

/** Rows under the user's name that Matemind or an agent wrote. */
const NOT_THEIRS = /这件汇总是 ?Matemind ?自动开的|^\[(?:用户|小哈|Matemind)|^Matemind |^《[\s\S]*?》我定了/
/** Notes on a report quote what an agent wrote, so they are no lead for a search. */
const NOTES = /^\d+ 条批注/

/** The words an item began with, as the user wrote them. Matemind may have split what they wrote and put a title or steps in place of it: then only what stands in their own text. */
export function beganWith(db: Database, lineId: string, text: string): string {
    const own = withoutFiles(withoutSteps(text)), bare = (t: string) => t.replace(/\s+/g, '')
    const plan = db.query('SELECT c.segments FROM plan_parts p JOIN compose_plans c ON c.id = p.plan_id WHERE p.final_line_id = ? LIMIT 1').get(lineId) as { segments: string } | null
    return plan && !bare((JSON.parse(plan.segments) as string[]).join('')).includes(bare(own)) ? '' : own
}

/** What the user wrote themselves, newest first: not what they took back, not what somebody passed on, no bare link. */
function wordsOf(db: Database, namespace: string, at: { lines: string[] } | { employeeId: string }, limit: number): Past[] {
    const rows = db.query(`SELECT q.id, q.text, q.kind, q.created_at AS at, q.destination_line_id AS line, s.employee_id AS employee FROM line_queue q JOIN line_commands c ON c.id = q.command_id LEFT JOIN line_specs s ON s.line_id = q.destination_line_id
        WHERE q.namespace = ? AND c.actor_id = 'user' AND q.sender_line_id IS NULL AND q.status NOT IN ('canceled','returned','failed') AND c.request_id NOT LIKE 'ask:%' AND c.request_id NOT GLOB 'ob_*'
          AND (q.kind = 'message' OR (q.kind = 'trigger' AND c.request_id LIKE 'open:%')) AND ${'lines' in at ? 'q.destination_line_id IN (SELECT value FROM json_each(?))' : 's.employee_id = ?'}
        ORDER BY q.created_at DESC, q.rowid DESC LIMIT ?`).all(namespace, 'lines' in at ? JSON.stringify(at.lines) : at.employeeId, limit) as { id: string; text: string; kind: string; at: number; line: string; employee: string | null }[]
    const had = new Set<string>()
    return rows.flatMap((r): Past[] => {
        const own = ownWords(r.text), text = r.kind === 'trigger' ? beganWith(db, r.line, own) : withoutFiles(own)
        if (!hasWords(text) || passedOn(text) || NOT_THEIRS.test(text) || /^\s*撤回：/.test(text) || had.has(flat(text))) return []
        had.add(flat(text))
        return [{ ref: `message:${r.id}`, from: '对话', at: r.at, title: null, question: null, options: [], choice: text, lineId: r.line, employeeId: r.employee, coordinates: {}, ...(r.kind === 'trigger' ? { opening: true as const } : {}) }]
    })
}

/** The user's own words in the dialogue of this one line since then, newest first. */
export function saidSince(db: Database, lineId: string, since: number): string[] {
    const line = db.query('SELECT namespace FROM work_lines WHERE id = ?').get(lineId) as { namespace: string } | null
    return line ? wordsOf(db, line.namespace, { lines: [lineId] }, 50).filter((w) => w.at > since && !w.opening && !NOTES.test(w.choice)).map((w) => w.choice) : []
}

/** 「做海报」 is a task and decides nothing; 「做海报，不要二维码，做好直接发我」 does. */
const setsSomething = (text: string) => GO_AHEAD.test(text) || /不要|不用|别(?![的人处名])|只(?!是)|必须|一定要|以后/.test(text)
/** It only asks something. */
const onlyAsks = (text: string) => flat(text).split(/(?<=[。！？!?；;])/u).filter((s) => s.trim()).every((s) => /(?:[？?]|[吗呢])\s*$/.test(s))

/* --------------------------------------------------------------- by thing */

/** For get: all the user decided and said in the thing this line is part of, newest first. */
export function decidedInItem(db: Database, namespace: string, lineId: string) {
    const lines = linesOfItem(db, lineId), root = rootsOf(db)(lineId)
    const decided = settleRepeats(db, standing(db, namespace, lines), () => root).slice(0, OF_ITEM.decisions), words = wordsOf(db, namespace, { lines }, OF_ITEM.words)
    return [...decided, ...words].sort((a, b) => b.at - a.at).map((p) => ({
        when: dayAndTime(p.at), from: p.from,
        ...(p.title ? { report: shown(p.title, CUT.title) } : {}),
        ...(p.question !== null ? { question: shown(headOf(p.question), CUT.question), choice: shown(p.choice, CUT.choice) } : { said: shown(p.choice, CUT.words) }),
        ...(p.changed ? { changed: `${CHANGED}：${shown(p.changed, CUT.choice)}` } : {}),
        ...(p.lineId && p.lineId !== lineId ? { line: `line/${p.lineId}` } : {}),
        at: p.at,
    }))
}

/* --------------------------------------------------------------- by words */

/** Those that fit the query best. Rare words count more; one that stands nowhere, or was only guessed to be a word, counts half. Nothing leaves the machine and no model is asked. */
function fitting(query: string, all: Past[], max: number): Past[] {
    const words = tellingWords(query), docs = all.map((p) => ({ p, text: [p.title, p.question && headOf(p.question), p.choice].filter(Boolean).join('\n').slice(0, 2000).normalize('NFKC').toLowerCase() }))
    const count = new Map([...words.sure, ...words.guessed].map((t) => [t, docs.filter((d) => d.text.includes(t)).length])), asked = [...words.sure, ...words.guessed.filter((t) => count.get(t)!)]
    if (!asked.length || !docs.length) return []
    const sure = new Set(words.sure), weight = new Map(asked.map((t) => { const n = count.get(t)!; return [t, Math.log(1 + docs.length / (1 + n)) * (n && sure.has(t) ? 1 : 0.5)] })), full = [...weight.values()].reduce((a, b) => a + b, 0)
    return docs.map(({ p, text }) => { const hit = asked.filter((t) => text.includes(t)); return { p, n: hit.length, score: hit.reduce((s, t) => s + weight.get(t)!, 0) / full } })
        .filter((x) => x.score >= FITS && x.n >= (asked.length >= 4 ? 2 : 1)).sort((a, b) => b.score - a.score || b.p.at - a.p.at).slice(0, max).map((x) => x.p)
}

/** What they wrote in the same thing after a decision that may turn it: about the same words, or a short word right after it. */
function turnedBy(p: Past, words: Past[], sameThing: (lineId: string) => boolean): string | undefined {
    const about = [p.question, p.choice, ...p.options].join('\n')
    return words.find((w) => w.at > p.at && w.lineId && sameThing(w.lineId) && !NOTES.test(w.choice) && changesMind(w.choice)
        && (sharedTerms(w.choice, about) > 0 || (w.at - p.at < SOON.ms && w.choice.length <= SOON.chars)))?.choice
}

export interface Looker { coordinates: CoordinateSet; employeeId: string | null; lineId: string | null }

/** For memory_search: what the user decided or said before about these words, newest first. */
export function searchDecided(db: Database, namespace: string, who: Looker, query: string): Past[] {
    const rootOf = rootsOf(db)
    // A record without an employee is out: nobody can tell who may read it. As for memories, who names no domain sees those of every domain.
    const visible = (p: Past) => p.employeeId !== null && Object.entries(p.coordinates).every(([layer, value]) => who.coordinates[layer] === value || (layer === 'domain' && !who.coordinates.domain))
    const decided = settleRepeats(db, standing(db, namespace, null).filter(visible), rootOf), words = who.employeeId ? wordsOf(db, namespace, { employeeId: who.employeeId }, POOL.words) : who.lineId ? wordsOf(db, namespace, { lines: [who.lineId] }, POOL.words) : []
    const picked = new Set(fitting(query, decided, PICK.decisions))
    // The answer that holds stands beside the one it changed.
    for (const p of [...picked]) if (p.changed) { const now = decided.find((n) => !n.changed && n.choice === p.changed && n.lineId && p.lineId && rootOf(n.lineId) === rootOf(p.lineId)); if (now) picked.add(now) }
    const withLater = [...picked].map((p) => {
        if (!p.lineId || p.changed || isMain(db, rootOf(p.lineId))) return p
        const root = rootOf(p.lineId), later = turnedBy(p, words, (id) => rootOf(id) === root)
        return later ? { ...p, later } : p
    })
    return [...withLater, ...fitting(query, words.filter((w) => !NOTES.test(w.choice) && !onlyAsks(w.choice) && (!w.opening || setsSomething(w.choice))), PICK.words)].sort((a, b) => b.at - a.at)
}

/** They picked none of the options: 「如何了」 on a card is no choice. */
const ownAnswer = (p: Past) => p.options.length > 0 && !p.options.some((o) => p.choice === bareLabel(o) || p.choice.startsWith(`${bareLabel(o)}。`))

/** One line for the employee: when, where, what was asked, what they chose, and what became of it. */
export function pastLine(p: Past): string {
    const where = p.from === '报告选择题' ? `在报告${p.title ? `《${shown(p.title, CUT.title)}》` : ''}的选择题里` : p.from === '提问卡' ? '在提问卡上' : p.from === '对话' ? '在对话里' : ''
    const what = p.question === null ? `说过：「${shown(p.choice, CUT.words)}」` : `定过：问「${shown(headOf(p.question), CUT.question)}」，${ownAnswer(p) ? '没有选选项，回的是' : '选了'}「${shown(p.choice, CUT.choice)}」`
    return `${dayAndTime(p.at)} 用户${where}${what}${p.changed ? `（${CHANGED}：「${shown(p.changed, CUT.choice)}」）` : ''}${p.later ? `（之后他在同一件事里又说：「${shown(p.later, CUT.question)}」，先看是不是改了主意）` : ''}${p.lineId ? ` line/${p.lineId}` : ''}`
}
