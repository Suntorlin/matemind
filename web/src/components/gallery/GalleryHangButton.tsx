import { useNavigate } from '@tanstack/react-router'
import type { ApiClient } from '@/api/client'
import { GalleryIcon } from '@/components/mobile/icons'
import { useGalleryActions, useGalleryToken } from '@/hooks/queries/useGallery'
import { useTranslation } from '@/lib/use-translation'

/**
 * Hangs a chat turn's report in the gallery for the default period. Once it hangs there, the same button opens it
 * on the wall. Text on a computer; the icon alone on a phone.
 */
export function GalleryHangButton(props: { api: ApiClient | null; token: string }) {
    const { t } = useTranslation()
    const navigate = useNavigate()
    const status = useGalleryToken(props.api, props.token)
    const { put } = useGalleryActions(props.api)
    if (!status) return null
    const label = status.inGallery ? t('gallery.chat.onWall') : t('gallery.chat.hang')
    return (
        <button
            type="button"
            disabled={put.isPending}
            onClick={() => {
                if (status.inGallery) navigate({ to: '/gallery/$reportId', params: { reportId: status.reportId } })
                else put.mutate({ reportId: status.reportId, input: {} })
            }}
            aria-label={label}
            title={label}
            className="flex h-11 min-w-11 items-center justify-center gap-1 px-3 text-caption text-[var(--social-fg-muted)] hover:text-[var(--social-fg)] disabled:opacity-50"
        >
            <GalleryIcon filled={status.inGallery} className="h-4 w-4" />
            <span className="hidden [@media(pointer:fine)]:inline">{label}</span>
        </button>
    )
}
