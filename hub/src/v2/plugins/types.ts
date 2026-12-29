/** What a plugin of the work line is. To add one: write it in its own file and put it in PLUGINS (module.ts). */
import type { ToolLimit } from '@matemind/protocol/v2'

/** The line a plugin is asked about. */
export interface PluginLine {
    lineId: string
    employeeId: string
    position: 'staff' | 'supervisor' | 'overseer'
    /** owner: the user talks in it (main, key, an item). worker: somebody else opened it to get work done. */
    role: 'owner' | 'worker'
    agent: string
    /** It has worked before, so its dialogue may have begun with older rules. */
    begun?: boolean
    /** What the round is for. schedule: a scheduled run in this dialogue; nobody waits for an answer. Left out: not about one round. */
    round?: RoundCause
}

export type RoundCause = 'words' | 'schedule'

export interface LinePlugin {
    id: string
    name: string
    /** One sentence for the user, on the settings page. */
    what: string
    levels: readonly { value: string; label: string; what: string }[]
    /** On for an employee nobody chose for. */
    onByDefault(position: PluginLine['position']): boolean
    /** Count up when `start` or `remind` says something else: running sessions are told again. */
    version: number
    /** Lines it has something to say about. */
    appliesTo(line: PluginLine): boolean
    /** How work is done here, for the system prompt. Stands in the place of the plain way. */
    start?(line: PluginLine, level: string | null): string[]
    /** Tools its session does not get. */
    limits?(line: PluginLine, level: string | null): ToolLimit[]
    remind?(line: PluginLine, level: string | null): string | null
}
