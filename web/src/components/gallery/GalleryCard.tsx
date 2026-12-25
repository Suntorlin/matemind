import { StarIcon } from '@/components/mobile/icons'
import { FitText } from '@/components/ui/FitText'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import type { GalleryItem } from '@/types/api'
import { GalleryCover } from './GalleryCover'
import { daysLeft, fadeStyle, phaseOf, vitalityOf, type GalleryPhase } from './galleryModel'

type Translate = (key: string, params?: Record<string, string | number>) => string

export function formatGalleryDate(at: number, locale: string, now: number): string {
    const date = new Date(at)
    const sameYear = date.getFullYear() === new Date(now).getFullYear()
    return new Intl.DateTimeFormat(locale, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

export function phaseText(item: GalleryItem, phase: GalleryPhase, now: number, t: Translate): string {
    switch (phase) {
        case 'starred': return t('gallery.phase.starred')
        case 'forever': return t('gallery.phase.forever')
        case 'expired': return t('gallery.phase.expired')
        default: return t('gallery.phase.daysLeft', { n: daysLeft(item.expiresAt ?? now, now) })
    }
}

/** A catalogue number: No. 07. */
export function catalogueNumber(n: number): string {
    return `No. ${String(n).padStart(2, '0')}`
}

export function StarButton(props: { /** Which work: a wall has many of these buttons. */ title: string; starred: boolean; onToggle: () => void; className?: string; variant?: 'muted' | 'ghost' }) {
    const { t } = useTranslation()
    return (
        <IconButton
            size="xs"
            variant={props.variant ?? 'muted'}
            label={`${props.starred ? t('gallery.unstar') : t('gallery.star')}：${props.title}`}
            aria-pressed={props.starred}
            onClick={props.onToggle}
            className={cn(props.starred ? 'text-[var(--social-fg)]' : 'text-[var(--social-fg-muted)]', props.className)}
        >
            <StarIcon filled={props.starred} className="h-4 w-4" />
        </IconButton>
    )
}

/** The star on a print: always there once starred; otherwise it shows when the pointer is over the print. */
function PrintStar(props: { title: string; starred: boolean; onToggle: () => void }) {
    return (
        <StarButton
            title={props.title}
            starred={props.starred}
            onToggle={props.onToggle}
            className={cn(
                'absolute right-2 top-2 transition-opacity duration-150',
                !props.starred && 'opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:hidden'
            )}
        />
    )
}

/** A short date for labels: 12.07 this year, 2025.12.07 before. */
export function shortDate(at: number, now: number): string {
    const date = new Date(at)
    const md = `${String(date.getMonth() + 1).padStart(2, '0')}.${String(date.getDate()).padStart(2, '0')}`
    return date.getFullYear() === new Date(now).getFullYear() ? md : `${date.getFullYear()}.${md}`
}

/**
 * One work in the collection: the print centred on a stage (Art Blocks' plinth), then a label: catalogue number and
 * date in monospace, the title in serif. The period shows only when it is nearly over; a print near its end loses
 * colour, an expired one is grey.
 */
export function GalleryCard(props: {
    item: GalleryItem
    number: number
    now: number
    hubUrl: (path: string) => string
    onOpen: (e?: React.MouseEvent) => void
    onToggleStar: () => void
    /** v2 opens the work in place under its row (Spaces §10.2): the card's main button is the disclosure head. */
    disclosure?: { expanded: boolean; controls: string; id: string }
    headRef?: React.Ref<HTMLButtonElement>
}) {
    const { t } = useTranslation()
    const { item, now } = props
    const phase = phaseOf(item, now)
    const late = phase === 'ending' || phase === 'expired'
    return (
        <article className="gallery-work group" style={fadeStyle(vitalityOf(item, now))}>
            <div className="relative">
                <button
                    ref={props.headRef}
                    id={props.disclosure?.id}
                    type="button"
                    onClick={props.onOpen}
                    aria-expanded={props.disclosure ? props.disclosure.expanded : undefined}
                    aria-controls={props.disclosure?.controls}
                    aria-label={item.title}
                    className="gallery-stage flex aspect-square w-full items-center justify-center p-[7%] outline-none md:p-[13%] focus-visible:ring-2 focus-visible:ring-[var(--social-fg-subtle)]"
                >
                    <GalleryCover
                        seed={item.reportId}
                        keyStat={item.keyStat}
                        imageUrl={item.coverPath ? props.hubUrl(item.coverPath) : null}
                        className="gallery-print aspect-[4/5] h-full"
                    />
                </button>
                <PrintStar title={props.item.title} starred={item.starredAt !== null} onToggle={props.onToggleStar} />
            </div>
            <button type="button" onClick={(e) => props.onOpen(e)} className="mt-3 block w-full text-left" tabIndex={-1}>
                <div className="gallery-mono flex items-center justify-between gap-2 text-caption uppercase text-[var(--social-fg-subtle)]">
                    <span>{catalogueNumber(props.number)}</span>
                    <span className={phase === 'ending' ? 'text-[var(--social-warning)]' : undefined}>
                        {late ? phaseText(item, phase, now, t) : shortDate(item.createdAt, now)}
                    </span>
                </div>
                <FitText kind="title" lines={2} text={item.title} className="gallery-serif mt-1 text-body text-[var(--social-fg)]" />
            </button>
        </article>
    )
}

/** The key numbers as a row of cells (OpenSea's offer / sale / floor box): label above, number below. */
export function StatCells(props: { stats: GalleryItem['stats']; className?: string }) {
    if (props.stats.length === 0) return null
    return (
        <dl className={cn('grid grid-cols-2 divide-x divide-y divide-[var(--social-divider)] border border-[var(--social-divider)] sm:grid-cols-[repeat(auto-fit,minmax(120px,1fr))] sm:divide-y-0', props.className)}>
            {props.stats.map((stat) => (
                <div key={`${stat.label}-${stat.value}`} className="min-w-0 px-4 py-3">
                    <dt className="gallery-mono text-caption uppercase text-[var(--social-fg-subtle)]">
                        <FitText kind="preview" lines={1} text={stat.label || '—'} />
                    </dt>
                    <dd className="gallery-serif mt-1 text-title text-[var(--social-fg)]">{stat.value}</dd>
                </div>
            ))}
        </dl>
    )
}

/** The featured work: a wide stage with the print beside its number, title, conclusion and key numbers. */
export function FeaturedWork(props: {
    item: GalleryItem
    number: number
    now: number
    hubUrl: (path: string) => string
    onOpen: () => void
    onToggleStar: () => void
}) {
    const { item, now } = props
    return (
        <article className="gallery-work group mb-16 grid items-center gap-8 lg:mb-24 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:gap-14">
            <div className="relative">
                <button
                    type="button"
                    onClick={props.onOpen}
                    aria-label={item.title}
                    className="gallery-stage flex aspect-[4/3] w-full items-center justify-center p-[9%] outline-none focus-visible:ring-2 focus-visible:ring-[var(--social-fg-subtle)]"
                >
                    <GalleryCover
                        seed={item.reportId}
                        keyStat={item.keyStat}
                        imageUrl={item.coverPath ? props.hubUrl(item.coverPath) : null}
                        className="gallery-print aspect-[4/5] h-full"
                    />
                </button>
                <PrintStar title={props.item.title} starred={item.starredAt !== null} onToggle={props.onToggleStar} />
            </div>
            <button type="button" onClick={props.onOpen} className="block min-w-0 text-left" tabIndex={-1}>
                <div className="gallery-mono text-caption uppercase text-[var(--social-fg-subtle)]">
                    {catalogueNumber(props.number)} · {shortDate(item.createdAt, now)}
                </div>
                <h2 className="gallery-serif mt-4 text-title text-[var(--social-fg)] xl:text-display ">{item.title}</h2>
                {item.lead ? <FitText kind="preview" lines={3} text={item.lead} className="mt-4 text-footnote leading-5 text-[var(--social-fg-muted)]" /> : null}
                <StatCells stats={item.stats.slice(0, 3)} className="mt-6" />
            </button>
        </article>
    )
}
