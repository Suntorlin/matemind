import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { StatusIcon, type StatusTone } from './StatusText'

const badgeVariants = cva(
    'inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-3 text-caption font-semibold leading-none',
    {
        variants: {
            variant: {
                // Primary ink: secondary text on the fill over the canvas is only 4.27:1.
                default: 'bg-[var(--social-muted)] text-[var(--social-fg)]',
                solid: 'bg-[var(--social-primary)] text-[var(--social-primary-fg)]',
                info: 'bg-[var(--app-badge-info-bg)] text-[var(--app-badge-info-text)]',
                warning: 'bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]',
                success: 'bg-[var(--app-badge-success-bg)] text-[var(--app-badge-success-text)]',
                destructive: 'bg-[var(--app-badge-error-bg)] text-[var(--app-badge-error-text)]'
            }
        },
        defaultVariants: {
            variant: 'default'
        }
    }
)

export interface BadgeProps
    extends React.HTMLAttributes<HTMLSpanElement>,
        VariantProps<typeof badgeVariants> {
    /** Leading status dot in the badge's text colour; pulses when `live`. */
    dot?: boolean
    live?: boolean
}

/** Status pill: soft tint, no border. Use for state (running, pending, failed), never for actions. */
const BADGE_TONE: Partial<Record<NonNullable<BadgeProps['variant']>, StatusTone>> = {
    info: 'info',
    warning: 'caution',
    success: 'positive',
    destructive: 'critical'
}

export function Badge({ className, variant, dot, live, children, ...props }: BadgeProps) {
    // A status colour always comes with its shape (Spaces 2.2), so colour is never the only cue.
    const tone = variant ? BADGE_TONE[variant] : undefined
    return (
        <span className={cn(badgeVariants({ variant }), className)} {...props}>
            {dot ? <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full bg-current', live && 'animate-pulse')} /> : null}
            {!dot && tone ? <StatusIcon tone={tone} className="h-3 w-3" /> : null}
            {children}
        </span>
    )
}

/**
 * Unread counter (critical fill, white 11px text, 5.6:1). Sits on the corner of an avatar or icon: wrap that in `relative`
 * and pass className="absolute -right-1 -top-1". The ring cuts it out of what is behind it.
 */
export function CountBadge({ count, max = 99, className }: { count: number; max?: number; className?: string }) {
    if (count <= 0) return null
    return (
        <span
            className={cn(
                'inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--social-badge)] px-1 text-micro font-semibold tabular-nums text-[var(--social-on-accent)] ring-2 ring-[var(--social-canvas)]',
                className
            )}
        >
            {count > max ? `${max}+` : count}
        </span>
    )
}

/** Unread / live marker without a number. */
export function DotBadge({ className }: { className?: string }) {
    return <span aria-hidden="true" className={cn('inline-block h-2.5 w-2.5 rounded-full bg-[var(--social-badge)] ring-2 ring-[var(--social-canvas)]', className)} />
}
