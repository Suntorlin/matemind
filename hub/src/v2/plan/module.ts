/**
 * plan context module: one message → parts → the right employees (routes composePlan, composeRun).
 * It owns no work: employees come from employeeList, items open through compose and itemCreate, rules are kept
 * through memory_write. Reads work_lines, line_specs and deliveries (never writes them) to see who does what now.
 */
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import type { V2Kernel, V2Module, V2Wiring } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { dutyText } from './duty'
import { buildPlan, type PlanContext, type PlanEmployee, type PlanLine } from './route'
import { PlanRunner } from './run'
import { PlanStore } from './store'

/** The whole plan answers within this, judge included. */
export const PLAN_MS = 2000
const LINE_LIMIT = 300
const RECENT_LIMIT = 20

/** Duty texts change by hand and rarely; reading them once a minute keeps a plan fast. */
const DUTY_TTL_MS = 60_000
export type DutyCache = Map<string, { at: number; text: string | null }>

/** The whole duty from SOUL.md. The card has one line of at most 80 characters, often only 「我管两件事」. */
async function duty(wiring: V2Wiring, cache: DutyCache, id: string, line: string | null, now: number): Promise<string | null> {
    const seen = cache.get(id)
    if (seen && now - seen.at < DUTY_TTL_MS) return seen.text
    const detail = await wiring.router.invoke('employeeGet', { params: { id } })
    const text = ('identity' in detail ? dutyText(detail.identity.soul) : '') || line
    cache.set(id, { at: now, text })
    return text
}

/** A finished item can be gone on with this long. */
export const OVER_DAYS = 30

export async function loadContext(kernel: V2Kernel, wiring: V2Wiring, store: PlanStore, cache: DutyCache = new Map()): Promise<PlanContext> {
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
    const roles = await Promise.all(cards.items.map((c) => duty(wiring, cache, c.id, c.role, kernel.clock.now())))
    const employees: PlanEmployee[] = cards.items.map((c, i) => ({
        id: c.id, name: c.name, role: roles[i] ?? null, position: c.position ?? 'staff',
        domains: c.domains.flatMap((d) => spoken.get(d) ?? [d]), recent: recent.get(c.id) ?? [],
    }))
    return { employees, lines, over, samples: store.samples() }
}

export interface PlanModuleOptions {
    /** The name of an uploaded file, to hang it on the part that mentions it. Wired in boot.ts. */
    attachmentName?: (id: string) => string | null
}

export function createPlanModule(options: PlanModuleOptions = {}): V2Module {
    return {
        name: 'plan',
        install(kernel, wiring) {
            const cache: DutyCache = new Map()
            const store = new PlanStore(kernel.db, kernel.namespace, () => kernel.clock.now())
            const runner = new PlanRunner(kernel, wiring, store, options.attachmentName ?? (() => null))
            wiring.router.handle('composeRun', ({ body }) => runner.run(body))
            wiring.router.handle('composePlan', async ({ body }) => {
                const started = performance.now()
                const ctx = await loadContext(kernel, wiring, store, cache)
                if (body.employeeId && !ctx.employees.some((e) => e.id === body.employeeId)) return { ok: false, code: 'not_found', message: '找不到这位员工', next: '换一位员工，或者不选' }
                const planId = newId('plan', kernel.clock.now())
                const plan = await buildPlan(body.text, ctx, {
                    employeeId: body.employeeId,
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
                return { segments: plan.segments, parts: plan.parts.map(({ basis: _b, words: _w, ...part }) => part), ...(plan.groups ? { groups: plan.groups } : {}) }
            })
        },
    }
}

export const planModule = createPlanModule()
