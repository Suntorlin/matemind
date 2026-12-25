/**
 * Domains, seeded from project names, clone keys and tags.
 * The memories themselves are migrated by the memory context (steps/memoryDelegate.ts).
 */
import type { Database } from 'bun:sqlite'
import { MATURITY_VALUES } from '@matemind/protocol/v2'
import { field, sampleIds, stats, type MigrationStep, type SampleCheck } from '../context'
import { count, legacyRef, NS, parseJson, slug, upsert } from '../util'

const DAY = 86_400_000
/** v1 tags that are mechanics, not domains. */
const NOT_DOMAIN = new Set(['', 'pinned', 'agent', 'employee-clone', 'scheduled', 'test', 'prod', 'infra', 'model', 'resident'])

/** Canonical domain name: worktree suffixes fold into the base project ("web-app-wt-x" → "web-app"). */
export function canonicalDomain(raw: string): string {
    const s = raw.trim().toLowerCase()
    const wt = s.indexOf('-wt-')
    return wt > 0 ? s.slice(0, wt) : s
}

export function domainId(name: string): string {
    return `dom-${slug(name)}`
}

type Seed = { name: string; aliases: Set<string>; from: Set<string>; firstAt: number }

export function collectDomainSeeds(src: Database): Map<string, Seed> {
    const seeds = new Map<string, Seed>()
    const add = (raw: string | null, from: string, at: number) => {
        if (!raw) return
        const alias = raw.trim().toLowerCase()
        if (NOT_DOMAIN.has(alias)) return
        const name = canonicalDomain(alias)
        const s = seeds.get(name) ?? { name, aliases: new Set(), from: new Set(), firstAt: at }
        if (alias !== name) s.aliases.add(alias)
        s.from.add(from)
        s.firstAt = Math.min(s.firstAt, at)
        seeds.set(name, s)
    }
    for (const r of src.query("SELECT scope, min(created_at) AS at FROM memories WHERE scope <> '' GROUP BY scope").all() as { scope: string; at: number }[]) add(r.scope, '记忆项目名', r.at)
    for (const r of src.query("SELECT tag, min(created_at) AS at FROM groups WHERE tag IS NOT NULL AND tag <> '' GROUP BY tag").all() as { tag: string; at: number }[]) add(r.tag, '任务标签', r.at)
    for (const r of src.query('SELECT t.tag, min(m.created_at) AS at FROM memory_tags t JOIN memories m ON m.id = t.memory_id GROUP BY t.tag').all() as { tag: string; at: number }[]) add(r.tag, '记忆标签', r.at)
    // Domain clone keys: keys reused by several clones or targeted by a named schedule.
    const keyed = src.query(`
        SELECT key, min(created_at) AS at FROM employee_sessions WHERE key IS NOT NULL
        GROUP BY key HAVING count(*) >= 2
           OR key IN (SELECT substr(session_target, 7) FROM scheduled_tasks WHERE session_target LIKE 'named:%')`).all() as { key: string; at: number }[]
    for (const r of keyed) add(r.key, '领域分身 key', r.at)
    return seeds
}

export const domainsStep: MigrationStep = {
    name: 'domains',
    label: '领域种子',
    run(src, dst, opts) {
        const seeds = collectDomainSeeds(src)
        for (const s of seeds.values()) {
            upsert(dst, 'domains', {
                id: domainId(s.name), namespace: NS, name: s.name, scope: s.name, summary: null, summary_index: null,
                aliases: JSON.stringify([...s.aliases].sort()), status: 'active', created_at: s.firstAt, updated_at: opts.now,
            }, ['id'])
        }
        return stats(seeds.size, seeds.size, 0, [`来源：${[...new Set([...seeds.values()].flatMap((s) => [...s.from]))].join('、')}`])
    },
    verify(src, dst) {
        const seeds = collectDomainSeeds(src)
        const diffs: string[] = []
        for (const s of seeds.values()) if (!dst.query('SELECT 1 FROM domains WHERE id = ?').get(domainId(s.name))) diffs.push(`领域 ${s.name} 缺失`)
        const n = count(dst, 'SELECT count(*) FROM domains')
        if (n !== seeds.size) diffs.push(`领域数 ${seeds.size} → ${n}`)
        return { ok: diffs.length === 0, diffs, explained: [`排除的机制标签：${[...NOT_DOMAIN].filter(Boolean).join('、')}`, 'worktree 后缀（-wt-…）并入主项目，作为别名'], samples: [] }
    },
}
