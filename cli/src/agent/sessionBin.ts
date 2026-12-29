import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { isBunCompiled, projectPath } from '@/projectPath'

/** A `matemind` that says no (scripts/session-bin). */
export const sessionBinDir = (): string => join(projectPath(), 'scripts', 'session-bin')

/**
 * What an agent runs in its session finds these first, not the matemind the user installed: that one shares MATEMIND_HOME with the runner
 * here, sees another version, stops it and takes its place. Only the PATH of this process and what it starts; the installed
 * program stays as it is, and a script that names it by its full path still gets it.
 */
export function guardSessionPath(env: NodeJS.ProcessEnv = process.env, dir: string = sessionBinDir()): void {
    if (process.platform === 'win32' || isBunCompiled() || !existsSync(dir)) return
    env.PATH = [dir, ...(env.PATH ?? '').split(delimiter).filter((part) => part && part !== dir)].join(delimiter)
}

/** Codex starts a login shell for each command, and the profile of the user puts its own folders in front again. With this it takes the PATH as it is, as Claude Code and Gemini do. */
export function codexShellConfig(env: NodeJS.ProcessEnv = process.env): { allow_login_shell?: false } {
    return env.PATH?.split(delimiter)[0] === sessionBinDir() ? { allow_login_shell: false } : {}
}
