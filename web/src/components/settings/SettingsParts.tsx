import { useId, useRef, useState, type ReactNode } from 'react'
import { BottomSheet, SheetOption, SheetSection } from '@/components/mobile/BottomSheet'
import { ContextMenu, ContextMenuItem } from '@/components/mobile/ContextMenu'
import { CheckIcon, ChevronDownIcon } from '@/components/mobile/icons'
import { FieldHint } from '@/components/ui/FormControls'
import { ListGroup, ListRow } from '@/components/ui/ListRow'
import { Switch } from '@/components/ui/Switch'
import { useIsMobileLayout } from '@/hooks/useIsMobileLayout'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { InfoTip } from '@/components/ui/InfoTip'

// Spaces .s-section-label: footnote, secondary, sentence case, on the K1 keyline (the card edge).
const BLOCK_TITLE_CLASS = 'flex items-center gap-1 text-footnote text-[var(--social-fg-muted)]'

/** Collapsible top-level group of the settings page: header row + stacked blocks. */
export function SettingsGroup(props: {
    title: string
    /** Kept for callers; not shown (Spaces 13.5: no description lines under titles). */
    description?: string
    isExpanded: boolean
    onToggle: () => void
    children: ReactNode
}) {
    const contentId = useId()
    return (
        <section className="border-b border-[var(--social-divider)]">
            <button
                type="button"
                onClick={props.onToggle}
                aria-expanded={props.isExpanded}
                aria-controls={contentId}
                className="social-pressable mx-2 flex min-h-14 w-[calc(100%-1rem)] items-center gap-3 rounded-2xl px-3 py-3 text-left"
            >
                <span className="min-w-0 flex-1 text-headline font-semibold text-[var(--social-fg)]">{props.title}</span>
                <ChevronDownIcon
                    className={cn('h-4 w-4 shrink-0 text-[var(--social-fg-subtle)] transition-transform', props.isExpanded && 'rotate-180')}
                />
            </button>
            {props.isExpanded ? (
                <div id={contentId} className="flex flex-col gap-6 px-5 pb-6 pt-2">
                    {props.children}
                </div>
            ) : null}
        </section>
    )
}

/** Grouped rows (ListRow children) under a small caps title, with an optional muted hint below. */
export function SettingsBlock(props: { title?: ReactNode; hint?: ReactNode; children: ReactNode }) {
    return (
        <div className="flex flex-col gap-2">
            <ListGroup title={props.title}>{props.children}</ListGroup>
            {props.hint ? <div className="px-3"><FieldHint>{props.hint}</FieldHint></div> : null}
        </div>
    )
}

/** Free-form block (inputs, cards, buttons) under the same small caps title as SettingsBlock. */
export function SettingsPanel(props: { title?: ReactNode; description?: ReactNode; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-3">
            {props.title ? (
                <h3 className={BLOCK_TITLE_CLASS}>
                    {props.title}
                    {/* Low-frequency explanation: behind a help tip, not a line under the title (Spaces 13.4). */}
                    {typeof props.description === 'string' ? <InfoTip text={props.description} /> : null}
                </h3>
            ) : null}
            {props.children}
        </section>
    )
}

/** Bordered card inside a SettingsPanel (usage per provider, credential profile, ...). */
export function SettingsCard(props: { title?: ReactNode; trailing?: ReactNode; children: ReactNode; className?: string }) {
    return (
        <Card className={cn('flex flex-col gap-2 p-4', props.className)}>
            {props.title ? (
                <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 text-body font-semibold text-[var(--social-fg)]">{props.title}</div>
                    {props.trailing ? <div className="shrink-0 text-footnote text-[var(--social-fg-muted)]">{props.trailing}</div> : null}
                </div>
            ) : null}
            {props.children}
        </Card>
    )
}

/** Label on the left, value on the right inside a card. */
export function SettingsStat(props: { label: ReactNode; value: ReactNode; strong?: boolean }) {
    return (
        <div className="flex items-baseline justify-between gap-3 text-body">
            <span className="min-w-0 text-footnote text-[var(--social-fg-muted)]">{props.label}</span>
            <span className={cn('shrink-0 text-[var(--social-fg)]', props.strong && 'font-semibold')}>{props.value}</span>
        </div>
    )
}

/** Inline error / success message. */
export function SettingsNotice(props: { tone: 'error' | 'success'; children: ReactNode }) {
    return (
        <div
            role={props.tone === 'error' ? 'alert' : 'status'}
            className={cn(
                'rounded-xl px-4 py-3 text-footnote',
                props.tone === 'error'
                    ? 'bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]'
                    : 'bg-[var(--app-badge-success-bg)] text-[var(--app-badge-success-text)]'
            )}
        >
            {props.children}
        </div>
    )
}

/** Title with its low-frequency explanation behind an (i) tip, not a line under it (Spaces 13.4, 13.5). */
function TitleWithTip(props: { title: ReactNode; tip?: string }) {
    if (!props.tip) return <>{props.title}</>
    return (
        <span className="inline-flex max-w-full items-center gap-2">
            <span className="min-w-0">{props.title}</span>
            <InfoTip text={props.tip} />
        </span>
    )
}

/** Row with a trailing switch. The switch carries a 44px hit area; the row keeps its 52px rhythm. */
export function SettingsSwitchRow(props: {
    title: ReactNode
    /** Explanation: shown behind an (i) tip next to the title. */
    subtitle?: string
    label: string
    checked: boolean
    disabled?: boolean
    onCheckedChange: (checked: boolean) => void
}) {
    return (
        <ListRow
            wrap
            title={<TitleWithTip title={props.title} tip={props.subtitle} />}
            trailing={
                <Switch
                    checked={props.checked}
                    disabled={props.disabled}
                    onCheckedChange={props.onCheckedChange}
                    ariaLabel={props.label}
                    className="-my-3 items-center px-1 py-3"
                />
            }
        />
    )
}

/** Read-only row: title on the left, value (text or link) on the right. */
export function SettingsValueRow(props: { title: ReactNode; value: ReactNode }) {
    return <ListRow title={props.title} trailing={props.value} />
}

export type SettingsChoice<T extends string> = { value: T; label: string; description?: string }

/**
 * Row that shows the current value and opens only its own picker: a bottom sheet on phones, a small
 * menu next to the row on desktop (same pattern as the composer's SettingChip).
 */
export function SettingsSelectRow<T extends string>(props: {
    title: string
    /** Explanation: shown at the top of the picker, not under the row (Spaces 13.5). */
    subtitle?: string
    valueLabel: string
    options: ReadonlyArray<SettingsChoice<T>>
    value: T
    onChange: (value: T) => void
    disabled?: boolean
}) {
    const isMobileLayout = useIsMobileLayout()
    const rowRef = useRef<(HTMLButtonElement & HTMLDivElement) | null>(null)
    const [open, setOpen] = useState(false)
    const [anchor, setAnchor] = useState({ x: 0, y: 0 })

    const openPicker = () => {
        const rect = rowRef.current?.getBoundingClientRect()
        if (rect) setAnchor({ x: Math.max(rect.right - 120, rect.left), y: rect.bottom - 8 })
        setOpen(true)
    }
    const choose = (value: T) => {
        setOpen(false)
        props.onChange(value)
    }

    return (
        <div>
            <ListRow
                ref={rowRef}
                wrap
                title={props.title}
                trailing={<span className="block max-w-[10rem] whitespace-normal text-right leading-5">{props.valueLabel}</span>}
                disabled={props.disabled}
                aria-haspopup={isMobileLayout ? 'dialog' : 'menu'}
                aria-expanded={open}
                onClick={openPicker}
            />
            {isMobileLayout ? (
                <BottomSheet open={open && !props.disabled} onOpenChange={setOpen} title={props.title}>
                    {props.subtitle ? <div className="px-5 pb-2"><FieldHint>{props.subtitle}</FieldHint></div> : null}
                    <SheetSection>
                        {props.options.map((option) => (
                            <SheetOption
                                key={option.value}
                                label={option.label}
                                description={option.description}
                                selected={option.value === props.value}
                                onSelect={() => choose(option.value)}
                            />
                        ))}
                    </SheetSection>
                    <div className="h-2" />
                </BottomSheet>
            ) : open && !props.disabled ? (
                <ContextMenu open anchorPoint={anchor} onClose={() => setOpen(false)} label={props.title}>
                    {props.options.map((option) => (
                        <ContextMenuItem
                            key={option.value}
                            label={option.label}
                            description={option.description}
                            checked={option.value === props.value}
                            onSelect={() => choose(option.value)}
                            trailing={(
                                <CheckIcon className={cn('h-4 w-4 shrink-0', option.value === props.value ? 'text-[var(--social-fg)]' : 'text-transparent')} />
                            )}
                        />
                    ))}
                </ContextMenu>
            ) : null}
        </div>
    )
}
