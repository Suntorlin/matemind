import { similarity } from './adapters/similarity'
import { residentOrder } from './inject'
import { deepestLayer, listLayers } from './registry'
import type { MemoryService } from './service'
import type { StoredEntry } from './store'
import { cosineF32 } from './vector'

/** Nightly thresholds. Initial values from the design; tune with data. */
export const NIGHTLY = { mergeAt: 0.8, textMergeAt: 0.85, candidateTtlDays: 30 } as const

export type NightlyStepResult = { step: string; ok: boolean; changed: number; error?: string }

const ACTOR = 'system:nightly'

/**
 * Three steps: merge, expire, re-rank residents. Each step only changes status, never text,
 * runs on its own (one failing does not stop the next) and is logged. Then the morning report.
 */
export async function runNightly(service: MemoryService, options: { since?: number } = {}): Promise<{ steps: NightlyStepResult[]; report: MorningReport }> {
    const started = service.store.now()
    const steps: NightlyStepResult[] = []
    for (const [name, step] of [['merge', mergeStep], ['expire', expireStep], ['rerank', rerankStep]] as const) {
        try {
            steps.push({ step: name, ok: true, changed: step(service) })
        } catch (error) {
            steps.push({ step: name, ok: false, changed: 0, error: error instanceof Error ? error.message : String(error) })
        }
        service.store.change(null, `nightly_${name}`, ACTOR, steps[steps.length - 1])
    }
    const report = morningReport(service, options.since ?? started - 24 * 3600_000, steps)
    const day = new Date(started).toISOString().slice(0, 10)
    const reportId = service.reports ? (await service.reports.create({ title: report.title, markdown: report.markdown, metadata: { kind: 'memory_morning', day } })).id : null
    service.inbox.put({
        kind: 'digest', title: report.title, lineId: null, employeeId: null, dedupeKey: `memory:morning:${day}`,
        payload: { digest: 'morning', reportId, stats: report.counts }
    })
    service.postDecisions()
    // After a last look at the ones of today: only what cannot stand side by side, and on one card.
    await service.checkConflicts()
    service.postConflicts()
    return { steps, report }
}

/** Same address, same thing: the stronger entry absorbs the weaker one (support summed, weaker superseded). */
export function mergeStep(service: MemoryService): number {
    const { store } = service
    const entries = store.listMatching({ line: null, statuses: ['active'] })
    const groups = new Map<string, StoredEntry[]>()
    for (const entry of entries) {
        const key = Object.entries(entry.coordinates).sort().map(([k, v]) => `${k}=${v}`).join('|')
        const list = groups.get(key) ?? []
        list.push(entry)
        groups.set(key, list)
    }
    let changed = 0
    for (const list of groups.values()) {
        if (list.length < 2) continue
        const vectors = store.vectors(list.map((entry) => entry.id))
        const gone = new Set<string>()
        list.sort(residentOrder)
        for (let i = 0; i < list.length; i++) {
            const keep = list[i]!
            if (gone.has(keep.id)) continue
            for (let j = i + 1; j < list.length; j++) {
                const other = list[j]!
                if (gone.has(other.id) || other.pinned || other.maturity !== keep.maturity) continue
                const a = vectors.get(keep.id)
                const b = vectors.get(other.id)
                const same = a && b ? cosineF32(a, b) >= NIGHTLY.mergeAt && similarity(keep.text, other.text) >= 0.5 : similarity(keep.text, other.text) >= NIGHTLY.textMergeAt
                if (!same) continue
                gone.add(other.id)
                const sourceRefs = [...new Set([...keep.sourceRefs, ...other.sourceRefs])]
                store.update(keep.id, { support: keep.support + other.support, sourceRefs })
                store.update(other.id, { status: 'superseded', validTo: store.now() })
                store.addEdge(keep.id, other.id, 'supersedes')
                store.change(keep.id, 'nightly_merge', ACTOR, { merged: other.id, text: other.text },
                    { op: 'unmerge', id: keep.id, support: keep.support, sourceRefs: keep.sourceRefs, mergedId: other.id })
                keep.support += other.support
                changed += 1
            }
        }
    }
    return changed
}

/** Candidates quiet for 30 days are archived; facts past valid_to are superseded. */
export function expireStep(service: MemoryService): number {
    const { store } = service
    const now = store.now()
    let changed = 0
    for (const entry of store.listMatching({ line: null, statuses: ['candidate'] })) {
        if (now - entry.lastSeenAt < NIGHTLY.candidateTtlDays * 24 * 3600_000) continue
        store.update(entry.id, { status: 'archived' })
        store.change(entry.id, 'nightly_expire', ACTOR, { reason: 'candidate_quiet', text: entry.text }, { op: 'restore', id: entry.id, status: 'candidate' })
        changed += 1
    }
    for (const entry of store.listMatching({ line: null, statuses: ['active'] })) {
        if (entry.validTo === null || entry.validTo > now || entry.pinned) continue
        store.update(entry.id, { status: 'superseded' })
        store.change(entry.id, 'nightly_expire', ACTOR, { reason: 'fact_valid_to', text: entry.text }, { op: 'restore', id: entry.id, status: 'active', validTo: entry.validTo })
        changed += 1
    }
    return changed
}

/** Per address: the top injectLimit (registry) by resident order are resident; the rest on demand. Pinned always resident. */
/** `fixedChangeIds`: change ids derived from the entry (the migration needs reproducible rows). */
export function rerankStep(service: MemoryService, options: { fixedChangeIds?: boolean } = {}): number {
    const { store } = service
    const layers = listLayers(store.db)
    const groups = new Map<string, StoredEntry[]>()
    for (const entry of store.listMatching({ line: null, statuses: ['active'] })) {
        const key = Object.entries(entry.coordinates).sort().map(([k, v]) => `${k}=${v}`).join('|')
        const list = groups.get(key) ?? []
        list.push(entry)
        groups.set(key, list)
    }
    let changed = 0
    for (const list of groups.values()) {
        const layer = deepestLayer(list[0]!.coordinates, layers)
        const limit = layer?.injectLimit ?? 0
        // Rank by use first so the nightly order follows the recall data; pinned stay on top.
        list.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.usedCount - a.usedCount || residentOrder(a, b))
        list.forEach((entry, index) => {
            const tier = entry.pinned || index < limit ? 'resident' : 'on_demand'
            if (tier === entry.tier) return
            store.update(entry.id, { tier })
            store.change(entry.id, tier === 'resident' ? 'nightly_raise' : 'nightly_lower', ACTOR, { text: entry.text }, { op: 'restore', id: entry.id, status: entry.status, tier: entry.tier }, options.fixedChangeIds ? `mch_${entry.id}_rerank_${tier}` : undefined)
            changed += 1
        })
    }
    return changed
}

export type MorningReport = { title: string; markdown: string; undoChangeIds: string[]; counts: Record<string, number> }

const TELL_ACTIONS: Record<string, string> = {
    create: '新增', supersede: '取代', merge_promote: '转正', not_adopted: '你没同意，没采用', promote_used: '转正（被用上）', nightly_merge: '合并',
    nightly_expire: '过期', nightly_lower: '降为按需', nightly_raise: '升为常驻', edit: '改字', widen: '范围放大', conflict_stands: '说法不同，两条都留', user_newer: '按你新说的，换掉旧的', agent_newer: '员工记的新说法，换掉旧的'
}

/** One inbox item: "告诉你" (each line undoable) and "要你定" (the open decisions). */
export function morningReport(service: MemoryService, since: number, steps: NightlyStepResult[] = []): MorningReport {
    const events = service.changesSince(since).filter((event) => TELL_ACTIONS[event.action] && !event.undoneAt && event.undo)
    const counts: Record<string, number> = {}
    const lines: string[] = []
    for (const event of events) {
        const label = TELL_ACTIONS[event.action]!
        counts[label] = (counts[label] ?? 0) + 1
        const entry = event.memoryId ? service.store.get(event.memoryId) : null
        const text = entry?.text ?? (event.detail as { text?: string } | null)?.text ?? ''
        if (lines.length < 40) lines.push(`- ${label}：${text.slice(0, 80)}（撤销：${event.id}）`)
    }
    const decisions = service.decisions()
    const decide = [
        decisions.conflicts.length ? `- 冲突 ${decisions.conflicts.length} 组` : '',
        decisions.facetValues.length ? `- 试用中的分面值 ${decisions.facetValues.length} 个` : '',
        decisions.newLayers.length ? `- 试用中的地址层 ${decisions.newLayers.length} 个` : ''
    ].filter(Boolean)
    const failed = steps.filter((step) => !step.ok)
    const summary = Object.entries(counts).map(([label, n]) => `${label} ${n}`).join('，') || '没有变化'
    const markdown = [
        `昨晚记忆：${summary}。${decide.length ? `要你定 ${decide.length} 类。` : ''}${failed.length ? `整理失败 ${failed.length} 步：${failed.map((step) => step.step).join('、')}。` : ''}`,
        '', '## 告诉你', ...(lines.length ? lines : ['- 没有变化']),
        ...(events.length > lines.length ? [`- 还有 ${events.length - lines.length} 条，去记忆页看`] : []),
        ...(decisions.promote.length ? [`- 有 ${decisions.promote.length} 条经验常被用上。想让员工每次开工都带上，在记忆页点「置顶」；不点也照常用`] : []),
        '', '## 要你定', ...(decide.length ? decide : ['- 没有'])
    ].join('\n')
    return { title: `记忆晨报：${summary}`, markdown, undoChangeIds: events.map((event) => event.id), counts }
}
