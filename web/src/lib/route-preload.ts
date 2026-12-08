import type { QueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { queryKeys } from '@/lib/query-keys'
import { prefetchLatestMessages } from '@/lib/message-window-store'

export const loadSessionChat = () => import('@/components/SessionChat')
export const loadNewSession = () => import('@/components/NewSession')
export const loadNewTaskForm = () => import('@/components/tasks/NewTaskForm')
export const loadMemoryPage = () => import('@/routes/memory')
export const loadSettingsPage = () => import('@/routes/settings')
export const loadScheduledListPage = () => import('@/routes/scheduled/index')
export const loadScheduledDetailPage = () => import('@/routes/scheduled/detail')
export const loadEmployeesListPage = () => import('@/routes/employees/index')
export const loadEmployeeDetailPage = () => import('@/routes/employees/detail')
export const loadGroupDetailPage = () => import('@/routes/groups/detail')
export const loadFilesPage = () => import('@/routes/sessions/files')
export const loadFilePage = () => import('@/routes/sessions/file')
export const loadPreviewPage = () => import('@/routes/sessions/preview')
export const loadDebugDiffPage = () => import('@/routes/debug/diff')
export const loadGalleryPage = () => import('@/routes/gallery/index')
export const loadReviewLoopsIndexPage = () => import('@/routes/review-loops/index')
export const loadReviewLoopDetailPage = () => import('@/routes/review-loops/detail')

export type PreloadableTab = 'sessions' | 'groups' | 'employees' | 'memory' | 'scheduled' | 'gallery' | 'settings'

const PREFETCH_STALE_MS = 60_000

/** Preload a top-level tab's code chunk and warm its primary query cache on hover/pointerdown. */
export function preloadTab(tab: PreloadableTab, api: ApiClient | null, queryClient: QueryClient): void {
    switch (tab) {
        case 'sessions':
            void loadSessionChat()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.sessions,
                    queryFn: () => api.getSessions(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'groups':
            void loadGroupDetailPage()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.groups,
                    queryFn: () => api.getGroups(),
                    staleTime: PREFETCH_STALE_MS
                })
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.tasks,
                    queryFn: () => api.getTasks(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'employees':
            void loadEmployeesListPage()
            void loadEmployeeDetailPage()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.employees,
                    queryFn: () => api.getEmployees(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'memory':
            void loadMemoryPage()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.memories,
                    queryFn: () => api.getMemories(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'scheduled':
            void loadScheduledListPage()
            void loadScheduledDetailPage()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.schedules,
                    queryFn: () => api.getSchedules(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'gallery':
            void loadGalleryPage()
            if (api) {
                void queryClient.prefetchQuery({
                    queryKey: queryKeys.gallery,
                    queryFn: () => api.getGallery(),
                    staleTime: PREFETCH_STALE_MS
                })
            }
            break
        case 'settings':
            void loadSettingsPage()
            break
    }
}

/** Preload SessionChat chunk + session detail + turns/messages on hover/pointerdown of a session row. */
export function preloadSession(
    sessionId: string,
    api: ApiClient | null,
    queryClient: QueryClient,
    viewMode: 'normal' | 'brief' | 'pages' | 'cli' = 'normal'
): void {
    if (!sessionId || sessionId.startsWith('employee-stub:')) return
    void loadSessionChat()
    if (!api) return
    void queryClient.prefetchQuery({
        queryKey: queryKeys.session(sessionId),
        queryFn: () => api.getSession(sessionId),
        staleTime: PREFETCH_STALE_MS
    })
    if (viewMode === 'brief' || viewMode === 'pages') {
        void queryClient.prefetchQuery({
            queryKey: queryKeys.turns(sessionId),
            queryFn: () => api.getConversationTurns(sessionId, { limit: 50 }),
            staleTime: PREFETCH_STALE_MS
        })
    } else {
        void prefetchLatestMessages(api, sessionId)
    }
}
