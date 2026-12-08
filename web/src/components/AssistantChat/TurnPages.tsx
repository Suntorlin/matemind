import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Swiper, SwiperSlide } from 'swiper/react'
import { ScrollRow } from '@/components/ui/ScrollRow'
import type { Swiper as SwiperInstance } from 'swiper'
import 'swiper/css'
import { createDragDriver, GLIDE_EASE, glideMs } from '@/components/AssistantChat/pagerDrag'
import { createGlassFlip, type GlassFlip } from '@/components/AssistantChat/glass/glassFlip'
import { useGlassFlipPreference } from '@/hooks/useGlassFlipPreference'

import type { ApiClient } from '@/api/client'
import { dedupeAndSortMessages, TurnDetailThread } from '@/components/AssistantChat/BriefTurnList'
import { BottomSheet, SheetOption } from '@/components/mobile/BottomSheet'
import { SubPageHeader } from '@/components/mobile/SubPageHeader'
import { ChevronLeftIcon, FileIcon, QueueListIcon } from '@/components/mobile/icons'
import { DIALOG_INPUT_CLASS } from '@/components/RenameSessionDialog'
import { AutoTextarea } from '@/components/ui/AutoTextarea'
import { Button } from '@/components/ui/button'
import { BriefFullMarkdownContent } from '@/components/AssistantChat/BriefFullMarkdownContent'
import { Spinner } from '@/components/Spinner'
import { composerPadding } from '@/components/AssistantChat/floatingComposer'
import { Chip } from '@/components/ui/Chip'
import { EmptyState } from '@/components/ui/EmptyState'
import { FitText } from '@/components/ui/FitText'
import { cn } from '@/lib/utils'
import { currentTheme, ReportFrame, useFrameHeight } from '@/components/AssistantChat/ReportFrame'
import { GalleryHangButton } from '@/components/gallery/GalleryHangButton'
import { useTranslation } from '@/lib/use-translation'
import type { ConversationTurn, DecryptedMessage, Session } from '@/types/api'

/** A report share link anywhere in a reply: .../share/r/<token>. */
const REPORT_TOKEN = /\/share\/r\/([A-Za-z0-9_-]{16,})/g
/** At most this many turn dots; with more turns the dots follow the current one. */
const MAX_DOTS = 9

/** The report tokens of one turn, in the order the reply names them, without repeats. */
export function reportTokensOf(text: string | null | undefined): string[] {
    const found: string[] = []
    for (const match of (text ?? '').matchAll(REPORT_TOKEN)) {
        const token = match[1]!
        if (!found.includes(token)) found.push(token)
    }
    return found
}

/** The question as the reader wrote it: attached file paths (@/path lines) become a count. */
export function splitQuestion(text: string | null | undefined): { text: string; files: number } {
    const lines = (text ?? '').split('\n')
    const kept = lines.filter((line) => !/^@\S+$/.test(line.trim()))
    return { text: kept.join('\n').trim(), files: lines.length - kept.length }
}

/**
 * A turn stays "open" until the next question arrives, so the last turn of every idle session is open.
 * It is running only while it is the last turn and the agent is working.
 */
/** How long a new turn without any reply counts as starting: the agent may need a moment to wake and think. */
const STARTING_MS = 2 * 60_000

export function isTurnRunning(turn: ConversationTurn, index: number, total: number, thinking: boolean, now: number = Date.now()): boolean {
    if (turn.status !== 'open' || index !== total - 1) return false
    if (thinking) return true
    // Just sent: the session has not reported thinking yet. Show it as running, not as "这一轮没有回复".
    return !turn.assistantPreview && now - turn.createdAt < STARTING_MS
}

/** Sideways wheel travel (px) that flips one page. */
const SWIPE_FLIP = 40
/** Quiet time (ms) that ends one swipe: the momentum after a flip must not flip again. */
const SWIPE_QUIET = 250


/** Arrow keys flip pages unless the reader is typing or holds a modifier. */
export function flipForKey(event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, typing: boolean): -1 | 0 | 1 {
    if (typing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0
    if (event.key === 'ArrowLeft') return -1
    if (event.key === 'ArrowRight') return 1
    return 0
}

function isTyping(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null
    if (!el || typeof el.closest !== 'function') return false
    return Boolean(el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]'))
}

/**
 * The turn's own reports: the ones it created or updated among the links its reply names (the hub works
 * that out). A reply that only names an older report again has none, and its page shows the reply.
 * Turns from an older hub carry no list; then every report the reply names counts, as before.
 */
export function turnReportTokens(turn: Pick<ConversationTurn, 'assistantPreview' | 'reportTokens'>): string[] {
    return turn.reportTokens ?? reportTokensOf(turn.assistantPreview)
}

/**
 * The report a page shows: the one the reader picked, else the last one the reply names (earlier links are
 * usually reports it quotes back).
 */
export function shownReport(tokens: string[], picked: number | undefined): { index: number; token: string } | null {
    if (tokens.length === 0) return null
    const index = picked !== undefined && picked >= 0 && picked < tokens.length ? picked : tokens.length - 1
    return { index, token: tokens[index]! }
}

/** Which turn dots to draw: all of them, or a window of MAX_DOTS around the current turn. */
export function dotWindow(total: number, current: number): { start: number; end: number } {
    if (total <= MAX_DOTS) return { start: 0, end: total }
    const half = Math.floor(MAX_DOTS / 2)
    const start = Math.max(0, Math.min(total - MAX_DOTS, current - half))
    return { start, end: start + MAX_DOTS }
}

function clock(ms: number, locale: string): string {
    return new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })
}

type T = (key: string, params?: Record<string, string | number>) => string

/** A note the reader is writing on a report block; the frame that asked gets the answer. */
type NoteDraft = { source: Window; cid: string; label: string; quote: string; text: string; id: string | null }
/** What a report frame holds: its notes and picked decisions, and all of them as one message. */
type FrameNotes = { source: Window; count: number; picked: number; decisions: number; text: string }
/** The parts of a report (its h2s) and where each starts inside the report frame. */
type TocItem = { id: string; title: string; top: number }

/** The part being read: the last one whose heading is at or above the reading line. */
export function currentPart(items: TocItem[], readingLine: number): number {
    let found = -1
    items.forEach((item, index) => { if (item.top <= readingLine) found = index })
    return found
}

function post(target: Window, message: Record<string, unknown>) {
    try { target.postMessage(message, '*') } catch { /* the frame is gone */ }
}

function duration(ms: number, t: T): string {
    const seconds = Math.max(0, Math.round(ms / 1000))
    if (seconds < 60) return t('turnPages.seconds', { n: seconds })
    const minutes = Math.round(seconds / 60)
    if (minutes < 60) return t('turnPages.minutes', { n: minutes })
    return t('turnPages.hours', { n: Math.round(minutes / 6) / 10 })
}

/**
 * A turn that ended without a report still ends on a report page: the hub lays its reply out with the
 * report kit. The frame is sandboxed without same-origin, so the reply's markdown cannot reach the app.
 */
function ReplyFrame(props: { markdown: string; hubUrl: (path: string) => string }) {
    const frameRef = useRef<HTMLIFrameElement>(null)
    const height = useFrameHeight(frameRef)
    const { t } = useTranslation()
    const [html, setHtml] = useState<string | null>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        let alive = true
        setFailed(false)
        void fetch(props.hubUrl('/share/r/_kit/render'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ markdown: props.markdown, theme: currentTheme() })
        }).then(async (r) => {
            if (!r.ok) throw new Error(String(r.status))
            const text = await r.text()
            if (alive) setHtml(text)
        }).catch(() => { if (alive) setFailed(true) })
        return () => { alive = false }
    }, [props.markdown, props.hubUrl])
    if (failed) return <div className="px-4 pb-6"><BriefFullMarkdownContent content={props.markdown} /><div className="mt-2 text-caption text-[var(--social-fg-muted)]">{t('turnPages.replyPlain')}</div></div>
    if (html === null) return <div className="flex justify-center py-6"><Spinner size="sm" label={null} /></div>
    return (
        <iframe
            ref={frameRef}
            srcDoc={html}
            title="reply"
            data-trusted="reply"
            sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
            className="block w-full border-0 bg-transparent"
            style={{ height }}
        />
    )
}

function TurnPage(props: { turn: ConversationTurn; running: boolean; picked: number | undefined; onPick: (index: number) => void; onOpenProcess: () => void; hubUrl: (path: string) => string }) {
    const { t, locale } = useTranslation()
    const { turn } = props
    const tokens = useMemo(() => turnReportTokens(turn), [turn])
    // The last link a reply names is the report it delivers; earlier ones are usually links it quotes back.
    const shown = shownReport(tokens, props.picked)
    const running = props.running
    const token = shown?.token
    const question = useMemo(() => splitQuestion(turn.userPreview), [turn.userPreview])
    const meta = [
        clock(turn.createdAt, locale),
        running ? null : t('turnPages.took', { time: duration(turn.updatedAt - turn.createdAt, t) }),
        question.files > 0 ? t('turnPages.files', { n: question.files }) : null
    ].filter(Boolean).join(' · ')

    return (
        <div className="mx-auto w-full max-w-content pb-6">
            {/* The question and one line of facts; the report under it is the page. */}
            <div className="px-4 pb-4 pt-3">
                <FitText kind="title" lines={3} text={question.text || t('turnPages.noQuestion')} className="text-headline leading-6 text-[var(--social-fg)]" />
                <div className="mt-1 flex flex-wrap items-baseline gap-x-3 text-caption text-[var(--social-fg-muted)]">
                    <button
                        type="button"
                        onClick={props.onOpenProcess}
                        className="relative text-left after:absolute after:-inset-y-3 after:inset-x-0 after:content-['']"
                    >
                        {meta} · {t('turnPages.process')} ›
                    </button>
                </div>
                {tokens.length > 1 && !running ? (
                    <ScrollRow className="mt-3 gap-2">
                        {tokens.map((tok, index) => (
                            <Chip key={tok} selected={index === shown?.index} onClick={() => props.onPick(index)}>
                                {t('turnPages.report', { n: index + 1 })}
                            </Chip>
                        ))}
                    </ScrollRow>
                ) : null}
            </div>
            {running ? (
                <div className="mx-4 flex items-center gap-3 rounded-2xl bg-[var(--social-muted)] px-4 py-3">
                    <Spinner size="sm" label={null} />
                    <div className="min-w-0 flex-1">
                        <div className="text-body text-[var(--social-fg)]">{t('turnPages.generating')}</div>
                        {turn.assistantPreview ? (
                            <FitText kind="preview" lines={1} text={turn.assistantPreview} className="text-footnote text-[var(--social-fg-muted)]" />
                        ) : null}
                    </div>
                </div>
            ) : token ? (
                <ReportFrame key={token} token={token} hubUrl={props.hubUrl} />
            ) : turn.assistantPreview ? (
                <>
                    {turn.assistantPreview.startsWith('…') ? (
                        <div className="px-4 pb-2 text-caption text-[var(--social-fg-muted)]">{t('turnPages.replyCut')}</div>
                    ) : null}
                    <ReplyFrame markdown={turn.assistantPreview} hubUrl={props.hubUrl} />
                </>
            ) : (
                <div className="px-4 text-footnote text-[var(--social-fg-muted)]">{t('turnPages.noReply')}</div>
            )}
        </div>
    )
}

const PROCESS_PAGE_LIMIT = 120

/** Every step of one turn, as 简报's "查看详情" shows it, over the whole screen. */
function TurnProcess(props: { api: ApiClient; session: Session; turn: ConversationTurn; position: number; onClose: () => void }) {
    const { t } = useTranslation()
    const [messages, setMessages] = useState<DecryptedMessage[]>([])
    const [loading, setLoading] = useState(true)
    const [loadingMore, setLoadingMore] = useState(false)
    const [before, setBefore] = useState<number | null>(null)
    const [hasMore, setHasMore] = useState(false)

    const load = useCallback(async (beforeSeq: number | null) => {
        const response = await props.api.getConversationTurnMessages(props.session.id, props.turn.id, { limit: PROCESS_PAGE_LIMIT, beforeSeq })
        setMessages((prev) => dedupeAndSortMessages([...response.messages, ...prev]))
        setBefore(response.page.nextBeforeSeq)
        setHasMore(response.page.hasMore)
    }, [props.api, props.session.id, props.turn.id])

    useEffect(() => { void load(null).finally(() => setLoading(false)) }, [load])

    return (
        <div className="fixed inset-0 z-50 flex flex-col bg-[var(--social-surface)]">
            <SubPageHeader onBack={props.onClose} title={t('turnPages.processTitle', { n: props.position })} />
            <div className="flex min-h-0 flex-1 flex-col">
                <TurnDetailThread
                    api={props.api}
                    session={props.session}
                    messages={messages}
                    hasMoreMessages={hasMore}
                    isLoadingMessages={loading}
                    isLoadingMoreMessages={loadingMore}
                    onLoadMore={async () => { setLoadingMore(true); try { await load(before) } finally { setLoadingMore(false) } }}
                    density="comfortable"
                />
            </div>
        </div>
    )
}

/** One dot per turn; the current turn is a wider pill. Tapping the row opens the turn list. */
function TurnDots(props: { turns: ConversationTurn[]; current: number; thinking: boolean; onOpen: () => void; onStep: (step: -1 | 1) => void; contents?: { part: number; total: number; onOpen: () => void }; reportHref?: string; hang?: ReactNode }) {
    const { t } = useTranslation()
    const { start, end } = dotWindow(props.turns.length, props.current)
    // A mouse cannot swipe: with a fine pointer, arrows beside the dots flip pages.
    const stepClass = 'hidden h-8 w-8 items-center justify-center rounded-full text-[var(--social-fg-muted)] hover:bg-[var(--social-muted)] hover:text-[var(--social-fg)] disabled:pointer-events-none disabled:opacity-30 [@media(pointer:fine)]:flex'
    return (
        <div className="grid h-11 shrink-0 grid-cols-[1fr_auto_1fr] items-center">
        <span />
        <div className="flex items-center">
        <button
            type="button"
            onClick={() => props.onStep(-1)}
            disabled={props.current <= 0}
            aria-label={t('turnPages.previous')}
            title={t('turnPages.previous')}
            className={stepClass}
        >
            <ChevronLeftIcon className="h-4 w-4" />
        </button>
        <button
            type="button"
            onClick={props.onOpen}
            aria-label={t('mobile.chat.turns')}
            className="flex h-11 items-center justify-center gap-2 px-2"
        >
            <span className="flex items-center gap-1 [@media(pointer:fine)]:hidden">
                {props.turns.slice(start, end).map((turn, offset) => {
                    const index = start + offset
                    const edge = props.turns.length > MAX_DOTS && ((offset === 0 && start > 0) || (offset === end - start - 1 && end < props.turns.length))
                    return (
                        <span
                            key={turn.id}
                            className={cn(
                                'h-1.5 rounded-full transition-[width,background-color] duration-200',
                                index === props.current ? 'w-4 bg-[var(--social-fg)]' : 'w-1.5 bg-[var(--social-border)]',
                                isTurnRunning(turn, index, props.turns.length, props.thinking) && index !== props.current && 'animate-pulse bg-[var(--social-badge)]',
                                edge && 'scale-75'
                            )}
                        />
                    )
                })}
            </span>
            <span className="text-caption text-[var(--social-fg-muted)] [@media(pointer:fine)]:hidden">{props.current + 1}/{props.turns.length}</span>
            {/* A computer gets words, not phone dots: 第 n / N 轮, a click opens the turn list. */}
            <span className="hidden min-w-24 text-center text-footnote text-[var(--social-fg)] [@media(pointer:fine)]:inline">
                {t('turnPages.counter', { n: props.current + 1, total: props.turns.length })} ▾
            </span>
        </button>
        <button
            type="button"
            onClick={() => props.onStep(1)}
            disabled={props.current >= props.turns.length - 1}
            aria-label={t('turnPages.next')}
            title={t('turnPages.next')}
            className={stepClass}
        >
            <ChevronLeftIcon className="h-4 w-4 rotate-180" />
        </button>
        </div>
        <div className="flex items-center justify-self-end">
        {props.contents ? (
            <button
                type="button"
                onClick={props.contents.onOpen}
                aria-label={t('turnPages.contents')}
                className="flex h-11 items-center gap-1 px-4 text-caption text-[var(--social-fg-muted)]"
            >
                <QueueListIcon className="h-4 w-4" />
                <span>{t('turnPages.contents')} {props.contents.part > 0 ? `${props.contents.part}/${props.contents.total}` : props.contents.total}</span>
            </button>
        ) : null}
        {props.reportHref ? (
            // A computer reads the full report page in a browser tab: wider text, contents on the side, notes.
            <a
                href={props.reportHref}
                target="_blank"
                rel="noopener noreferrer"
                title={t('turnPages.openTab')}
                className="hidden h-11 items-center gap-1 px-4 text-caption text-[var(--social-fg-muted)] hover:text-[var(--social-fg)] [@media(pointer:fine)]:flex"
            >
                <span>{t('turnPages.openTab')}</span>
                <span aria-hidden>↗</span>
            </a>
        ) : null}
        {props.hang}
        </div>
        </div>
    )
}

/**
 * "一问一页": one page per turn, the question on top and the turn's report under it. Swipe sideways
 * between turns; the dots (or the header button) open the turn list.
 */
/** A page flip from a key or a button; drags and swipes glide for a time that matches their speed. */
const FLIP_MS = 380
/** A trackpad drag that has not decided to flip ends (and springs back) when no wheel event came for this long. */
const WHEEL_IDLE_MS = 120
/** After a trackpad flip, its inertia keeps sending events; they are ignored until the wheel is quiet this long. */
const WHEEL_QUIET_MS = 160
/** Neighbour pages fade to this opacity at one page away, so the strip between two pages reads as motion, not a gap. */
const NEIGHBOUR_OPACITY = 0.4

function prefersReducedMotion(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function TurnPages(props: {
    turns: ConversationTurn[]
    isLoading: boolean
    hasMore: boolean
    isLoadingMore: boolean
    onLoadMoreTurns: () => Promise<void> | void
    listOpen: boolean
    onListOpenChange: (open: boolean) => void
    api: ApiClient | null
    session: Session
    /** The agent is working now: only then is the last turn still being written. */
    thinking: boolean
    /** Sends the notes and picks of one report as one message. Resolves false when it was not sent. */
    onSendNotes: (text: string) => Promise<boolean> | boolean
}) {
    const { t, locale } = useTranslation()
    const { turns } = props
    const pagerRef = useRef<HTMLDivElement>(null)
    const [current, setCurrent] = useState(Math.max(0, turns.length - 1))
    const [onlyReports, setOnlyReports] = useState(false)
    const lastCountRef = useRef(0)
    // Programmatic scrolls (opening on the newest turn) must not count as the reader reaching the first page.
    const readyRef = useRef(false)
    const [noteDraft, setNoteDraft] = useState<NoteDraft | null>(null)
    const [notesByTurn, setNotesByTurn] = useState<Record<string, FrameNotes>>({})
    const [sending, setSending] = useState(false)
    const [tocByTurn, setTocByTurn] = useState<Record<string, TocItem[]>>({})
    const [tocOpen, setTocOpen] = useState(false)
    const [readTop, setReadTop] = useState(0)
    const [processIndex, setProcessIndex] = useState<number | null>(null)
    // The report the reader picked on a page with several; the page shows the last one until then.
    const [pickedByTurn, setPickedByTurn] = useState<Record<string, number>>({})
    const hubUrl = useCallback((path: string) => props.api?.hubUrl(path) ?? path, [props.api])
    const hubOrigin = useMemo(() => new URL(hubUrl('/'), window.location.href).origin, [hubUrl])
    const sendRef = useRef(props.onSendNotes)
    sendRef.current = props.onSendNotes

    // Swiper owns the page strip: touch drag with velocity, edge resistance, interruptible glides. The
    // counter follows the target page at once and never the page a glide passes over.
    const [swiper, setSwiper] = useState<SwiperInstance | null>(null)
    // 液态玻璃翻页 (Settings, off by default): the glass controller owns gestures and glides while it is on.
    const { glassFlip } = useGlassFlipPreference()
    const [glass, setGlass] = useState<GlassFlip | null>(null)
    const glassRef = useRef<GlassFlip | null>(null)
    glassRef.current = glass
    const goTo = useCallback((index: number, smooth: boolean, ms: number = FLIP_MS) => {
        const next = Math.max(0, Math.min(turns.length - 1, index))
        setCurrent(next)
        const flip = glassRef.current
        if (flip) {
            flip.setCount(turns.length)
            flip.goTo(next, smooth && !prefersReducedMotion())
            return
        }
        swiper?.slideTo(next, smooth && !prefersReducedMotion() ? ms : 0)
    }, [turns.length, swiper])
    /** After a drag: the glide time follows the release speed and the distance still to go. */
    const glideTo = useCallback((index: number, velocity: number) => {
        if (!swiper) return
        const next = Math.max(0, Math.min(turns.length - 1, index))
        const remaining = Math.abs(-(swiper.slidesGrid[next] ?? 0) - swiper.translate)
        goTo(next, true, glideMs(remaining, velocity))
    }, [swiper, turns.length, goTo])

    // Flip by step from the page the reader is on; key and wheel listeners read it through a ref.
    const currentRef = useRef(current)
    currentRef.current = current
    const overlayOpen = noteDraft !== null || props.listOpen || tocOpen || processIndex !== null
    const overlayRef = useRef(overlayOpen)
    overlayRef.current = overlayOpen
    const step = useCallback((delta: -1 | 0 | 1) => {
        if (delta === 0 || overlayRef.current) return false
        if (glassRef.current) {
            glassRef.current.key(delta)
            return true
        }
        goTo(currentRef.current + delta, true)
        return true
    }, [goTo])

    // On a computer: ← and → flip pages.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return
            if (step(flipForKey(event, isTyping(event.target)))) event.preventDefault()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [step])

    // Open on the newest turn; follow a new turn when the reader is on the newest one.
    useEffect(() => {
        const previous = lastCountRef.current
        lastCountRef.current = turns.length
        if (turns.length === 0) return
        if (previous === 0) {
            goTo(turns.length - 1, false)
            requestAnimationFrame(() => requestAnimationFrame(() => { readyRef.current = true }))
        } else if (current >= previous - 1) goTo(turns.length - 1, true)
        else if (turns.length > previous) goTo(current + (turns.length - previous), false) // older turns loaded in front
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [turns.length])

    const onSlideChange = useCallback((instance: SwiperInstance) => {
        const index = instance.activeIndex
        setCurrent(index)
        if (readyRef.current && index === 0 && props.hasMore && !props.isLoadingMore) void props.onLoadMoreTurns()
    }, [props])

    // Trackpad swipes and swipes forwarded by a report frame move the strip 1:1, then flip or spring back.
    const driver = useMemo(() => swiper ? createDragDriver({
        getTranslate: () => swiper.translate,
        setTranslate: (x) => { swiper.setTransition(0); swiper.setTranslate(x) },
        // Swiper's names run the other way: its min is the first page (0), its max the last.
        minTranslate: () => swiper.maxTranslate(),
        maxTranslate: () => swiper.minTranslate(),
        width: () => swiper.width
    }, (direction, velocity) => glideTo(currentRef.current + direction, velocity)) : null, [swiper, glideTo])
    // A trackpad never says when the fingers lift: its inertia goes on sending smaller and smaller events.
    // So the drag commits the moment it is far or fast enough, and the inertia after it is ignored; it no
    // longer leaves the strip hanging between two pages while the inertia dies out.
    const wheelRef = useRef<{ idle: number; quiet: number; tail: boolean; lastDx: number }>({ idle: 0, quiet: 0, tail: false, lastDx: 0 })
    // `timeStamp`: event.timeStamp of a wheel on the pages. The glass engine judges lift and inertia on it, so
    // events that a busy main thread delivers late in a burst still read as one swipe. A frame's forwarded
    // wheel has no time stamp on this page's clock (the frame's clock starts elsewhere): the time of the call.
    const feedWheel = useCallback((dx: number, timeStamp?: number) => {
        if (overlayRef.current) return
        if (glassRef.current) {
            glassRef.current.wheel(dx, timeStamp)
            return
        }
        if (!driver) return
        const wheel = wheelRef.current
        const quietLater = () => {
            window.clearTimeout(wheel.quiet)
            wheel.quiet = window.setTimeout(() => { wheel.tail = false }, WHEEL_QUIET_MS)
        }
        if (wheel.tail) {
            // Inertia only slows down; a sharply bigger event is a new swipe.
            const newSwipe = Math.abs(dx) > Math.max(4, Math.abs(wheel.lastDx) * 1.5)
            wheel.lastDx = dx
            if (!newSwipe) { quietLater(); return }
            wheel.tail = false
        }
        wheel.lastDx = dx
        driver.move(-dx)
        window.clearTimeout(wheel.idle)
        if (driver.decision() !== 0) {
            driver.end()
            wheel.tail = true
            quietLater()
            return
        }
        wheel.idle = window.setTimeout(() => driver.end(), WHEEL_IDLE_MS)
    }, [driver])
    // A finger on the pages: Swiper decides where to go; we only set how long the glide takes.
    const touchSampleRef = useRef<Array<{ t: number; x: number }>>([])
    const onSliderMove = useCallback((instance: SwiperInstance) => {
        const samples = touchSampleRef.current
        samples.push({ t: performance.now(), x: instance.translate })
        if (samples.length > 4) samples.shift()
    }, [])
    const onTouchEnd = useCallback((instance: SwiperInstance) => {
        const samples = touchSampleRef.current
        touchSampleRef.current = []
        const first = samples[0]
        const last = samples[samples.length - 1]
        const fresh = last && performance.now() - last.t < 100
        const velocity = first && last && fresh && last.t > first.t ? ((last.x - first.x) / (last.t - first.t)) * 1000 : 0
        const moved = Math.abs(instance.touches.diff ?? 0)
        // Past a third of the page (or flicked) it flips: the rest of the page is left to go; else it springs back.
        const flips = moved >= instance.width * 0.3 || Math.abs(velocity) >= 450
        instance.params.speed = prefersReducedMotion() ? 0 : glideMs(flips ? instance.width - moved : moved, velocity)
    }, [])
    // Neighbour pages fade with their distance from the middle, and fade on the glide's clock.
    const onProgress = useCallback((instance: SwiperInstance) => {
        for (const slide of instance.slides) {
            const progress = Math.min(1, Math.abs((slide as HTMLElement & { progress?: number }).progress ?? 0))
            slide.style.opacity = String(1 - progress * (1 - NEIGHBOUR_OPACITY))
        }
    }, [])
    const onSetTransition = useCallback((instance: SwiperInstance, duration: number) => {
        for (const slide of instance.slides) slide.style.transition = `opacity ${duration}ms ${GLIDE_EASE}`
    }, [])
    // Sideways two-finger swipes over the pages (not over a frame): take them before the browser turns
    // them into Back / Forward.
    useEffect(() => {
        const pager = pagerRef.current
        if (!pager) return
        const onWheel = (event: WheelEvent) => {
            if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
            event.preventDefault()
            feedWheel(event.deltaX, event.timeStamp)
        }
        pager.addEventListener('wheel', onWheel, { passive: false })
        return () => pager.removeEventListener('wheel', onWheel)
    }, [feedWheel])
    const touchRef = useRef<number | null>(null)

    // The glass controller lives while the setting is on: one canvas over the pager, gestures in its engine.
    const turnCount = turns.length
    const turnCountRef = useRef(turnCount)
    turnCountRef.current = turnCount
    useEffect(() => {
        const host = pagerRef.current
        if (!glassFlip || !swiper || !host) return
        let flip: GlassFlip | null = null
        try {
            flip = createGlassFlip({
                host,
                strip: swiper,
                count: turnCountRef.current,
                sectionOf: (index) => host.querySelector<HTMLElement>(`[data-turn-index="${index}"]`),
                onTarget: (index) => setCurrent(index),
                reducedMotion: prefersReducedMotion()
            })
        } catch {
            flip = null
        }
        setGlass(flip)
        return () => {
            flip?.dispose()
            setGlass(null)
        }
    }, [glassFlip, swiper])
    useEffect(() => { glass?.setCount(turnCount) }, [glass, turnCount])
    // A finger on the pages, with the setting on: the engine locks the axis, a vertical move stays a scroll.
    useEffect(() => {
        const host = pagerRef.current
        if (!glass || !host) return
        let active = false
        const onStart = (event: TouchEvent) => {
            active = event.touches.length === 1 && !overlayRef.current && glass.touchStart(event.touches[0]!.clientX, event.touches[0]!.clientY)
        }
        const onMove = (event: TouchEvent) => {
            if (!active || event.touches.length !== 1) return
            const result = glass.touchMove(event.touches[0]!.clientX, event.touches[0]!.clientY)
            if (result === 'horizontal' && event.cancelable) event.preventDefault()
            if (result === 'vertical' || result === 'none') active = false
        }
        const onEnd = () => {
            if (!active) return
            active = false
            glass.touchEnd()
        }
        host.addEventListener('touchstart', onStart, { passive: true })
        host.addEventListener('touchmove', onMove, { passive: false })
        host.addEventListener('touchend', onEnd)
        host.addEventListener('touchcancel', onEnd)
        return () => {
            host.removeEventListener('touchstart', onStart)
            host.removeEventListener('touchmove', onMove)
            host.removeEventListener('touchend', onEnd)
            host.removeEventListener('touchcancel', onEnd)
        }
    }, [glass])

    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            const data = event.data as Record<string, unknown> | null
            if (!data || typeof data.type !== 'string' || !event.source) return
            const frame = Array.from(document.querySelectorAll('iframe')).find((f) => f.contentWindow === event.source)
            const section = frame?.closest<HTMLElement>('[data-turn-id]')
            if (!frame || !section) return
            const turnId = section.dataset.turnId ?? ''
            const source = event.source as Window
            const trusted = frame.dataset.trusted === 'reply' || event.origin === hubOrigin
            // A report frame takes the wheel and the keys while the pointer or focus is in it; it passes on
            // sideways swipes and ← → so they flip pages as they do outside the frame. Only the open page counts.
            if (data.type === 'matemind-report-wheel' || data.type === 'matemind-report-key' || data.type === 'matemind-report-touch') {
                if (section.dataset.turnIndex !== String(currentRef.current)) return
                if (data.type === 'matemind-report-wheel') feedWheel(Number(data.dx) || 0)
                else if (data.type === 'matemind-report-touch') {
                    // Screen coordinates: the frame moves with the strip, so its own coordinates would feed back.
                    const x = Number(data.x)
                    const flip = glassRef.current
                    if (flip) {
                        // The frame already locked the swipe sideways: hand it to the glass gesture engine.
                        if (data.phase === 'start' && Number.isFinite(x)) { touchRef.current = x; flip.touchStart(x, 0) }
                        else if (data.phase === 'move' && Number.isFinite(x) && touchRef.current !== null) flip.touchMove(x, 0)
                        else if (data.phase === 'end') { touchRef.current = null; flip.touchEnd() }
                    } else if (data.phase === 'start' && Number.isFinite(x)) { touchRef.current = x; driver?.begin() }
                    else if (data.phase === 'move' && Number.isFinite(x) && touchRef.current !== null) { driver?.move(x - touchRef.current); touchRef.current = x }
                    else if (data.phase === 'end') { touchRef.current = null; driver?.end() }
                } else step(data.key === 'ArrowLeft' ? -1 : data.key === 'ArrowRight' ? 1 : 0)
                return
            }
            if (data.type === 'matemind-report-toc' && Array.isArray(data.items)) {
                const items = (data.items as Array<Record<string, unknown>>).map((item) => ({ id: String(item.id ?? ''), title: String(item.title ?? ''), top: Number(item.top) || 0 }))
                setTocByTurn((prev) => ({ ...prev, [turnId]: items }))
                return
            }
            if (!trusted) return
            if (data.type === 'matemind-report-send' && typeof data.text === 'string') {
                // 确认发送 under the decisions: send the picks and notes now, then clear them in the report.
                void Promise.resolve(sendRef.current(data.text)).then((sent) => { if (sent) post(source, { type: 'matemind-report-notes-clear' }) })
            } else if (data.type === 'matemind-report-note-request') {
                // Tell the page the app writes the note; without this answer it opens its own box.
                post(source, { type: 'matemind-report-note-ack' })
                setNoteDraft({
                    source,
                    cid: String(data.cid ?? ''),
                    label: String(data.label ?? ''),
                    quote: String(data.quote ?? ''),
                    text: String(data.text ?? ''),
                    id: typeof data.id === 'string' ? data.id : null
                })
            } else if (data.type === 'matemind-report-notes') {
                setNotesByTurn((prev) => ({
                    ...prev,
                    [turnId]: { source, count: Number(data.count) || 0, picked: Number(data.picked) || 0, decisions: Number(data.decisions) || 0, text: String(data.text ?? '') }
                }))
            }
        }
        window.addEventListener('message', onMessage)
        return () => window.removeEventListener('message', onMessage)
    }, [hubOrigin, step, feedWheel, driver])

    const currentId = turns[current]?.id ?? ''
    const pageNotes = notesByTurn[currentId]
    const pageToc = tocByTurn[currentId]
    const currentSection = () => pagerRef.current?.querySelector<HTMLElement>(`[data-turn-index="${current}"]`) ?? null
    const frameTop = () => currentSection()?.querySelector('iframe')?.offsetTop ?? 0
    const part = pageToc ? currentPart(pageToc, readTop - frameTop() + 64) : -1
    const goToPart = (item: TocItem) => {
        const section = currentSection()
        if (!section) return
        setTocOpen(false)
        section.scrollTo({ top: frameTop() + item.top - 8, behavior: 'smooth' })
    }
    const currentTurn = turns[current]
    const currentReport = currentTurn && !isTurnRunning(currentTurn, current, turns.length, props.thinking)
        ? shownReport(turnReportTokens(currentTurn), pickedByTurn[currentTurn.id])
        : null
    const hasNotes = Boolean(pageNotes && (pageNotes.count > 0 || pageNotes.picked > 0))
    const sendNotes = async () => {
        if (!pageNotes || sending) return
        setSending(true)
        try {
            const sent = await Promise.resolve(props.onSendNotes(pageNotes.text))
            if (sent) post(pageNotes.source, { type: 'matemind-report-notes-clear' })
        } finally {
            setSending(false)
        }
    }

    if (props.isLoading && turns.length === 0) {
        return <div className="flex flex-1 items-center justify-center"><Spinner size="md" label={null} /></div>
    }
    if (turns.length === 0) {
        return <EmptyState variant="page" title={t('turnPages.empty')} />
    }

    const listed = turns
        .map((turn, index) => ({ turn, index }))
        .filter(({ turn }) => !onlyReports || turnReportTokens(turn).length > 0)
        .reverse()
    const reportCount = turns.filter((turn) => turnReportTokens(turn).length > 0).length

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <TurnDots
                turns={turns}
                current={current}
                thinking={props.thinking}
                onOpen={() => props.onListOpenChange(true)}
                onStep={(step) => goTo(current + step, true)}
                reportHref={currentReport ? hubUrl(`/share/r/${encodeURIComponent(currentReport.token)}`) : undefined}
                hang={currentReport ? <GalleryHangButton api={props.api} token={currentReport.token} /> : undefined}
                contents={pageToc && pageToc.length > 0 ? { part: part + 1, total: pageToc.length, onOpen: () => setTocOpen(true) } : undefined}
            />
            <div ref={pagerRef} className="flex min-h-0 flex-1">
                <Swiper
                    className="h-full w-full"
                    style={{ '--swiper-wrapper-transition-timing-function': GLIDE_EASE } as React.CSSProperties}
                    initialSlide={Math.max(0, turns.length - 1)}
                    speed={FLIP_MS}
                    threshold={0}
                    touchAngle={35}
                    resistanceRatio={0.6}
                    longSwipesRatio={0.3}
                    // A mouse selects text; it does not drag pages (keys, buttons and the trackpad flip).
                    simulateTouch={false}
                    // With 液态玻璃翻页 on, the glass engine takes the touches instead.
                    allowTouchMove={!glassFlip}
                    // Do not cancel touchstart: that would also stop a page from scrolling up and down.
                    touchStartPreventDefault={false}
                    watchSlidesProgress
                    onSwiper={setSwiper}
                    onSlideChange={onSlideChange}
                    onSliderMove={onSliderMove}
                    onTouchEnd={onTouchEnd}
                    onProgress={onProgress}
                    onSetTransition={onSetTransition}
                >
                    {turns.map((turn, index) => (
                        <SwiperSlide key={turn.id} className="!h-full">
                            <section
                                data-turn-index={index}
                                data-turn-id={turn.id}
                                aria-label={t('turnPages.pageLabel', { n: index + 1 })}
                                onScroll={(event) => { if (index === current) setReadTop(event.currentTarget.scrollTop) }}
                                className={`relative h-full w-full overflow-y-auto overscroll-y-contain ${hasNotes ? '' : 'social-composer-edge'}`}
                                style={hasNotes ? undefined : composerPadding()}
                            >
                                {Math.abs(index - current) <= 1 || (notesByTurn[turn.id]?.count ?? 0) > 0 || (notesByTurn[turn.id]?.picked ?? 0) > 0
                                    ? <TurnPage turn={turn} running={isTurnRunning(turn, index, turns.length, props.thinking)} picked={pickedByTurn[turn.id]} onPick={(pick) => setPickedByTurn((prev) => ({ ...prev, [turn.id]: pick }))} onOpenProcess={() => setProcessIndex(index)} hubUrl={hubUrl} />
                                    : null}
                            </section>
                        </SwiperSlide>
                    ))}
                </Swiper>
            </div>

            {hasNotes && pageNotes ? (
                <div className="flex shrink-0 items-center gap-2 border-t border-[var(--social-divider)] px-4 py-2" style={{ marginBottom: 'var(--composer-h, 0px)' }}>
                    <span className="min-w-0 flex-1 text-footnote text-[var(--social-fg-muted)]">
                        {pageNotes.decisions > 0
                            ? t('turnPages.notesWithPicks', { count: pageNotes.count, picked: pageNotes.picked, decisions: pageNotes.decisions })
                            : t('turnPages.notes', { count: pageNotes.count })}
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => post(pageNotes.source, { type: 'matemind-report-notes-clear' })}>
                        {t('turnPages.notesClear')}
                    </Button>
                    <Button size="sm" disabled={sending} onClick={() => void sendNotes()}>
                        {t('turnPages.notesSend')}
                    </Button>
                </div>
            ) : null}

            <BottomSheet open={noteDraft !== null} onOpenChange={(open) => { if (!open) setNoteDraft(null) }} title={t('turnPages.noteTitle')}>
                {noteDraft ? (
                    <div className="px-4 pb-4">
                        {noteDraft.label ? <div className="pb-2 text-caption text-[var(--social-fg-muted)]">{noteDraft.label}</div> : null}
                        {noteDraft.quote ? (
                            <div className="mb-3 rounded-xl bg-[var(--social-muted)] px-3 py-2 text-footnote text-[var(--social-fg)]">「{noteDraft.quote}」</div>
                        ) : null}
                        <AutoTextarea
                            autoFocus
                            minRows={3}
                            value={noteDraft.text}
                            placeholder={t('turnPages.notePlaceholder')}
                            onChange={(event) => setNoteDraft({ ...noteDraft, text: event.target.value })}
                            className={DIALOG_INPUT_CLASS}
                        />
                        <div className="mt-3 flex items-center gap-2">
                            {noteDraft.id ? (
                                <Button variant="ghost" onClick={() => { post(noteDraft.source, { type: 'matemind-report-note-delete', id: noteDraft.id }); setNoteDraft(null) }}>
                                    {t('turnPages.noteDelete')}
                                </Button>
                            ) : null}
                            <span className="flex-1" />
                            <Button variant="secondary" onClick={() => setNoteDraft(null)}>{t('button.cancel')}</Button>
                            <Button
                                disabled={!noteDraft.text.trim()}
                                onClick={() => {
                                    post(noteDraft.source, { type: 'matemind-report-note-save', cid: noteDraft.cid, quote: noteDraft.quote, text: noteDraft.text.trim(), id: noteDraft.id })
                                    setNoteDraft(null)
                                }}
                            >
                                {t('button.save')}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </BottomSheet>

            {processIndex !== null && turns[processIndex] && props.api ? (
                <TurnProcess
                    api={props.api}
                    session={props.session}
                    turn={turns[processIndex]!}
                    position={processIndex + 1}
                    onClose={() => setProcessIndex(null)}
                />
            ) : null}

            <BottomSheet open={tocOpen && Boolean(pageToc)} onOpenChange={setTocOpen} title={t('turnPages.contents')}>
                <div className="px-4 pb-4">
                    <div className="overflow-hidden rounded-3xl bg-[var(--social-surface)] shadow-[var(--shadow-card)]">
                        {(pageToc ?? []).map((item, index) => (
                            <SheetOption
                                key={item.id}
                                selected={index === part}
                                label={<FitText kind="title" lines={2} text={item.title} />}
                                onSelect={() => goToPart(item)}
                            />
                        ))}
                    </div>
                </div>
            </BottomSheet>

            <BottomSheet open={props.listOpen} onOpenChange={props.onListOpenChange} title={t('turnPages.list')}>
                {/* The counts sit in the filters themselves: one row, no separate summary line. */}
                <ScrollRow className="gap-2 px-4 pb-3">
                    <Chip selected={!onlyReports} onClick={() => setOnlyReports(false)}>{t('turnPages.filter.all', { n: turns.length })}</Chip>
                    <Chip selected={onlyReports} onClick={() => setOnlyReports(true)}>{t('turnPages.filter.reports', { n: reportCount })}</Chip>
                </ScrollRow>
                {/* One line per turn: number, question, report mark, time. The current turn has a fill, not a check. */}
                <div className="px-2 pb-4">
                    {listed.map(({ turn, index }) => {
                        const running = isTurnRunning(turn, index, turns.length, props.thinking)
                        const hasReport = turnReportTokens(turn).length > 0
                        const question = splitQuestion(turn.userPreview).text || t('turnPages.noQuestion')
                        return (
                            <button
                                key={turn.id}
                                type="button"
                                aria-current={index === current ? 'true' : undefined}
                                title={question}
                                onClick={() => {
                                    props.onListOpenChange(false)
                                    goTo(index, false)
                                }}
                                className={cn(
                                    'flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-[var(--social-hover)]',
                                    index === current && 'bg-[var(--social-muted)] hover:bg-[var(--social-muted)]'
                                )}
                            >
                                <span className="w-6 shrink-0 text-right text-caption tabular-nums text-[var(--social-fg-subtle)]">{index + 1}</span>
                                <FitText
                                    kind="title"
                                    lines={1}
                                    text={question}
                                    className={cn('min-w-0 flex-1 text-footnote text-[var(--social-fg)]', index === current && 'font-semibold')}
                                />
                                {running ? (
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--social-success)]" role="img" aria-label={t('turnPages.running')} />
                                ) : hasReport ? (
                                    <span className="shrink-0 text-[var(--social-fg-muted)]" role="img" aria-label={t('turnPages.hasReport')}><FileIcon className="h-3.5 w-3.5" /></span>
                                ) : null}
                                <span className="shrink-0 text-caption tabular-nums text-[var(--social-fg-subtle)]">{clock(turn.createdAt, locale)}</span>
                            </button>
                        )
                    })}
                </div>
            </BottomSheet>
        </div>
    )
}
