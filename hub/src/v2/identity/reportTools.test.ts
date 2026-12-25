import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { getLinesRuntime, linesModule } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { createIdentityModule } from './module'

const T0 = Date.UTC(2026, 11, 22, 8)

/**
 * A v1 Store (reports, shares, assets) under the v2 hub. Employee A has its main line and a clone line; the clone
 * ran on a vm session (another machine). Employee B has its main line. The 小哈 line has no employee.
 */
async function app() {
    const dir = mkdtempSync(join(tmpdir(), 'v2-report-tools-'))
    const store = new Store(join(dir, 'matemind.db'))
    const db = store.database
    const reportsDir = join(dir, 'reports')
    const v2 = await bootV2({ db, clock: new VirtualClock(T0), modules: [linesModule, createIdentityModule({ files: { read: () => null }, reportsDir })] })
    db.query(`INSERT INTO employee_roles (namespace, employee_id, position, updated_at) VALUES ('default', 'SUP', 'supervisor', 0)`).run()
    v2.kernel.executors.register('claude', new FakeRunner())
    await getLinesRuntime(v2.kernel).scheduler.ensureEmployeeMainLines([{ id: 'SUP', createdAt: 1 }, { id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    const line = (id: string, employeeId: string | null) => {
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES (?, 'default', 'clone', ?, 'running', ?, ?)").run(id, id, T0, T0)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id) VALUES (?, 'default', ?)").run(id, employeeId)
    }
    line('clone-A', 'A')
    line('xiaoha', null)
    const session = (tag: string, machine: string) => {
        const s = store.sessions.getOrCreateSession(tag, { path: '/home/me/repo', host: machine, flavor: 'claude', name: tag }, null, 'default')
        db.query('UPDATE sessions SET machine_id = ? WHERE id = ?').run(machine, s.id)
        return s.id
    }
    let version = 0
    const bind = (lineId: string, sessionId: string) =>
        db.query("INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at, unbound_at) VALUES (?, ?, ?, ?, 'open', ?, ?)").run(`b${++version}`, lineId, sessionId, version, T0, T0 + 1)
    const report = (sessionId: string | null, markdown = '') => store.reports.createReport({ namespace: 'default', sessionId, title: 't', markdown }).id
    const as = (lineId: string) => ({ kind: 'line' as const, lineId: lineId as never, sessionId: 's' as never, bindingVersion: 0 })
    const call = async (tool: string, lineId: string, input: Record<string, unknown>) => (await v2.mcp.call(tool, as(lineId), { request_id: 'r', ...input })) as { status: number; body: any }
    return { store, db, reportsDir, v2, session, bind, report, call }
}

describe('report_share_revoke and report_asset_delete: whose report (task B)', () => {
    test("a vm session's report is its employee's: the same line and the employee's other lines may act; another employee and 小哈 may not", async () => {
        const t = await app()
        const vm = t.session('clone-a-vm', 'vm-1')
        t.bind('clone-A', vm)
        const r = t.report(vm)
        t.store.reports.createShare({ reportId: r, namespace: 'default' })
        expect((await t.call('report_share_revoke', 'line-main-B', { report_id: r, all_except_latest: true })).status).toBe(403)
        expect((await t.call('report_share_revoke', 'xiaoha', { report_id: r, all_except_latest: true })).status).toBe(403)
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, all_except_latest: true })).body).toMatchObject({ ok: true, revoked: [] })
        expect((await t.call('report_share_revoke', 'line-main-A', { report_id: r, all_except_latest: true })).body.ok).toBe(true)
    })

    test('the account switch: a report of the old session stays with the line (binding history)', async () => {
        const t = await app()
        const old = t.session('w-old', 'mac')
        const next = t.session('w-new', 'mac')
        t.bind('clone-A', old)
        t.bind('clone-A', next)
        const r = t.report(old)
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, all_except_latest: true })).status).toBe(200)
    })

    test('a migrated report (no session) belongs to the line that delivered it', async () => {
        const t = await app()
        const r = t.report(null)
        t.db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, report_id, source_ref, created_at) VALUES ('d1', 'default', 'line-main-B', 'report', 'x', ?, 'v1:reports:1', ?)").run(r, T0)
        expect((await t.call('report_share_revoke', 'line-main-B', { report_id: r, all_except_latest: true })).status).toBe(200)
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, all_except_latest: true })).status).toBe(403)
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: 'nope', all_except_latest: true })).status).toBe(404)
    })
})

describe('report_share_revoke', () => {
    test('token revokes one link; all_except_latest keeps the newest; both or neither is refused', async () => {
        const t = await app()
        const s = t.session('w', 'mac')
        t.bind('clone-A', s)
        const r = t.report(s)
        const shares = [0, 1, 2].map((i) => {
            const share = t.store.reports.createShare({ reportId: r, namespace: 'default' })
            t.db.query('UPDATE report_shares SET created_at = ? WHERE id = ?').run(T0 + i, share.id)
            return share.token
        })
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r })).body.code).toBe('invalid_input')
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, token: shares[0], all_except_latest: true })).body.code).toBe('invalid_input')
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, token: shares[0] })).body).toEqual({ ok: true, revoked: [shares[0]], kept: null })
        // A retry: already revoked, nothing more.
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, token: shares[0] })).body).toEqual({ ok: true, revoked: [], kept: null })
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, token: 'zzzzzzzzzz' })).status).toBe(404)
        expect((await t.call('report_share_revoke', 'clone-A', { report_id: r, all_except_latest: true })).body).toEqual({ ok: true, revoked: [shares[1]], kept: shares[2] })
        const open = t.db.query('SELECT token FROM report_shares WHERE report_id = ? AND revoked_at IS NULL').all(r)
        expect(open).toEqual([{ token: shares[2] }])
    })
})

describe('report_asset_delete', () => {
    test('refuses a file the text uses; deletes an unused one with an audit row and the file; a retry answers the same', async () => {
        const t = await app()
        const s = t.session('w', 'vm-1')
        t.bind('clone-A', s)
        const r = t.report(s)
        const used = t.store.reports.createAsset({ reportId: r, namespace: 'default', fileName: 'used.png', storageKey: 'k-used.png', mimeType: 'image/png', size: 3 })
        const old = t.store.reports.createAsset({ reportId: r, namespace: 'default', fileName: 'clip.mp4', storageKey: 'k-clip.mp4', mimeType: 'video/mp4', size: 9 })
        t.store.reports.updateReport({ id: r, namespace: 'default', markdown: `![a](asset://${used.id})` })
        mkdirSync(join(t.reportsDir, r), { recursive: true })
        writeFileSync(join(t.reportsDir, r, 'k-clip.mp4'), 'x')
        const refused = await t.call('report_asset_delete', 'clone-A', { report_id: r, asset_id: used.id, reason: 'copyright' })
        expect(refused.body.code).toBe('invalid_input')
        expect((await t.call('report_asset_delete', 'line-main-B', { report_id: r, asset_id: old.id, reason: 'copyright' })).status).toBe(403)
        const done = await t.call('report_asset_delete', 'line-main-A', { report_id: r, asset_id: old.id, reason: 'copyright: original clip' })
        expect(done.body).toEqual({ ok: true, asset_id: old.id, file_name: 'clip.mp4' })
        expect(t.store.reports.getAsset(r, old.id)).toBeNull()
        expect(existsSync(join(t.reportsDir, r, 'k-clip.mp4'))).toBe(false)
        expect(t.db.query('SELECT report_id, asset_id, file_name, mime_type, size, reason, actor FROM report_asset_deletions').all()).toEqual([
            { report_id: r, asset_id: old.id, file_name: 'clip.mp4', mime_type: 'video/mp4', size: 9, reason: 'copyright: original clip', actor: 'line:line-main-A' },
        ])
        expect((await t.call('report_asset_delete', 'line-main-A', { report_id: r, asset_id: old.id, reason: 'again' })).body).toEqual({ ok: true, asset_id: old.id, file_name: 'clip.mp4' })
        expect((await t.call('report_asset_delete', 'line-main-A', { report_id: r, asset_id: 'nope', reason: 'x' })).status).toBe(404)
        expect((await t.call('report_asset_delete', 'line-main-A', { report_id: r, asset_id: old.id })).status).toBe(400)
    })
})
