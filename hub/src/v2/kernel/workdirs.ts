/**
 * MATEMIND_ALLOWED_WORKDIRS, shared by the lines context (session folders) and the identity context (employee
 * settings). Same rule as the runner's guard.
 */
import { homedir } from 'node:os'
import { join as pathJoin, resolve as pathResolve, sep as pathSep } from 'node:path'

/** MATEMIND_ALLOWED_WORKDIRS as folder roots (the runner's rule: ':'-separated, '~' is the home folder). Null when unset. */
export function allowedWorkdirRoots(raw: string | undefined): string[] | null {
    const v = raw?.trim()
    if (!v) return null
    return v
        .split(':')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => pathResolve(p.startsWith('~') ? pathJoin(homedir(), p.slice(1)) : p))
}

/** Null when the folder is allowed; otherwise the refusal text (which folder, which roots). */
export function workdirRefusal(directory: string, roots: string[] | null): string | null {
    if (!roots) return null
    const dir = pathResolve(directory.startsWith('~') ? pathJoin(homedir(), directory.slice(1)) : directory)
    if (roots.some((r) => dir === r || dir.startsWith(r + pathSep))) return null
    return `The folder ${directory} is outside MATEMIND_ALLOWED_WORKDIRS (${roots.join(', ')}); no session starts there.`
}

