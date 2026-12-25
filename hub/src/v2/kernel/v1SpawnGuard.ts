/**
 * The v2 trial freeze for the old (v1) ways to start a session (POST /api/employees/:id/wake, the new-session form,
 * resume, a task lead). The v2 lines start sessions through spawnPooledSession, already checked by the scheduler.
 */
export const FROZEN_MESSAGE = '试用冻结期，确认放开前不起会话'

/** sessionId: a session that goes on as another process (a change of account). One of a v2 line does not name its employee itself; ownerOf reads it from the line. */
export type SpawnWho = { employeeId: string | null; sessionId?: string }

export function v1SpawnGuard(frozen: () => boolean, except: readonly string[], ownerOf: (sessionId: string) => string | null = () => null): (who: SpawnWho) => string | null {
    return ({ employeeId, sessionId }) => {
        if (!frozen()) return null
        const owner = employeeId ?? (sessionId ? ownerOf(sessionId) : null)
        if (owner && except.includes(owner)) return null
        return FROZEN_MESSAGE
    }
}
