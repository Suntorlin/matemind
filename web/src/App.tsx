import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { Outlet, useLocation, useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { getTelegramWebApp, isTelegramApp, startTelegramWebApp } from '@/hooks/useTelegram'
import { initializeTheme } from '@/hooks/useTheme'
import { useAuth } from '@/hooks/useAuth'
import { useAuthSource } from '@/hooks/useAuthSource'
import { useServerUrl } from '@/hooks/useServerUrl'
import { useSSE, useSessionWatch } from '@/hooks/useSSE'
import { usePushNotifications } from '@/hooks/usePushNotifications'
import { useVisibilityReporter } from '@/hooks/useVisibilityReporter'
import { AppContextProvider } from '@/lib/app-context'
import { clearPersistedQueries } from '@/lib/query-cache-persist'
import { useTranslation } from '@/lib/use-translation'
import { requireHubUrlForLogin } from '@/lib/runtime-config'
import { H01 } from '@/companion/H01'
import { LoginPrompt, NoAnswer } from '@/components/LoginPrompt'
import { passes } from '@/lib/login-fault'
import { useJournalSync } from '@/companion/xiaoha'
import { LoadingState } from '@/components/LoadingState'
import { SourceContext, createSource } from '@/v2/api'
import { V2Live } from '@/v2/api/live'
import { ToastContainer } from '@/components/ToastContainer'
import { ReportImageViewer } from '@/components/AssistantChat/ReportImageViewer'
import { ToastProvider, useToast } from '@/lib/toast-context'
import type { SyncEvent } from '@/types/api'

type ToastEvent = Extract<SyncEvent, { type: 'toast' }>

const REQUIRE_SERVER_URL = requireHubUrlForLogin()

export function App() {
    return (
        <ToastProvider>
            <AppInner />
        </ToastProvider>
    )
}

function AppInner() {
    const { t } = useTranslation()
    const { serverUrl, baseUrl, setServerUrl, clearServerUrl } = useServerUrl()
    const { authSource, isLoading: isAuthSourceLoading, setAccessToken } = useAuthSource(baseUrl)
    const { token, api, isLoading: isAuthLoading, error: authError, fault, retry, needsBinding, requiresLogin, bind } = useAuth(authSource, baseUrl)
    const pathname = useLocation({ select: (location) => location.pathname })
    // A standalone companion reads on demand; it never subscribes to the rest of the workspace.
    const companionOnly = pathname.replace(/\/$/, '') === '/companion'
    const router = useRouter()
    const { addToast } = useToast()
    const v2SourceRef = useRef<ReturnType<typeof createSource> | null>(null)
    const v2Url = useCallback((p: string) => (api ? api.hubUrl(p) : p), [api])
    const v2TokenRef = useRef<string | null>(null)

    // Minimal monochrome palette for every layout (see index.css); set on <html> so portals match.
    useLayoutEffect(() => {
        document.documentElement.classList.add('social-app')
    }, [])

    useEffect(() => {
        startTelegramWebApp()
        initializeTheme()
    }, [])

    useEffect(() => {
        const tg = getTelegramWebApp()
        const backButton = tg?.BackButton
        if (!backButton) return

        const goBack = () => router.history.back()
        if (pathname === '/') {
            backButton.hide()
            return
        }

        backButton.show()
        backButton.onClick(goBack)
        return () => {
            backButton.offClick(goBack)
            backButton.hide()
        }
    }, [router, pathname])
    const queryClient = useQueryClient()
    const baseUrlRef = useRef(baseUrl)
    const pushPromptedRef = useRef(false)
    useJournalSync(api)
    const { isSupported: isPushSupported, permission: pushPermission, subscribe } = usePushNotifications(companionOnly ? null : api)

    useEffect(() => {
        if (baseUrlRef.current === baseUrl) {
            return
        }
        baseUrlRef.current = baseUrl
        clearPersistedQueries()
        queryClient.clear()
    }, [baseUrl, queryClient])

    // Clean up URL params after successful auth (for direct access links)
    useEffect(() => {
        if (!token || !api) return
        const { pathname, search, hash, state } = router.history.location
        const searchParams = new URLSearchParams(search)
        if (!searchParams.has('server') && !searchParams.has('hub') && !searchParams.has('token')) {
            return
        }
        searchParams.delete('server')
        searchParams.delete('hub')
        searchParams.delete('token')
        const nextSearch = searchParams.toString()
        const nextHref = `${pathname}${nextSearch ? `?${nextSearch}` : ''}${hash}`
        router.history.replace(nextHref, state)
    }, [token, api, router])

    useEffect(() => {
        if (!api || !token) {
            pushPromptedRef.current = false
            return
        }
        if (companionOnly || isTelegramApp() || !isPushSupported) {
            return
        }
        if (pushPermission !== 'granted' || pushPromptedRef.current) {
            return
        }
        pushPromptedRef.current = true

        // Allowed before: this device is signed up again. It never asks: the user turns notifications on in 设置.
        void subscribe()
    }, [api, companionOnly, isPushSupported, pushPermission, subscribe, token])

    const handleToast = useCallback((event: ToastEvent) => {
        // "Ready for input" is not news: what an employee finished comes to the inbox. `title` covers an older hub.
        if (event.data.kind === 'ready' || event.data.title === 'Ready for input') return
        addToast({
            title: event.data.title,
            body: event.data.body,
            sessionId: event.data.sessionId,
            url: event.data.url
        })
    }, [addToast])

    const { subscriptionId } = useSSE({
        enabled: !companionOnly && Boolean(api && token),
        token: token ?? '',
        baseUrl,
        onToast: handleToast
    })

    useSessionWatch(api, subscriptionId)
    useVisibilityReporter({
        api,
        subscriptionId,
        enabled: !companionOnly && Boolean(api && token)
    })

    // Loading auth source
    if (isAuthSourceLoading) {
        return (
            <div className="h-full flex items-center justify-center p-4">
                <LoadingState label={t('loading')} className="text-footnote" />
            </div>
        )
    }

    // No auth source (browser environment, not logged in)
    if (!authSource) {
        return (
            <LoginPrompt
                illustration={companionOnly ? <H01 mode="idle" level={0} /> : undefined}
                onLogin={setAccessToken}
                baseUrl={baseUrl}
                serverUrl={serverUrl}
                setServerUrl={setServerUrl}
                clearServerUrl={clearServerUrl}
                requireServerUrl={REQUIRE_SERVER_URL}
            />
        )
    }

    if (needsBinding) {
        return (
            <LoginPrompt
                mode="bind"
                onBind={bind}
                baseUrl={baseUrl}
                serverUrl={serverUrl}
                setServerUrl={setServerUrl}
                clearServerUrl={clearServerUrl}
                requireServerUrl={REQUIRE_SERVER_URL}
                fault={fault}
            />
        )
    }

    // Authenticating (also covers the gap before useAuth effect starts). A new try after a failure stays on its page.
    if ((isAuthLoading && !authError) || (authSource && !token && !authError)) {
        return (
            <div className="h-full flex items-center justify-center p-4">
                <LoadingState label={t('authorizing')} className="text-footnote" />
            </div>
        )
    }

    // Auth error
    if (authError || !token || !api) {
        // Only real token rejection should send browser users back to login.
        if (authSource.type === 'accessToken' && requiresLogin) {
            return (
                <LoginPrompt
                    onLogin={setAccessToken}
                    baseUrl={baseUrl}
                    serverUrl={serverUrl}
                    setServerUrl={setServerUrl}
                    clearServerUrl={clearServerUrl}
                    requireServerUrl={REQUIRE_SERVER_URL}
                    fault={fault ?? 'expired'}
                />
            )
        }

        // The server did not answer. The login is kept, and it goes on trying.
        if (passes(fault) || authSource.type === 'accessToken') {
            return <NoAnswer fault={fault ?? 'server'} busy={isAuthLoading} onRetry={retry} />
        }

        // Telegram auth failed
        return (
            <div className="p-4 space-y-3">
                <div className="text-base font-semibold">{t('login.title')}</div>
                <div className="text-footnote text-[var(--social-danger)]">
                    {t('login.error.authFailed')}
                </div>
                <div className="text-xs text-[var(--social-fg-muted)]">
                    {t('login.error.telegramHint')}
                </div>
            </div>
        )
    }

    // Set the token first: createSource asks /api/v2/me at once and must send it.
    v2TokenRef.current = token
    if (!v2SourceRef.current) {
        v2SourceRef.current = createSource({ url: (p) => api.hubUrl(p), token: () => v2TokenRef.current })
    }
    const v2Source = v2SourceRef.current

    if (companionOnly) {
        return <AppContextProvider value={{ api, token, baseUrl }}><Outlet /></AppContextProvider>
    }

    return (
        <AppContextProvider value={{ api, token, baseUrl }}>
            <SourceContext.Provider value={v2Source}>
                <V2Live url={v2Url} token={token} />
                <Outlet />
                <ToastContainer />
            </SourceContext.Provider>
            <ReportImageViewer />
        </AppContextProvider>
    )
}
