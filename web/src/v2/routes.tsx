import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoute, lazyRouteComponent, useParams, useRouterState, useSearch, type AnyRoute, type RouteComponent } from '@tanstack/react-router'
import { AskXiaoha } from './screens/AskXiaoha'
import { MemoryOutbox } from './screens/memoryDraft'
import { PAGES } from './pages'
import { useSendWaiting } from './screens/answering'
import { Body, Loading, Page, useEnterKey } from './kit'

// The terminal and the file tools are for rare moments: their code comes when the page opens.
const ToolsPage = lazy(() => import('./screens/Tools').then((m) => ({ default: m.ToolsPage })))

/** Keeps only the named string search params. */
const keep = <K extends string>(...keys: K[]) => (s: Record<string, unknown>) => Object.fromEntries(keys.flatMap((k) => (typeof s[k] === 'string' && s[k] ? [[k, s[k]]] : []))) as Partial<Record<K, string>>
const useQ = () => useSearch({ strict: false }) as Record<string, string | undefined>
const useId = () => (useParams({ strict: false }) as { id: string }).id

function Tools() { const id = useId(), q = useQ(); return <Suspense fallback={<Page nav="items" title="终端和文件" detail><Body><Loading label="正在打开" /></Body></Page>}><ToolsPage key={id} id={id} tab={q.t} file={q.f} staged={q.s === 'staged'} /></Suspense> }

/**
 * The code of the next page is on the way for longer than a moment (a weak network). The page before it stays until then, so the press
 * looked lost, and pressing again did nothing. The router's own pendingComponent does not show: it changes
 * pages in a transition, and React keeps the old page for it.
 */
const OPENING_MS = 300
function Opening() {
    const to = useRouterState({ select: (s) => (s.isLoading && s.resolvedLocation && s.resolvedLocation.pathname !== s.location.pathname ? s.location.pathname : null) }), [late, setLate] = useState<string | null>(null)
    useEffect(() => { if (!to) return setLate(null); const t = setTimeout(() => setLate(to), OPENING_MS); return () => clearTimeout(t) }, [to])
    if (!to || late !== to) return null
    return <div className="m-app m-opening"><span /><main className="m-main"><Body><Loading label="正在打开" /></Body></main></div>
}

/** On every page: ⌘K, the Enter key as the user set it, what still waits for the network, and the next page while it comes. */
function Everywhere() { useEnterKey(); useSendWaiting(); return <><AskXiaoha /><MemoryOutbox /><Opening /></> }

type Screen = () => React.ReactNode
/** A page whose code comes when it is opened. The page before it stays until then, under Opening when that takes long. */
const page = <M,>(file: () => Promise<M>, screen: (m: M) => Screen): RouteComponent => lazyRouteComponent(async () => { const Screen = screen(await file()); return { default: (() => <><Screen /><Everywhere /></>) as RouteComponent } })

/** The v2 pages. The root route (App) gives auth, the data source and the event stream. */
export function v2Routes(root: AnyRoute) {
    // ⌘K works on every page, so it is mounted here once and not by the pages.
    const at = <TPath extends string>(path: TPath, component: RouteComponent, search?: (s: Record<string, unknown>) => Record<string, string | undefined>) =>
        createRoute({ getParentRoute: () => root, path, component, ...(search ? { validateSearch: search } : {}) })
    const item = () => page(PAGES.item, ({ ItemPage }) => function Item() { const id = useId(), q = useQ(); return <ItemPage id={id} report={q.r} /> })
    return [
        at('/', page(PAGES.home, (m) => m.HomePage)),
        at('/review', page(PAGES.review, ({ ReviewPage }) => function Review() { return <ReviewPage ask={useQ().a} /> }), keep('a')),
        at('/handover', page(PAGES.handover, (m) => m.HandoverPage)),
        at('/items', page(PAGES.items, (m) => m.ItemsPage)), at('/items/$id', item(), keep('r')), at('/c/$id', item(), keep('r')),
        at('/r/$id', page(PAGES.report, ({ ReportPage }) => function Report() { const id = useId(); return <ReportPage key={id} id={id} ask={useQ().q} /> }), keep('q')),
        at('/staff', page(PAGES.staff, (m) => m.StaffPage)),
        at('/staff/$id', page(PAGES.person, ({ PersonPage }) => function Person() { const id = useId(), q = useQ(); return <PersonPage key={id} id={id} view={q.t} /> }), keep('t')),
        at('/tools/$id', () => <><Tools /><Everywhere /></>, keep('t', 'f', 's')),
        at('/me', page(PAGES.me, (m) => m.MePage)), at('/me/overview', page(PAGES.overview, (m) => m.OverviewPage)),
        at('/me/memory', page(PAGES.memory, ({ MemoryPage }) => function Memory() { return <MemoryPage entry={useQ().m} /> }), keep('m')),
        at('/me/gallery', page(PAGES.gallery, (m) => m.GalleryPage)),
        at('/me/schedules', page(PAGES.schedules, ({ SchedulesPage }) => function Schedules() { return <SchedulesPage open={useQ().s} /> }), keep('s')),
        at('/me/runtime', page(PAGES.runtime, (m) => m.RuntimePage)),
        at('/me/settings', page(PAGES.settings, ({ SettingsPage }) => function Settings() { return <SettingsPage group={useQ().g} /> }), keep('g')),
    ] as const
}
