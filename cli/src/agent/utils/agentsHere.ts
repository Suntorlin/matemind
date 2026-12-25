import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

/** An agent that is there, but signed in with a key that is paid by use: the hub refuses it and says why (`codex:paid`). */
export const PAID = ':paid'

function readOr(path: string): string | null {
    try { return readFileSync(path, 'utf8') } catch { return null }
}

/** Codex signed in with an API key (auth_mode apikey, or a key and no ChatGPT tokens): paid by use. Unreadable = not signed in. */
export function codexLogin(authJson: string | null): 'subscription' | 'paid' | null {
    if (authJson === null) return null
    try {
        const a = JSON.parse(authJson) as { auth_mode?: string; OPENAI_API_KEY?: string | null; tokens?: unknown }
        if (a.auth_mode === 'apikey' || (!!a.OPENAI_API_KEY && !a.tokens)) return 'paid'
        return a.tokens || a.auth_mode === 'chatgpt' ? 'subscription' : null
    } catch { return null }
}

/**
 * Which agents this machine can run: the program is on the PATH and somebody signed in to it. It is told once, when the runner
 * starts; whether the login still works shows at the first turn. agy keeps its login in the keychain, so its folder stands for it.
 * A login by an API key is paid by use: it is told as `<agent>:paid`, never as the agent (not during the trial).
 */
export function agentsHere(
    env: NodeJS.ProcessEnv = process.env,
    home = homedir(),
    has: (path: string) => boolean = existsSync,
    read: (path: string) => string | null = readOr,
): string[] {
    const program = (name: string) => (env.PATH ?? '').split(delimiter).some((dir) => dir && has(join(dir, name)))
    const codexAuth = join(env.CODEX_HOME?.trim() || join(home, '.codex'), 'auth.json')
    const codex = program('codex') && has(codexAuth) ? codexLogin(read(codexAuth)) : null
    // The same choice as the start (resolveGeminiCliKind): MATEMIND_GEMINI_CLI, else agy when it is on the PATH, else gemini.
    // Only the program that will run is asked about its login.
    const forced = env.MATEMIND_GEMINI_CLI?.trim().toLowerCase()
    const kind = forced === 'gemini' ? 'gemini' : forced === 'agy' || forced === 'antigravity' || program('agy') ? 'agy' : 'gemini'
    // The gemini CLI may take a key from the environment before its own login: with a key there, it counts as paid.
    const geminiKey = !!(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim())
    const gemini = kind === 'agy'
        ? (program('agy') && has(join(home, '.gemini', 'antigravity-cli')) ? 'subscription' : null)
        : !program('gemini') ? null : geminiKey ? 'paid' : has(join(home, '.gemini', 'oauth_creds.json')) ? 'subscription' : null
    const told = (name: string, login: 'subscription' | 'paid' | null) => (login === 'subscription' ? [name] : login === 'paid' ? [`${name}${PAID}`] : [])
    return ['claude', ...told('codex', codex), ...told('gemini', gemini)]
}
