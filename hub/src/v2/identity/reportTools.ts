/**
 * MCP tools report_share_revoke and report_asset_delete: ported from v1.
 *
 * Whose report it is: the lines that wrote or delivered it. Those are the lines its session was ever bound to
 * (line_bindings keeps every binding, so an account switch or a resumed session still counts) and the lines that
 * delivered it (deliveries.report_id, also the rows migrated from v1). The caller may act when one of those lines is
 * its own line, or a line of its own employee. Nobody else, 小哈 and the supervisor included: they get forbidden.
 * The machine of the session plays no part (a report written on a vm session is its employee's like any other).
 *
 * report_asset_delete deletes a file the report text no longer uses (same test as the public share page,
 * web/routes/publicReports.ts referencedAssetIds) and writes an audit row in report_asset_deletions (migration 20),
 * which also keeps the v1 → v2 migration from bringing the file back.
 */
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Actor, Refusal } from '@matemind/protocol/v2'
import type { McpRouter } from '../api/mcp'
import type { V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { ReportStore } from '../../store/reportStore'
import { getReportAssetByNamespace, listReportSharesByNamespace, revokeReportShareByNamespace } from '../../store/reports'
import { referencedAssetIds } from '../../web/routes/publicReports'

/** <data dir>/reports, the v1 hub's reportsStorageDir (hub/src/index.ts). Null for an in-memory database. */
export function defaultReportsDir(kernel: V2Kernel): string | null {
    const path = kernel.db.filename
    if (!path || path === ':memory:' || path.startsWith('file::memory:')) return null
    return join(dirname(path), 'reports')
}

const refusal = (code: Refusal['code'], message: string, next?: string): Refusal => ({ ok: false, code, message, ...(next ? { next } : {}) })

type Owned = { id: string } | Refusal

/** The report, when the calling line may act on it. */
export function ownReport(kernel: V2Kernel, caller: Actor, reportId: string, what: string): Owned {
    if (caller.kind !== 'line') return refusal('forbidden', 'This tool is for sessions that hold a line.')
    const db = kernel.db
    const report = db.query('SELECT id, session_id FROM reports WHERE id = ? AND namespace = ?').get(reportId, kernel.namespace) as { id: string; session_id: string | null } | null
    if (!report) return refusal('not_found', `report/${reportId} does not exist.`, 'find kind=report lists the reports.')
    const lines = db
        .query(
            `SELECT line_id FROM line_bindings WHERE session_id = ?1
             UNION SELECT line_id FROM deliveries WHERE report_id = ?2`,
        )
        .all(report.session_id ?? '', report.id) as { line_id: string }[]
    if (lines.some((l) => l.line_id === caller.lineId)) return { id: report.id }
    const employeeId = (db.query('SELECT employee_id FROM line_specs WHERE line_id = ?').get(caller.lineId) as { employee_id: string | null } | null)?.employee_id ?? null
    if (employeeId && lines.length > 0) {
        const marks = lines.map(() => '?').join(',')
        const same = db.query(`SELECT 1 FROM line_specs WHERE employee_id = ? AND line_id IN (${marks}) LIMIT 1`).get(employeeId, ...lines.map((l) => l.line_id))
        if (same) return { id: report.id }
    }
    return refusal('forbidden', `report/${report.id} is not a report of your line or your employee.`, `Only the employee that wrote the report can ${what}. Ask its main session with send.`)
}

export function revokeShares(kernel: V2Kernel, caller: Actor, input: { report_id: string; token?: string; all_except_latest?: boolean }): { ok: true; revoked: string[]; kept: string | null } | Refusal {
    if (Boolean(input.token) === Boolean(input.all_except_latest)) {
        return refusal('invalid_input', 'Give token or all_except_latest, not both and not neither.', 'Call again with token=<the link token> or all_except_latest=true.')
    }
    const own = ownReport(kernel, caller, input.report_id, 'revoke its links')
    if ('ok' in own) return own
    const shares = listReportSharesByNamespace(kernel.db, own.id, kernel.namespace, { includeRevoked: true })
    let targets: typeof shares
    let kept: string | null = null
    if (input.token) {
        const share = shares.find((s) => s.token === input.token)
        if (!share) return refusal('not_found', `No share link ${input.token.slice(0, 8)}… on report/${own.id}.`, 'Check the token in the link /share/r/<token>.')
        // Already revoked: nothing to do, the same answer as a retry.
        targets = share.revokedAt === null ? [share] : []
    } else {
        const open = shares.filter((s) => s.revokedAt === null)
        const newest = [...open].sort((a, b) => b.createdAt - a.createdAt)[0] ?? null
        kept = newest?.token ?? null
        targets = open.filter((s) => s !== newest)
    }
    const revoked: string[] = []
    for (const s of targets) if (revokeReportShareByNamespace(kernel.db, own.id, s.id, kernel.namespace)) revoked.push(s.token)
    return { ok: true, revoked, kept }
}

export async function deleteAsset(
    kernel: V2Kernel,
    caller: Actor,
    input: { report_id: string; asset_id: string; reason: string },
    reportsDir: string | null,
): Promise<{ ok: true; asset_id: string; file_name: string } | Refusal> {
    const own = ownReport(kernel, caller, input.report_id, 'delete its files')
    if ('ok' in own) return own
    const db = kernel.db
    const asset = getReportAssetByNamespace(db, own.id, input.asset_id, kernel.namespace)
    if (!asset) {
        // A retry after the delete: the audit row answers it.
        const gone = db
            .query('SELECT file_name FROM report_asset_deletions WHERE namespace = ? AND report_id = ? AND asset_id = ? ORDER BY deleted_at DESC LIMIT 1')
            .get(kernel.namespace, own.id, input.asset_id) as { file_name: string } | null
        if (gone) return { ok: true, asset_id: input.asset_id, file_name: gone.file_name }
        return refusal('not_found', `No asset ${input.asset_id} in report/${own.id}.`, `Call get with ref=report/${own.id} to see the asset ids in the text.`)
    }
    const used = await referencedAssetIds({ reports: new ReportStore(db) }, reportsDir ?? '', own.id)
    if (used.has(asset.id)) {
        return refusal('invalid_input', `The report text still uses asset ${asset.id} (${asset.fileName}).`, 'Call report_update without that file, then call report_asset_delete again.')
    }
    const now = kernel.clock.now()
    db.transaction(() => {
        db.query(
            `INSERT INTO report_asset_deletions (id, namespace, report_id, asset_id, file_name, mime_type, size, reason, actor, unreferenced_since, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        ).run(newId('rad', now), kernel.namespace, own.id, asset.id, asset.fileName, asset.mimeType, asset.size, input.reason.slice(0, 500), `line:${caller.kind === 'line' ? caller.lineId : 'unknown'}`, now)
        db.query('DELETE FROM report_assets WHERE id = ? AND report_id = ?').run(asset.id, own.id)
    })()
    if (reportsDir) await rm(join(reportsDir, own.id, asset.storageKey), { force: true })
    return { ok: true, asset_id: asset.id, file_name: asset.fileName }
}

export function registerReportTools(kernel: V2Kernel, mcp: McpRouter, reportsDir: string | null = defaultReportsDir(kernel)): void {
    mcp.handle('report_share_revoke', async (caller, input) => revokeShares(kernel, caller, input))
    mcp.handle('report_asset_delete', async (caller, input) => deleteAsset(kernel, caller, input, reportsDir))
}
