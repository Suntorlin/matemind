import { useLayoutEffect, useRef, useState, type ReactNode, type SelectHTMLAttributes } from 'react'
import { DIALOG_INPUT_CLASS } from '@/components/RenameSessionDialog'
import { useTranslation } from '@/lib/use-translation'
import { Chip } from '@/components/ui/Chip'
import { cn } from '@/lib/utils'
import { ChevronDownIcon } from '@/components/mobile/icons'
import { FitLine, FitText } from './FitText'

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
    return (
        <div role="radiogroup" aria-label={props.label} className={cn('flex flex-wrap gap-x-2 gap-y-3', props.className)}>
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
 * iOS-style segmented control for two or three options. Framed by default; pass framed={false}
 * inside a SheetSection, which already draws the frame.
 */
export function SegmentedControl<T extends string>(props: {
    label: string
    value: T
    options: ReadonlyArray<Choice<T>>
    disabled?: boolean
    framed?: boolean
    onChange: (value: T) => void
}) {
    const track = (
        <div role="radiogroup" aria-label={props.label} className="flex gap-1 bg-[var(--social-muted)] p-1">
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
                            'min-h-11 min-w-max flex-1 rounded-xl px-4 py-2 text-body transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                            selected
                                ? 'bg-[var(--social-surface)] font-semibold text-[var(--social-fg)] shadow-[var(--shadow-raised)]'
                                : 'text-[var(--social-fg-muted)] hover:text-[var(--social-fg)]'
                        )}
                    >
                        <FitLine text={option.label} />
                    </button>
                )
            })}
        </div>
    )

    if (props.framed === false) {
        return track
    }
    return <div className="overflow-hidden rounded-3xl bg-[var(--social-surface)] shadow-[var(--shadow-card)]">{track}</div>
}
