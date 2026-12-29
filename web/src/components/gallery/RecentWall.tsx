import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ApiClient } from '@/api/client'
import { CheckIcon, CloseIcon, PlusIcon } from '@/components/mobile/icons'
import { ReportFrame } from '@/components/AssistantChat/ReportFrame'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/Chip'
import { EmptyState } from '@/components/ui/EmptyState'
import { FitText } from '@/components/ui/FitText'
import { IconButton } from '@/components/ui/IconButton'
import { useQuery } from '@tanstack/react-query'
import { useGalleryActions, useGalleryCandidateDays, useGalleryCandidates } from '@/hooks/queries/useGallery'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import type { GalleryCandidate } from '@/types/api'
import { GalleryCover } from './GalleryCover'
import { localDayKey } from './galleryModel'

/** How many days the time strip shows, ending today. */
const STRIP_DAYS = 60

type Range = { kind: 'today' | 'week' | 'month' | 'all' } | { kind: 'day'; day: string }
export type RangeKind = 'today' | 'week' | 'month' | 'all'
const PRESETS = ['today', 'week', 'month', 'all'] as const

function startOfDay(at: number): number {
    const date = new Date(at)
    date.setHours(0, 0, 0, 0)
    return date.getTime()
}

/** Local midnight n days after (or before) a local midnight: calendar days, so a daylight-saving day is 23 or 25 hours. */
function addDays(midnight: number, n: number): number {
    const date = new Date(midnight)
    date.setDate(date.getDate() + n)
    return date.getTime()
}

function dayStart(key: string): number {
    const [y, m, d] = key.split('-').map(Number)
    return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).getTime()
}

/** since / until (ms) for a range; null = open. */
export function rangeBounds(range: Range, now: number): { since: number | null; until: number | null } {
    const today = startOfDay(now)
    switch (range.kind) {
        case 'today': return { since: today, until: null }
        case 'week': return { since: addDays(today, -6), until: null }
        case 'month': return { since: addDays(today, -29), until: null }
        case 'all': return { since: null, until: null }
        case 'day': {
            const start = dayStart(range.day)
            return { since: start, until: addDays(start, 1) }
        }
    }
}

function shortDay(key: string): string {
    const [, m, d] = key.split('-')
    return `${m}.${d}`
}

/**
 * The time strip: one bar per day for the last STRIP_DAYS days, as tall as the number of reports written that day.
 * Bars inside the chosen range are dark. The whole strip is one target (each bar alone is a few pixels wide on a
 * phone): a tap picks the day under the finger, a tap on the picked day lets go. ← → move the pick, Esc lets go.
 */
function TimeStrip(props: { counts: Map<string, number>; now: number; range: Range; onPick: (day: string | null) => void }) {
    const { t } = useTranslation()
    const today = startOfDay(props.now)
    const days = useMemo(() => Array.from({ length: STRIP_DAYS }, (_, i) => localDayKey(addDays(today, i - (STRIP_DAYS - 1)))), [today])
    const [hover, setHover] = useState<number | null>(null)
    const max = Math.max(1, ...days.map((day) => props.counts.get(day) ?? 0))
    const bounds = rangeBounds(props.range, props.now)
    const picked = props.range.kind === 'day' ? days.indexOf(props.range.day) : -1
    const inRange = (day: string) => {
        const start = dayStart(day)
        return (bounds.since === null || start >= bounds.since) && (bounds.until === null || start < bounds.until)
    }
    const indexAt = (event: { clientX: number; currentTarget: HTMLElement }) => {
        const rect = event.currentTarget.getBoundingClientRect()
        return Math.min(STRIP_DAYS - 1, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * STRIP_DAYS)))
    }
    const pick = (index: number) => props.onPick(index === picked ? null : days[index] ?? null)
    const shown = hover ?? (picked >= 0 ? picked : null)
    const shownDay = shown !== null ? days[shown] : null
    return (
        <div>
            <div
                role="slider"
                tabIndex={0}
                aria-label={t('gallery.recent.strip')}
                aria-valuemin={0}
                aria-valuemax={STRIP_DAYS - 1}
                aria-valuenow={picked >= 0 ? picked : STRIP_DAYS - 1}
                aria-valuetext={shownDay ? t('gallery.recent.dayCount', { day: shortDay(shownDay), n: props.counts.get(shownDay) ?? 0 }) : undefined}
                onClick={(event) => pick(indexAt(event))}
                onPointerMove={(event) => { if (event.pointerType === 'mouse') setHover(indexAt(event)) }}
                onPointerLeave={() => setHover(null)}
                onKeyDown={(event) => {
                    const from = picked >= 0 ? picked : STRIP_DAYS
                    if (event.key === 'ArrowLeft') { event.preventDefault(); props.onPick(days[Math.max(0, from - 1)] ?? null) }
                    if (event.key === 'ArrowRight' && picked >= 0) { event.preventDefault(); props.onPick(days[Math.min(STRIP_DAYS - 1, from + 1)] ?? null) }
                    if (event.key === 'Escape') props.onPick(null)
                }}
                className="flex h-14 cursor-pointer items-end gap-1 outline-none focus-visible:ring-2 focus-visible:ring-[var(--social-fg-subtle)]"
            >
                {days.map((day, index) => {
                    const count = props.counts.get(day) ?? 0
                    return (
                        <span key={day} className="flex h-full min-w-0 flex-1 items-end" aria-hidden="true">
                            <span
                                className={cn(
                                    'block w-full transition-colors duration-150',
                                    index === picked || index === hover ? 'bg-[var(--social-fg)]' : inRange(day) ? 'bg-[var(--social-fg-muted)]' : 'bg-[var(--social-border)]'
                                )}
                                style={{ height: count > 0 ? `${Math.max(8, Math.round((count / max) * 100))}%` : '2px' }}
                            />
                        </span>
                    )
                })}
            </div>
            <div className="gallery-mono mt-2 flex justify-between text-caption text-[var(--social-fg-subtle)]">
                <span>{shortDay(days[0] ?? '')}</span>
                {shownDay ? <span className="text-[var(--social-fg)]">{t('gallery.recent.dayCount', { day: shortDay(shownDay), n: props.counts.get(shownDay) ?? 0 })}</span> : null}
                <span>{t('gallery.recent.today')}</span>
            </div>
        </div>
    )
}

function Tile(props: { candidate: GalleryCandidate; hung: boolean; onHang: () => void; onOpen: () => void }) {
    const { t } = useTranslation()
    const { candidate } = props
    const time = new Date(candidate.createdAt)
    return (
        <article className={cn('gallery-work group', props.hung && 'opacity-60')}>
            <div className="relative">
                {/* The print opens the report to read, on the wall or not; hanging it is the button over it. */}
                <button
                    type="button"
                    onClick={props.onOpen}
                    aria-label={t('gallery.read.open', { title: candidate.title })}
                    className="gallery-stage flex aspect-square w-full cursor-pointer items-center justify-center p-[10%]"
                >
                    <GalleryCover seed={candidate.reportId} keyStat={candidate.keyStat} className="gallery-print aspect-[4/5] h-full" />
                </button>
                {/* A pointer gets a button over the print on hover; a phone a small + in the corner. */}
                <div className={cn(
                    'absolute inset-x-0 bottom-3 justify-center transition-opacity duration-150 [@media(hover:hover)]:flex hidden',
                    props.hung ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'
                )}>
                    <Button size="sm" variant={props.hung ? 'ghost' : 'default'} disabled={props.hung} onClick={props.onHang}>
                        {props.hung
                            ? <><CheckIcon className="mr-1 h-4 w-4" />{t('gallery.hung')}</>
                            : <><PlusIcon className="mr-1 h-4 w-4" />{t('gallery.hang')}</>}
                    </Button>
                </div>
                <IconButton
                    size="xs"
                    variant={props.hung ? 'ghost' : 'filled'}
                    label={props.hung ? t('gallery.hung') : t('gallery.hang')}
                    disabled={props.hung}
                    onClick={props.onHang}
                    className="absolute right-2 top-2 [@media(hover:hover)]:hidden"
                >
                    {props.hung ? <CheckIcon className="h-4 w-4" /> : <PlusIcon className="h-4 w-4" />}
                </IconButton>
            </div>
            <div className="mt-2">
                <div className="gallery-mono text-caption text-[var(--social-fg-subtle)]">
                    {`${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}`}
                </div>
                <button type="button" onClick={props.onOpen} className="block w-full text-left">
                    <FitText kind="title" lines={2} text={candidate.title} className="gallery-serif mt-1 text-footnote text-[var(--social-fg)]" />
                </button>
            </div>
        </article>
    )
}

/**
 * Read a report that is not on the wall yet, full screen, with 挂上墙 in its header. It opens through the report's
 * share link that still works; when every link has expired, it says so (hanging brings the link back).
 */
function CandidateReader(props: { api: ApiClient | null; candidate: GalleryCandidate; hung: boolean; onHang: () => void; onClose: () => void }) {
    const { t } = useTranslation()
    const { api, candidate } = props
    const shares = useQuery({
        queryKey: ['reports', candidate.reportId, 'shares', props.hung],
        queryFn: async () => (await api!.getReportShares(candidate.reportId)).shares,
        enabled: Boolean(api)
    })
    const token = shares.data?.find((share) => share.active)?.token ?? null
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') props.onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [props])
    const hubUrl = (path: string) => api?.hubUrl(path) ?? path
    return (
        <div role="dialog" aria-modal="true" aria-label={candidate.title} className="fixed inset-0 z-50 flex flex-col bg-[var(--social-canvas)]">
            <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-[var(--social-border)] px-3 pt-[calc(env(safe-area-inset-top)/var(--app-font-scale,1))] lg:min-h-[72px]">
                <IconButton label={t('button.close')} onClick={props.onClose}>
                    <CloseIcon className="h-5 w-5" />
                </IconButton>
                <FitText kind="title" lines={1} text={candidate.title} className="min-w-0 flex-1 text-headline text-[var(--social-fg)]" />
                <Button size="sm" variant={props.hung ? 'ghost' : 'default'} disabled={props.hung} onClick={props.onHang} className="shrink-0">
                    {props.hung
                        ? <><CheckIcon className="mr-1 h-4 w-4" />{t('gallery.hung')}</>
                        : <><PlusIcon className="mr-1 h-4 w-4" />{t('gallery.hang')}</>}
                </Button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">
                {shares.isLoading ? (
                    <div className="flex justify-center py-16"><Spinner size="md" label={null} /></div>
                ) : token ? (
                    <div className="mx-auto w-full max-w-[960px]">
                        <ReportFrame key={token} token={token} hubUrl={hubUrl} />
                    </div>
                ) : (
                    <EmptyState title={t('gallery.read.expired')} />
                )}
            </div>
        </div>
    )
}

/**
 * Reports not on the wall yet, as a gallery: a strip that shows how they spread over the last two months, a range
 * to look at (today, 7 days, 30 days, all, or one day picked on the strip), then the reports in day sections, newest
 * first, loading more as the reader scrolls. Each one hangs with one button.
 */
export function RecentWall(props: { api: ApiClient | null; query: string; now: number; initialRange?: RangeKind; /** In place of the range chips. */ rangeControl?: (value: string, options: { value: RangeKind; label: string }[], onPick: (kind: RangeKind) => void, dayLabel: string | null) => ReactNode }) {
    const { t, locale } = useTranslation()
    const [range, setRange] = useState<Range>({ kind: props.initialRange ?? 'week' })
    const [hung, setHung] = useState<ReadonlySet<string>>(new Set())
    const [reading, setReading] = useState<GalleryCandidate | null>(null)
    const bounds = useMemo(() => rangeBounds(range, props.now), [range, props.now])
    const stripSince = addDays(startOfDay(props.now), -(STRIP_DAYS - 1))
    const counts = useGalleryCandidateDays(props.api, props.query, { since: stripSince, until: null }, true)
    const { candidates, isLoading, hasMore, loadingMore, loadMore } = useGalleryCandidates(props.api, props.query, bounds, true)
    const { put } = useGalleryActions(props.api)
    const sentinel = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const node = sentinel.current
        if (!node || !hasMore) return
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) loadMore()
        }, { rootMargin: '600px' })
        observer.observe(node)
        return () => observer.disconnect()
    }, [hasMore, loadMore, candidates.length])

    const sections = useMemo(() => {
        const map = new Map<string, GalleryCandidate[]>()
        for (const candidate of candidates) {
            const key = localDayKey(candidate.createdAt)
            map.set(key, [...(map.get(key) ?? []), candidate])
        }
        return [...map.entries()]
    }, [candidates])

    const weekday = (key: string) => new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(dayStart(key)))
    const hang = (reportId: string) => {
        setHung((current) => new Set(current).add(reportId))
        put.mutate({ reportId, input: {} }, {
            onError: () => setHung((current) => { const next = new Set(current); next.delete(reportId); return next })
        })
    }

    return (
        <section>
            <div className="mb-10 grid gap-5 lg:grid-cols-[auto_minmax(0,1fr)] lg:items-end lg:gap-10">
                {props.rangeControl ? props.rangeControl(range.kind, PRESETS.map((value) => ({ value, label: t(`gallery.recent.${value}`) })), (kind) => setRange({ kind }), range.kind === 'day' ? shortDay(range.day) : null) : <div role="radiogroup" aria-label={t('gallery.recent.range')} className="flex flex-nowrap gap-2 overflow-x-auto">
                    {PRESETS.map((kind) => (
                        <Chip key={kind} selected={range.kind === kind} role="radio" aria-checked={range.kind === kind} onClick={() => setRange({ kind })} className="shrink-0">
                            {t(`gallery.recent.${kind}`)}
                        </Chip>
                    ))}
                    {range.kind === 'day' ? <Chip selected className="shrink-0">{shortDay(range.day)}</Chip> : null}
                </div>}
                <TimeStrip counts={counts} now={props.now} range={range} onPick={(day) => setRange(day ? { kind: 'day', day } : { kind: 'week' })} />
            </div>

            {isLoading && candidates.length === 0 ? (
                <div className="flex justify-center py-16"><Spinner size="md" label={null} /></div>
            ) : candidates.length === 0 ? (
                <EmptyState title={t('gallery.candidates.none')} />
            ) : (
                sections.map(([key, list]) => (
                    <div key={key} className="mb-12">
                        <h3 className="gallery-mono mb-5 flex items-baseline gap-3 border-b border-[var(--social-divider)] pb-2 text-caption uppercase text-[var(--social-fg-subtle)]">
                            <span className="text-[var(--social-fg)]">{shortDay(key)}</span>
                            <span>{weekday(key)}</span>
                            <span className="ml-auto">{t('gallery.recent.count', { n: counts.get(key) ?? list.length })}</span>
                        </h3>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                            {list.map((candidate) => (
                                <Tile
                                    key={candidate.reportId}
                                    candidate={candidate}
                                    hung={candidate.inGallery || hung.has(candidate.reportId)}
                                    onHang={() => hang(candidate.reportId)}
                                    onOpen={() => setReading(candidate)}
                                />
                            ))}
                        </div>
                    </div>
                ))
            )}
            <div ref={sentinel} className="flex h-10 items-center justify-center">
                {loadingMore ? <Spinner size="sm" label={null} /> : null}
            </div>
            {reading ? (
                <CandidateReader
                    api={props.api}
                    candidate={reading}
                    hung={reading.inGallery || hung.has(reading.reportId)}
                    onHang={() => hang(reading.reportId)}
                    onClose={() => setReading(null)}
                />
            ) : null}
        </section>
    )
}
