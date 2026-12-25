/**
 * Memory step that delegates the conversion to the memory context (memory/legacy.ts,
 * migrateLegacyMemory). The memory context owns the rules; this step only runs it offline
 * (no paid calls, fixed clock) and verifies the result.
 *
 * Rules (memory context, design §十, confirmed 2026-12-22):
 * - archived memories are not migrated (the v1 table stays read-only in the old instance);
 * - every decision (archived too) → decision_records;
 * - candidates older than 30 days are kept, with last_seen_at = created_at, so the first nightly
 *   tidy archives them (undo in the morning digest);
 * - resident blocks are re-ranked right after the import (≤ 20 per employee, pinned first);
 * - every entry carries the root coordinate @user:<namespace>.
 */
import type { Database } from 'bun:sqlite'
import { LEGACY_COUNT_KEYS, mapLegacy, migrateLegacyMemory, type LegacyMemoryRow } from '../../memory/legacy'
import { MemoryService } from '../../memory/service'
import { offlineJudge } from '../../memory/tools'
import { SqlEventLog, SqlInbox } from '../../kernel/sqlPorts'
import { field, sampleIds, stats, type MigrationStep, type SampleCheck } from '../context'
import { count, NS } from '../util'

const EMBED_MODEL = 'openai/text-embedding-3-small'

/** Offline memory service on the target (no paid calls). Exported for the injection check. */
export function memoryService(dst: Database, now: number): MemoryService {
    const clock = { now: () => now }
    return new MemoryService({
        db: dst, namespace: NS, now: clock.now, judge: offlineJudge(), embedder: null,
        inbox: new SqlInbox(dst, clock, NS, new SqlEventLog(dst, clock, NS)),
    })
}

/** v1 rows the memory context migrates as entries (its own rule, via mapLegacy). */
function migratedRows(src: Database): LegacyMemoryRow[] {
    const rows = src.query('SELECT id, text, level, scope, status, source, said, support, employee_id, pinned, created_at FROM memories WHERE namespace = ? ORDER BY created_at').all(NS) as LegacyMemoryRow[]
    return rows.filter((r) => !mapLegacy(r, { layer: 'user', value: NS }).skip)
}

/** Counts returned by the last migrateLegacyMemory call (keys: LEGACY_COUNT_KEYS). Checked in verify. */
let lastCounts: Record<string, number> | null = null

export const memoryDelegateStep: MigrationStep = {
    name: 'memory',
    label: '记忆和决定',
    run(src, dst, opts) {
        const counts = migrateLegacyMemory(memoryService(dst, opts.now), src, { embedModel: EMBED_MODEL, namespace: NS }) as Record<string, number>
        lastCounts = counts
        dst.exec("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')")
        const read = count(src, 'SELECT count(*) FROM memories') + count(src, "SELECT count(*) FROM employee_inbox WHERE kind = 'memory' AND status = 'new'")
        const written = (counts.memory_imported ?? 0) + (counts.decision_record ?? 0) + (counts.inbox_candidate ?? 0)
        const keys = Object.keys(LEGACY_COUNT_KEYS)
        return stats(read, written, (counts.memory_skip_archived ?? 0), [keys.map((k) => `${k}=${counts[k] ?? 0}`).join('，')])
    },
    verify(src, dst) {
        const diffs: string[] = []
        const rows = migratedRows(src)
        const entries = count(dst, "SELECT count(*) FROM memory_entries WHERE legacy_ref LIKE 'v1:%' AND legacy_ref NOT LIKE 'v1:employee_inbox:%'")
        if (entries !== rows.length) diffs.push(`记忆条目 ${rows.length} → ${entries}`)
        const dec = count(src, "SELECT count(*) FROM memories WHERE source = 'decision'")
        const decDst = count(dst, "SELECT count(*) FROM decision_records WHERE legacy_ref LIKE 'v1:%'")
        if (dec !== decDst) diffs.push(`决定 ${dec} → ${decDst}`)
        const inbox = count(src, "SELECT count(*) FROM employee_inbox WHERE kind = 'memory' AND status = 'new' AND trim(text) <> ''")
        const inboxDst = count(dst, "SELECT count(*) FROM memory_entries WHERE legacy_ref LIKE 'v1:employee_inbox:%'")
        if (inbox !== inboxDst) diffs.push(`收件箱候选 ${inbox} → ${inboxDst}`)
        const ids = new Set(rows.map((r) => r.id))
        const vec = (src.query('SELECT memory_id FROM memory_vectors WHERE model = ?').all(EMBED_MODEL) as { memory_id: string }[]).filter((v) => ids.has(v.memory_id)).length
        const vecDst = count(dst, "SELECT count(*) FROM memory_entries WHERE embedding IS NOT NULL AND legacy_ref LIKE 'v1:%'")
        if (vec !== vecDst) diffs.push(`向量 ${vec} → ${vecDst}`)
        const pairs = new Set((src.query('SELECT from_id, to_id FROM memory_links').all() as { from_id: string; to_id: string }[])
            .filter((l) => ids.has(l.from_id) && ids.has(l.to_id) && l.from_id !== l.to_id).map((l) => [l.from_id, l.to_id].sort().join('|')))
        const related = count(dst, "SELECT count(*) FROM memory_edges WHERE kind = 'related'")
        if (pairs.size !== related) diffs.push(`手动关联 ${pairs.size} → ${related}`)
        const noRoot = count(dst, "SELECT count(*) FROM memory_entries WHERE json_extract(coordinates, '$.user') IS NULL")
        if (noRoot) diffs.push(`${noRoot} 条记忆缺根坐标 @user`)
        const fts = count(dst, 'SELECT count(*) FROM memory_fts')
        const all = count(dst, 'SELECT count(*) FROM memory_entries')
        if (fts !== all) diffs.push(`全文索引 ${fts}，条目 ${all}`)

        // The memory context's own counts (LEGACY_COUNT_KEYS) must add up to what is in the database.
        if (lastCounts) {
            const c = (k: string) => lastCounts![k] ?? 0
            const archived = count(src, "SELECT count(*) FROM memories WHERE status = 'archived' AND source <> 'decision'")
            const checks: [string, number, number][] = [
                ['memory_imported + memory_already = 条目', c('memory_imported') + c('memory_already'), entries],
                ['memory_skip_archived = 快照里已归档的普通记忆', c('memory_skip_archived'), archived],
                ['decision_record + decision_already = 决定', c('decision_record') + c('decision_already'), decDst],
                ['inbox_candidate + inbox_already = 收件箱候选', c('inbox_candidate') + c('inbox_already'), inboxDst],
                ['link_related = related 边', c('link_related'), related],
            ]
            for (const [what, got, want] of checks) if (got !== want) diffs.push(`计数不符：${what}（${got} ≠ ${want}）`)
        }
        const samples: SampleCheck[] = []
        for (const id of sampleIds(rows.map((r) => r.id), 10)) {
            const s = rows.find((r) => r.id === id)!
            const m = mapLegacy(s, { layer: 'user', value: NS })
            if (m.skip) continue
            const d = dst.query('SELECT * FROM memory_entries WHERE legacy_ref = ?').get(`v1:${id}`) as Record<string, unknown> | null
            if (!d) { diffs.push(`记忆 ${id} 缺失`); continue }
            const sc: SampleCheck = { object: `记忆（${s.source}）`, id, fields: [
                field('text', m.text, d.text), field('level→maturity', m.maturity, d.maturity), field('source→origin', m.origin, d.origin),
                field('status', m.status, d.status), field('coordinates', JSON.stringify(m.coordinates), d.coordinates),
                field('pinned', m.pinned ? 1 : 0, d.pinned), field('created_at', s.created_at, d.created_at),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`记忆 ${id}.${f.field}: ${JSON.stringify(f.src)} ≠ ${JSON.stringify(f.dst)}`)
        }
        const decRows = src.query("SELECT id, text, created_at FROM memories WHERE source = 'decision'").all() as { id: string; text: string; created_at: number }[]
        for (const id of sampleIds(decRows.map((r) => r.id), 3)) {
            const s = decRows.find((r) => r.id === id)!
            const d = dst.query('SELECT * FROM decision_records WHERE legacy_ref = ?').get(`v1:${id}`) as Record<string, unknown> | null
            if (!d) { diffs.push(`决定 ${id} 缺失`); continue }
            samples.push({ object: '决定', id, fields: [field('created_at', s.created_at, d.created_at), field('question 非空', true, String(d.question).length > 0)] })
        }
        const archived = count(src, "SELECT count(*) FROM memories WHERE status = 'archived' AND source <> 'decision'")
        return {
            ok: diffs.length === 0, diffs, samples,
            explained: [
                '记忆转换由记忆上下文的 migrateLegacyMemory（memory/legacy.ts）完成，规则归记忆分身；本步骤离线调用（不调付费 API，时钟固定为快照时间），只做校验',
                `归档的记忆 ${archived} 条不迁（设计第十节：原表在旧实例只读保留）`,
                `决定 ${dec} 条全部进 decision_records（含归档的），legacy_ref 指回原记忆`,
                '超过 30 天的候选保留，last_seen_at 取原创建时间，第一次夜间整理会把它们归档，晨报可撤销',
                '迁完立刻按注册表上限重排常驻：每个员工最多 20 条，钉住的优先',
                '每条记忆带根坐标 @user:<namespace>',
                `手动关联只迁两端都还在的（${pairs.size} 对）；一端是归档或决定的跳过`,
                '条目 id 由旧 id 派生（mem_v1_ + sha1(legacy_ref) 前 24 位），change 记录的 id 也是确定的：同一快照迁两个新库，结果逐行相同',
            ],
        }
    },
}
