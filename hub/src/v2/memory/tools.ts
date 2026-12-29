import type { Database } from 'bun:sqlite'

import { quotedNote, reachOf } from './quoted'
import { BACKGROUND_MARK, type CoordinateSet, type JudgeAnswer, type JudgePort, type MemorySearchInput, type MemoryWriteOutcome, type MemoryWriteToolInput, type Refusal } from '@matemind/protocol/v2'
import type { z } from 'zod'

import { CHANGED, LEAD, pastLine, searchDecided } from '../lines/decided'
import { mostSimilar } from './adapters/similarity'
import { holdsFromNowOn, onlyAsks, readAnswer, withoutCard } from './answer'
import { SECRET_PATTERN } from './pipeline'
import { listLayers, normalizeCoordinates } from './registry'
import { resolveScope } from './search'
import { parseScope, type MemoryService } from './service'

/** What the memory module knows about a line: its coordinates and what it is about. */
export type LineContext = { id: string; coordinates: CoordinateSet; title: string | null; brief: string | null; employeeId: string | null }

/**
 * Read a line's coordinates from line_specs (read-only; the lines context owns the table).
 * The root layer is always filled: `@<root>:<namespace>` when the line does not carry it.
 */
export function lineContext(db: Database, namespace: string, lineId: string): LineContext | null {
    const row = db.query('SELECT employee_id, title, brief, coordinates FROM line_specs WHERE line_id = ?').get(lineId) as
        { employee_id: string | null; title: string | null; brief: string | null; coordinates: string } | null
    if (!row) return null
    const layers = listLayers(db)
    const raw = { ...(safeJson(row.coordinates) as CoordinateSet) }
    if (row.employee_id && layers.some((layer) => layer.key === 'employee') && !raw.employee) raw.employee = row.employee_id
    return { id: lineId, coordinates: withRoot(normalizeCoordinates(raw, layers), db, namespace), title: row.title, brief: row.brief, employeeId: row.employee_id }
}

export function withRoot(coords: CoordinateSet, db: Database, namespace: string): CoordinateSet {
    const root = listLayers(db).find((layer) => layer.parent === null)
    if (!root || coords[root.key]) return coords
    return { [root.key]: namespace, ...coords }
}

/**
 * memory_search: results plus how many more matched than were returned. Under them stands what the user decided or said before about
 * the same words (lines/decided.ts), as entries of their own kind, so the CLI of today shows them. They are no memories: not booked,
 * not counted in `more`, and none with a topic, which only memories have.
 */
export async function memorySearchTool(service: MemoryService, line: LineContext | null, input: MemorySearchInput) {
    // A line always searches as its own employee: of a scope it names, only the domain counts.
    const domain = line && input.scope ? parseScope(input.scope).domain : undefined
    const at = line ? { ...line.coordinates, ...(domain ? { domain } : {}) } : null
    // Candidates too: one that is found and used becomes active (markUsed). Before 12-25 nothing ever showed them to an agent.
    // More than asked are looked up to say how many there are; only those shown are booked, or one nobody saw could count as used.
    const hits = await service.search({ ...input, ...(line ? { scope: 'line' } : {}), limit: Math.min(50, input.limit + 20), statuses: ['active', 'candidate'], anyDomain: true, book: false }, { id: line?.id ?? null, coordinates: at })
    // 「Acme 规矩」 asks for all the user said about a project (start.ts lookUpProjects): the rules themselves seldom name it.
    const ruled = line && !input.facet && /规矩|规则|\brules?\b/i.test(input.query) ? service.rulesNamed(line.coordinates, input.query) : []
    const shown = hits.filter((hit) => !ruled.some((entry) => entry.id === hit.entry.id)).slice(0, input.limit)
    shown.forEach((hit, index) => service.store.recall(hit.entry.id, line?.id ?? null, 'search', input.query, index + 1))
    const { db, namespace } = service.store, who: CoordinateSet | null = at ?? resolveScope(service.store, input.scope, null)
    // What became a memory already stands above, in the same words.
    const known = new Set(shown.flatMap((hit) => [...hit.entry.sourceRefs, bare(hit.entry.text)]))
    const past = who && Object.keys(who).length && !input.facet ? searchDecided(db, namespace, { coordinates: who, employeeId: who.employee ?? null, lineId: line?.id ?? null }, input.query).filter((p) => !known.has(p.ref) && !(p.question === null && known.has(bare(p.choice)))) : []
    const address = (coordinates: CoordinateSet) => Object.entries(coordinates).map(([layer, value]) => `@${layer}:${value}`).join(',')
    const settings = service.settings()
    return {
        hits: [
            ...ruled.map((entry) => ({ id: entry.id as string, text: entry.text, maturity: entry.maturity as string, status: entry.status as string, score: 1, coordinates: address(entry.coordinates) })),
            ...shown.map((hit) => ({
                id: hit.entry.id as string, text: service.readable(hit.entry, settings), maturity: hit.entry.maturity as string, status: hit.entry.status as string, score: Number(hit.score.toFixed(5)),
                coordinates: address(hit.entry.coordinates)
            })),
            ...past.map((p) => ({ id: p.ref, text: pastLine(p), maturity: p.question === null ? '用户说过' : '用户定过', status: p.changed ? CHANGED : LEAD, score: 0, coordinates: address({ user: namespace, ...(p.employeeId ? { employee: p.employeeId } : {}) }) }))
        ],
        more: hits.length - shown.length
    }
}

/**
 * memory_write: the single memory write entry (v1 mapping: ARCHITECTURE §12). Idempotent on
 * (caller, request_id): the first result is stored in memory_changes and returned again.
 * An agent may pass the user's words (origin user_said) but never claims a user edit.
 */
export async function memoryWriteTool(service: MemoryService, caller: { key: string; line: LineContext | null; fence?: CoordinateSet | null; /** What its thing is about, for the project. */ about?: string }, input: z.output<typeof MemoryWriteToolInput>): Promise<{ action: string; id: string | null } | Refusal> {
    const { db } = service.store
    const base = caller.line?.coordinates ?? withRoot({}, db, service.store.namespace)
    const own = !!caller.line?.employeeId && service.settings().ownNotes.has(caller.line.employeeId), reach = own ? reachOf(input.scope) : null
    const coordinates = input.scope && !reach ? withRoot(normalizeCoordinates(parseScope(input.scope), listLayers(db)), db, service.store.namespace) : base
    // Merges and supersedes look only at entries inside these coordinates (pipeline: listMatching), so a write kept inside
    // the fence can never touch a colleague's own entries either.
    const outside = outsideFence(coordinates, caller.fence ?? null)
    if (outside) return { ok: false, code: 'forbidden', message: `不能写到 ${outside}：员工只能写共享的、自己员工的、或者自己这条线所在领域的记忆。`, next: '去掉 scope，或者只写自己能写的范围。' }
    const requestKey = `${caller.key}#${input.request_id}`
    const seen = db.query("SELECT detail FROM memory_changes WHERE namespace = ? AND action = 'request' AND actor = ? ORDER BY created_at DESC LIMIT 200")
        .all(service.store.namespace, caller.key) as Array<{ detail: string }>
    for (const row of seen) {
        const detail = JSON.parse(row.detail) as { key: string; result: { action: string; id: string | null } }
        if (detail.key === requestKey) return detail.result
    }
    const quoted = own ? quotedNote(db, service.store.namespace, { employeeId: caller.line!.employeeId!, now: service.store.now() }, input.text) : null
    const claimed = input.origin === 'user_edit' || (own && !quoted) ? 'agent' : input.origin
    const origin = caller.key !== 'user' && (claimed === 'user_said' || claimed === 'decision') && !(await userSaid(service, caller.line, input.text)) ? 'agent' : claimed
    // A note for the project stands under the project, not under the employee: whoever works on it has it.
    let at = base
    if (quoted && reach?.reach === 'project') {
        const project = service.projectOf(base, `${caller.about ?? ''}\n${quoted.text}`, reach.name)
        if (!project && !reach.name) return { ok: false, code: 'invalid_input', message: '没认出是哪个项目，还没有记下。', next: `scope 写成「项目：名字」再记一次。名字从这些里选：${service.projectList().map(({ label }) => label).join('、')}。都不是就填「员工」。` }
        if (project) at = withRoot({ domain: project }, db, service.store.namespace)
    }
    const sourceRefs = [...input.source, ...(caller.line ? [`line:${caller.line.id}`] : [])]
    const outcomes = quoted
        ? [await service.writeQuoted({ text: quoted.text, coordinates: at, actor: caller.key, sourceRefs: [...quoted.refs, ...sourceRefs] }, reach?.reach ?? 'employee')]
        : await service.write({ text: input.text, origin, coordinates, actor: caller.key, sourceRefs })
    const result = summarize(outcomes)
    service.store.change(null, 'request', caller.key, { key: requestKey, result })
    return result
}

/**
 * Where an agent may write: every layer it names must have the value of its own fence (its line: shared root, its own
 * employee, the domain of its line). Null fence = the user, who may write anywhere. Returns what lies outside, or null.
 */
export function outsideFence(coordinates: CoordinateSet, fence: CoordinateSet | null): string | null {
    if (!fence) return null
    const outside = Object.entries(coordinates).filter(([layer, value]) => fence[layer] !== value)
    return outside.length ? outside.map(([layer, value]) => `@${layer}:${value}`).join(',') : null
}

/** How far back the words of the user are looked up, and how many of them the judge reads. */
const SAID = { days: 30, messages: 400, shown: 4, sure: 0.8 } as const
/** Rows under the user's name in which Matemind or an agent wrote a part: report answers, what the overseer passes on, summaries it opens. */
const NOT_ONLY_THE_USER = /^《[\s\S]*?》(?:我定了|批注)|这件汇总是 ?Matemind ?自动开的|^\[(?:用户|小哈|Matemind)|^Matemind |批注 https?:/
const bare = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/**
 * An agent says that these are the user's words. Such a memory is active at once, so it is checked against what the user
 * really wrote to this employee (line_commands.actor_id = 'user', never what a colleague passed on): the same words, or
 * the judge says that the user said it. Not found, or no judge: it is the agent's own note, a candidate.
 */
export async function userSaid(service: MemoryService, line: LineContext | null, text: string): Promise<boolean> {
    if (!line) return false
    const { db, namespace } = service.store, mine = bare(text)
    if (mine.length < 4) return false
    const rows = db.query(`SELECT q.text FROM line_queue q JOIN line_commands c ON c.id = q.command_id LEFT JOIN line_specs s ON s.line_id = q.work_line_id
        WHERE q.namespace = ? AND c.actor_id = 'user' AND q.kind <> 'notice' AND q.created_at > ? AND (q.work_line_id = ? OR s.employee_id = ?)
        ORDER BY q.created_at DESC LIMIT ?`).all(namespace, service.store.now() - SAID.days * 24 * 3600_000, line.id, line.employeeId, SAID.messages) as { text: string }[]
    // An answer on a report repeats the question, and an agent wrote that: not the words of the user.
    const said = rows.map((row) => withoutCard(row.text.split(BACKGROUND_MARK)[0]!).trim()).filter((words) => words && !NOT_ONLY_THE_USER.test(words))
    // Only a message that is this one lasting sentence speaks for itself. A piece can say the opposite (「不要每次都推送」, a line of
    // 「下面这些都不要做：」), a question states nothing, and a task is no rule. All of that is for the judge.
    if (holdsFromNowOn(text) && said.some((words) => bare(words) === mine && !/[？?]$|[吗呢]$/.test(words))) return true
    const sentences = said.flatMap((words) => words.split(/(?<=[。！？!?；;\n])/u).map((part) => ({ text: part.trim(), whole: words })).filter((part) => part.text))
    // What they picked on a card is their word too. The question is an agent's, so it never speaks for itself: the judge reads both. Of an
    // answer in their own words it reads only those (answer.ts), and nothing of one that was taken back or only asks something.
    const picked = (db.query(`SELECT d.question, d.options, d.choice, i.status, i.payload, a.note, a.withdrawn_at AS gone, d.source_ref AS ref FROM decision_records d
        LEFT JOIN inbox_items i ON d.source_ref = 'inbox:' || i.id LEFT JOIN report_ask_answers a ON d.source_ref = 'report_answer:' || a.id
        WHERE d.namespace = ? AND d.decided_by = 'user' AND d.created_at > ? AND json_extract(d.coordinates, '$.employee') = ? ORDER BY d.created_at DESC LIMIT ?`)
        .all(namespace, service.store.now() - SAID.days * 24 * 3600_000, line.employeeId, SAID.messages) as { question: string; options: string; choice: string; status: string | null; payload: string | null; note: string | null; gone: number | null; ref: string | null }[])
        .flatMap((d) => {
            if (d.gone !== null || (d.ref?.startsWith('inbox:') && d.status !== 'done')) return []
            const answer = readAnswer({ question: d.question, options: safeJson(d.options) as string[], choice: d.choice, note: d.note ?? noteOnCard(d.payload) })
            if (answer.kind === 'open' && onlyAsks(answer.said)) return []
            const whole = answer.kind === 'picked' || answer.kind === 'agreed' ? `(asked: ${d.question.slice(0, 400)}) (${answer.kind}: ${answer.said.slice(0, 200)})` : answer.said.slice(0, 400)
            return [{ text: whole, whole }]
        })
    const near = [...mostSimilar(text, sentences, SAID.shown, 0.2), ...mostSimilar(text, picked, 2, 0.12)]
    if (!near.length) return false
    try {
        const [answer] = await service.ask([{ id: 'said', type: 'yes_no', candidate: text, instructions: `The user wrote these messages, or picked these answers to a question of an agent:\n${near.map((part) => `«${part.whole.slice(0, 600)}»`).join('\n')}\nDid the user say or pick in them what \`candidate\` says, with the same meaning and not the opposite, as a wish or rule of their own? A question or something they only think about is no.` }])
        return (answer?.probabilities.yes ?? 0) >= SAID.sure
    } catch {
        return false // judge down or budget used up: do not give the user words they may not have said
    }
}

/** What stands beside the option in the kept answer of a card: 「<option id>：<note>」. */
export function noteOnCard(payload: string | null): string | null {
    const card = payload ? safeJson(payload) as { answer?: string; options?: { id: string }[] } : {}
    const option = card.options?.find((o) => card.answer?.startsWith(`${o.id}：`))
    return option ? card.answer!.slice(option.id.length + 1) : null
}

/** One tool answer for possibly several sentences: the first kept outcome wins. */
export function summarize(outcomes: MemoryWriteOutcome[]): { action: string; id: string | null } {
    const kept = outcomes.find((outcome) => outcome.action !== 'dropped') ?? outcomes[0]
    if (!kept) return { action: 'dropped', id: null }
    switch (kept.action) {
        case 'created': return { action: kept.status === 'active' ? 'created' : 'candidate', id: kept.id }
        case 'merged': return { action: 'merged', id: kept.into }
        case 'superseded': return { action: 'superseded', id: kept.id }
        case 'conflict': return { action: 'conflict', id: kept.id }
        case 'dropped': return { action: `dropped:${kept.reason}`, id: null }
    }
}

/** No paid API: keep what is not obviously a secret, no merges, no contradictions, scope = the line's. */
export function offlineJudge(): JudgePort {
    return {
        async ask(questions): Promise<JudgeAnswer[]> {
            return questions.map((question) => {
                if (question.type !== 'yes_no') return { id: question.id, probabilities: {} as Record<string, number> }
                if (question.id === 'secret') return { id: question.id, probabilities: { yes: SECRET_PATTERN.test(question.candidate) ? 1 : 0 } }
                if (question.id === 'lasting') return { id: question.id, probabilities: { yes: holdsFromNowOn(question.candidate) ? 0.9 : 0 } }
                if (question.id === 'keep') return { id: question.id, probabilities: { yes: 0.7 } }
                return { id: question.id, probabilities: { yes: 0 } }
            })
        }
    }
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        return {}
    }
}
