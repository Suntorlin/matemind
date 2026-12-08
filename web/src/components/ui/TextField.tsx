import * as React from 'react'
import { cn } from '@/lib/utils'

export interface TextFieldProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
    /** `field`: bordered 12px-radius form input. `pill`: borderless address / search bar. */
    variant?: 'field' | 'pill'
    /** Icon or element inside the left edge. */
    leading?: React.ReactNode
    /** Buttons inside the right edge (clear, go, reload). */
    trailing?: React.ReactNode
    invalid?: boolean
    wrapperClassName?: string
}

/**
 * The one text input. 44px tall, 16px text (smaller makes iOS Safari zoom the page on focus).
 * Focus ring sits on the wrapper so leading/trailing slots are part of the field.
 */
export const TextField = React.forwardRef<HTMLInputElement, TextFieldProps>(
    ({ variant = 'field', leading, trailing, invalid, className, wrapperClassName, ...props }, ref) => (
        <div
            className={cn(
                'flex h-11 min-w-0 items-center gap-2 transition-shadow duration-150 focus-within:ring-2 focus-within:ring-[var(--social-fg-subtle)]',
                variant === 'pill'
                    // White on the canvas: a fill on the grey canvas would drop the placeholder under 4.5:1.
                    ? 'rounded-full bg-[var(--social-surface)] shadow-[inset_0_0_0_0.5px_var(--social-border)] pl-4 pr-2'
                    : 'rounded-xl bg-[var(--social-surface)] pl-4 pr-2',
                // Spaces .s-input: hairline box, 3:1 bottom edge so the field is findable (WCAG 1.4.11). Drawn with inset
                // shadows, not a border, so the input itself keeps the full 44px hit height (Spaces 9).
                variant === 'field' && (invalid
                    ? 'shadow-[inset_0_0_0_1px_var(--social-danger)]'
                    : 'shadow-[inset_0_-1px_0_var(--social-control-border),inset_0_0_0_1px_var(--social-border)]'),
                props.disabled && 'opacity-50',
                wrapperClassName
            )}
        >
            {leading ? <span className="flex shrink-0 items-center text-[var(--social-fg-subtle)]">{leading}</span> : null}
            <input
                ref={ref}
                aria-invalid={invalid || undefined}
                className={cn(
                    'h-full min-w-0 flex-1 bg-transparent text-headline text-[var(--social-fg)] placeholder:text-[var(--social-fg-subtle)] focus:outline-none',
                    !trailing && variant === 'field' && 'pr-2',
                    className
                )}
                {...props}
            />
            {trailing ? <span className="flex shrink-0 items-center gap-1">{trailing}</span> : null}
        </div>
    )
)
TextField.displayName = 'TextField'
