import { useEffect, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { StatusMessage } from '@/components/ui/StatusText'
import { initializeTheme } from '@/hooks/useTheme'
import { I18nProvider } from '@/lib/i18n-context'
import { useTranslation } from '@/lib/use-translation'
import { VoiceRoom } from './VoiceCompanion'
import { previewBrain } from './cerebellum'
import '@/index.css'

// One room: Gemini Live is the cerebellum, the Matemind 小哈 session is the brain.
// A routing marker, NOT a login credential. The server authenticates every request.
const marker = 'voice-personal'
const scope = { kind: 'overview' } as const

function Preview() {
    const { t } = useTranslation()
    const [problem, setProblem] = useState('')
    const [ready, setReady] = useState(false)
    const [revision, setRevision] = useState(0)
    const api = useMemo(() => new ApiClient(marker, {
        onUnauthorized: async () => { setProblem('unlock'); return null }
    }), [])
    const brain = useMemo(() => previewBrain(), [])
    useEffect(() => {
        // Old entries (/share/voice/live, /lab, ?mode=…) all land on the one room.
        if (location.pathname !== '/share/voice' || location.search) history.replaceState(null, '', '/share/voice')
        const cancel = new AbortController()
        const timeout = setTimeout(() => { cancel.abort(); setProblem('notReady') }, 15000)
        void fetch('/api/voice/room', { headers: { authorization: 'Bearer ' + marker }, cache: 'no-store', redirect: 'manual', signal: cancel.signal })
            .then(async res => {
                if (cancel.signal.aborted) return
                if (res.status === 401 || res.status === 403 || res.type === 'opaqueredirect') { setProblem('unlock'); return }
                if (!res.ok) throw Error()
                const info = await res.json() as { brain?: boolean }
                if (info.brain !== true) { setProblem('brainOff'); return }
                setReady(true)
            }).catch(() => { if (!cancel.signal.aborted) setProblem('notReady') })
            .finally(() => clearTimeout(timeout))
        return () => { clearTimeout(timeout); cancel.abort() }
    }, [])
    if (problem || !ready) return (
        <main className="flex h-full flex-col items-center justify-center gap-4 bg-[var(--social-surface)] px-5 text-center">
            <h1 className="text-title">{t('companion.name')}</h1>
            {problem ? <>
                <StatusMessage tone="caution">{t('companion.' + problem)}</StatusMessage>
                <Button onClick={() => location.reload()}>{t('companion.retry')}</Button>
            </> : <p>{t('loading')}</p>}
        </main>
    )
    return (
        <VoiceRoom key={revision} api={api} scope={scope} standalone close={() => setRevision(v => v + 1)} preview={{
            options: { engine: 'brain', brain },
            settings: <p>{t('companion.brainConsent')}</p>
        }} />
    )
}

async function mount() {
    initializeTheme()
    // A previously installed console can cache both HTML and GET /api/sessions.
    // Detach only its own root worker on this dedicated origin, preserving all
    // user data and cookies.
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        const root = location.origin + '/'
        const registration = await navigator.serviceWorker.getRegistration(root).catch(() => undefined)
        if (registration?.scope === root && registration.active?.scriptURL === root + 'sw.js' &&
            await registration.unregister().catch(() => false)) {
            location.reload()
            return
        }
    }
    createRoot(document.getElementById('root')!).render(<I18nProvider><Preview /></I18nProvider>)
}

void mount()
