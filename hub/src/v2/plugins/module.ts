/**
 * Plugins of the work line: which there are, who has which on, and what they ask of a line. Employees choose in their
 * settings; no row = the default of the plugin. The lines context sends `meta` with every round, the identity context
 * puts `start` into the system prompt. Neither knows a plugin by name.
 */
import { agentOfModel, type EmployeePlugin, type LinePluginsMeta } from '@matemind/protocol/v2'
import type { LinePluginsPort, V2Kernel, V2Module } from '../kernel/ports'
import { dispatchPlugin } from './dispatch'
import type { LinePlugin, PluginLine, RoundCause } from './types'

export const PLUGINS: readonly LinePlugin[] = [dispatchPlugin]

type Choice = { plugin_id: string; enabled: number; level: string | null }
const NONE: LinePluginsMeta = { key: '', limits: [], remind: [], readOnly: false }

export class LinePlugins implements LinePluginsPort {
    constructor(private readonly kernel: V2Kernel, private readonly plugins: readonly LinePlugin[] = PLUGINS) {
        const ids = new Set(plugins.map((p) => p.id))
        if (ids.size !== plugins.length) throw new Error('two plugins of the work line have one id')
    }

    /** In the place of the plain way of working; [] = no plugin has a word on this line. */
    start(lineId: string): string[] {
        const line = this.line(lineId)
        return line ? this.active(line).flatMap(({ p, level }) => p.start?.(line, level) ?? []) : []
    }

    /** round: what this one round is for. Without it, what holds for the line; the key of that says when to tell a session anew. */
    meta(lineId: string, round?: RoundCause): LinePluginsMeta {
        const at = this.line(lineId), line = at && round ? { ...at, round } : at, on = line ? this.active(line) : []
        if (!line || !on.length) return NONE
        const limits = on.flatMap(({ p, level }) => p.limits?.(line, level) ?? [])
        return {
            key: on.map(({ p, level }) => [p.id, p.version, level ?? ''].join(':')).join(',') + (round === 'schedule' ? '|schedule' : ''),
            limits,
            remind: on.flatMap(({ p, level }) => p.remind?.(line, level) ?? []),
            readOnly: line.agent !== 'claude' && limits.length > 0,
        }
    }

    list(employeeId: string): EmployeePlugin[] | null {
        const position = this.position(employeeId)
        if (!position) return null
        const chosen = this.chosen(employeeId)
        return this.plugins.map((p) => ({ id: p.id, name: p.name, what: p.what, levels: p.levels.map((l) => ({ ...l })), ...this.stateOf(p, chosen, position) }))
    }

    /** null = no such employee; a string = why not. */
    set(employeeId: string, pluginId: string, patch: { on?: boolean; level?: string }): EmployeePlugin[] | string | null {
        const position = this.position(employeeId)
        if (!position) return null
        const p = this.plugins.find((x) => x.id === pluginId)
        if (!p) return `no plugin ${pluginId}`
        if (patch.level !== undefined && !p.levels.some((l) => l.value === patch.level)) return `${p.id} has no level ${patch.level}`
        const was = this.stateOf(p, this.chosen(employeeId), position)
        this.kernel.db.query(`INSERT INTO employee_plugins (namespace, employee_id, plugin_id, enabled, level, updated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, employee_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, level = excluded.level, updated_at = excluded.updated_at`)
            .run(this.kernel.namespace, employeeId, p.id, (patch.on ?? was.on) ? 1 : 0, patch.level ?? was.level, this.kernel.clock.now())
        return this.list(employeeId)
    }

    private active(line: PluginLine): { p: LinePlugin; level: string | null }[] {
        const chosen = this.chosen(line.employeeId)
        return this.plugins.flatMap((p) => {
            const s = this.stateOf(p, chosen, line.position)
            return s.on && p.appliesTo(line) ? [{ p, level: s.level }] : []
        })
    }

    private stateOf(p: LinePlugin, chosen: Map<string, Choice>, position: PluginLine['position']): { on: boolean; level: string | null } {
        const c = chosen.get(p.id)
        // A level that is gone from the plugin counts as its default.
        const level = p.levels.some((l) => l.value === c?.level) ? c!.level : (p.levels[0]?.value ?? null)
        return { on: c ? c.enabled === 1 : p.onByDefault(position), level }
    }

    private chosen(employeeId: string): Map<string, Choice> {
        const rows = this.kernel.db.query<Choice, [string, string]>('SELECT plugin_id, enabled, level FROM employee_plugins WHERE namespace = ? AND employee_id = ?').all(this.kernel.namespace, employeeId)
        return new Map(rows.map((r) => [r.plugin_id, r]))
    }

    private position(employeeId: string): PluginLine['position'] | null {
        if (!this.kernel.db.query('SELECT 1 FROM employees WHERE namespace = ? AND id = ?').get(this.kernel.namespace, employeeId)) return null
        return this.positionOf(employeeId)
    }

    private positionOf(employeeId: string): PluginLine['position'] {
        const p = this.kernel.db.query<{ position: string }, [string, string]>('SELECT position FROM employee_roles WHERE namespace = ? AND employee_id = ?').get(this.kernel.namespace, employeeId)?.position
        return p === 'supervisor' || p === 'overseer' ? p : 'staff'
    }

    private line(lineId: string): PluginLine | null {
        const r = this.kernel.db.query<{ kind: string; upstream: string | null; employee: string | null; placement: string | null; begun: number }, [string, string]>(
            `SELECT w.kind, w.upstream, coalesce(s.employee_id, r.employee_id) AS employee, s.placement,
                    EXISTS (SELECT 1 FROM line_rounds r WHERE r.destination_line_id = w.id AND r.finished_at IS NOT NULL) AS begun FROM work_lines w
             JOIN line_specs s ON s.line_id = w.id LEFT JOIN line_specs r ON r.line_id = w.root_id WHERE w.namespace = ? AND w.id = ?`).get(this.kernel.namespace, lineId)
        if (!r?.employee) return null
        let placement: { agent?: string; model?: string } = {}
        try { placement = JSON.parse(r.placement ?? '{}') as typeof placement } catch { /* as the scheduler reads it: claude */ }
        return {
            lineId, employeeId: r.employee, position: this.positionOf(r.employee),
            role: r.kind === 'main' || r.kind === 'key' || r.upstream === 'user' ? 'owner' : 'worker',
            begun: r.begun === 1,
            agent: placement.agent ?? agentOfModel(placement.model ?? null) ?? 'claude',
        }
    }
}

export const pluginsModule: V2Module = {
    name: 'plugins',
    install(kernel, wiring) {
        const plugins = new LinePlugins(kernel)
        wiring.provide('linePlugins', plugins)
        const gone = (id: string | undefined) => ({ ok: false as const, code: 'not_found' as const, message: `no employee ${id}` })
        wiring.router
            .handle('employeePlugins', async ({ params }) => { const items = plugins.list(params.id ?? ''); return items ? { items } : gone(params.id) })
            .handle('employeePluginSet', async ({ params, body }) => {
                const items = plugins.set(params.id ?? '', params.plugin ?? '', body)
                if (items === null) return gone(params.id)
                return typeof items === 'string' ? { ok: false as const, code: 'invalid_input' as const, message: items } : { items }
            })
    },
}
