import { useQuery } from '@tanstack/react-query'
import { ApiError, type ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'

const isGone = (error: unknown) => error instanceof ApiError && (error.status === 404 || error.status === 403)

/** One session of the hub: is it on, and in which folder. Read again every 10 s, so a page notices when it starts. */
export function useSession(api: ApiClient | null, sessionId: string): { session: Session | null; isLoading: boolean; error: Error | null; notFound: boolean; refetch: () => Promise<unknown> } {
    const query = useQuery({
        queryKey: queryKeys.session(sessionId),
        queryFn: () => api!.getSession(sessionId),
        enabled: Boolean(api),
        refetchInterval: (q) => (isGone(q.state.error) ? false : 10_000),
        retry: (count, error) => !isGone(error) && count < 1,
    })
    const notFound = isGone(query.error)
    return { session: notFound ? null : query.data?.session ?? null, isLoading: query.isLoading, error: query.data ? null : query.error, notFound, refetch: query.refetch }
}
