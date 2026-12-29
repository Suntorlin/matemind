import './lib/legacyStorage'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import './index.css'
import './v2/styles/index.css'
import { registerSW } from 'virtual:pwa-register'
import { initializeFontScale } from '@/hooks/useFontScale'
import { getTelegramWebApp, isTelegramEnvironment, loadTelegramSdk } from './hooks/useTelegram'
import { queryClient } from './lib/query-client'
import { watchTyping, whenNothingIsLost } from './lib/app-update'
import { installRecovery } from './lib/recover'
import { watchGateLogin } from './lib/gate-login'
import { createAppRouter } from './router'
import { I18nProvider } from './lib/i18n-context'
import { installIOSViewportFit } from './lib/ios-viewport'
import { hydratePersistedQueries, installQueryPersistence } from './lib/query-cache-persist'
import { oldSession } from './v2/oldAddresses'
import { restOfPages } from './v2/pages'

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
    return sessionId ? oldSession(sessionId) : '/'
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

/**
 * The service worker of a new version takes over at once (sw.ts), and then the page loads again to match it: a tab that
 * stays on old files breaks at the next lazy part. While the user writes, the page waits with that.
 */
function keepAppNew() {
    if (!('serviceWorker' in navigator)) return
    // The dev server has its own worker file, which only the plugin knows.
    if (import.meta.env.DEV) { registerSW(); return }
    // The first worker of a new device also takes over. Nothing is old then.
    let had = !!navigator.serviceWorker.controller, waits = false
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (had && !waits) { waits = true; whenNothingIsLost(queryClient, () => window.location.reload()) }
        had = true
    })
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL }).then((registration) => {
        void registration.update()
        setInterval(() => { if (document.visibilityState !== 'hidden') void registration.update().catch(() => undefined) }, 5 * 60_000)
    }).catch((error) => console.error('SW registration error:', error))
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
    const companionOnly = window.location.pathname.replace(/\/$/, '') === '/companion'
    if (!companionOnly) {
        const bootBaseUrl = resolveBootBaseUrl()
        hydratePersistedQueries(queryClient, bootBaseUrl)
        installQueryPersistence(queryClient, resolveBootBaseUrl)
    }

    // Only load Telegram SDK in Telegram environment (with 3s timeout)
    const isTelegram = isTelegramEnvironment()
    if (isTelegram) {
        await loadTelegramSdk()
    }

    if (!companionOnly && isSafariEngine()) {
        // Hard disable SW on Safari/WebKit in background so it never blocks first render.
        void disableServiceWorkerForSafari()
    } else if (!companionOnly) {
        keepAppNew()
    }
    watchTyping()
    installRecovery(queryClient)
    watchGateLogin(queryClient)

    const history = isTelegram
        ? createMemoryHistory({ initialEntries: [getInitialPath()] })
        : undefined
    const router = createAppRouter(history)

    // After the first page has what it needs.
    if (!companionOnly) setTimeout(() => void restOfPages(), 6_000)
    ReactDOM.createRoot(document.getElementById('root')!).render(
        <React.StrictMode>
            <I18nProvider>
                <QueryClientProvider client={queryClient}>
                    <RouterProvider router={router} />
                    {/* Dev only, and only on request (localStorage v2.devtools=1): its floating button covered page content in review shots. */}
                    {import.meta.env.DEV && localStorage.getItem('v2.devtools') === '1' ? <ReactQueryDevtools initialIsOpen={false} /> : null}
                </QueryClientProvider>
            </I18nProvider>
        </React.StrictMode>
    )
}

bootstrap()
