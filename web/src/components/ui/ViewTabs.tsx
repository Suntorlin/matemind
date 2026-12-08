import { cn } from '@/lib/utils'
import { ScrollRow } from './ScrollRow'

/**
 * Switch between views of the same level (Spaces .s-tabs): white pills on the canvas with shadow-1, 32px tall,
 * 8px apart, a dot that fills when picked. One row; on a narrow screen it scrolls sideways and fades at the cut end.
 * Use Chip for filters, SegmentedControl for a choice of two or three options.
 */
export function ViewTabs<T extends string>(props: {
    label: string
    value: T
    options: ReadonlyArray<{ value: T; label: string }>
    onChange: (value: T) => void
    className?: string
}) {
    return (
        // py-2 keeps each tab's 44px hit area inside the scroll row, which clips overflow.
        <ScrollRow role="tablist" aria-label={props.label} className={cn('-my-2 gap-2 py-2', props.className)}>
            {props.options.map((option) => {
                const selected = option.value === props.value
                return (
                    <button
                        key={option.value}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => props.onChange(option.value)}
                        className={cn(
                            "social-tab relative inline-flex h-8 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-[var(--social-surface)] px-3 text-footnote font-semibold shadow-[var(--shadow-raised)] transition-colors after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] active:scale-[.96]",
                            selected ? 'text-[var(--social-fg)]' : 'text-[var(--social-fg-muted)] hover:text-[var(--social-fg)]'
                        )}
                    >
                        {option.label}
                    </button>
                )
            })}
        </ScrollRow>
    )
}
