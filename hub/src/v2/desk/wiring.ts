/**
 * Adapters from the other contexts to the desk ports. Only boot.ts uses this file: the desk itself
 * knows the ports, not these modules.
 */
import type { CoordinateSet } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { act } from '../inbox/store'
import { getLinesRuntime } from '../lines/runtime'
import { LineRefusal } from '../lines/errors'
import { mostSimilar } from '../memory/adapters/similarity'
import { decisionActor } from '../memory/module'
import type { MemoryService } from '../memory/service'
import { lineContext, withRoot } from '../memory/tools'
import { maskedWords, safeWords } from '../plan/history'
import { GO_AHEAD, sharedTerms } from './words'
export { sharedTerms } from './words'
import type { Past } from './habits'
import type { DeskInbox, DeskLines, DeskMemory, DeskPortsFactory, Ruling } from './ports'

/** Most rules and most past decisions shown to the judge for one question. */
const RULINGS = { memories: 5, decisions: 3, stops: 4, decisionPool: 1000 } as const
/** The user's own words and decisions count as 「以前定过」; what an agent noted does not. */
const USER_ORIGINS = new Set(['user_said', 'user_edit', 'decision'])

export const deskPorts = (memory: () => MemoryService | undefined): DeskPortsFactory => (kernel) => ({
    inbox: inboxPort(kernel),
    lines: linesPort(kernel),
    memory: memoryPort(kernel, ownService(kernel, memory())),
    safe: safeWords,
    masked: maskedWords,
})

/** 「不要再处理这种事了」「以后不用问我」: the user does not want to hear of something again. */
export const STOP_WORDS = /(?:不要|不用|别|无需|不必|不需要|没必要)(?:再|继续)?(?:来|拿来|都|总是|老是|一直)?(?:问|处理|管(?!理)|提(?!交|供|升|高|前|到|取|示)|跟进|汇报|通知|找我|烦|报给)/

export const saysStop = (text: string): boolean => STOP_WORDS.test(text) && !GO_AHEAD.test(text)

/** They wrote something else than one of the options. */
const ownAnswer = (row: { options: string; choice: string }): boolean => { const options = JSON.parse(row.options) as string[]; return options.length > 0 && !options.includes(row.choice) }

/** The memory module is one object per process; a service of another booted kernel is not ours. */
const ownService = (kernel: V2Kernel, service: MemoryService | undefined) => (service?.store.db === kernel.db ? service : undefined)

function inboxPort(kernel: V2Kernel): DeskInbox {
    const plain = (res: ReturnType<typeof act>) => (res.ok ? { ok: true as const } : res)
    const answered = (res: ReturnType<typeof act>) => (res.ok && res.item.status !== 'done' ? { ok: true as const, stillOpen: true as const } : plain(res))
    return {
        answer: (id, choice, note) => answered(act(kernel, id, { action: 'answer', choice, note })),
        reopen: (id) => plain(act(kernel, id, { action: 'reopen' })),
        dismiss: (id) => plain(act(kernel, id, { action: 'dismiss' })),
    }
}

function linesPort(kernel: V2Kernel): DeskLines {
    const s = () => getLinesRuntime(kernel).scheduler
    const { db } = kernel
    // (taken back through the scheduler): the queue item, its memory.ingest row and the event in one
    // transaction there. Answers withdrawn in the desk use the same rule synchronously.
    const recall = (queueId: string) => s().recallQueued(queueId)
    return {
        async postAsUser(lineId, text, requestId) {
            try {
                const { queueIds } = await s().post({ kind: 'user' }, { requestId, to: [lineId], kind: 'message', text, workLineId: lineId, scope: `private:${lineId}` })
                return { queueId: queueIds[0]! }
            } catch (error) {
                if (error instanceof LineRefusal) return error.toRefusal()
                throw error
            }
        },
        async tell(lineId, text, requestId) {
            try {
                await s().post({ kind: 'system', component: 'desk' }, { requestId, to: [lineId], kind: 'notice', text, workLineId: lineId, senderLabel: 'Matemind' })
                return { ok: true as const }
            } catch (error) {
                if (error instanceof LineRefusal) return error.toRefusal()
                throw error
            }
        },
        recall,
        async takeBack(queueId, requestId) {
            try {
                await s().takeBack({ kind: 'user' }, { requestId, queueId })
                return { ok: true as const }
            } catch (error) {
                if (error instanceof LineRefusal) return error.toRefusal()
                throw error
            }
        },
        recallInboxAnswer(itemId) {
            const row = db.query("SELECT id, status FROM outbox WHERE topic = 'inbox.answered' AND id LIKE ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(`inbox.answered:${itemId}:%`) as { id: string; status: string } | null
            if (!row) return 'none'
            if (row.status !== 'done') {
                db.query("UPDATE outbox SET status = 'done', done_at = ?, error = 'taken back' WHERE id = ?").run(kernel.clock.now(), row.id)
                return 'recalled'
            }
            const queued = db.query("SELECT q.id FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE c.namespace = ? AND c.actor_id = 'system:lines' AND c.operation = 'post' AND c.request_id = ?").get(kernel.namespace, `answered:${itemId}:${row.id}`) as { id: string } | null
            return queued ? recall(queued.id) : 'none'
        },
        frozen: (lineId) => s().instanceFrozen() && !s().frozenExempt(lineId),
        isPaused: (lineId) => s().isPaused(lineId),
        pauseReason: (lineId) => s().pauseReason(lineId),
        standings(lineIds) {
            const lines = lineIds.flatMap((id) => s().line(id) ?? []), at = getLinesRuntime(kernel).standings().load(lines)
            return new Map(lines.map((l) => { const of = at.helperOf(l); return [l.id, { ...at.of(l), ...(of === undefined ? {} : { helper: { of } }) }] as const }))
        },
    }
}

function memoryPort(kernel: V2Kernel, service: MemoryService | undefined): DeskMemory {
    const { db, namespace } = kernel
    const coordinatesOf = (lineId: string | null): CoordinateSet => (lineId ? lineContext(db, namespace, lineId)?.coordinates : null) ?? withRoot({}, db, namespace)

    /** A decision the user took back no longer rules, even when its record was written after that. */
    const standing = (ref: string | null): boolean => {
        if (ref?.startsWith('inbox:')) return (db.query('SELECT status FROM inbox_items WHERE id = ?').get(ref.slice(6)) as { status: string } | null)?.status === 'done'
        if (ref?.startsWith('report_answer:')) return db.query('SELECT 1 FROM report_ask_answers WHERE id = ? AND withdrawn_at IS NULL').get(ref.slice(14)) !== null
        return true
    }

    const decisions = (question: string, coordinates: CoordinateSet): Ruling[] => {
        const rows = db
            .query("SELECT id, question, options, choice, coordinates, source_ref FROM decision_records WHERE namespace = ? AND decided_by = 'user' ORDER BY created_at DESC LIMIT ?")
            .all(namespace, RULINGS.decisionPool) as { id: string; question: string; options: string; choice: string; coordinates: string; source_ref: string | null }[]
        const latest = new Set<string>()
        const visible = rows.filter((row) => {
            if (!Object.entries(JSON.parse(row.coordinates) as CoordinateSet).every(([layer, value]) => coordinates[layer] === value)) return false
            if (!standing(row.source_ref)) return false
            if (row.source_ref?.startsWith('inbox:')) {
                if (latest.has(row.source_ref)) return false // answered again: the newest record holds
                latest.add(row.source_ref)
            }
            return true
        })
        return mostSimilar(question, visible.map((row) => ({ ref: `decision:${row.id}`, text: `${row.question.trim()} —— ${ownAnswer(row) ? '没选选项，他回的是' : '选了'}：${row.choice.trim()}` })), RULINGS.decisions, 0.3)
    }

    /** What the user wrote as a rule themselves and this line can see, in words, not by meaning: a rule that is missed here is only a question more. */
    const userRules = (coordinates: CoordinateSet): Ruling[] => {
        const settings = service?.settings()
        return (db.query("SELECT id, text, coordinates, source_refs, origin, pinned FROM memory_entries WHERE namespace = ? AND status = 'active' AND origin IN ('user_said','user_edit') ORDER BY updated_at DESC LIMIT ?")
            .all(namespace, RULINGS.decisionPool) as { id: string; text: string; coordinates: string; source_refs: string; origin: 'user_said' | 'user_edit'; pinned: number }[])
            .filter((r) => !service?.isHint({ id: r.id as never, text: r.text, origin: r.origin, pinned: r.pinned === 1, coordinates: JSON.parse(r.coordinates) as CoordinateSet }, settings!))
            .filter((r) => Object.entries(JSON.parse(r.coordinates) as CoordinateSet).every(([layer, value]) => coordinates[layer] === value) && (JSON.parse(r.source_refs || '[]') as string[]).every(standing))
            .map((r) => ({ ref: `memory:${r.id}`, text: r.text }))
    }

    return {
        async rulings(lineId, question) {
            const coordinates = coordinatesOf(lineId)
            const hits = service ? await service.search({ query: question, scope: 'line', limit: 20, book: false }, { id: lineId, coordinates }) : []
            const settings = service?.settings()
            const rules = hits
                // A note of an employee that reads like a permission settles no question to the user.
                .filter(({ entry }) => (USER_ORIGINS.has(entry.origin) || entry.maturity === 'principle') && entry.sourceRefs.every(standing) && !service!.isHint(entry, settings!))
                .slice(0, RULINGS.memories)
                .map(({ entry }) => ({ ref: `memory:${entry.id}`, text: service!.readable(entry, settings!) }))
            return [...rules, ...decisions(question, coordinates)]
        },
        stops(lineId, question, shared) {
            // Own words only: 「不用再问，按自己的判断做」 is also the name of an option, and that settles one card.
            const said = (db.query("SELECT id, question, options, choice, source_ref FROM decision_records WHERE namespace = ? AND decided_by = 'user' ORDER BY created_at DESC LIMIT ?")
                .all(namespace, RULINGS.decisionPool) as { id: string; question: string; options: string; choice: string; source_ref: string | null }[])
                .filter((r) => saysStop(r.choice) && !(JSON.parse(r.options) as string[]).some((o) => o.trim() === r.choice.trim()) && standing(r.source_ref))
                .map((r) => ({ ref: `decision:${r.id}`, text: `问的是「${r.question.trim().slice(0, 300)}」，用户说：${r.choice.trim()}` }))
            const rules = userRules(coordinatesOf(lineId)).filter((r) => saysStop(r.text))
            return [...said, ...rules].map((r) => ({ r, n: sharedTerms(question, r.text) })).filter((x) => x.n >= shared).sort((a, b) => b.n - a.n).slice(0, RULINGS.stops).map((x) => x.r)
        },
        decided() {
            const rows = db.query("SELECT id, question, options, choice, source_ref, created_at FROM decision_records WHERE namespace = ? AND decided_by = 'user' ORDER BY created_at DESC LIMIT ?")
                .all(namespace, RULINGS.decisionPool) as { id: string; question: string; options: string; choice: string; source_ref: string | null; created_at: number }[]
            const latest = new Set<string>()
            return rows.flatMap((r): Past[] => {
                // Answered again: the newest record holds.
                if (!standing(r.source_ref) || (r.source_ref?.startsWith('inbox:') && latest.has(r.source_ref))) return []
                if (r.source_ref) latest.add(r.source_ref)
                return [{ ref: `decision:${r.id}`, question: r.question, options: JSON.parse(r.options) as string[], choice: r.choice, at: r.created_at }]
            })
        },
        muted(employeeId, key) {
            const row = db
                .query(`SELECT m.id, m.text FROM memory_edges e JOIN memory_entries m ON m.id = e.from_id
                    JOIN memory_entry_tags t ON t.memory_id = m.id AND t.kind = 'coord' AND t.key = 'employee' AND t.value = ?
                    WHERE e.kind = 'source' AND e.to_ref = ? AND m.namespace = ? AND m.status = 'active' LIMIT 1`)
                .get(employeeId, `ask-mute:${key}`, namespace) as { id: string; text: string } | null
            return row ? { ref: `memory:${row.id}`, text: row.text } : null
        },
        keepRule({ employeeId, text, key, sourceRefs }) {
            const had = this.muted(employeeId, key)
            if (had) return had.ref.slice('memory:'.length)
            if (!service) throw new Error('memory module is not installed')
            // Written straight to the store: the pipeline may drop the sentence or widen it past this employee.
            const entry = service.store.insert({
                text, coordinates: withRoot({ employee: employeeId }, db, namespace), facets: { maturity: [{ value: 'principle', confidence: 1 }] }, maturity: 'principle',
                origin: 'user_said', sourceRefs: [`ask-mute:${key}`, ...sourceRefs], status: 'active', tier: 'resident',
            }, 'user')
            kernel.events.append({ type: 'memory_written', lineId: null, data: { memoryId: entry.id, action: 'created' }, actor: 'user' })
            return entry.id
        },
        recordDecision({ question, options, choice, lineId, sourceRef }) {
            const at = kernel.clock.now()
            db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, source_ref, created_at) VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?)")
                .run(newId('dec', at), namespace, question, JSON.stringify(options), choice, JSON.stringify(coordinatesOf(lineId)), sourceRef, at)
        },
        takeBackCard: (inboxItemId) => service?.undoDecision(decisionActor(inboxItemId)) !== 'changed',
        withdraw(sourceRef) {
            if (!service) return
            service.undoAnswer(sourceRef)
            const rows = db.query("SELECT m.id FROM memory_edges e JOIN memory_entries m ON m.id = e.from_id WHERE e.kind = 'source' AND e.to_ref = ? AND m.namespace = ? AND m.origin IN ('user_said','decision') AND m.support = 1 AND m.status IN ('active','candidate')").all(sourceRef, namespace) as { id: string }[]
            for (const { id } of rows) service.setStatus(id, 'archived')
        },
    }
}
