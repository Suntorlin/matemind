/**
 * Identity context module: employees (cards, details, SOUL/AGENTS), reports, me.
 * Routes: employeeList, employeeGet, employeePatch,
 * employeeMachines, employeeCreate, employeeLeaving, employeeRemove, reportList, reportGet, me.
 * MCP tools: find, get, report_share_revoke, report_asset_delete (identity/reportTools.ts).
 *
 * Config (env, read at install):
 * - MATEMIND_VAULT_DIR: vault root; employees.home_path is relative to it (the migration writes
 *   identity files to --vault-dst, so point this there). hub/src/index.ts sets it when it is not given.
 * - MATEMIND_OWNER_NAME: shown by /me. The instance name comes from kernel.flags.instance (MATEMIND_INSTANCE).
 */
import { changesOf } from '../kernel/changes'
import type { V2Kernel, V2Module } from '../kernel/ports'
import type { Database } from 'bun:sqlite'
import { getLinesRuntime } from '../lines/runtime'
import { IdentityQueries, vaultFiles, type IdentityFiles } from './queries'
import { ensureSupervisor } from './roles'
import { isAbsolute, join } from 'node:path'

/** The instance's work folder, as hub/src/index.ts places v2 lines: MATEMIND_V2_WORK_DIR, else <MATEMIND_HOME>/work. */
function instanceWorkDir(): string | null {
    const dir = process.env.MATEMIND_V2_WORK_DIR?.trim() || (process.env.MATEMIND_HOME?.trim() ? join(process.env.MATEMIND_HOME.trim(), 'work') : '')
    return dir && isAbsolute(dir) ? dir : null
}
import { defaultReportsDir, registerReportTools } from './reportTools'
import { startNews, startPrompt } from './startPrompt'
import { ownerOf } from '../lines/decided'
import { ItemDirectory } from './items'
import { Staff } from './staff'

export { connectStaffHost, type StaffHost } from './staff'

function hasTables(db: Database, names: string[]): boolean {
    return names.every((n) => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(n))
}

const VERSION = '2.0.0-alpha'

/** The items of an employee say where they stand, as on every other page. A kernel without the lines module (tests) has none. */
function withStandings(kernel: V2Kernel, d: ReturnType<IdentityQueries['employeeGet']>): ReturnType<IdentityQueries['employeeGet']> {
    if (!d?.items.length) return d
    let rt: ReturnType<typeof getLinesRuntime>
    try { rt = getLinesRuntime(kernel) } catch { return d }
    const lines = new Map(d.items.flatMap((i) => { const l = rt.scheduler.line(i.line.id); return l ? [[l.id as string, l] as const] : [] })), at = rt.standings().load([...lines.values()])
    return { ...d, items: d.items.map((i) => { const l = lines.get(i.line.id); if (!l) return i; const { busy, ...standing } = at.of(l); return { ...i, busy, standing } }) }
}

/** An employee also edits its files itself, and nobody tells the hub: a kept answer that shows them holds this long. */
const FILE_MS = 5_000

function noted(kernel: V2Kernel, files: IdentityFiles): IdentityFiles {
    const changes = changesOf(kernel.db), { write } = files
    return {
        read(homePath, file) {
            changes.reads('identity.files')
            changes.until(kernel.clock.now() + FILE_MS)
            return files.read(homePath, file)
        },
        ...(write ? { write(homePath: string, file: 'SOUL.md' | 'AGENTS.md', content: string) { changes.wrote('identity.files'); write.call(files, homePath, file, content) } } : {}),
    }
}

/** itemId: the item a report belongs to, also when a helper under it handed it in. Not in the contract; an older page does not read it. The dialogue of an employee is no item. */
function withItem<T extends { summary: { lineId: string | null } }>(kernel: Pick<V2Kernel, 'db'>, r: T | null): T | null {
    if (!r?.summary.lineId) return r
    const up = kernel.db.query('SELECT kind, parent_id AS up FROM work_lines WHERE id = ?'), seen: string[] = []
    for (let id: string | null = r.summary.lineId; id && !seen.includes(id); ) {
        const l = up.get(id) as { kind: string; up: string | null } | null
        if (!l || l.kind === 'main' || l.kind === 'key') break
        seen.push(id); id = l.up
    }
    return seen.length ? { ...r, itemId: seen.at(-1) } : r
}

export function createIdentityModule(opts: { files?: IdentityFiles; instance?: string; owner?: string; /** report files; default <db dir>/reports */ reportsDir?: string | null } = {}): V2Module {
    return {
        name: 'identity',
        install(kernel, wiring) {
            const files = noted(kernel, opts.files ?? vaultFiles(process.env.MATEMIND_VAULT_DIR ?? null))
            const q = new IdentityQueries(kernel.db, kernel.namespace, files, () => kernel.clock.now())
            const staff = new Staff(kernel, q, files)
            wiring.onTick?.('identity.staff', (now) => staff.ensureDefaults(now)) // a test may give a wiring without a ticker
            // AD-35: every instance has a supervisor (主管). Fill in the employee row, employee_roles and its
            // SOUL/AGENTS if missing. A new install has no machine yet: Staff.ensureDefaults makes it later, and 小哈 too.
            if (hasTables(kernel.db, ['employees', 'employee_roles', 'machines'])) {
                // Never let this stop the hub: an error is logged and boot goes on. Identity files are written only
                // when a vault is configured (an injected reader/writer, or MATEMIND_VAULT_DIR).
                try {
                    const canWrite = !!opts.files || !!process.env.MATEMIND_VAULT_DIR
                    ensureSupervisor(kernel.db, kernel.namespace, { now: kernel.clock.now(), vaultDir: null, files: canWrite ? files : { read: files.read }, fallbackRoot: instanceWorkDir() })
                } catch (e) {
                    console.warn(`[v2 identity] supervisor not filled in at boot: ${(e as Error).message}`)
                }
            }
            wiring.router
                .read('employeeList', () => q.employeeList())
                .handle('employeeGet', async ({ params }) => withStandings(kernel, q.employeeGet(params.id ?? '')) ?? { ok: false, code: 'not_found', message: `no employee ${params.id}`, next: 'GET /api/v2/employees lists the employees' })
                .handle('employeePatch', async ({ params, body }) => q.employeePatch(params.id ?? '', body) ?? { ok: false, code: 'not_found', message: `no employee ${params.id}` })
                .handle('employeeMachines', async () => staff.machines())
                .handle('employeeCreate', async ({ body }) => staff.create(body))
                .handle('employeeLeaving', async ({ params }) => {
                    const asks = await wiring.router.invoke('askList')
                    return staff.preview(params.id ?? '', 'items' in asks ? asks.items : [])
                })
                .handle('employeeRemove', async ({ params, body }) => staff.remove(params.id ?? '', body))
                .read('reportList', ({ query }) => q.reportList(query))
                .read('reportGet', ({ params }) => withItem(kernel, q.reportGet(params.id ?? '')) ?? { ok: false, code: 'not_found', message: `no report ${params.id}`, next: 'GET /api/v2/reports lists the reports' })
                .handle('me', async () => ({
                    name: opts.owner ?? process.env.MATEMIND_OWNER_NAME ?? 'me',
                    namespace: kernel.namespace,
                    instance: opts.instance ?? kernel.flags?.instance ?? 'main',
                    version: VERSION,
                }))
            const notFound = (ref: string) => ({ ok: false as const, code: 'not_found' as const, message: `nothing at ${ref}`, next: 'find lists what exists; refs look like line/<id>, employee/<id>, machine/<id>, report/<id>, schedule/<id>' })
            const items = new ItemDirectory(kernel)
            wiring.provide('duties', {
                people: () => q.people(),
                moved(words, from, to) { try { q.moved(words, from, to) } catch (e) { console.warn(`[v2 identity] moved words not kept: ${(e as Error).message}`) } },
            })
            wiring.provide('startPrompt', { render: (lineId, opts) => startPrompt(kernel, q, lineId, opts), news: (lineId, had, since) => startNews(kernel, q, lineId, had, since) })
            wiring.mcp
                .handle('find', async (caller, input) => {
                    if (input.kind !== 'item') return q.find(input.kind, input.query, input.limit)
                    const mine = caller.kind === 'line' ? ownerOf(kernel.db, caller.lineId) : null
                    const said = input.employee?.trim().replace(/^employee\//, ''), who = !said ? mine : said === 'all' ? null : items.employee(said)
                    if (said && said !== 'all' && !who) return { ok: false as const, code: 'not_found' as const, message: `no employee ${said}`, next: 'find kind=employee lists them' }
                    return items.list(who, input.query, input.limit)
                })
                .handle('get', async (caller, input) => {
                    const hit = q.get(input.ref.replace(/^item\//, 'line/'))
                    if (!hit) return notFound(input.ref)
                    if (!hit.ref.startsWith('line/')) return hit
                    const id = hit.ref.slice(5), owner = ownerOf(kernel.db, id), own = caller.kind === 'line' && (caller.lineId === id || (owner !== null && owner === ownerOf(kernel.db, caller.lineId)))
                    // A helper is no item, but what the user decided about its thing is there for it too.
                    const item = items.card(id, own) ?? (own ? items.decisions(id, true) : {})
                    return { ref: hit.ref, detail: { ...item, ...hit.detail } }
                })
            // report_share_revoke, report_asset_delete (task B): reports of the caller's line or employee.
            registerReportTools(kernel, wiring.mcp, opts.reportsDir !== undefined ? opts.reportsDir : defaultReportsDir(kernel))
        },
    }
}

export const identityModule: V2Module = createIdentityModule()
