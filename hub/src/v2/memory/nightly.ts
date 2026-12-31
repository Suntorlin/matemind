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
 * Tonight's three steps: merge, expire, re-rank residents. Each step only changes status, never text,
 * runs on its own (one failing does not stop the next) and is logged. What changed, each with its undo, stands on the page 记忆
 * (desk/stages.ts); it is not told in the inbox.
 */
export async function runNightly(service: MemoryService): Promise<{ steps: NightlyStepResult[] }> {
    const steps: NightlyStepResult[] = []
    for (const [name, step] of [['merge', mergeStep], ['expire', expireStep], ['rerank', rerankStep]] as const) {
        try {
            steps.push({ step: name, ok: true, changed: step(service) })
        } catch (error) {
            steps.push({ step: name, ok: false, changed: 0, error: error instanceof Error ? error.message : String(error) })
        }
        service.store.change(null, `nightly_${name}`, ACTOR, steps[steps.length - 1])
    }
    service.postDecisions()
    // After a last look at the ones of today: only what cannot stand side by side, and on one card.
    await service.checkConflicts()
    service.postConflicts()
    return { steps }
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
