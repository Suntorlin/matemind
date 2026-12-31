/**
 * plan context module: one message → parts → the right employees (routes composePlan, composeRun).
 * It owns no work: employees come from employeeList, items open through compose and itemCreate, rules are kept
 * through memory_write. Reads work_lines, line_specs and deliveries (never writes them) to see who does what now.
 */
import { join } from 'node:path'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import type { V2Kernel, V2Module, V2Wiring } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { forRouter } from './areas'
import { forJudge, HISTORY_FILE, readHistory } from './history'
import { splitsWork } from './one'
import { buildPlan, type PlanContext, type PlanEmployee, type PlanLine } from './route'
import { PlanRunner } from './run'
import { PlanStore } from './store'
import { viewedPage } from './whole'

/** The whole plan answers within this, judge included. */
export const PLAN_MS = 2000
const LINE_LIMIT = 300
const RECENT_LIMIT = 20

const historyFile = () => (process.env.MATEMIND_HOME ? readHistory(join(process.env.MATEMIND_HOME, HISTORY_FILE)) : [])

/** A finished item can be gone on with this long. */
export const OVER_DAYS = 30

export async function loadContext(kernel: V2Kernel, wiring: V2Wiring, store: PlanStore, words = ''): Promise<PlanContext> {
    const cards = await wiring.router.invoke('employeeList')
    if (!('items' in cards)) return { employees: [], lines: [], samples: [] }
    const registry = await wiring.router.invoke('memoryRegistry')
    const spoken = new Map(('domains' in registry ? registry.domains ?? [] : []).map((d) => [d.key, [d.label, ...d.aliases]]))
    const rows = kernel.db.query<{ id: string; status: string; closed_at: number | null; kind: string; title: string | null; brief: string | null; employee_id: string; updated_at: number; delivered: string | null }, [string, number]>(
        `SELECT w.id, w.status, w.closed_at, w.kind, s.title, substr(s.brief, 1, 600) AS brief, s.employee_id, w.updated_at,
                (SELECT substr(d.text, 1, 300) FROM deliveries d WHERE d.line_id = w.id ORDER BY d.created_at DESC LIMIT 1) AS delivered
         FROM work_lines w JOIN line_specs s ON s.line_id = w.id LEFT JOIN work_lines p ON p.id = w.parent_id
         WHERE w.namespace = ? AND s.employee_id IS NOT NULL
           AND ((w.parent_id IS NULL AND w.kind IN ('session','task','clone')) OR (p.kind = 'main' AND w.kind IN ('task','clone')))
         ORDER BY w.updated_at DESC LIMIT ?`,
    ).all(kernel.namespace, LINE_LIMIT)
    const recent = new Map<string, string[]>()
    const lines: PlanLine[] = [], over: PlanLine[] = [], since = kernel.clock.now() - OVER_DAYS * 86_400_000
    for (const r of rows) {
        const title = r.title ?? r.brief?.slice(0, 80) ?? ''
        if (!title) continue
        const list = recent.get(r.employee_id) ?? []
        if (list.length < RECENT_LIMIT) recent.set(r.employee_id, [...list, title.slice(0, 120)])
        const line = (): PlanLine => ({ id: r.id, title: title.slice(0, 200), about: `${(r.brief ?? '').split(BACKGROUND_MARK)[0]}\n${r.delivered ?? ''}`, employeeId: r.employee_id, updatedAt: r.updated_at })
        if (['opening', 'running', 'blocked', 'delivered'].includes(r.status)) lines.push(line())
        else if (r.status === 'closed' && r.kind !== 'session' && (r.closed_at ?? 0) >= since) over.push({ ...line(), updatedAt: r.closed_at! })
    }
    const people = new Map((kernel.duties?.people() ?? []).map((p) => [p.id, p]))
    const areas = (id: string): Pick<PlanEmployee, 'areas'> => { const p = people.get(id), text = p ? forRouter(p) : ''; return p && text ? { areas: { text, words: p.areas.list.flatMap((a) => a.words), moved: p.areas.moved } } : {} }
    const employees: PlanEmployee[] = cards.items.map((c) => ({
        id: c.id, name: c.name, role: people.get(c.id)?.duty || c.role, position: c.position ?? 'staff', ...areas(c.id),
        domains: c.domains.flatMap((d) => spoken.get(d) ?? [d]), recent: recent.get(c.id) ?? [],
    }))
    return { employees, lines, over, samples: store.samples(), linked: store.reportOwner(words), given: forJudge([...store.given(), ...historyFile()]) /* these words leave the machine */ }
}

export interface PlanModuleOptions {
    /** The list of files with their places, as a message carries it. Wired in boot.ts. */
    describeFiles?: (ids: string[]) => string
    /** One message may become several things. Absent: as MATEMIND_V2_SPLIT_WORK says, which is no. */
    split?: boolean
}

export function createPlanModule(options: PlanModuleOptions = {}): V2Module {
    return {
        name: 'plan',
        install(kernel, wiring) {
            const split = options.split ?? splitsWork()
            const store = new PlanStore(kernel.db, kernel.namespace, () => kernel.clock.now())
            const runner = new PlanRunner(kernel, wiring, store, options.describeFiles ?? (() => ''), split)
            wiring.router.handle('composeRun', ({ body, raw }) => runner.run(body, viewedPage(kernel.db, kernel.namespace, raw.headers.get('referer'))))
            wiring.router.handle('composePlan', async ({ body }) => {
                const started = performance.now()
                const ctx = await loadContext(kernel, wiring, store, body.text)
                if (body.employeeId && !ctx.employees.some((e) => e.id === body.employeeId)) return { ok: false, code: 'not_found', message: '找不到这位员工', next: '换一位员工，或者不选' }
                const planId = newId('plan', kernel.clock.now())
                const plan = await buildPlan(body.text, ctx, {
                    employeeId: body.employeeId, whole: !split,
                    judge: { ask: (questions) => kernel.judge.ask(questions) },
                    judgeMs: Math.max(0, PLAN_MS - 100 - (performance.now() - started)),
                    newId: (i) => `${planId}_${i + 1}`,
                })
                // 「别给主管」 and nobody else fits: without this the part would still end with the supervisor.
                if (plan.parts.some((p) => p.kind === 'do' && !p.employeeId) && ctx.employees.some((e) => e.position === 'supervisor')) return { ok: false, code: 'invalid_input', message: '你说了不给主管，也没有对上别的员工', next: '在「交给谁」里选一位员工' }
                try {
                    store.savePlan(planId, plan.segments, plan.parts, plan.judged)
                } catch (error) {
                    console.warn('[v2 plan] not recorded:', error instanceof Error ? error.message : error) // the user still gets the plan
                }
                return { segments: plan.segments, parts: plan.parts.map(({ basis: _b, words: _w, ...part }) => part), ...(plan.groups ? { groups: plan.groups } : {}), ...(plan.whole ? { whole: plan.whole } : {}) }
            })
        },
    }
}

export const planModule = createPlanModule()
