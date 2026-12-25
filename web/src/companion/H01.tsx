import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslation } from '@/lib/use-translation'
import type { mountH01 } from './h01-stage'

export type H01Mode = import('./device').Mode
export type H01Frame = {
    mode: H01Mode
    level: number
    yaw: number
    board: boolean
    caption: string
    /** Where the user's face is (-1…1), when the camera is on. The eyes and head follow it. */
    gaze?: { x: number; y: number }
    /** The face the avatar makes in response to the user's mood. */
    expression?: 'neutral' | 'happy' | 'concerned'
    /** Loudness of the voice playing now, 0–1, for the mouth. */
    voice?: () => number
}

// Also used while the optional 3D chunk loads, and when WebGL is unavailable.
export function H01Icon({ mode = 'idle', level = 0, board, caption }: Partial<H01Frame>) {
    const accent =
        mode === 'thinking' ? 'var(--h01-waiting)' : mode === 'unavailable' ? 'var(--h01-asleep)' : 'var(--h01-accent)'
    return (
        <svg viewBox="0 0 160 180" className="h-full w-full" aria-hidden="true">
            <g fill="var(--h01-shell)" stroke="var(--h01-soft)" strokeWidth="3">
                <rect x="34" y="112" width="92" height="60" rx="28" />
                <rect x="19" y="7" width="27" height="37" rx="9" transform="rotate(-15 32 24)" />
                <rect x="114" y="7" width="27" height="37" rx="9" transform="rotate(15 128 24)" />
                <rect x="8" y="24" width="144" height="106" rx="29" />
            </g>
            <circle cx="80" cy="148" r="7" fill="var(--h01-amber)" />
            <rect x="17" y="32" width="126" height="91" rx="23" fill="var(--h01-screen)" />
            <g fill={accent}>
                {board ? (
                    <text x="80" y="80" fontSize="14" textAnchor="middle">
                        {caption}
                    </text>
                ) : (
                    <>
                        {[47, 99].map((x) => (
                            <rect key={x} x={x} y="53" width="14" height={mode === 'unavailable' ? 5 : 28} rx="7" />
                        ))}
                        {mode === 'speaking' ? (
                            <ellipse cx="80" cy="86" rx="7" ry="6" />
                        ) : (
                            <path
                                d="M72 82 Q80 93 88 82"
                                stroke={accent}
                                strokeWidth="3"
                                strokeLinecap="round"
                                fill="none"
                            />
                        )}
                    </>
                )}
                {mode === 'listening' ? (
                    <rect x={76 - 28 * level} y="102" width={8 + 56 * level} height="5" rx="2.5" />
                ) : null}
            </g>
        </svg>
    )
}

export function H01({ mode, level, large, compact, gaze, expression, voice, onBack }: {
    mode: H01Mode; level: number; large?: boolean; compact?: boolean
    gaze?: H01Frame['gaze']; expression?: H01Frame['expression']; voice?: H01Frame['voice']
    /** Turned around past its side: show what is behind 小哈 (its status page). */
    onBack?: () => void
}) {
    const { t } = useTranslation()
    const [board, setBoard] = useState(false)
    const [ready, setReady] = useState(false)
    const host = useRef<HTMLSpanElement>(null)
    const scene = useRef<ReturnType<typeof mountH01> | null>(null)
    const drag = useRef<{ x: number; yaw: number; moved: boolean } | null>(null)
    const caption = t('companion.face.' + mode)
    const frame = useRef<H01Frame>({ mode, level, board, caption, yaw: -0.23, gaze, expression, voice })
    useEffect(() => {
        Object.assign(frame.current, { mode, level, board, caption, gaze, expression, voice })
        scene.current?.refresh()
    }, [mode, level, board, caption, gaze, expression, voice])
    useEffect(() => {
        const element = host.current
        if (!element || !window.WebGL2RenderingContext || !window.ResizeObserver) return
        let active = true
        const fallback = () => {
            scene.current?.dispose()
            scene.current = null
            if (active) setReady(false)
        }
        void import('./h01-stage')
            .then(({ mountH01 }) => {
                if (!active) return
                scene.current = mountH01(element, () => frame.current, fallback)
                setReady(true)
            })
            .catch(fallback)
        return () => {
            active = false
            fallback()
        }
    }, [])
    function turn(yaw: number) {
        frame.current.yaw = yaw
        scene.current?.refresh()
    }
    return (
        <Button
            variant="ghost"
            className={'relative w-full touch-pan-y cursor-grab select-none p-0 hover:bg-transparent active:cursor-grabbing ' +
                (compact ? 'h-[clamp(116px,18dvh,188px)]' : large ? 'h-[clamp(172px,39dvh,336px)]' : 'h-[clamp(136px,24dvh,224px)]')}
            aria-label={t(board ? 'companion.face.show' : 'companion.face.status')}
            aria-pressed={board}
            title={t(ready ? 'companion.face.drag' : 'companion.face.status')}
            data-h01={mode}
            data-renderer={ready ? '3d' : '2d'}
            onPointerDown={(e) => {
                if (!ready || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                drag.current = { x: e.clientX, yaw: frame.current.yaw, moved: false }
            }}
            onPointerMove={(e) => {
                if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return
                const distance = e.clientX - drag.current.x
                if (Math.abs(distance) > 5) drag.current.moved = true
                if (drag.current.moved) turn(drag.current.yaw + distance * 0.019)
            }}
            onPointerCancel={() => {
                drag.current = null
            }}
            onKeyDown={(e) => {
                if (ready && ['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                    e.preventDefault()
                    turn(frame.current.yaw + (e.key === 'ArrowRight' ? 0.26 : -0.26))
                }
            }}
            onClick={(e) => {
                // Dragged round to its back: open the status page and turn it to face the user again.
                if (drag.current?.moved && onBack && Math.abs(frame.current.yaw) > 2.2) {
                    drag.current = null
                    turn(-0.23)
                    onBack()
                    return
                }
                const moved = drag.current?.moved
                drag.current = null
                if (moved && e.detail) return
                turn(0)
                setBoard((x) => !x)
            }}
        >
            <span
                aria-hidden
                className="absolute bottom-[4%] h-[7%] w-1/3 rounded-full bg-[var(--social-muted)] blur-sm"
            />
            <span aria-hidden ref={host} className="absolute inset-0" />
            {!ready && <H01Icon mode={mode} level={level} board={board} caption={caption} />}
        </Button>
    )
}
