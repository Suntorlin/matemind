/**
 * The user's own sites outside Matemind that 我 links to.
 *
 * The addresses are deployment settings, so they are not in the repository: the build reads them from
 * `web/.env.local`, one variable with a JSON list. With none, 我 shows no group.
 *
 *   VITE_WORKBENCH_LINKS='[{"name":"Planning board","about":"weekly plan","url":"https://plan.example.com"}]'
 */
export type WorkbenchLink = { key: string; name: string; about: string; url: string }

/** Keeps the sites that have a public https address: the user opens them away from this machine. A report of Matemind itself is a path: /r/<id>. */
export function readWorkbenchLinks(env: Record<string, unknown>): WorkbenchLink[] {
    let list: unknown
    try { list = JSON.parse(typeof env.VITE_WORKBENCH_LINKS === 'string' ? env.VITE_WORKBENCH_LINKS : '[]') } catch { return [] }
    if (!Array.isArray(list)) return []
    return list.flatMap((item: { name?: unknown; about?: unknown; url?: unknown } | null, i): WorkbenchLink[] => {
        if (!item || typeof item.name !== 'string' || !item.name.trim() || typeof item.url !== 'string') return []
        const raw = item.url.trim(), link = { key: `${i}`, name: item.name.trim(), about: typeof item.about === 'string' ? item.about : '' }
        if (/^\/r\/[\w-]+$/.test(raw)) return [{ ...link, url: raw }]
        try {
            const url = new URL(raw)
            return url.protocol !== 'https:' || /^(localhost$|127\.|10\.|192\.168\.)/.test(url.hostname) ? [] : [{ ...link, url: url.toString() }]
        } catch {
            return [] // Not an address: leave the site out.
        }
    })
}

export const WORKBENCH_LINKS: ReadonlyArray<WorkbenchLink> = readWorkbenchLinks(import.meta.env)
