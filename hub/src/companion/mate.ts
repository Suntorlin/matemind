import { createHash } from 'node:crypto'
import type { Workspace } from './workspace'

/**
 * Bind this port inside an authenticated Mate request. The host supplies its own
 * GET operation scoped to that login. Never forward a Matemind bearer to another host.
 * A GET alone isn't proof of safety (e.g. the gallery can mint a share).
 */
export function mateReader(
    login: string,
    get: (path: string, signal: AbortSignal) => Promise<Response>
): Workspace {
    if (!login.trim()) throw new Error('Mate login required')
    const allowed = /^\/api\/(?:sessions(?:\/[A-Za-z0-9_-]{1,128})?|groups|tasks\?view=summary|employees|schedules|machines)$/
    return {
        source: 'Mate',
        owner: 'mate:' + createHash('sha256').update(login).digest('hex'),
        policy: { write: false, transcript: false },
        dispatch: async (path, init) => {
            if (!allowed.test(path) || init.method !== 'GET' || init.body || !init.signal) {
                return new Response(null, { status: 403 })
            }
            return get(path, init.signal)
        }
    }
}
