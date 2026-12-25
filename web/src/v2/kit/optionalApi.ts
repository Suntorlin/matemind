import { useMemo } from 'react'
import { useAppContext } from '@/lib/app-context'

/** The v1 API client (gallery, push). Null in the demo preview and in tests, which have no login. */
export function useOptionalApi(): ReturnType<typeof useAppContext>['api'] | null {
    try { return useAppContext().api } catch { return null }
}

/** What a socket needs to log in. Null in the demo preview and in tests. */
export function useOptionalLogin(): { token: string; baseUrl: string } | null {
    try { return useAppContext() } catch { return null }
}

/** How the shared gallery components turn a path (cover, share page) into a full address. Spread it into them. */
export function useWallLink(): { hubUrl: (path: string) => string } {
    const api = useOptionalApi()
    return useMemo(() => ({ hubUrl: (path) => api?.hubUrl(path) ?? path }), [api])
}
