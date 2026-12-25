import { useContext, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useIsMobileLayout } from '@/hooks/useIsMobileLayout'
import { IconButton } from '@/components/ui/IconButton'
import { DIALOG_SURFACE_CLASS, InsideDialogContext } from '@/components/ui/dialog'
import { CheckIcon, ChevronRightIcon, CloseIcon } from '@/components/mobile/icons'
import { SwitchTrack } from '@/components/ui/Switch'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { FitLine, FitText } from '@/components/ui/FitText'

/**
 * Secondary panel shared by both layouts: an iOS-style bottom sheet with a grabber on phones,
 * a panel sliding in from the right edge on desktop (WeChat "chat info"). Content scrolls.
 * `desktop="dialog"`: a "new" or "settings" form; on desktop it is the same centred dialog as DialogContent (A1).
 */
export function BottomSheet(props: {
    open: boolean
    onOpenChange: (open: boolean) => void
    title: string
    hideTitle?: boolean
    children: ReactNode
    className?: string
    /** Desktop only: open as a floating card hanging under this point instead of the side panel. */
    popoverAnchor?: { right: number; bottom: number } | null
    /** Keep focus off the first field on open, so a search box does not pop up the phone keyboard. */
    noAutoFocus?: boolean
    /** Actions pinned under the scrolling content (side panel and phone sheet). */
    footer?: ReactNode
    /** Desktop look: the side panel (default) or the centred dialog that every "new" / "settings" form uses. */
    desktop?: 'panel' | 'dialog'
}) {
    const isMobileLayout = useIsMobileLayout()
    const { t } = useTranslation()
    // Opened from a dialog (z-80): stack above it.
    const layer = useContext(InsideDialogContext) ? 'z-[90]' : 'z-[70]'

    if (!isMobileLayout && props.popoverAnchor) {
        const { right, bottom } = props.popoverAnchor
        return (
            <DialogPrimitive.Root open={props.open} onOpenChange={props.onOpenChange}>
                <DialogPrimitive.Portal>
                    <DialogPrimitive.Overlay className={cn('fixed inset-0', layer)} />
                    <DialogPrimitive.Content
                        aria-describedby={undefined}
                        className={cn(
                            layer, 'social-float-card animate-menu-pop fixed flex w-[360px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl text-[var(--social-fg)] outline-none',
                            props.className
                        )}
                        style={{
                            top: bottom + 8,
                            right: Math.max(8, window.innerWidth - right),
                            maxHeight: `min(560px, calc(100dvh - ${bottom + 8 + 12}px))`,
                            transformOrigin: 'top right'
                        }}
                    >
                        <DialogPrimitive.Title className="sr-only">{props.title}</DialogPrimitive.Title>
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1 pt-4">
                            {props.children}
                        </div>
                    </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
            </DialogPrimitive.Root>
        )
    }

    if (!isMobileLayout && props.desktop === 'dialog') {
        return (
            <DialogPrimitive.Root open={props.open} onOpenChange={props.onOpenChange}>
                <DialogPrimitive.Portal>
                    <DialogPrimitive.Overlay className={cn('fixed inset-0 bg-[var(--scrim)]', layer)} />
                    <DialogPrimitive.Content
                        aria-describedby={undefined}
                        onOpenAutoFocus={props.noAutoFocus ? (event) => event.preventDefault() : undefined}
                        className={cn(
                            layer, `fixed left-1/2 top-1/2 flex max-h-[88dvh] w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden ${DIALOG_SURFACE_CLASS} text-[var(--social-fg)] outline-none`,
                            props.className
                        )}
                    >
                        <InsideDialogContext.Provider value>
                            <div className="flex shrink-0 items-center gap-2 pb-2 pl-5 pr-3 pt-3">
                                <DialogPrimitive.Title
                                    className={props.hideTitle ? 'sr-only' : 'min-w-0 flex-1 text-base font-semibold'}
                                >
                                    {props.hideTitle ? props.title : <FitLine text={props.title} />}
                                </DialogPrimitive.Title>
                                <DialogPrimitive.Close asChild>
                                    <IconButton size="sm" label={t('button.close')} className="ml-auto">
                                        <CloseIcon className="h-[18px] w-[18px]" />
                                    </IconButton>
                                </DialogPrimitive.Close>
                            </div>
                            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1">
                                {props.children}
                            </div>
                            {props.footer}
                        </InsideDialogContext.Provider>
                    </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
            </DialogPrimitive.Root>
        )
    }

    if (!isMobileLayout) {
        return (
            <DialogPrimitive.Root open={props.open} onOpenChange={props.onOpenChange}>
                <DialogPrimitive.Portal>
                    <DialogPrimitive.Overlay className={cn('animate-fade-in fixed inset-0 bg-[var(--scrim-soft)]', layer)} />
                    <DialogPrimitive.Content
                        aria-describedby={undefined}
                        className={cn(
                            layer, 'animate-panel-in fixed inset-y-0 right-0 flex w-[400px] max-w-[92vw] flex-col border-l border-[var(--social-border)] bg-[var(--social-surface)] text-[var(--social-fg)] shadow-[var(--shadow-panel)] outline-none',
                            props.className
                        )}
                    >
                        <div className="flex h-14 shrink-0 items-center gap-2 pl-5 pr-3">
                            <DialogPrimitive.Title
                                className={props.hideTitle ? 'sr-only' : 'min-w-0 flex-1 text-body font-semibold'}
                            >
                                {props.hideTitle ? props.title : <FitLine text={props.title} />}
                            </DialogPrimitive.Title>
                            <DialogPrimitive.Close asChild>
                                <IconButton size="sm" label={t('button.close')} className="ml-auto">
                                    <CloseIcon className="h-[18px] w-[18px]" />
                                </IconButton>
                            </DialogPrimitive.Close>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3">
                            {props.children}
                        </div>
                        {props.footer}
                    </DialogPrimitive.Content>
                </DialogPrimitive.Portal>
            </DialogPrimitive.Root>
        )
    }

    return (
        <DialogPrimitive.Root open={props.open} onOpenChange={props.onOpenChange}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay className={cn('animate-fade-in fixed inset-0 bg-[var(--scrim)]', layer)} />
                <DialogPrimitive.Content
                    aria-describedby={undefined}
                    onOpenAutoFocus={props.noAutoFocus ? (event) => event.preventDefault() : undefined}
                    className={cn(
                        layer, 'animate-sheet-up fixed inset-x-0 bottom-0 mx-auto flex max-h-[88dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-sheet border-t border-[var(--social-border)] bg-[var(--social-surface)] pb-[env(safe-area-inset-bottom)] text-[var(--social-fg)] shadow-[var(--shadow-sheet)] outline-none',
                        props.className
                    )}
                >
                    <div className="flex shrink-0 justify-center pb-1 pt-2">
                        <span className="h-1 w-9 rounded-full bg-[var(--social-border)]" aria-hidden="true" />
                    </div>
                    <DialogPrimitive.Title
                        className={props.hideTitle ? 'sr-only' : 'px-4 pb-2 text-center text-body font-semibold'}
                    >
                        {props.title}
                    </DialogPrimitive.Title>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                        {props.children}
                    </div>
                    {props.footer}
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    )
}

/** Muted (or error) line of text between sheet sections: loading, empty and error states. */
export function SheetNote(props: { children: ReactNode; tone?: 'error' }) {
    return (
        <div className={cn('px-5 pb-3 text-footnote leading-5', props.tone === 'error' ? 'text-[var(--social-danger)]' : 'text-[var(--social-fg-muted)]')}>
            {props.children}
        </div>
    )
}

/** Inset grouped list section (iOS Settings / WeChat 聊天信息 style). */
export function SheetSection(props: { title?: ReactNode; children: ReactNode; className?: string }) {
    return (
        <section className={cn('px-4 pb-3', props.className)}>
            {props.title ? (
                <div className="px-1 pb-2 text-caption font-semibold text-[var(--social-fg-muted)]">
                    {props.title}
                </div>
            ) : null}
            <div className="overflow-hidden rounded-3xl bg-[var(--social-surface)] shadow-[var(--shadow-card)]">
                {props.children}
            </div>
        </section>
    )
}

/** Leading icon slot shared by every sheet row, so rows with and without switches line up. */
function SheetRowIcon(props: { children: ReactNode; destructive?: boolean }) {
    return (
        <span
            className={cn(
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-xl [&>svg]:h-[18px] [&>svg]:w-[18px]',
                props.destructive ? 'text-[var(--social-danger)]' : 'text-[var(--social-fg-muted)]'
            )}
        >
            {props.children}
        </span>
    )
}

export function SheetRow(props: {
    label: ReactNode
    value?: ReactNode
    icon?: ReactNode
    onClick?: () => void
    destructive?: boolean
    disabled?: boolean
    chevron?: boolean
}) {
    const content = (
        <>
            {props.icon ? <SheetRowIcon destructive={props.destructive}>{props.icon}</SheetRowIcon> : null}
            <span className={cn('min-w-0 shrink-0 text-body', props.destructive ? 'text-[var(--social-danger)]' : 'text-[var(--social-fg)]')}>
                {props.label}
            </span>
            {/* A value never gets cut: a long one wraps under itself (email, path, model). */}
            {typeof props.value === 'string' ? (
                <FitText kind="value" text={props.value} className="flex-1 text-right text-footnote text-[var(--social-fg-muted)]" />
            ) : (
                <span className="min-w-0 flex-1 break-words text-right text-footnote text-[var(--social-fg-muted)]">
                    {props.value}
                </span>
            )}
            {props.chevron ? (
                <ChevronRightIcon className="h-4 w-4 shrink-0 text-[var(--social-fg-subtle)]" />
            ) : null}
        </>
    )

    const className = 'flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left [&+&]:border-t [&+&]:border-[var(--social-divider)]'

    if (props.onClick) {
        return (
            <button
                type="button"
                onClick={props.onClick}
                disabled={props.disabled}
                className={cn(className, 'social-pressable disabled:opacity-50')}
            >
                {content}
            </button>
        )
    }

    return <div className={className}>{content}</div>
}

/**
 * Choice row with a trailing check mark. Single choice by default: tapping applies the value right
 * away and moves the check mark. `multiple`: a checkbox row, each tap toggles only this row.
 */
export function SheetOption(props: {
    label: ReactNode
    description?: ReactNode
    selected: boolean
    disabled?: boolean
    /** Checkbox row (several rows can be selected) instead of a single-choice radio row. */
    multiple?: boolean
    onSelect: () => void
}) {
    return (
        <button
            type="button"
            role={props.multiple ? 'checkbox' : 'menuitemradio'}
            aria-checked={props.selected}
            disabled={props.disabled}
            onClick={props.onSelect}
            className="social-pressable flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left disabled:opacity-50 [&+&]:border-t [&+&]:border-[var(--social-divider)]"
        >
            <span className="min-w-0 flex-1">
                <span className={cn('block text-body', props.selected ? 'font-semibold text-[var(--social-fg)]' : 'text-[var(--social-fg)]')}>
                    {props.label}
                </span>
                {props.description ? (
                    <span className="mt-1 block text-caption text-[var(--social-fg-muted)]">{props.description}</span>
                ) : null}
            </span>
            <span className={cn('shrink-0 text-[var(--social-fg)] transition-opacity', props.selected ? 'opacity-100' : 'opacity-0')}>
                <CheckIcon className="h-[18px] w-[18px]" />
            </span>
        </button>
    )
}

/** On/off row with a monochrome switch; the whole row is the hit target. */
export function SheetSwitchRow(props: {
    label: ReactNode
    description?: ReactNode
    icon?: ReactNode
    checked: boolean
    disabled?: boolean
    onCheckedChange: (checked: boolean) => void
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={props.checked}
            disabled={props.disabled}
            onClick={() => props.onCheckedChange(!props.checked)}
            className="social-pressable flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left disabled:opacity-50 [&+&]:border-t [&+&]:border-[var(--social-divider)]"
        >
            {props.icon ? <SheetRowIcon>{props.icon}</SheetRowIcon> : null}
            <span className="min-w-0 flex-1">
                <span className="block text-body text-[var(--social-fg)]">{props.label}</span>
                {props.description ? (
                    <span className="mt-1 block text-caption text-[var(--social-fg-muted)]">{props.description}</span>
                ) : null}
            </span>
            <SwitchTrack checked={props.checked} />
        </button>
    )
}
