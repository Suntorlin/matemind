import { ApiError } from '@/api/client'

/** Why the user is not in, as the login page says it (login.error.<fault>). Codes and raw answers never show. */
export type LoginFault = 'offline' | 'server' | 'token' | 'expired' | 'taken' | 'authFailed'

export function loginFault(error: unknown): LoginFault {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return 'offline'
    if (!(error instanceof ApiError) || error.status >= 500) return 'server'
    return error.status === 401 ? 'token' : error.status === 409 ? 'taken' : 'authFailed'
}

/** It can be over by itself, so it is worth trying again. */
export const passes = (fault: LoginFault | null) => fault === 'offline' || fault === 'server'
