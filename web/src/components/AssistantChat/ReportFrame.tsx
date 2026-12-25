import { useEffect, useMemo, useRef, useState } from 'react'
import { openReportImage, readReportImageMessage } from './ReportImageViewer'

export function currentTheme(): 'dark' | 'light' {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

/** Sizes a report frame to the page inside it: the page posts its height (report kit, embed mode). Also opens the images it posts. */
export function useFrameHeight(frameRef: React.RefObject<HTMLIFrameElement | null>): number {
    const [height, setHeight] = useState(480)
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (!frameRef.current || event.source !== frameRef.current.contentWindow) return
            const data = event.data as { type?: string; h?: number } | null
            if (data?.type === 'matemind-report-height' && typeof data.h === 'number' && data.h > 0) setHeight(Math.ceil(data.h))
            // A clicked image: the app shows it over the visible screen, not in the middle of the tall frame.
            const image = readReportImageMessage(event.data)
            if (image) openReportImage(image)
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [frameRef])
    return height
}

/** A report inside the app (a turn page, the gallery reader): the share page a reader outside sees, without its ground and card. */
export function ReportFrame(props: { token: string; hubUrl: (path: string) => string; className?: string }) {
    const frameRef = useRef<HTMLIFrameElement>(null)
    const height = useFrameHeight(frameRef)
    const src = useMemo(() => props.hubUrl(`/share/r/${encodeURIComponent(props.token)}?embed=1&theme=${currentTheme()}`), [props.token, props.hubUrl])
    return <iframe ref={frameRef} src={src} title="report" loading="lazy" className={props.className ?? 'block w-full border-0 bg-transparent'} style={{ height }} />
}
