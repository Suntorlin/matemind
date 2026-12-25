import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ReportFrame } from '@/components/AssistantChat/ReportFrame'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, ClipboardIcon, ExternalLinkIcon, TrashIcon } from '@/components/mobile/icons'
import { Button } from '@/components/ui/button'
import { FitText } from '@/components/ui/FitText'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { IconButton } from '@/components/ui/IconButton'
import { SubPageHeader } from '@/components/mobile/SubPageHeader'
import { SettingChip } from '@/components/ui/SettingChip'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { oldSession, useOpenAddress } from '@/v2/oldAddresses'
import type { GalleryItem } from '@/types/api'
import { catalogueNumber, phaseText, StarButton, StatCells } from './GalleryCard'
import { GalleryCover } from './GalleryCover'
import { fadeStyle, GALLERY_PERIODS, periodDays, phaseOf, statusWord, vitalityOf, type GalleryPeriod } from './galleryModel'

export type GalleryWorkActions = {
    onToggleStar: () => void
    onSetPeriod: (period: GalleryPeriod) => void
    onRemove: () => Promise<void>
    removing: boolean
}

/** The share token in a gallery item's path: `/share/r/<token>`. */
function tokenOf(item: GalleryItem): string {
    return decodeURIComponent(item.sharePath.split('/').pop() ?? '')
}

function dateTime(at: number, locale: string): string {
    return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at))
}

type Tab = 'attributes' | 'provenance'

/** The work's traits: what kind of report it is and how long it stays. */
function Attributes(props: { item: GalleryItem; now: number }) {
    const { t } = useTranslation()
    const { item } = props
    const rows: Array<[string, string]> = [
        // In Chinese, whatever word the report carries.
        [t('gallery.attr.status'), statusWord(item.status) ?? '—'],
        [t('gallery.attr.period'), phaseText(item, phaseOf(item, props.now), props.now, t)],
        [t('gallery.attr.form'), item.hasPage ? t('gallery.attr.page') : t('gallery.attr.markdown')],
        [t('gallery.attr.assets'), String(item.assetCount)]
    ]
    return (
        <div className="grid grid-cols-2 gap-2">
            {rows.map(([label, value]) => (
                <div key={label} className="gallery-stage px-4 py-3">
                    <div className="gallery-mono text-caption uppercase text-[var(--social-fg-subtle)]">{label}</div>
                    <div className="mt-1 text-body text-[var(--social-fg)]">{value}</div>
                </div>
            ))}
        </div>
    )
}

/** The work's history, oldest first, like a token's provenance: written, updated, hung, starred, ends. */
function Provenance(props: { item: GalleryItem; now: number }) {
    const { t, locale } = useTranslation()
    const { item, now } = props
    const events: Array<{ at: number; label: string; future?: boolean }> = [
        { at: item.createdAt, label: t('gallery.prov.created') },
        ...(item.updatedAt - item.createdAt > 60_000 ? [{ at: item.updatedAt, label: t('gallery.prov.updated') }] : []),
        { at: item.addedAt, label: t('gallery.prov.hung') },
        ...(item.starredAt !== null ? [{ at: item.starredAt, label: t('gallery.prov.starred') }] : []),
        ...(item.expiresAt !== null && item.starredAt === null
            ? [{ at: item.expiresAt, label: item.expiresAt > now ? t('gallery.prov.ends') : t('gallery.prov.ended'), future: item.expiresAt > now }]
            : [])
    ].sort((a, b) => a.at - b.at)
    return (
        <ol className="relative border-l border-[var(--social-divider)] pl-5">
            {events.map((event) => (
                <li key={`${event.label}-${event.at}`} className="relative pb-5 last:pb-0">
                    <span
                        className={cn(
                            'absolute -left-[25px] top-1.5 h-2 w-2 rounded-full',
                            event.future ? 'border border-[var(--social-fg-subtle)] bg-[var(--gallery-wall)]' : 'bg-[var(--social-fg)]'
                        )}
                        aria-hidden="true"
                    />
                    <div className="text-body text-[var(--social-fg)]">{event.label}</div>
                    <div className="gallery-mono mt-1 text-caption text-[var(--social-fg-subtle)]">{dateTime(event.at, locale)}</div>
                </li>
            ))}
        </ol>
    )
}

/**
 * One work's page, laid out like a token page on an art marketplace: the print large on its stage, beside it the
 * catalogue line, title, source session, key numbers, actions, attributes and provenance. The full report follows
 * below. Arrows (and the ← → keys) walk the wall.
 */
export function GalleryWork(props: {
    item: GalleryItem
    number: number
    total: number
    now: number
    hubUrl: (path: string) => string
    sessionTitle: string | null
    onBack: () => void
    onStep: ((step: -1 | 1) => void) | null
    /** In place of the sub-page bar (the v2 展厅 passes its own back and pager). */
    bar?: ReactNode
    /** In place of the period chip and its sheet (the v2 展厅 passes its Overlay version). */
    periodControl?: ReactNode
    /** In place of the remove button and its ConfirmDialog (the v2 展厅 passes its Overlay version). */
    removeControl?: ReactNode
} & GalleryWorkActions) {
    const { t } = useTranslation()
    const { item, now } = props
    const { copied, copy } = useCopyToClipboard(), open = useOpenAddress()
    const [tab, setTab] = useState<Tab>('attributes')
    const [confirming, setConfirming] = useState(false)
    const fullRef = useRef<HTMLElement>(null)
    const scrollRef = useRef<HTMLDivElement>(null)
    const phase = phaseOf(item, now)
    const { onStep } = props

    useEffect(() => {
        scrollRef.current?.scrollTo({ top: 0 })
    }, [item.reportId])

    useEffect(() => {
        if (!onStep) return
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null
            if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
            if (event.key === 'ArrowLeft') onStep(-1)
            if (event.key === 'ArrowRight') onStep(1)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [onStep])

    return (
        <div className="gallery-wall flex h-full min-h-0 flex-col">
            {/* The same sub-page bar as every second-level page (B3); safe area and height no longer share one element. */}
            {props.bar ?? <SubPageHeader
                title={t('gallery.title')}
                onBack={props.onBack}
                actions={onStep ? (
                    <>
                        <IconButton size="sm" label={t('gallery.prev')} onClick={() => onStep(-1)}><ChevronLeftIcon className="h-4 w-4" /></IconButton>
                        <span className="gallery-mono min-w-14 text-center text-caption text-[var(--social-fg-subtle)]">{props.number} / {props.total}</span>
                        <IconButton size="sm" label={t('gallery.next')} onClick={() => onStep(1)}><ChevronRightIcon className="h-4 w-4" /></IconButton>
                    </>
                ) : undefined}
            />}
            <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto grid w-full max-w-[1320px] gap-8 px-4 pb-10 pt-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(360px,1fr)] lg:gap-14 lg:px-10">
                    <div className="lg:sticky lg:top-0 lg:self-start">
                        <div className="gallery-stage relative flex aspect-square w-full items-center justify-center p-[11%]" style={fadeStyle(vitalityOf(item, now))}>
                            <GalleryCover
                                seed={item.reportId}
                                keyStat={item.keyStat}
                                imageUrl={item.coverPath ? props.hubUrl(item.coverPath) : null}
                                numberSize="lg"
                                className="gallery-print aspect-[4/5] h-full"
                            />
                        </div>
                    </div>
                    <div className="min-w-0 lg:py-4">
                        <div className="gallery-mono text-caption uppercase text-[var(--social-fg-subtle)]">
                            {t('gallery.kind')} · {catalogueNumber(props.number)} · 1/1
                        </div>
                        <h1 className="gallery-serif mt-3 text-title text-[var(--social-fg)] lg:text-display ">{item.title}</h1>
                        {props.sessionTitle && item.sessionId ? (
                            <button
                                type="button"
                                onClick={() => void open(oldSession(item.sessionId!))}
                                className="mt-4 inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--social-border)] px-3 py-2 text-footnote text-[var(--social-fg-muted)] hover:text-[var(--social-fg)]"
                            >
                                <span className="shrink-0 text-[var(--social-fg-subtle)]">{t('gallery.from')}</span>
                                <FitText kind="preview" lines={1} text={props.sessionTitle} className="min-w-0" />
                            </button>
                        ) : null}
                        {item.lead ? <p className="mt-5 text-body leading-6 text-[var(--social-fg-muted)]">{item.lead}</p> : null}
                        <StatCells stats={item.stats} className="mt-6" />

                        <div className="mt-6 flex flex-wrap items-center gap-2">
                            <Button onClick={() => fullRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>{t('gallery.read')}</Button>
                            <StarButton title={item.title} starred={item.starredAt !== null} onToggle={props.onToggleStar} variant="ghost" />
                            <IconButton size="sm" label={copied ? t('gallery.copied') : t('gallery.copyLink')} onClick={() => void copy(item.shareUrl)}>
                                {copied ? <CheckIcon className="h-4 w-4" /> : <ClipboardIcon className="h-4 w-4" />}
                            </IconButton>
                            <IconButton size="sm" label={t('gallery.openExternal')} onClick={() => window.open(props.hubUrl(item.sharePath), '_blank', 'noopener')}>
                                <ExternalLinkIcon className="h-4 w-4" />
                            </IconButton>
                            {props.removeControl ?? (
                                <IconButton size="sm" label={t('gallery.remove')} onClick={() => setConfirming(true)} className="text-[var(--social-danger)]">
                                    <TrashIcon className="h-4 w-4" />
                                </IconButton>
                            )}
                        </div>
                        <div className="mt-3">
                            {props.periodControl ?? (
                                <SettingChip<GalleryPeriod | ''>
                                    title={t('gallery.period.title')}
                                    valueLabel={`${t('gallery.period.title')} · ${phaseText(item, phase, now, t)}`}
                                    valueCandidates={[phaseText(item, phase, now, t)]}
                                    group={{
                                        value: '',
                                        onChange: (value) => { if (value) props.onSetPeriod(value) },
                                        options: GALLERY_PERIODS.map((period) => ({
                                            value: period,
                                            label: t(`gallery.period.${period}`),
                                            description: periodDays(period) === null ? t('gallery.period.foreverHint') : t('gallery.period.fromToday')
                                        }))
                                    }}
                                />
                            )}
                        </div>

                        <div role="tablist" className="mt-8 flex gap-6 border-b border-[var(--social-divider)]">
                            {(['attributes', 'provenance'] as const).map((key) => (
                                <button
                                    key={key}
                                    type="button"
                                    role="tab"
                                    aria-selected={tab === key}
                                    onClick={() => setTab(key)}
                                    className={cn(
                                        'gallery-mono -mb-px h-11 border-b-2 text-caption uppercase',
                                        tab === key ? 'border-[var(--social-fg)] text-[var(--social-fg)]' : 'border-transparent text-[var(--social-fg-subtle)] hover:text-[var(--social-fg-muted)]'
                                    )}
                                >
                                    {t(`gallery.tab.${key}`)}
                                </button>
                            ))}
                        </div>
                        <div className="pt-5">
                            {tab === 'attributes' ? <Attributes item={item} now={now} /> : <Provenance item={item} now={now} />}
                        </div>
                    </div>
                </div>

                <section ref={fullRef} className="mx-auto w-full max-w-[1320px] scroll-mt-4 px-4 pb-16 lg:px-10">
                    <div className="gallery-mono border-t border-[var(--social-divider)] pb-4 pt-8 text-caption uppercase text-[var(--social-fg-subtle)]">{t('gallery.fullText')}</div>
                    <div className="mx-auto max-w-content bg-[var(--social-surface)] px-2 py-4 lg:px-8 lg:py-8">
                        <ReportFrame key={item.reportId} token={tokenOf(item)} hubUrl={props.hubUrl} />
                    </div>
                </section>
            </div>
            {props.removeControl ? null : <ConfirmDialog
                isOpen={confirming}
                onClose={() => setConfirming(false)}
                title={t('gallery.removeConfirm.title')}
                description={t('gallery.removeConfirm.body')}
                confirmLabel={t('gallery.remove')}
                confirmingLabel={t('gallery.remove')}
                onConfirm={async () => {
                    await props.onRemove()
                    setConfirming(false)
                }}
                isPending={props.removing}
                destructive
            />}
        </div>
    )
}
