import { cn } from '@/lib/utils'

type SwitchProps = {
    checked: boolean
    onCheckedChange: (checked: boolean) => void
    disabled?: boolean
    className?: string
    ariaLabel?: string
}

/** The one switch look (settings rows, sheets): monochrome, readable in both themes. */
export function SwitchTrack(props: { checked: boolean; className?: string }) {
    return (
        <span
            aria-hidden="true"
            className={cn(
                'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors',
                props.checked ? 'bg-[var(--social-primary)]' : 'bg-[var(--social-border)]',
                props.className
            )}
        >
            <span
                className={cn(
                    'h-5 w-5 rounded-full shadow-[var(--shadow-raised)] transition-transform',
                    props.checked ? 'translate-x-[18px] bg-[var(--social-primary-fg)]' : 'translate-x-0.5 bg-[var(--social-on-accent)]'
                )}
            />
        </span>
    )
}

export function Switch(props: SwitchProps) {
    const { checked, onCheckedChange, disabled = false, className, ariaLabel } = props

    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={() => onCheckedChange(!checked)}
            className={cn(
                // 40x24 track, 48x44 hit area (Spaces 9): the pseudo-element reaches past the track, the look does not change.
                "relative inline-flex shrink-0 rounded-full after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--social-fg-subtle)]",
                disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
                className
            )}
        >
            <SwitchTrack checked={checked} />
        </button>
    )
}
