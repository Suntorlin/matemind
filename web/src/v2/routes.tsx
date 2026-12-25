import { lazy, Suspense } from 'react'
import { createRoute, useParams, useSearch, type AnyRoute } from '@tanstack/react-router'
import { AskXiaoha } from './screens/AskXiaoha'
import { HandoverPage } from './screens/Handover'
import { HomePage } from './screens/Home'
import { ItemPage } from './screens/Item'
import { ItemsPage } from './screens/Items'
import { GalleryPage } from './screens/Gallery'
import { MePage } from './screens/Me'
import { MemoryPage } from './screens/Memory'
import { MemoryOutbox } from './screens/memoryDraft'
import { OverviewPage } from './screens/Overview'
import { PersonPage } from './screens/Person'
import { ReportPage } from './screens/ReportPage'
import { useSendWaiting } from './screens/answering'
import { ReviewPage } from './screens/Review'
import { RuntimePage } from './screens/Runtime'
import { SchedulesPage } from './screens/Schedules'
import { SettingsPage } from './screens/Settings'
import { StaffPage } from './screens/Staff'
import { Body, Loading, Page, useEnterKey } from './kit'

// The terminal and the file tools are for rare moments: their code comes when the page opens.
const ToolsPage = lazy(() => import('./screens/Tools').then((m) => ({ default: m.ToolsPage })))

/** Keeps only the named string search params. */
const keep = <K extends string>(...keys: K[]) => (s: Record<string, unknown>) => Object.fromEntries(keys.flatMap((k) => (typeof s[k] === 'string' && s[k] ? [[k, s[k]]] : []))) as Partial<Record<K, string>>
const useQ = () => useSearch({ strict: false }) as Record<string, string | undefined>
const useId = () => (useParams({ strict: false }) as { id: string }).id

function Item() { const id = useId(), q = useQ(); return <ItemPage id={id} report={q.r} /> }
function Person() { const id = useId(), q = useQ(); return <PersonPage key={id} id={id} view={q.t} /> }
function Report() { const id = useId(); return <ReportPage key={id} id={id} /> }
function Review() { return <ReviewPage ask={useQ().a} /> }
function Memory() { return <MemoryPage entry={useQ().m} /> }
function Schedules() { return <SchedulesPage open={useQ().s} /> }
function Settings() { return <SettingsPage group={useQ().g} /> }

function Tools() { const id = useId(), q = useQ(); return <Suspense fallback={<Page nav="items" title="终端和文件" detail><Body><Loading label="正在打开" /></Body></Page>}><ToolsPage key={id} id={id} tab={q.t} file={q.f} staged={q.s === 'staged'} /></Suspense> }

/** On every page: ⌘K, the Enter key as the user set it, and what still waits for the network. */
function Everywhere() { useEnterKey(); useSendWaiting(); return <><AskXiaoha /><MemoryOutbox /></> }

/** The v2 pages. The root route (App) gives auth, the data source and the event stream. */
export function v2Routes(root: AnyRoute) {
    // ⌘K works on every page, so it is mounted here once and not by the pages.
    const at = <TPath extends string>(path: TPath, Screen: () => React.ReactNode, search?: (s: Record<string, unknown>) => Record<string, string | undefined>) =>
        createRoute({ getParentRoute: () => root, path, component: () => <><Screen /><Everywhere /></>, ...(search ? { validateSearch: search } : {}) })
    return [
        at('/', HomePage), at('/review', Review, keep('a')), at('/handover', HandoverPage),
        at('/items', ItemsPage), at('/items/$id', Item, keep('r')), at('/c/$id', Item, keep('r')), at('/r/$id', Report),
        at('/staff', StaffPage), at('/staff/$id', Person, keep('t')),
        at('/tools/$id', Tools, keep('t', 'f', 's')),
        at('/me', MePage), at('/me/overview', OverviewPage), at('/me/memory', Memory, keep('m')), at('/me/gallery', GalleryPage), at('/me/schedules', Schedules, keep('s')), at('/me/runtime', RuntimePage), at('/me/settings', Settings, keep('g')),
    ] as const
}
