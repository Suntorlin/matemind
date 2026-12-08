import { useLayoutEffect, useRef, useState, type ReactNode, type SelectHTMLAttributes } from 'react'
import { DIALOG_INPUT_CLASS } from '@/components/RenameSessionDialog'
import { useTranslation } from '@/lib/use-translation'
import { Chip } from '@/components/ui/Chip'
import { cn } from '@/lib/utils'
import { ChevronDownIcon } from '@/components/mobile/icons'
import { FitLine, FitText } from './FitText'
import { ScrollRow, useScrollEdge } from './ScrollRow'

const CAPTION_CLASS = 'px-1 text-caption font-semibold text-[var(--social-fg-muted)]'

/** Caption above a form control (same look as sheet section titles), with an optional hint below. */
export function FormField(props: {
    label: ReactNode
    htmlFor?: string
    optional?: boolean
    hint?: ReactNode
    children: ReactNode
}) {
    const { t } = useTranslation()
    const caption = (
        <>
            {props.label}
            {props.optional ? (
                <span className="font-normal text-[var(--social-fg-subtle)]">{` · ${t('form.optional')}`}</span>
            ) : null}
        </>
    )

    return (
        <div className="flex min-w-0 flex-col gap-2">
            {props.htmlFor ? (
                <label htmlFor={props.htmlFor} className={CAPTION_CLASS}>{caption}</label>
            ) : (
                <div className={CAPTION_CLASS}>{caption}</div>
            )}
            {props.children}
            {props.hint ? <FieldHint>{props.hint}</FieldHint> : null}
        </div>
    )
}

/** Small muted line under a control. */
export function FieldHint(props: { children: ReactNode }) {
    return <p className="px-1 text-caption text-[var(--social-fg-subtle)]">{props.children}</p>
}

/**
 * Native select dressed like the text inputs; phones keep the system picker. The chosen option is
 * shown as text that wraps (a native select cuts it), with the select laid invisible over it.
 */
export function SelectInput(props: SelectHTMLAttributes<HTMLSelectElement>) {
    const { className, onChange, ...rest } = props
    const ref = useRef<HTMLSelectElement>(null)
    const [label, setLabel] = useState('')
    const readLabel = () => setLabel(ref.current?.selectedOptions[0]?.text ?? '')
    // Options may arrive after the value (loading lists): read the label after every render.
    useLayoutEffect(readLabel)
    return (
        <div className={cn('relative min-w-0 [&:has(select:focus-visible)>div]:border-[var(--social-fg-subtle)]', props.disabled && 'opacity-50')}>
            <div aria-hidden="true" className={cn(DIALOG_INPUT_CLASS, 'pr-10', className)}>
                <FitText kind="value" text={label || '\u00a0'} />
            </div>
            <select
                ref={ref}
                {...rest}
                onChange={(event) => {
                    readLabel()
                    onChange?.(event)
                }}
                className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
            />
            <ChevronDownIcon className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--social-fg-subtle)]" />
        </div>
    )
}

type Choice<T extends string> = { value: T; label: ReactNode }

/** Single choice as pill chips (same pills as tag filters); wraps on narrow screens. */
export function ChoiceChips<T extends string>(props: {
    label: string
    value: T
    options: ReadonlyArray<Choice<T>>
    disabled?: boolean
    /** Extra classes for every chip, e.g. `capitalize` (buttons do not inherit text-transform). */
    optionClassName?: string
    /** Container classes, e.g. a single scrolling row instead of wrapping. */
    className?: string
    onChange: (value: T) => void
}) {
    // A single-row variant (`flex-nowrap overflow-x-auto`) fades at the cut end; a wrapping one never overflows.
    const rowRef = useRef<HTMLDivElement | null>(null)
    useScrollEdge(rowRef)
    return (
        <div ref={rowRef} role="radiogroup" aria-label={props.label} className={cn('social-scroll-x flex flex-wrap gap-x-2 gap-y-3', props.className)}>
            {props.options.map((option) => {
                const selected = option.value === props.value
                return (
                    <Chip
                        key={option.value}
                        role="radio"
                        aria-checked={selected}
                        aria-pressed={undefined}
                        selected={selected}
                        disabled={props.disabled}
                        onClick={() => props.onChange(option.value)}
                        className={props.optionClassName}
                    >
                        {option.label}
                    </Chip>
                )
            })}
        </div>
    )
}

/**
 * Segmented control for two or three options (Spaces .s-tabs geometry): a fill track, radius 12, 2px inset; the
 * picked segment is radius 10 (concentric: 12 - 2), 32px high, no shadow, and lighter than the track in dark too.
 * Never framed as a card. Each segment keeps a 44px hit area.
 */
export function SegmentedControl<T extends string>(props: {
    label: string
    value: T
    options: ReadonlyArray<Choice<T>>
    disabled?: boolean
    /** Many options (agents): the track keeps every label whole and scrolls sideways, fading at the cut end. */
    scrollable?: boolean
    onChange: (value: T) => void
}) {
    const track = (
        // p-0.5: the 2px inset is what makes the 10px segment concentric with the 12px track.
        <div role="radiogroup" aria-label={props.label} className={cn('flex rounded-xl bg-[var(--social-muted)] p-0.5', props.scrollable && 'w-max min-w-full')}>
            {props.options.map((option) => {
                const selected = option.value === props.value
                return (
                    <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={props.disabled}
                        onClick={() => props.onChange(option.value)}
                        className={cn(
                            "relative h-8 min-w-max flex-1 rounded-[10px] px-4 text-footnote transition-colors after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-[''] disabled:cursor-not-allowed disabled:opacity-50",
                            selected
                                ? 'social-segment-on font-semibold text-[var(--social-fg)]'
                                : 'text-[var(--social-fg-on-fill)] hover:text-[var(--social-fg)]'
                        )}
                    >
                        <FitLine text={option.label} />
                    </button>
                )
            })}
        </div>
    )
    // py-1.5 keeps the segments' 44px hit area inside the scroll row, which clips overflow.
    return props.scrollable ? <ScrollRow className="-my-1.5 py-1.5">{track}</ScrollRow> : track
}
