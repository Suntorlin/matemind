/**
 * 操作记录: what an employee did on a word the user gave before, so that nobody asked them again. Money, a push, a release, a price. It stands with the 危险命令, as a record: not in the inbox.
 *
 * An employee writes one with the tool log, as it is: kind=done, ref=「依据：…」, text=「what, how much or which version。退回：…」.
 * It is taken down in the words of the employee. Whether the user really said so is not checked here, and nothing is allowed by it.
 *
 * A push or a release is written down by the monitor whether the employee speaks of it or not (guard.danger_command). withoutReason puts
 * the two next to each other: what has no record that fits says 没写依据. When in doubt it says so; no reason is ever guessed.
 */
import type { Database } from 'bun:sqlite'
import { DANGER_RULE, type InboxItem, type Refusal } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { MERGE, RELEASE } from '../monitor/ran'
import { secretSpans } from '../plan/history'
import { payloadHash } from '../kernel/ids'

export const RECORD = 'record:'
const TITLE_MAX = 120, WORDS_MAX = 450
const MIN = 60_000
/** A record counts for what was done up to two hours before it, or in the ten minutes after it. */
const BEFORE_MS = 120 * MIN, AFTER_MS = 10 * MIN

export type Written = { what: string; why: string; back: string }

/** null: an ordinary line of the log. */
export function writtenOf(input: { kind: string; text: string; ref?: string }): Written | Refusal | null {
    const why = input.kind === 'done' ? /^\s*依据\s*[:：]?\s*([\s\S]*)$/.exec(input.ref ?? '')?.[1]?.replace(/\s+/g, ' ').trim() : undefined
    if (why === undefined) return null
    const no = (message: string, next: string): Refusal => ({ ok: false, code: 'invalid_input', message, next })
    const flat = input.text.replace(/\s+/g, ' ').trim(), at = /[。；;，,.\s]*(?:怎么)?退回\s*[:：]\s*/.exec(flat)
    const what = at ? flat.slice(0, at.index) : flat, back = at ? flat.slice(at.index + at[0].length) : ''
    const form = '写成「做了什么，花了多少钱或上线了哪个版本。退回：怎么退」'
    if (!why) return no('操作记录缺依据', 'ref 写「依据：他哪天同意的哪句话」')
    if (!what || !back) return no('操作记录缺「退回：怎么退」', `${form}；退不了就写「退回：退不了」`)
    if (!/\d/.test(what)) return no('操作记录缺花了多少钱，或者上线的版本', form)
    if (what.length > TITLE_MAX || why.length > WORDS_MAX || back.length > WORDS_MAX) return no(`操作记录太长：做了什么最多 ${TITLE_MAX} 个字，依据和退回各最多 ${WORDS_MAX} 个字`, '写短一点，细节放交付里')
    if ([what, why, back].some((text) => secretSpans(text).length)) return no('操作记录里像有密钥', '去掉密钥；版本号只写前 9 位')
    return { what, why, back }
}

/** Two calls with one request_id are one record. */
export function putRecord({ db, inbox, namespace }: V2Kernel, w: Written, by: { lineId: string | null; employeeId: string | null; requestId: string }): void {
    const target = `${RECORD}${payloadHash([by.lineId, by.requestId]).slice(0, 24)}`
    db.transaction(() => {
        if (db.query('SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ?').get(namespace, target)) return
        inbox.put({ kind: 'fault', title: w.what, lineId: by.lineId as InboxItem['lineId'], employeeId: by.employeeId, dedupeKey: target, payload: { ruleKey: DANGER_RULE, target, detail: `依据：${w.why}\n退回：${w.back}` } })
    })()
}

/** The item a line belongs to: itself, or the one above it that stands under nothing, or under the dialogue of an employee. */
export function itemFinder(db: Database): (lineId: string) => string {
    const parent = db.query('SELECT l.parent_id AS up, p.kind AS above FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id WHERE l.id = ?'), known = new Map<string, string>()
    return (from) => {
        let id = known.get(from) ?? from
        for (let depth = 0; depth < 32 && !known.has(from); depth++) {
            const at = parent.get(id) as { up: string | null; above: string | null } | null
            if (!at?.up || at.above === 'main' || at.above === 'key') break
            id = at.up
        }
        known.set(from, id)
        return id
    }
}

const PUSHED = /推送|推到|推了|push|合并|合进/i, LIVE = /上线|部署|发布|deploy|release/i, MERGED = /合并|合进|merge/i
/** Does the record speak of this kind of thing? A push or a merge can be part of a release, not the other way round. */
const speaksOf = (what: string, label: string) => LIVE.test(what) || (/git push/.test(label) && PUSHED.test(what)) || (label === MERGE && MERGED.test(what))

/** For each card of a push or a release: how many of its times have no record that fits. Cards where every time has one are left out. */
export function withoutReason({ db, namespace }: V2Kernel, cards: InboxItem[], itemOf = itemFinder(db)): Record<string, number> {
    const labelled = cards.flatMap((c) => {
        const target = c.kind === 'fault' ? c.payload.target : '', label = target.startsWith(RELEASE) ? target.slice(target.indexOf(':', RELEASE.length) + 1) : ''
        return label && c.lineId ? [{ id: c.id as string, lineId: c.lineId as string, label, from: c.createdAt, key: c.dedupeKey }] : []
    })
    if (!labelled.length) return {}
    const since = Math.min(...labelled.map((c) => c.from)) - MIN
    const hits = db.query(`SELECT line_id AS lineId, at, json_extract(data, '$.target') AS target FROM line_events
        WHERE type = 'rule_hit' AND namespace = ? AND at >= ? AND json_extract(data, '$.target') LIKE '${RELEASE}%'`).all(namespace, since) as { lineId: string | null; at: number; target: string }[]
    const records = (db.query(`SELECT line_id AS lineId, title, created_at AS at FROM inbox_items
        WHERE namespace = ? AND kind = 'fault' AND created_at >= ? AND line_id IS NOT NULL AND json_extract(payload, '$.target') LIKE '${RECORD}%'`).all(namespace, since - AFTER_MS) as { lineId: string; title: string; at: number }[])
        .map((r) => ({ ...r, item: itemOf(r.lineId) }))
    const open: Record<string, number> = {}
    for (const hit of hits) {
        const label = hit.target.slice(hit.target.indexOf(':', RELEASE.length) + 1)
        // A line has a new card for a kind when the old one was put away: the time belongs to the newest that was there.
        const card = labelled.filter((c) => c.lineId === hit.lineId && c.label === label && c.from <= hit.at + 2000).sort((a, b) => b.from - a.from)[0]
        if (!card) continue
        const item = itemOf(card.lineId)
        if (!records.some((r) => r.item === item && r.at >= hit.at - AFTER_MS && r.at <= hit.at + BEFORE_MS && speaksOf(r.title, label))) open[card.id] = (open[card.id] ?? 0) + 1
    }
    return open
}
