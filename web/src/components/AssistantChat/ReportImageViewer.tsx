import { useEffect, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon } from '@/components/mobile/icons'

/** One image a report frame asked the app to show: the image, its caption, where it downloads from, and its file name when the address has none. */
export type ReportImage = { src: string; caption: string; download: string; name?: string }
type Request = { items: ReportImage[]; index: number }

const EVENT = 'matemind-report-image'

/**
 * A report frame inside the app is as tall as the report, so a viewer inside it would sit in the middle of the whole
 * report, often off screen. The frame posts the clicked image (report kit, embed mode) and the app shows it here,
 * over the visible screen.
 */
export function openReportImage(request: Request): void {
    window.dispatchEvent(new CustomEvent<Request>(EVENT, { detail: request }))
}

/** Reads a report frame message; returns the request when it is a valid image request. */
export function readReportImageMessage(data: unknown): Request | null {
    const value = data as { type?: unknown; items?: unknown; index?: unknown } | null
    if (!value || value.type !== EVENT || !Array.isArray(value.items)) return null
    const items = value.items
        .filter((item): item is ReportImage => {
            const it = item as Partial<ReportImage> | null
            return !!it && typeof it.src === 'string' && /^https?:/.test(it.src)
        })
        .map((item) => ({
            src: item.src,
            caption: typeof item.caption === 'string' ? item.caption : '',
            download: typeof item.download === 'string' && /^https?:/.test(item.download) ? item.download : item.src
        }))
    if (items.length === 0) return null
    const index = typeof value.index === 'number' && value.index >= 0 && value.index < items.length ? Math.floor(value.index) : 0
    return { items, index }
}

export function ReportImageViewer() {
    const [request, setRequest] = useState<Request | null>(null)
    useEffect(() => {
        const onOpen = (event: Event) => setRequest((event as CustomEvent<Request>).detail)
        window.addEventListener(EVENT, onOpen)
        return () => window.removeEventListener(EVENT, onOpen)
    }, [])
    const count = request?.items.length ?? 0
    const move = (step: number) => setRequest((current) => current ? { ...current, index: (current.index + step + current.items.length) % current.items.length } : current)
    useEffect(() => {
        if (!request) return
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setRequest(null)
            else if (event.key === 'ArrowLeft' && count > 1) move(-1)
            else if (event.key === 'ArrowRight' && count > 1) move(1)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [request, count])
    if (!request) return null
    const image = request.items[request.index]
    const round = 'flex h-11 w-11 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25'
    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="查看图片"
            data-report-image-viewer
            className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-[rgba(10,10,12,.92)] p-4"
            onClick={(event) => { if (event.target === event.currentTarget) setRequest(null) }}
        >
            <img src={image.src} alt={image.caption} className="max-h-[84vh] max-w-[92vw] rounded-lg object-contain" />
            {image.caption ? <div className="mt-3 max-w-[80vw] text-center text-footnote text-white/85">{image.caption}</div> : null}
            <div className="absolute right-4 top-4 flex items-center gap-2 pt-[env(safe-area-inset-top)]">
                <a href={image.download} download={image.name ?? true} className="flex h-11 items-center rounded-full bg-white/15 px-4 text-footnote text-white hover:bg-white/25">下载</a>
                <button type="button" aria-label="关闭" className={round} onClick={() => setRequest(null)}>
                    <CloseIcon className="h-5 w-5" />
                </button>
            </div>
            {count > 1 ? (
                <>
                    <button type="button" aria-label="上一张" className={`${round} absolute left-4 top-1/2 -translate-y-1/2`} onClick={() => move(-1)}>
                        <ChevronLeftIcon className="h-5 w-5" />
                    </button>
                    <button type="button" aria-label="下一张" className={`${round} absolute right-4 top-1/2 -translate-y-1/2`} onClick={() => move(1)}>
                        <ChevronRightIcon className="h-5 w-5" />
                    </button>
                </>
            ) : null}
        </div>
    )
}
