import type { ReactNode } from 'react'
import { CautionIcon, CheckCircleIcon, CriticalIcon, InfoIcon } from '@/components/mobile/icons'
import { cn } from '@/lib/utils'

export type StatusTone = 'positive' | 'caution' | 'critical' | 'info'

const TONE_CLASS: Record<StatusTone, string> = {
    positive: 'text-[var(--social-success)]',
    caution: 'text-[var(--social-warning)]',
    critical: 'text-[var(--social-critical)]',
    info: 'text-[var(--social-info)]'
}

/** The shape that goes with each status colour, so colour is never the only cue (Spaces 2.2, WCAG 1.4.1). */
export function StatusIcon(props: { tone: StatusTone; className?: string }) {
    const className = cn('h-3.5 w-3.5 shrink-0', props.className)
    if (props.tone === 'positive') return <CheckCircleIcon className={className} />
    if (props.tone === 'caution') return <CautionIcon className={className} />
    if (props.tone === 'critical') return <CriticalIcon className={className} />
    return <InfoIcon className={className} />
}

/** A status word: shape icon + text in the status colour. Inherits the font size of its line. */
export function StatusText(props: { tone: StatusTone; children: ReactNode; className?: string; iconClassName?: string }) {
    return (
        <span className={cn('inline-flex min-w-0 items-center gap-1', TONE_CLASS[props.tone], props.className)}>
            <StatusIcon tone={props.tone} className={props.iconClassName} />
            <span className="min-w-0">{props.children}</span>
        </span>
    )
}

/** Break a message into its sentences (Chinese and English end marks), keeping the marks. */
export function sentences(text: string): string[] {
    return text.match(/[^。！？!?.]+[。！？!?.]*\s*/g)?.map(s => s.trim()).filter(Boolean) ?? [text]
}

/**
 * A centred status message that can run to two lines (an error under the 小哈 figure).
 * The shape sits above the text, not beside it, so a wrapped line stays centred under it;
 * each sentence keeps together, so a line never breaks inside a word like 工作进度.
 */
export function StatusMessage(props: { tone: StatusTone; children: string; className?: string }) {
    return (
        <div role="status" className={cn('flex w-full flex-col items-center gap-1.5 text-center', TONE_CLASS[props.tone], props.className)}>
            <StatusIcon tone={props.tone} className="h-5 w-5" />
            <p className="max-w-[22em] text-balance">
                {sentences(props.children).map((s, i) => (
                    <span key={i} className="inline-block">{s}</span>
                ))}
            </p>
        </div>
    )
}
