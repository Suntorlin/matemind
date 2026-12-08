import { useEffect, useMemo, useState } from 'react'
import { useMatchRoute, useNavigate } from '@tanstack/react-router'
import { FeaturedWork, GalleryCard } from '@/components/gallery/GalleryCard'
import { GalleryInkDefs } from '@/components/gallery/GalleryCover'
import { GalleryWork } from '@/components/gallery/GalleryWork'
import { RecentWall } from '@/components/gallery/RecentWall'
import {
    countPhases,
    matchesFilter,
    periodDays,
    sortForWall,
    type GalleryFilter,
    type GalleryPeriod
} from '@/components/gallery/galleryModel'
import { LoadingState } from '@/components/LoadingState'
import { MobileSearchField } from '@/components/mobile/MobileSearchField'
import { MobileTabBar } from '@/components/mobile/MobileTabBar'
import { Chip } from '@/components/ui/Chip'
import { EmptyState } from '@/components/ui/EmptyState'
import { useGallery, useGalleryActions } from '@/hooks/queries/useGallery'
import { useSessions } from '@/hooks/queries/useSessions'
import { useIsMobileLayout } from '@/hooks/useIsMobileLayout'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { useAppContext } from '@/lib/app-context'
import { getSessionTitle } from '@/lib/session-title'
import { useTranslation } from '@/lib/use-translation'
import type { GalleryItem } from '@/types/api'

const FILTERS: readonly GalleryFilter[] = ['onShow', 'starred', 'ending', 'expired']

/** The wall's filters, or the reports not on the wall yet. */
type View = GalleryFilter | 'recent'

/** The search waits for a pause in typing before it asks the hub. */
function useDebounced(value: string, ms: number): string {
    const [debounced, setDebounced] = useState(value)
    useEffect(() => {
        const timer = window.setTimeout(() => setDebounced(value), ms)
        return () => window.clearTimeout(timer)
    }, [value, ms])
    return debounced
}

/**
 * The report gallery: reports worth keeping, hung as prints on a wall. Each has a period it stays on show; starred
 * works never expire. While on show, a report's share links keep opening past their own expiry.
 * Hanging a report: the 最近报告 view shows the reports not on the wall as a gallery by day; the search finds them
 * too (titles, or a pasted report link); a chat turn hangs its own report. A work opens its own page.
 */
export default function GalleryPage() {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const navigate = useNavigate()
    const matchRoute = useMatchRoute()
    const isMobile = useIsMobileLayout()
    const now = useMinuteClock()
    const { items, isLoading, error } = useGallery(api)
    const { put, remove } = useGalleryActions(api)
    const { sessions } = useSessions(api)
    const [chosen, setChosen] = useState<View | null>(null)
    const [query, setQuery] = useState('')
    const debounced = useDebounced(query.trim(), 250)

    const match = matchRoute({ to: '/gallery/$reportId' })
    const selectedId = match ? match.reportId : null
    const selected = selectedId ? items.find((item) => item.reportId === selectedId) ?? null : null

    // Catalogue numbers follow the order works were hung, so a work keeps its number whatever the filter.
    const numbers = useMemo(() => new Map(
        [...items].sort((a, b) => a.addedAt - b.addedAt).map((item, index) => [item.reportId, index + 1])
    ), [items])
    const counts = useMemo(() => countPhases(items, now), [items, now])
    // An empty wall opens on the reports that could go up on it.
    const view: View = chosen ?? (!isLoading && items.length === 0 ? 'recent' : 'onShow')
    const filter: GalleryFilter = view === 'recent' ? 'onShow' : view
    const visible = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return sortForWall(items).filter((item) => matchesFilter(item, filter, now)
            && (!needle || item.title.toLowerCase().includes(needle) || (item.lead ?? '').toLowerCase().includes(needle)))
    }, [items, filter, query, now])
    const featured = filter === 'onShow' && !query.trim() && visible.length >= 3 ? visible[0] ?? null : null
    const wall = featured ? visible.slice(1) : visible

    const hubUrl = (path: string) => api?.hubUrl(path) ?? path
    const open = (item: GalleryItem) => navigate({ to: '/gallery/$reportId', params: { reportId: item.reportId } })
    const close = () => navigate({ to: '/gallery' })
    const toggleStar = (item: GalleryItem) => put.mutate({ reportId: item.reportId, input: { starred: item.starredAt === null } })
    const actionsFor = (item: GalleryItem) => ({
        onToggleStar: () => toggleStar(item),
        onSetPeriod: (period: GalleryPeriod) => put.mutate({ reportId: item.reportId, input: { expiresInDays: periodDays(period) } }),
        onRemove: async () => {
            await remove.mutateAsync(item.reportId)
            close()
        },
        removing: remove.isPending
    })

    if (selected) {
        // The work page walks the works in wall order; a work opened from outside the filter walks all of them.
        const order = visible.some((item) => item.reportId === selected.reportId) ? visible : sortForWall(items)
        const at = order.findIndex((item) => item.reportId === selected.reportId)
        const session = selected.sessionId ? sessions.find((entry) => entry.id === selected.sessionId) : null
        return (
            <>
            {/* The print effects the covers refer to by id live once on the page, the work page included. */}
            <GalleryInkDefs />
            <GalleryWork
                item={selected}
                number={numbers.get(selected.reportId) ?? 0}
                total={items.length}
                now={now}
                hubUrl={hubUrl}
                sessionTitle={session ? getSessionTitle(session) : null}
                onBack={close}
                onStep={order.length > 1 ? (step) => {
                    const next = order[(at + step + order.length) % order.length]
                    if (next) open(next)
                } : null}
                {...actionsFor(selected)}
            />
            </>
        )
    }

    return (
        <div className="gallery-wall relative flex h-full min-h-0 flex-col">
            <GalleryInkDefs />
            <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-[1320px] px-5 pb-16 pt-[calc(env(safe-area-inset-top)+28px)] lg:px-12 lg:pt-16">
                    <h1 className="gallery-serif text-title leading-snug text-[var(--social-fg)] lg:text-display">{t('gallery.headline')}</h1>
                    <div className="mb-10 mt-6 flex flex-col gap-3 lg:mb-14 lg:mt-8 lg:flex-row lg:items-center lg:justify-between">
                        <div role="tablist" className="flex flex-nowrap gap-2 overflow-x-auto">
                            {items.length > 0 ? FILTERS.map((key) => (
                                <Chip key={key} selected={view === key} onClick={() => setChosen(key)} role="tab" aria-selected={view === key} className="shrink-0">
                                    {`${t(`gallery.filter.${key}`)} ${counts[key]}`}
                                </Chip>
                            )) : null}
                            <Chip selected={view === 'recent'} onClick={() => setChosen('recent')} role="tab" aria-selected={view === 'recent'} className="shrink-0">
                                {t('gallery.filter.recent')}
                            </Chip>
                        </div>
                        <div className="lg:w-80">
                            <MobileSearchField value={query} onChange={setQuery} placeholder={t('gallery.search')} />
                        </div>
                    </div>

                    {isLoading ? (
                        <LoadingState className="flex w-full justify-center py-24" />
                    ) : error ? (
                        <EmptyState variant="page" title={t('gallery.loadFailed')} subtitle={error} />
                    ) : view === 'recent' ? (
                        <RecentWall api={api} query={debounced} now={now} />
                    ) : (
                        <>
                            {featured ? (
                                <FeaturedWork
                                    item={featured}
                                    number={numbers.get(featured.reportId) ?? 1}
                                    now={now}
                                    hubUrl={hubUrl}
                                    onOpen={() => open(featured)}
                                    onToggleStar={() => toggleStar(featured)}
                                />
                            ) : null}
                            {wall.length > 0 ? (
                                <div className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 md:gap-x-6 md:gap-y-14 xl:grid-cols-4">
                                    {wall.map((item) => (
                                        <GalleryCard
                                            key={item.reportId}
                                            item={item}
                                            number={numbers.get(item.reportId) ?? 0}
                                            now={now}
                                            hubUrl={hubUrl}
                                            onOpen={() => open(item)}
                                            onToggleStar={() => toggleStar(item)}
                                        />
                                    ))}
                                </div>
                            ) : !featured && !debounced ? (
                                <EmptyState title={t('gallery.emptyFilter')} />
                            ) : null}
                            {debounced ? (
                                // The search also finds reports not on the wall, over all time.
                                <section className="mt-16">
                                    <h2 className="gallery-mono mb-6 text-caption uppercase text-[var(--social-fg-subtle)]">{t('gallery.candidates.title')}</h2>
                                    <RecentWall api={api} query={debounced} now={now} initialRange="all" />
                                </section>
                            ) : null}
                        </>
                    )}
                </div>
            </div>
            {isMobile ? <MobileTabBar active="gallery" /> : null}
        </div>
    )
}
