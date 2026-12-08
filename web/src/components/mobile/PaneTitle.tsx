import type { ReactNode } from 'react'
import { FitLine, FitText } from '@/components/ui/FitText'

/**
 * Avatar + one-line title + subtitle, the identity part of the page headers (SubPageHeader on
 * phones, DesktopPaneHeader on desktop). A string subtitle is a one-line preview, or `id` for a path
 * (cut in the middle so the file name stays); a node is laid out in a row (status dot, text).
 */
export function PaneTitle(props: {
    avatar?: ReactNode
    title: ReactNode
    /** Shorter forms of a string title, tried when it does not fit on the line. */
    titleCandidates?: ReadonlyArray<string | null | undefined>
    subtitle?: ReactNode
    subtitleKind?: 'preview' | 'id'
}) {
    return (
        <>
            {props.avatar}
            <div className="min-w-0 flex-1">
                <FitLine
                    text={props.title}
                    candidates={props.titleCandidates}
                    className="text-appbar font-semibold tracking-[-0.01em] text-[var(--social-fg)]"
                />
                {typeof props.subtitle === 'string' ? (
                    <FitText kind={props.subtitleKind ?? 'preview'} text={props.subtitle} className="mt-1 text-caption text-[var(--social-fg-muted)]" />
                ) : props.subtitle ? (
                    <div className="mt-1 flex min-w-0 items-center gap-2 text-caption text-[var(--social-fg-muted)]">{props.subtitle}</div>
                ) : null}
            </div>
        </>
    )
}
