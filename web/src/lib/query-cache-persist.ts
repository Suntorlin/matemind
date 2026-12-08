import type { QueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import type { SessionsResponse } from '@/types/api'

const CACHE_PREFIX = 'matemind:qcache:v1:'
const MAX_AGE_MS = 24 * 60 * 60 * 1000
const MAX_PERSISTED_SESSIONS = 150
const MAX_ENTRY_CHARS = 350_000

type PersistedEntry = {
    savedAt: number
    data: unknown
}

const PERSISTED_KEYS: Array<{ name: string; key: readonly unknown[] }> = [
    { name: 'sessions', key: queryKeys.sessions },
    { name: 'employees', key: queryKeys.employees },
    { name: 'groups', key: queryKeys.groups },
    { name: 'tasks', key: queryKeys.tasks },
    { name: 'schedules', key: queryKeys.schedules },
    { name: 'memories', key: queryKeys.memories }
]

function storageKey(baseUrl: string, name: string): string {
    return `${CACHE_PREFIX}${baseUrl}::${name}`
}

function getStorage(): Storage | null {
    if (typeof window === 'undefined') return null
    try {
        return window.localStorage
    } catch {
        return null
    }
}

/** Trim the persisted sessions snapshot to active + pinned + most-recently-updated rows for fast first paint. */
function compactForPersistence(name: string, data: unknown): unknown {
    if (name === 'sessions' && data && typeof data === 'object' && Array.isArray((data as SessionsResponse).sessions)) {
        const sessions = (data as SessionsResponse).sessions
        if (sessions.length <= MAX_PERSISTED_SESSIONS) return data
        const picked = new Map<string, SessionsResponse['sessions'][number]>()
        for (const s of sessions) {
            if (s.active || s.metadata?.tags?.includes('__pinned__')) {
                picked.set(s.id, s)
            }
        }
        const byRecency = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)
        for (const s of byRecency) {
            if (picked.size >= MAX_PERSISTED_SESSIONS) break
            picked.set(s.id, s)
        }
        return { ...data, sessions: Array.from(picked.values()) }
    }
    return data
}

/** Synchronously seed QueryClient from localStorage before first render for 0ms warm paint. */
export function hydratePersistedQueries(queryClient: QueryClient, baseUrl: string): void {
    const storage = getStorage()
    if (!storage) return
    const now = Date.now()

    for (const item of PERSISTED_KEYS) {
        try {
            const raw = storage.getItem(storageKey(baseUrl, item.name))
            if (!raw) continue
            const parsed = JSON.parse(raw) as Partial<PersistedEntry>
            if (typeof parsed.savedAt !== 'number' || parsed.data === undefined) continue
            if (now - parsed.savedAt > MAX_AGE_MS) {
                storage.removeItem(storageKey(baseUrl, item.name))
                continue
            }
            if (queryClient.getQueryData(item.key) !== undefined) continue
            // Mark hydrated snapshot as stale (updatedAt = 0) so fresh data still revalidates in background,
            // while UI paints immediately from cache on frame 0.
            queryClient.setQueryData(item.key, parsed.data, { updatedAt: 0 })
        } catch {
            // Ignore malformed cache entries
        }
    }
}

/** Remove persisted snapshots on logout or server switch so stale account data never flashes. */
export function clearPersistedQueries(baseUrl?: string): void {
    const storage = getStorage()
    if (!storage) return
    try {
        const prefix = baseUrl !== undefined ? `${CACHE_PREFIX}${baseUrl}::` : CACHE_PREFIX
        const toRemove: string[] = []
        for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i)
            if (key && key.startsWith(prefix)) {
                toRemove.push(key)
            }
        }
        for (const key of toRemove) {
            storage.removeItem(key)
        }
    } catch {
        // Ignore storage errors
    }
}

/** Persist top-level query cache updates back to localStorage with debouncing. */
export function installQueryPersistence(queryClient: QueryClient, getBaseUrl: () => string): () => void {
    const pending = new Map<string, ReturnType<typeof setTimeout>>()
    const keyMap = new Map<string, string>(PERSISTED_KEYS.map((item) => [JSON.stringify(item.key), item.name]))

    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'success') return
        const name = keyMap.get(event.query.queryHash)
        if (!name) return
        const data = event.query.state.data
        if (data === undefined) return

        const existing = pending.get(name)
        if (existing) clearTimeout(existing)
        pending.set(name, setTimeout(() => {
            pending.delete(name)
            const storage = getStorage()
            if (!storage) return
            try {
                const compact = compactForPersistence(name, data)
                const serialized = JSON.stringify({ savedAt: Date.now(), data: compact })
                if (serialized.length <= MAX_ENTRY_CHARS) {
                    storage.setItem(storageKey(getBaseUrl(), name), serialized)
                }
            } catch {
                // Ignore quota / privacy mode errors
            }
        }, 600))
    })

    return () => {
        unsubscribe()
        for (const timer of pending.values()) clearTimeout(timer)
        pending.clear()
    }
}
