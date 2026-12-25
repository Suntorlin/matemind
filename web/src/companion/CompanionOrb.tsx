import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { MicIcon } from '@/components/mobile/icons'
import { useIsMobileLayout } from '@/hooks/useIsMobileLayout'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { useAttention } from './attention'
import { journal } from './journal'
import { BACKSIDE_ACCENT, BACKSIDE_BG, StatusView } from './StatusView'
import { OrbBubble } from './OrbBubble'
import { nextBubble, type Bubble } from './standby'
import { TalkBar, TalkView } from './TalkView'
import { useProactive } from './useProactive'
import { useXiaoha, type Xiaoha } from './xiaoha'
import { DRAG_THRESHOLD, ORB_SIZE, floorY, liftFor, orbInset, orbTop, panelBox, readLift, writeLift, type Rect } from './orbPosition'

/**
 * 小哈常驻悬浮物：任意页面右下角一块深色小屏，两只像素眼。
 * 点开：手机是底部抽屉，电脑是锚在悬浮物上方的浮层。浮层有两面：对话（TalkView）和背面（StatusView），顶部切换。
 * 「开始对话」留在浮层里聊；⌄ 收起后通话不断（待命）：外圈青光表示在听，说一句话，悬浮物上方出气泡，念完几秒自动收起。
 * 30 分钟没人说话自动关麦，悬浮物闭眼，点一下重开。「看着我」开着时左上角亮小青点。
 * 要留意（和背面右上角琥珀灯同一个来源）且比上次打开更新时，描边变琥珀并呼吸。
 */

/** Things the orb must stay above: every bottom bar (`.social-bar`: tab bar, composers, action bars), the desktop composer, install prompt, plan / question overlays. */
const AVOID = '[data-orb-avoid], .social-composer-glass, .social-bar'

const REDUCED = '(prefers-reduced-motion: reduce)'
function subscribeReduced(cb: () => void) {
    const mq = window.matchMedia?.(REDUCED)
    mq?.addEventListener('change', cb)
    return () => mq?.removeEventListener('change', cb)
}
const useReducedMotion = () => useSyncExternalStore(subscribeReduced, () => Boolean(window.matchMedia?.(REDUCED).matches), () => false)

function safeBottom(): number {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom)'
    document.body.appendChild(probe)
    const value = parseFloat(getComputedStyle(probe).paddingBottom) || 0
    probe.remove()
    return value
}

function obstacles(): Rect[] {
    return [...document.querySelectorAll<HTMLElement>(AVOID)]
        .filter(el => el.offsetParent !== null || getComputedStyle(el).position === 'fixed')
        .map(el => el.getBoundingClientRect())
}

// Desktop popover: a 0.5px light hairline inside the edge (dark pages hide the shadow), then the usual float shadow.
// box-shadow, not border: Chrome paints a 0.5px border as 1px.
const POPOVER_SHADOW = 'inset 0 0 0 0.5px rgba(230,240,238,.14), var(--shadow-float)'

const OPEN_MS = 280
const CLOSE_MS = 200
const EASE = 'cubic-bezier(.2,.8,.2,1)'

export function CompanionOrb() {
    const { t } = useTranslation()
    const mobile = useIsMobileLayout()
    const reduced = useReducedMotion()
    const { unseen, markSeen } = useAttention()
    const xiaoha = useXiaoha()
    const call = useCallState(xiaoha)
    const listening = Boolean(call.calling && !call.asleep && !call.paused)
    const camera = Boolean(call.watching || call.cameraStarting)
    const orbRef = useRef<HTMLButtonElement>(null)
    const [top, setTop] = useState<number>()
    const [shift, setShift] = useState(0)
    const [open, setOpen] = useState(false)
    const lift = useRef(readLift())
    const drag = useRef<{ id: number; y0: number; x0: number; top0: number; moved: boolean } | null>(null)
    const dragged = useRef(false)
    const layout = useRef({ floor: 0, ceiling: 0, inset: 16 })

    const inset = orbInset(mobile)
    const relayout = useCallback(() => {
        if (drag.current?.moved) return
        const viewport = { width: window.innerWidth, height: window.innerHeight }
        const floor = floorY(obstacles(), viewport, inset, safeBottom())
        const ceiling = mobile ? 72 : 96
        layout.current = { floor, ceiling, inset }
        setTop(orbTop(floor, lift.current, ceiling))
    }, [inset, mobile])

    useLayoutEffect(() => {
        relayout()
        // Composer height, tab bar and install prompt change without a resize; a cheap poll keeps the orb above them.
        const timer = window.setInterval(relayout, 500)
        window.addEventListener('resize', relayout)
        window.visualViewport?.addEventListener('resize', relayout)
        return () => {
            window.clearInterval(timer)
            window.removeEventListener('resize', relayout)
            window.visualViewport?.removeEventListener('resize', relayout)
        }
    }, [relayout])

    const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0 || top === undefined) return
        drag.current = { id: e.pointerId, y0: e.clientY, x0: e.clientX, top0: top, moved: false }
        dragged.current = false
    }
    const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        const dy = e.clientY - d.y0, dx = e.clientX - d.x0
        if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
        if (!d.moved) { d.moved = true; e.currentTarget.setPointerCapture(e.pointerId) }
        const { floor, ceiling } = layout.current
        setTop(Math.max(ceiling, Math.min(floor - ORB_SIZE, d.top0 + dy)))
        // The orb may leave the edge a little while held; it snaps back on release.
        setShift(Math.max(-48, Math.min(0, dx)))
    }
    const onPointerEnd = (e: ReactPointerEvent<HTMLButtonElement>) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        drag.current = null
        if (!d.moved) return
        dragged.current = true
        const { floor, ceiling } = layout.current
        lift.current = liftFor(floor, top ?? d.top0, ceiling)
        writeLift(lift.current)
        setShift(0)
        relayout()
    }
    const onClick = () => {
        if (dragged.current) { dragged.current = false; return }
        // Asleep after a long silence: one tap opens the microphone again, nothing else.
        if (call.asleep && xiaoha) { void xiaoha.room.startCall(xiaoha.call); return }
        markSeen()
        proactive.seeQuiet()
        setOpen(true)
    }
    const bubble = useBubble(xiaoha, listening && !open)
    // 主动开口：待命气泡（用户的话）在显示或浮层开着时先等着。
    const proactive = useProactive(xiaoha, open || Boolean(bubble))
    const news = proactive.view.current

    if (top === undefined) return null
    const holding = Boolean(drag.current?.moved)
    return (
        <>
            <button
                ref={orbRef}
                type="button"
                aria-label={t(call.asleep ? 'companion.orb.wake' : proactive.view.quiet > 0 ? 'companion.orb.openNeed' : listening ? 'companion.orb.openListening' : unseen ? 'companion.orb.openAttention' : 'companion.orb.open')}
                aria-haspopup="dialog"
                aria-expanded={open}
                data-attention={unseen ? 'true' : 'false'}
                data-listening={listening ? 'true' : 'false'}
                data-asleep={call.asleep ? 'true' : 'false'}
                data-camera={camera ? 'true' : 'false'}
                className={cn('xiaoha-orb', unseen && 'xiaoha-orb--attention', listening && !unseen && 'xiaoha-orb--listening',
                    call.asleep && 'xiaoha-orb--asleep', holding && 'xiaoha-orb--held')}
                style={{ top, right: inset, transform: shift ? `translateX(${shift}px)` : undefined }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onClick={onClick}
            >
                <span className="xiaoha-orb__eyes" aria-hidden>
                    <i /><i />
                </span>
                {camera ? <span className="xiaoha-orb__camera" aria-hidden /> : null}
                {proactive.view.quiet > 0 ? <span className="xiaoha-orb__need" data-orb-need aria-hidden /> : null}
            </button>
            {news && !open && !bubble ? (
                <OrbBubble answer={news.line} label={t('companion.need.label')} onDismiss={proactive.dismiss}
                    actions={[
                        { label: t('companion.need.read'), onClick: proactive.readAloud, primary: true },
                        { label: t('companion.need.open'), onClick: proactive.open },
                        { label: t('companion.need.later'), onClick: proactive.later }
                    ]}
                    style={{ right: inset, bottom: window.innerHeight - top + 12, width: Math.min(320, window.innerWidth - inset * 2) }} />
            ) : null}
            {bubble && !open ? (
                <OrbBubble question={bubble.question} answer={bubble.answer} label={t('companion.name')}
                    style={{ right: inset, bottom: window.innerHeight - top + 12, width: Math.min(320, window.innerWidth - inset * 2) }} />
            ) : null}
            <OrbPanel open={open} setOpen={setOpen} mobile={mobile} reduced={reduced} orbRef={orbRef} inset={inset} xiaoha={xiaoha} />
        </>
    )
}

const NO_CALL = { stage: 'idle', voicing: false, transcript: '' } as const
type CallState = ReturnType<Xiaoha['room']['snapshot']> | typeof NO_CALL & Partial<ReturnType<Xiaoha['room']['snapshot']>>
const noop = () => () => {}

function useCallState(xiaoha: Xiaoha | null): CallState {
    return useSyncExternalStore(xiaoha?.room.subscribe ?? noop, () => xiaoha?.room.snapshot() ?? NO_CALL, () => NO_CALL)
}

/** The standby bubble: steps the pure machine on every call change and on a slow timer for the auto-hide. */
function useBubble(xiaoha: Xiaoha | null, active: boolean): Bubble | undefined {
    const state = useCallState(xiaoha)
    const [bubble, setBubble] = useState<Bubble>()
    const [now, setNow] = useState(0)
    useEffect(() => {
        setBubble(prev => active ? nextBubble(prev, state, Date.now()) : undefined)
    }, [active, state, now])
    useEffect(() => {
        if (!bubble?.closeAt) return
        const timer = setTimeout(() => setNow(Date.now()), Math.max(0, bubble.closeAt - Date.now()) + 20)
        return () => clearTimeout(timer)
    }, [bubble?.closeAt])
    return bubble
}

function OrbPanel({ open, setOpen, mobile, reduced, orbRef, inset, xiaoha }: {
    open: boolean
    setOpen: (open: boolean) => void
    mobile: boolean
    reduced: boolean
    orbRef: React.RefObject<HTMLButtonElement | null>
    inset: number
    xiaoha: Xiaoha | null
}) {
    const { t } = useTranslation()
    const call = useCallState(xiaoha)
    // A running call opens on the talk face; otherwise on the back, with 「开始对话」 at the bottom.
    const [view, setView] = useState<'talk' | 'back'>('back')
    const [closedRoom, setClosedRoom] = useState(false)
    useLayoutEffect(() => {
        if (open) setView(call.calling || call.asleep ? 'talk' : 'back')
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])
    useEffect(() => {
        if (!open || !xiaoha) return
        let live = true
        void xiaoha.roomOpen().then(ok => { if (live) setClosedRoom(!ok) })
        return () => { live = false }
    }, [open, xiaoha])
    const contentRef = useRef<HTMLDivElement | null>(null)
    // The portal mounts the panel one render after `open`; the grow animation waits for the node.
    const [mounted, setMounted] = useState<HTMLDivElement | null>(null)
    const setContent = useCallback((node: HTMLDivElement | null) => { contentRef.current = node; setMounted(node) }, [])
    const overlayRef = useRef<HTMLDivElement>(null)
    const closing = useRef(false)
    const [box, setBox] = useState<ReturnType<typeof panelBox>>()
    const sheetDrag = useRef<{ id: number; y0: number; t0: number; dy: number } | null>(null)

    // Where the orb is, relative to the panel: the panel grows out of it and shrinks back into it.
    const origin = () => {
        const orb = orbRef.current?.getBoundingClientRect()
        const panel = contentRef.current?.getBoundingClientRect()
        if (!orb || !panel) return 'bottom right'
        return `${orb.left + orb.width / 2 - panel.left}px ${orb.top + orb.height / 2 - panel.top}px`
    }

    useLayoutEffect(() => {
        if (!open) { setBox(undefined); return }
        closing.current = false
        if (!mobile) {
            const orb = orbRef.current?.getBoundingClientRect()
            if (orb) setBox(panelBox(orb, { width: window.innerWidth, height: window.innerHeight }, inset))
        }
    }, [open, mobile, inset, orbRef])

    // Grow out of the orb once the panel is placed.
    useLayoutEffect(() => {
        const el = mounted
        if (!open || !el || reduced || (!mobile && !box)) return
        el.style.transformOrigin = origin()
        el.animate([{ transform: 'scale(.12)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: OPEN_MS, easing: EASE })
        overlayRef.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS, easing: EASE })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, box, mobile, reduced, mounted])

    const fold = useCallback(() => {
        const el = contentRef.current
        if (closing.current) return
        if (reduced || !el) { setOpen(false); return }
        closing.current = true
        const from = el.style.transform || 'none'
        el.style.transformOrigin = origin()
        const anim = el.animate([{ transform: from, opacity: 1 }, { transform: 'scale(.12)', opacity: 0 }], { duration: CLOSE_MS, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' })
        overlayRef.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: CLOSE_MS, fill: 'forwards' })
        anim.onfinish = () => { setOpen(false); closing.current = false }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reduced, setOpen])

    // Phone: pull the grabber down to close.
    const onGrabDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        sheetDrag.current = { id: e.pointerId, y0: e.clientY, t0: performance.now(), dy: 0 }
        e.currentTarget.setPointerCapture(e.pointerId)
    }
    const onGrabMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = sheetDrag.current, el = contentRef.current
        if (!d || d.id !== e.pointerId || !el) return
        d.dy = Math.max(0, e.clientY - d.y0)
        el.style.transform = d.dy ? `translateY(${d.dy}px)` : ''
    }
    const onGrabUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        const d = sheetDrag.current, el = contentRef.current
        if (!d || d.id !== e.pointerId || !el) return
        sheetDrag.current = null
        const speed = d.dy / Math.max(1, performance.now() - d.t0)
        if (d.dy > 96 || (d.dy > 24 && speed > 0.5)) { fold(); return }
        if (!reduced && d.dy) el.animate([{ transform: `translateY(${d.dy}px)` }, { transform: 'none' }], { duration: 200, easing: EASE })
        el.style.transform = ''
    }

    const panelStyle = mobile ? undefined : box ? { left: box.left, top: box.top, width: box.width, height: box.height } : { visibility: 'hidden' as const }
    // × hangs up and closes; ⌄ (and Esc, the scrim, pulling the sheet down) folds and keeps the call.
    const close = () => { xiaoha?.room.endCall(); fold() }
    const start = () => {
        setView('talk')
        if (xiaoha && !call.calling) void xiaoha.room.startCall(xiaoha.call)
    }
    const grabber = mobile ? (
        <div
            data-orb-grabber
            className="flex h-6 shrink-0 cursor-grab touch-none items-center justify-center"
            onPointerDown={onGrabDown}
            onPointerMove={onGrabMove}
            onPointerUp={onGrabUp}
            onPointerCancel={onGrabUp}
        >
            <span className="h-1 w-9 rounded-full bg-[var(--xiaoha-grabber)]" aria-hidden />
        </div>
    ) : null
    return (
        <DialogPrimitive.Root open={open} onOpenChange={next => { if (!next) fold() }}>
            <DialogPrimitive.Portal>
                <DialogPrimitive.Overlay ref={overlayRef} className={cn('fixed inset-0 z-[70]', mobile && 'bg-[var(--scrim)]')} />
                <DialogPrimitive.Content
                    ref={setContent}
                    aria-describedby={undefined}
                    onCloseAutoFocus={e => { e.preventDefault(); orbRef.current?.focus() }}
                    className={cn(
                        'fixed z-[70] flex flex-col overflow-hidden outline-none',
                        mobile
                            ? cn('inset-x-0 bottom-0 mx-auto w-full max-w-xl rounded-t-sheet shadow-[var(--shadow-sheet)]', view === 'talk' ? 'h-[68dvh]' : 'h-[88dvh]')
                            : 'rounded-tile'
                    )}
                    style={{ ...panelStyle, background: BACKSIDE_BG, ...(mobile ? null : { boxShadow: POPOVER_SHADOW }) }}
                    data-orb-panel={mobile ? 'sheet' : 'popover'}
                >
                    <DialogPrimitive.Title className="sr-only">{t(view === 'talk' ? 'companion.panel.talk' : 'companion.stats.title')}</DialogPrimitive.Title>
                    {xiaoha ? (
                        <TalkBar view={view} setView={setView} close={close} fold={fold} grabber={grabber}
                            watching={Boolean(call.watching)} starting={Boolean(call.cameraStarting)} toggleCamera={() => void xiaoha.room.toggleCamera()} />
                    ) : grabber}
                    {view === 'talk' && xiaoha ? (
                        <TalkView xiaoha={xiaoha} closed={closedRoom} mobile={mobile} />
                    ) : (
                        <>
                            <div className="xiaoha-panel-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pb-6">
                                <StatusView log={journal} close={xiaoha ? undefined : close}
                                    live={xiaoha ? { calling: Boolean(call.calling), reconnecting: Boolean(call.reconnecting), watching: Boolean(call.watching), brainRoom: true } : undefined} />
                            </div>
                            {/* The way into a call: switch to the talk face and open the brain room here (Gemini cerebellum + Matemind brain). */}
                            <div className="shrink-0 px-6 pt-2 pb-[max(16px,env(safe-area-inset-bottom))]">
                                <button type="button" data-orb-call
                                    className="flex h-12 w-full items-center justify-center gap-2 rounded-full text-[15px] font-medium"
                                    style={{ color: BACKSIDE_ACCENT, background: 'rgba(98,230,211,.12)', boxShadow: 'inset 0 0 0 0.5px rgba(98,230,211,.32)' }}
                                    onClick={start}>
                                    <MicIcon className="h-5 w-5" />{t(call.calling ? 'companion.panel.backToTalk' : 'companion.call')}
                                </button>
                            </div>
                        </>
                    )}
                </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
        </DialogPrimitive.Root>
    )
}
