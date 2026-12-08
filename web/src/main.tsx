import './lib/legacyStorage'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import './index.css'
import { registerSW } from 'virtual:pwa-register'
import { initializeFontScale } from '@/hooks/useFontScale'
import { getTelegramWebApp, isTelegramEnvironment, loadTelegramSdk } from './hooks/useTelegram'
import { queryClient } from './lib/query-client'
import { createAppRouter } from './router'
import { I18nProvider } from './lib/i18n-context'
import { installIOSViewportFit } from './lib/ios-viewport'
import { hydratePersistedQueries, installQueryPersistence } from './lib/query-cache-persist'
import { readBootCachedToken } from './hooks/useAuth'
import { ApiClient } from './api/client'
import { queryKeys } from './lib/query-keys'
import {
    loadEmployeeDetailPage,
    loadGroupDetailPage,
    loadMemoryPage,
    loadScheduledDetailPage,
    loadSessionChat,
    loadSettingsPage
} from './lib/route-preload'

function isSafariEngine(): boolean {
    const ua = window.navigator.userAgent
    const platform = window.navigator.platform
    const maxTouchPoints = window.navigator.maxTouchPoints ?? 0
    const isIOS = /iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1)

    if (isIOS) {
        // iOS browsers are all WebKit-based and have shown update-reload loops.
        return true
    }

    const isSafariDesktop = /Safari/.test(ua) && !/Chrome|Chromium|Edg|OPR/.test(ua)
    return isSafariDesktop
}

async function disableServiceWorkerForSafari(): Promise<void> {
    if (!('serviceWorker' in navigator)) {
        return
    }

    try {
        const registrations = await navigator.serviceWorker.getRegistrations()
        await Promise.allSettled(registrations.map((registration) => registration.unregister()))
    } catch {
        // ignore unsupported API/errors
    }

    if (!('caches' in window)) {
        return
    }

    try {
        const names = await caches.keys()
        await Promise.allSettled(names.map((name) => caches.delete(name)))
    } catch {
        // ignore cache deletion failures
    }
}

function getStartParam(): string | null {
    const query = new URLSearchParams(window.location.search)
    const fromQuery = query.get('startapp') || query.get('tgWebAppStartParam')
    if (fromQuery) return fromQuery

    return getTelegramWebApp()?.initDataUnsafe?.start_param ?? null
}

function getDeepLinkedSessionId(): string | null {
    const startParam = getStartParam()
    if (startParam?.startsWith('session_')) {
        return startParam.slice('session_'.length)
    }
    return null
}

function getInitialPath(): string {
    const sessionId = getDeepLinkedSessionId()
    return sessionId ? `/sessions/${sessionId}` : '/sessions'
}

// A tab left open across a deploy still asks for chunk files the new build no longer has. Reload once
// to pick up the new build instead of leaving a lazy page blank.
window.addEventListener('vite:preloadError', (event) => {
    try {
        const key = 'matemind:preload-reload'
        if (sessionStorage.getItem(key) === '1') {
            return
        }
        sessionStorage.setItem(key, '1')
        event.preventDefault()
        window.location.reload()
    } catch {
        // storage blocked: leave the error to surface
    }
})

function resolveBootBaseUrl(): string {
    try {
        const stored = localStorage.getItem('matemind_hub_url')
        if (stored) return new URL(stored).origin
    } catch {
        // Ignore storage errors
    }
    return window.location.origin
}

function kickOffBootPrefetch(baseUrl: string): void {
    const token = readBootCachedToken(baseUrl)
    if (!token) return
    const api = new ApiClient(token, { baseUrl })
    void queryClient.prefetchQuery({ queryKey: queryKeys.sessions, queryFn: () => api.getSessions() })
    void queryClient.prefetchQuery({ queryKey: queryKeys.employees, queryFn: () => api.getEmployees() })
    void queryClient.prefetchQuery({ queryKey: queryKeys.tasks, queryFn: () => api.getTasks() })

    const path = window.location.pathname
    if (path.startsWith('/groups')) {
        void queryClient.prefetchQuery({ queryKey: queryKeys.groups, queryFn: () => api.getGroups() })
    } else if (path.startsWith('/memory')) {
        void queryClient.prefetchQuery({ queryKey: queryKeys.memories, queryFn: () => api.getMemories() })
    } else if (path.startsWith('/scheduled')) {
        void queryClient.prefetchQuery({ queryKey: queryKeys.schedules, queryFn: () => api.getSchedules() })
    } else if (path.startsWith('/gallery')) {
        void queryClient.prefetchQuery({ queryKey: queryKeys.gallery, queryFn: () => api.getGallery() })
    }
}

async function bootstrap() {
    if (import.meta.env.VITE_DEMO === '1') {
        await import('./demo/install')
    }
    initializeFontScale()
    if (!isTelegramEnvironment()) {
        installIOSViewportFit()
    }

    // Hydrate cached snapshots synchronously so frame 0 renders real content without a loading spinner.
    const bootBaseUrl = resolveBootBaseUrl()
    hydratePersistedQueries(queryClient, bootBaseUrl)
    installQueryPersistence(queryClient, resolveBootBaseUrl)
    kickOffBootPrefetch(bootBaseUrl)

    // Only load Telegram SDK in Telegram environment (with 3s timeout)
    const isTelegram = isTelegramEnvironment()
    if (isTelegram) {
        await loadTelegramSdk()
    }

    if (isSafariEngine()) {
        // Hard disable SW on Safari/WebKit in background so it never blocks first render.
        void disableServiceWorkerForSafari()
    } else {
        const updateSW = registerSW({
            onNeedRefresh() {
                // Auto-apply updates to avoid users being stuck on stale hashed bundles.
                try {
                    const key = 'matemind:pwa-updating'
                    if (sessionStorage.getItem(key) === '1') {
                        return
                    }
                    sessionStorage.setItem(key, '1')
                } catch {
                    // If storage is blocked, skip auto-reload to avoid potential refresh loops.
                    return
                }
                updateSW(true)
            },
            onOfflineReady() {
                console.log('App ready for offline use')
            },
            onRegistered(registration) {
                if (registration) {
                    void registration.update()
                    setInterval(() => {
                        registration.update()
                    }, 5 * 60 * 1000)
                }
            },
            onRegisterError(error) {
                console.error('SW registration error:', error)
            }
        })
    }

    const history = isTelegram
        ? createMemoryHistory({ initialEntries: [getInitialPath()] })
        : undefined
    const router = createAppRouter(history)

    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <I18nProvider>
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                    {import.meta.env.DEV ? <ReactQueryDevtools initialIsOpen={false} /> : null}
                </QueryClientProvider>
            </I18nProvider>
        </React.StrictMode>
    )

    // Warm primary lazy route chunks right after first paint so clicking any tab or session never suspends.
    setTimeout(() => {
        void loadSessionChat()
        void loadGroupDetailPage()
        void loadEmployeeDetailPage()
        void loadMemoryPage()
        void loadScheduledDetailPage()
        void loadSettingsPage()
    }, 200)
}

bootstrap()
