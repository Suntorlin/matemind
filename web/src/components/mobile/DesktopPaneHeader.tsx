import type { ReactNode } from 'react'
import { IconButton } from '@/components/ui/IconButton'
import { PaneTitle } from './PaneTitle'
import { SidebarIcon } from '@/components/mobile/icons'
import { useTranslation } from '@/lib/use-translation'

/**
 * One-line header of a desktop content pane (chat, group, loop): list toggle, avatar,
 * title with a status line, then icon actions on the right. 72px, the height of the list
 * column's `MobilePageHeader`, so the two headers form one band.
 */
export function DesktopPaneHeader(props: {
    avatar?: ReactNode
    title: ReactNode
    /** Shorter forms of a string title, tried when it does not fit on the line. */
    titleCandidates?: ReadonlyArray<string | null | undefined>
    subtitle?: ReactNode
    actions?: ReactNode
    listVisible?: boolean
    onToggleList?: () => void
    onTitleClick?: () => void
    titleLabel?: string
    /** Over a chat: the reading canvas (Spaces 7), so header and thread are one white sheet. */
    reading?: boolean
}) {
    const { t } = useTranslation()
    const toggleLabel = props.listVisible ? t('sessions.sidebar.hideDesktop') : t('sessions.sidebar.showDesktop')
    const identity = (
        <PaneTitle avatar={props.avatar} title={props.title} titleCandidates={props.titleCandidates} subtitle={props.subtitle} />
    )
    return (
        <header className={`relative z-20 flex h-[72px] shrink-0 items-center gap-2 border-b border-[var(--social-border)] ${props.reading ? 'bg-[var(--social-reading)]' : 'bg-[var(--social-canvas)]'} pl-3 pr-4`}>
            {props.onToggleList ? (
                <IconButton size="sm" label={toggleLabel} onClick={props.onToggleList}>
                    <SidebarIcon className="h-[19px] w-[19px]" />
                </IconButton>
            ) : null}
            {props.onTitleClick ? (
                <button
                    type="button"
                    onClick={props.onTitleClick}
                    className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-1 pl-2 pr-2 text-left transition-colors hover:bg-[var(--social-hover)]"
                    title={props.titleLabel}
                >
                    {identity}
                </button>
            ) : (
                <div className="flex min-w-0 flex-1 items-center gap-3 py-1 pl-2 pr-2">
                    {identity}
                </div>
            )}
            {props.actions ? (
                <div className="flex shrink-0 items-center gap-1">
                    {props.actions}
                </div>
            ) : null}
        </header>
    )
}
