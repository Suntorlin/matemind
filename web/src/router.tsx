import { Suspense, lazy, useState } from 'react'
import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { App } from '@/App'
import { H01Icon } from '@/companion/H01'
import { Button } from '@/components/ui/button'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { oldAddresses } from '@/v2/oldAddresses'
import { v2Routes } from '@/v2/routes'
import { NoSuchPage } from '@/v2/screens/NoSuch'

const rootRoute = createRootRoute({
    component: App,
    notFoundComponent: NoSuchPage,
})

const VoiceRoom = lazy(() => import('@/companion/VoiceCompanion').then((m) => ({ default: m.VoiceRoom })))

// A link opens the authenticated voice room, never the microphone.
function CompanionPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const [open, setOpen] = useState(true)
    return open ? (
        <Suspense fallback={null}><VoiceRoom standalone api={api} scope={{ kind: 'overview' }} close={() => setOpen(false)} /></Suspense>
    ) : (
        <main className="flex h-full flex-col items-center justify-center gap-6">
            <div className="h-32 w-32"><H01Icon mode="unavailable" /></div>
            <Button onClick={() => setOpen(true)}>{t('companion.open')}</Button>
        </main>
    )
}

const companionRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/companion',
    component: CompanionPage,
})

export const routeTree = rootRoute.addChildren([
    // 收件箱、事项、员工、我 and their detail pages.
    ...v2Routes(rootRoute),
    // Saved links and notifications of the old app.
    ...oldAddresses(rootRoute),
    companionRoute,
])
type RouterHistory = Parameters<typeof createRouter>[0]['history']

export function createAppRouter(history?: RouterHistory) {
    return createRouter({
        routeTree,
        history,
        // The app can live under a sub-path (VITE_BASE_URL), e.g. the demo on GitHub Pages at /matemind/.
        basepath: import.meta.env.BASE_URL.replace(/\/$/, '') || '/',
        scrollRestoration: true,
    })
}

export type AppRouter = ReturnType<typeof createAppRouter>

declare module '@tanstack/react-router' {
    interface Register {
        router: AppRouter
    }
}
