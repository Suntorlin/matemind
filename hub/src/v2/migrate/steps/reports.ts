/**
 * Reports, share links, pages, assets and gallery: same tables and ids in v2 (AD-02), so old
 * share links keep working on the new domain. Asset files are cloned (APFS copy-on-write) into
 * the new data dir; the old files are never written.
 */
import type { Database } from 'bun:sqlite'
import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { field, sampleIds, stats, type MigrationStep, type SampleCheck } from '../context'
import { copySameTable, count, parseJson, tableExists, upsert } from '../util'
import { reportKind } from '../../identity/reportKind'

const TABLES: { table: string; pk: string[] }[] = [
    { table: 'reports', pk: ['id'] },
    { table: 'report_shares', pk: ['id'] },
    { table: 'report_pages', pk: ['report_id'] },
    { table: 'report_assets', pk: ['id'] },
    { table: 'report_gallery', pk: ['report_id'] },
    // Machines: placements of schedules and tasks name v1 machine ids; the new runner on the same host must resolve them.
    { table: 'machines', pk: ['id'] },
]

/**
 * v1 sessions are not migrated and reports.session_id has an FK to sessions, so the column is
 * cleared. The old session id and its employee move into metadata.v1, so the report list can
 * still filter by employee and link back to the old instance.
 */
export function detachSession(row: Record<string, unknown>, sessionEmployee: Map<string, string | null>): Record<string, unknown> {
    const sid = row.session_id as string | null
    const md = parseJson<unknown>(row.metadata, null)
    const isObj = !!md && typeof md === 'object' && !Array.isArray(md)
    // Metadata that is JSON but not an object (e.g. a double-encoded string) is kept whole under legacyMetadata.
    const base: Record<string, unknown> = isObj ? (md as Record<string, unknown>) : md == null ? {} : { legacyMetadata: md }
    // Tag with the identity rule (identity/reportKind.ts). Every v1 report was written by a session
    // through report_create; a NULL session_id only means that session was deleted (ON DELETE SET NULL).
    // So every v1 report has a line source: delivery.
    const reportKindTag = reportKind(base.reportKind, true)
    return {
        ...row,
        session_id: null,
        metadata: JSON.stringify({ ...base, reportKind: reportKindTag, ...(sid ? { v1: { sessionId: sid, employeeId: sessionEmployee.get(sid) ?? null } } : {}) }),
    }
}

/**
 * Deleted report attachments (copyright takedowns, the 30-day cleanup). Same DDL as the v1 Store
 * (hub/src/store/reports.ts REPORT_ASSET_DELETIONS_SQL), so the table is shared when v2 takes that
 * code. A deletion on either side counts: a re-run never writes back a deleted asset row or file.
 */
export const REPORT_ASSET_DELETIONS_SQL = `
    CREATE TABLE IF NOT EXISTS report_asset_deletions (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        report_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        reason TEXT NOT NULL,
        actor TEXT NOT NULL,
        unreferenced_since INTEGER,
        deleted_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_report_asset_deletions_report ON report_asset_deletions(report_id, deleted_at);
`

/** Asset ids recorded as deleted in a database (empty when it has no deletions table). */
export function deletedAssetIds(db: Database): Set<string> {
    if (!tableExists(db, 'report_asset_deletions')) return new Set()
    return new Set((db.query('SELECT asset_id FROM report_asset_deletions').all() as { asset_id: string }[]).map((r) => r.asset_id))
}

const sqlList = (ids: Iterable<string>) => [...ids].map((x) => `'${x.replace(/'/g, "''")}'`).join(', ')

/**
 * A share revoked on either side stays revoked: v1 and v2 each revoke links on their own (copyright
 * takedowns), and a re-run must not bring a revoked link back. Both set: the later one wins.
 */
export function laterRevokedAt(a: unknown, b: unknown): number | null {
    const x = typeof a === 'number' ? a : null
    const y = typeof b === 'number' ? b : null
    if (x === null) return y
    if (y === null) return x
    return Math.max(x, y)
}

export function sessionEmployees(src: Database): Map<string, string | null> {
    const out = new Map<string, string | null>()
    for (const r of src.query('SELECT id, metadata FROM sessions').all() as { id: string; metadata: string | null }[]) {
        const tags = parseJson<{ tags?: string[] }>(r.metadata, {}).tags ?? []
        out.set(r.id, tags.find((t) => /^employee:[^:]+$/.test(t))?.slice('employee:'.length) ?? null)
    }
    return out
}

/** metadata without the keys the migration adds (v1, reportKind), for comparing with the source. */
function stripAdded(metadata: unknown): unknown {
    const md = parseJson<Record<string, unknown> | null>(metadata, null)
    if (!md || typeof md !== 'object') return metadata ?? null
    const { v1: _v1, reportKind: _k, ...rest } = md as Record<string, unknown>
    if ('legacyMetadata' in rest && Object.keys(rest).length === 1) return rest.legacyMetadata
    return Object.keys(rest).length ? rest : null
}

/** Source metadata in the same comparable form: parsed JSON, null when empty. */
function srcComparable(metadata: unknown): unknown {
    const md = parseJson<unknown>(metadata, null)
    if (md && typeof md === 'object' && !Array.isArray(md) && Object.keys(md).length === 0) return null
    return md ?? null
}

export const reportsStep: MigrationStep = {
    name: 'reports',
    label: '报告、分享和机器',
    run(src, dst, opts) {
        let n = 0
        const notes: string[] = []
        const emp = sessionEmployees(src)
        const dstRevoked = dst.query('SELECT revoked_at FROM report_shares WHERE id = ?')
        const keepRevoked = (r: Record<string, unknown>) =>
            ({ ...r, revoked_at: laterRevokedAt(r.revoked_at, (dstRevoked.get(r.id as string) as { revoked_at: unknown } | null)?.revoked_at) })
        // Deleted assets: deleted on v2 (its audit rows) or on v1 (the v1 audit rows, copied over below).
        dst.exec(REPORT_ASSET_DELETIONS_SQL)
        const v1Deletions = tableExists(src, 'report_asset_deletions') ? src.query('SELECT * FROM report_asset_deletions').all() as Record<string, unknown>[] : []
        const deleted = deletedAssetIds(dst)
        for (const d of v1Deletions) deleted.add(d.asset_id as string)
        for (const t of TABLES) {
            const override = t.table === 'reports' ? (r: Record<string, unknown>) => detachSession(r, emp) : t.table === 'report_shares' ? keepRevoked : undefined
            const where = t.table === 'report_assets' && deleted.size ? `WHERE id NOT IN (${sqlList(deleted)})` : ''
            n += copySameTable(src, dst, t.table, t.pk, override, where)
        }
        // Assets deleted on v1 that v2 still has: remove the row and file, and keep the v1 audit row on v2.
        let removed = 0
        const removeFiles: { report_id: string; storage_key: string }[] = []
        for (const d of v1Deletions) {
            const row = dst.query('SELECT report_id, storage_key FROM report_assets WHERE id = ?').get(d.asset_id as string) as { report_id: string; storage_key: string } | null
            if (row) { dst.query('DELETE FROM report_assets WHERE id = ?').run(d.asset_id as string); removeFiles.push(row); removed++ }
            upsert(dst, 'report_asset_deletions', d, ['id'])
        }
        if (removed) notes.push(`v1 已删的附件 ${removed} 个，v2 上也删了`)
        // Files of every deleted asset that a directory clone may bring back: their keys come from v1 rows (v2-only deletions) or the rows just removed.
        const srcKeys = deleted.size ? src.query(`SELECT report_id, storage_key FROM report_assets WHERE id IN (${sqlList(deleted)})`).all() as { report_id: string; storage_key: string }[] : []
        removeFiles.push(...srcKeys)
        if (opts.dataSrc && opts.dataDst) {
            const from = join(opts.dataSrc, 'reports')
            const to = join(opts.dataDst, 'reports')
            mkdirSync(to, { recursive: true })
            // cp -c: APFS clone, no extra disk until a side writes. Only missing report dirs are copied (re-run safe).
            const have = new Set(readdirSync(to))
            const missing = readdirSync(from).filter((d) => !have.has(d))
            const all = have.size === 0
            const res = all
                ? spawnSync('cp', ['-R', '-c', `${from}/.`, to], { encoding: 'utf8' })
                : missing.length ? spawnSync('cp', ['-R', '-c', ...missing.map((d) => join(from, d)), to], { encoding: 'utf8' }) : { status: 0, stderr: '' }
            if (res.status !== 0) notes.push(`复制附件目录出错：${String(res.stderr).slice(0, 300)}`)
            else notes.push(`附件目录克隆 ${all ? '全部' : `${missing.length} 个新增`}到 ${to}`)
            // New files inside report dirs that already exist (a report gained an attachment since the last run).
            let filled = 0
            for (const a of src.query(`SELECT report_id, storage_key FROM report_assets ${deleted.size ? `WHERE id NOT IN (${sqlList(deleted)})` : ''}`).all() as { report_id: string; storage_key: string }[]) {
                const f = join(from, a.report_id, a.storage_key)
                const t = join(to, a.report_id, a.storage_key)
                if (existsSync(t) || !existsSync(f)) continue
                mkdirSync(join(to, a.report_id), { recursive: true })
                copyFileSync(f, t, constants.COPYFILE_FICLONE)
                filled++
            }
            if (filled) notes.push(`补齐已有目录里新增的附件 ${filled} 个`)
            let gone = 0
            for (const f of removeFiles) {
                const t = join(to, f.report_id, f.storage_key)
                if (existsSync(t)) { rmSync(t, { force: true }); gone++ }
            }
            if (gone) notes.push(`删掉已删附件的文件 ${gone} 个`)
        } else notes.push('未给 --data-src / --data-dst，附件文件没复制')
        return stats(n, n, 0, notes)
    },
    verify(src, dst, opts) {
        const diffs: string[] = []
        const kinds = src.query('SELECT count(*) AS n, sum(session_id IS NULL) AS orphan FROM reports').get() as { n: number; orphan: number }
        const explained: string[] = [
            'reports.session_id 置空（v1 会话不迁，sessions 表有外键）；原值和会话所属员工写进 metadata.v1 = {sessionId, employeeId}',
            `metadata.reportKind 按 identity/reportKind.ts 的规则打标（不用 kind：v1 已有 7 份报告的 kind 是别的意思）：v1 报告全部是会话用 report_create 写的，${kinds.n} 份都标 delivery（其中 ${kinds.orphan} 份的会话已删，session_id 为空）；v1 没有「用户资料」这类报告；metadata 是 JSON null 的变成对象，不是对象的原值放进 legacyMetadata`,
            'report_reads（已读记录）不迁',
            'report_shares.revoked_at：任一边撤销过就保留撤销，两边都撤销取较新的时间（v2 上撤销的链接重跑迁移不会复活）',
        ]
        const deleted = deletedAssetIds(dst)
        for (const t of TABLES) {
            const where = t.table === 'report_assets' && deleted.size ? `WHERE id NOT IN (${sqlList(deleted)})` : ''
            const a = count(src, `SELECT count(*) FROM ${t.table} ${where}`)
            const b = count(dst, `SELECT count(*) FROM ${t.table}`)
            if (a !== b) diffs.push(`${t.table} ${a} → ${b}`)
        }
        if (deleted.size) {
            const back = count(dst, `SELECT count(*) FROM report_assets WHERE id IN (${sqlList(deleted)})`)
            if (back) diffs.push(`${back} 个已删的附件又出现在 report_assets 里`)
            const onlyV1 = count(src, `SELECT count(*) FROM report_assets WHERE id IN (${sqlList(deleted)})`)
            explained.push(`report_assets：任一边删过的附件不迁、不补文件（report_asset_deletions 共 ${deleted.size} 条；v1 还留着、v2 已删的 ${onlyV1} 个不写回）`)
        }
        const samples: SampleCheck[] = []
        const ids = (src.query('SELECT id FROM reports').all() as { id: string }[]).map((r) => r.id)
        for (const id of sampleIds(ids, 6)) {
            const s = src.query('SELECT * FROM reports WHERE id = ?').get(id) as Record<string, unknown>
            const d = dst.query('SELECT * FROM reports WHERE id = ?').get(id) as Record<string, unknown> | null
            if (!d) { diffs.push(`报告 ${id} 缺失`); continue }
            const sc: SampleCheck = { object: '报告', id, fields: [
                field('title', s.title, d.title), field('status', s.status, d.status), field('markdown', s.markdown, d.markdown),
                field('metadata（去掉迁移加的 v1、reportKind 键）', srcComparable(s.metadata), stripAdded(d.metadata)),
                field('reportKind', reportKind(undefined, true), parseJson<{ reportKind?: string } | null>(d.metadata, null)?.reportKind ?? null),
                field('task_id', s.task_id, d.task_id), field('created_at', s.created_at, d.created_at),
                field('session_id → metadata.v1.sessionId', s.session_id ?? null, parseJson<{ v1?: { sessionId?: string } } | null>(d.metadata, null)?.v1?.sessionId ?? null),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`报告 ${id}.${f.field}`)
        }
        // Every report, not just samples: metadata minus the added keys equals the source.
        const dstMeta = new Map((dst.query('SELECT id, metadata FROM reports').all() as { id: string; metadata: string | null }[]).map((r) => [r.id, r.metadata]))
        let metaDiff = 0
        for (const r of src.query('SELECT id, metadata FROM reports').all() as { id: string; metadata: string | null }[]) {
            if (JSON.stringify(srcComparable(r.metadata)) !== JSON.stringify(stripAdded(dstMeta.get(r.id) ?? null))) metaDiff++
        }
        if (metaDiff) diffs.push(`${metaDiff} 份报告的 metadata（去掉迁移加的键后）和源不一致`)
        const shareIds = (src.query('SELECT id FROM report_shares').all() as { id: string }[]).map((r) => r.id)
        for (const id of sampleIds(shareIds, 4)) {
            const s = src.query('SELECT * FROM report_shares WHERE id = ?').get(id) as Record<string, unknown>
            const d = dst.query('SELECT * FROM report_shares WHERE id = ?').get(id) as Record<string, unknown>
            const sc: SampleCheck = { object: '分享链接', id, fields: [
                field('token', s.token, d?.token), field('report_id', s.report_id, d?.report_id), field('expires_at', s.expires_at, d?.expires_at), field('revoked_at（任一边撤销都保留，取较新）', laterRevokedAt(s.revoked_at, d?.revoked_at), d?.revoked_at ?? null),
            ] }
            samples.push(sc)
            for (const f of sc.fields) if (!f.ok) diffs.push(`分享 ${id}.${f.field}`)
        }
        if (opts.dataSrc && opts.dataDst) {
            const assets = src.query(`SELECT report_id, storage_key FROM report_assets ${deleted.size ? `WHERE id NOT IN (${sqlList(deleted)})` : ''}`).all() as { report_id: string; storage_key: string }[]
            let missingSrc = 0, missingDst = 0
            for (const a of assets) {
                const inSrc = existsSync(join(opts.dataSrc, 'reports', a.report_id, a.storage_key))
                if (!inSrc) { missingSrc++; continue }
                if (!existsSync(join(opts.dataDst, 'reports', a.report_id, a.storage_key))) missingDst++
            }
            if (missingDst) diffs.push(`${missingDst} 个附件文件没复制到新目录`)
            if (missingSrc) explained.push(`${missingSrc} 个附件在旧实例就已缺文件（库里有记录，磁盘上没有），原样迁记录`)
            const dirs = existsSync(join(opts.dataDst, 'reports')) ? readdirSync(join(opts.dataDst, 'reports')).length : 0
            explained.push(`附件目录 ${dirs} 个（APFS 克隆，不额外占盘）`)
        }
        return { ok: diffs.length === 0, diffs, explained, samples }
    },
}
