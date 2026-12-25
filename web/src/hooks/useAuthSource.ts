import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getTelegramWebApp, isTelegramEnvironment } from './useTelegram'
import { clearPersistedQueries } from '@/lib/query-cache-persist'
import type { AuthSource } from './useAuth'

const ACCESS_TOKEN_PREFIX = 'matemind_access_token::'

function getTelegramInitData(): string | null {
    const tg = getTelegramWebApp()
    if (tg?.initData) {
        return tg.initData
    }

    // Fallback: check URL parameters (for testing or alternative flows)
    const query = new URLSearchParams(window.location.search)
    const tgWebAppData = query.get('tgWebAppData')
    if (tgWebAppData) {
        return tgWebAppData
    }

    const initData = query.get('initData')
    return initData || null
}

function getTokenFromUrlParams(): string | null {
    if (typeof window === 'undefined') return null
    const query = new URLSearchParams(window.location.search)
    return query.get('token')
}

function getAccessTokenKey(baseUrl: string): string {
    return `${ACCESS_TOKEN_PREFIX}${baseUrl}`
}

function getStoredAccessToken(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function storeAccessToken(key: string, token: string): void {
    try {
        localStorage.setItem(key, token)
    } catch {
        // Ignore storage errors
    }
}

function clearStoredAccessToken(key: string): void {
    try {
        localStorage.removeItem(key)
    } catch {
        // Ignore storage errors
    }
}

/** key: what another tab changed; null = it cleared everything. */
export function loginChanged(key: string | null, tokenKey: string, token: string): boolean {
    return (key === null || key === tokenKey) && getStoredAccessToken(tokenKey) !== token
}

function readInitialAuthSource(accessTokenKey: string): {
    authSource: AuthSource | null
    isLoading: boolean
    isTelegram: boolean
} {
    if (typeof window === 'undefined') {
        return { authSource: null, isLoading: true, isTelegram: false }
    }

    const telegramInitData = getTelegramInitData()
    if (telegramInitData) {
        return { authSource: { type: 'telegram', initData: telegramInitData }, isLoading: false, isTelegram: true }
    }

    const urlToken = getTokenFromUrlParams()
    if (urlToken) {
        storeAccessToken(accessTokenKey, urlToken)
        return { authSource: { type: 'accessToken', token: urlToken }, isLoading: false, isTelegram: false }
    }

    const storedToken = getStoredAccessToken(accessTokenKey)
    if (storedToken) {
        return { authSource: { type: 'accessToken', token: storedToken }, isLoading: false, isTelegram: false }
    }

    return { authSource: null, isLoading: isTelegramEnvironment(), isTelegram: false }
}

export function useAuthSource(baseUrl: string): {
    authSource: AuthSource | null
    isLoading: boolean
    isTelegram: boolean
    setAccessToken: (token: string) => void
    clearAuth: () => void
} {
    const accessTokenKey = useMemo(() => getAccessTokenKey(baseUrl), [baseUrl])
    const initial = useMemo(() => readInitialAuthSource(accessTokenKey), [accessTokenKey])
    const [authSource, setAuthSource] = useState<AuthSource | null>(initial.authSource)
    const [isLoading, setIsLoading] = useState(initial.isLoading)
    const [isTelegram, setIsTelegram] = useState(initial.isTelegram)
    const retryCountRef = useRef(0)
    const initializedKeyRef = useRef(accessTokenKey)

    // Re-sync when baseUrl changes, and poll for delayed Telegram initData only when needed.
    useEffect(() => {
        retryCountRef.current = 0

        if (initializedKeyRef.current !== accessTokenKey) {
            initializedKeyRef.current = accessTokenKey
            const next = readInitialAuthSource(accessTokenKey)
            setAuthSource(next.authSource)
            setIsTelegram(next.isTelegram)
            setIsLoading(next.isLoading)
            if (!next.isLoading) {
                return
            }
        } else if (!isLoading) {
            return
        }

        // Telegram environment detected - poll for delayed initData
        // Telegram WebApp SDK may initialize slightly after page mount
        const maxRetries = 20
        const retryInterval = 250 // ms

        const interval = setInterval(() => {
            retryCountRef.current += 1
            const initData = getTelegramInitData()

            if (initData) {
                setAuthSource({ type: 'telegram', initData })
                setIsTelegram(true)
                setIsLoading(false)
                clearInterval(interval)
            } else if (retryCountRef.current >= maxRetries) {
                // Give up - show login prompt for browser access
                setIsLoading(false)
                clearInterval(interval)
            }
        }, retryInterval)

        return () => {
            clearInterval(interval)
        }
    }, [accessTokenKey, isLoading])

    // Another tab signed out, or in as somebody else: this one must not go on with the old login. A full load leaves
    // nothing of it in memory.
    useEffect(() => {
        if (authSource?.type !== 'accessToken') return
        const onStorage = (event: StorageEvent) => {
            if (loginChanged(event.key, accessTokenKey, authSource.token)) window.location.assign('/')
        }
        window.addEventListener('storage', onStorage)
        return () => window.removeEventListener('storage', onStorage)
    }, [accessTokenKey, authSource])

    const setAccessToken = useCallback((token: string) => {
        storeAccessToken(accessTokenKey, token)
        setAuthSource({ type: 'accessToken', token })
    }, [accessTokenKey])

    const clearAuth = useCallback(() => {
        clearStoredAccessToken(accessTokenKey)
        clearPersistedQueries(baseUrl)
        setAuthSource(null)
    }, [accessTokenKey, baseUrl])

    return {
        authSource,
        isLoading,
        isTelegram,
        setAccessToken,
        clearAuth
    }
}
