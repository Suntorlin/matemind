import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { ChevronDownIcon, CloseIcon, EyeIcon, SendArrowIcon } from '@/components/mobile/icons'
import { faceOf, type Face } from './standby'
import { useDnd } from './useProactive'
import type { Xiaoha } from './xiaoha'

/**
 * 浮层里的对话面（设计稿 standby ① / talk ②）：深色像素脸、声波、实时字幕，底部打字 · 待命状态 · 挂断。
 * 固定深色，浅色系统主题下也一样。只用三种颜色：底 #070C0D、青 #62E6D3、琥珀 #F4B03E（只表示要留意）；
 * 文字是同一底色上的浅灰白。不出现红色。
 */

export const TALK_BG = '#070C0D'
const CY = '#62E6D3', AM = '#F4B03E', INK = '#E6F0EE', I2 = 'rgba(230,240,238,.56)', LINE = 'rgba(230,240,238,.09)'

const css = `
.xt { color:${INK}; font-family:-apple-system,"SF Pro Display","PingFang SC",system-ui,sans-serif; -webkit-font-smoothing:antialiased; color-scheme:dark; }
.xt button { -webkit-tap-highlight-color:transparent; }
.xt-hit { display:grid; place-items:center; width:44px; height:44px; flex:none; border-radius:9999px; color:${I2}; }
.xt-hit:hover { color:${INK}; }
.xt-hit:focus-visible, .xt-seg button:focus-visible, .xt-main:focus-visible { outline:2px solid ${CY}; outline-offset:-2px; }
.xt-hit[aria-pressed="true"] { color:${CY}; }
.xt-hit.xt-ring[aria-pressed="true"] { box-shadow:inset 0 0 0 1px rgba(98,230,211,.45); background:rgba(98,230,211,.1); }
.xt-dnd { display:flex; align-items:center; width:auto; gap:6px; padding:0 14px; font-size:13px; }
.xt-ring { box-shadow:inset 0 0 0 1px ${LINE}; }
.xt-seg { display:flex; padding:0 2px; border-radius:9999px; background:rgba(230,240,238,.05); }
.xt-seg button { height:44px; padding:0 4px; font-size:15px; color:${I2}; }
.xt-seg button span { display:block; padding:6px 14px; border-radius:9999px; }
.xt-seg button[aria-selected="true"] { color:${CY}; }
.xt-seg button[aria-selected="true"] span { background:rgba(98,230,211,.14); }
.xt-screen { position:relative; width:128px; height:96px; border-radius:24px; background:rgba(98,230,211,.04);
  box-shadow:inset 0 0 0 1px rgba(98,230,211,.2), 0 0 48px -8px rgba(98,230,211,.22); display:flex; align-items:center; justify-content:center; gap:22px; }
.xt-eye { width:16px; height:24px; border-radius:8px; background:${CY}; box-shadow:0 0 10px rgba(98,230,211,.7);
  transition:height .2s, width .2s, transform .25s, opacity .2s, border-radius .2s; }
.xt-face[data-face="standby"] .xt-eye, .xt-face[data-face="off"] .xt-eye { animation:xt-blink 4.2s 1.2s infinite; }
.xt-face[data-face="off"] .xt-eye { opacity:.45; box-shadow:none; }
.xt-face[data-face="hearing"] .xt-eye { height:28px; }
.xt-face[data-face="thinking"] .xt-eye { height:12px; width:12px; border-radius:6px; transform:translate(6px,-10px); animation:xt-think 1.2s ease-in-out infinite; }
.xt-face[data-face="thinking"] .xt-eye + .xt-eye { animation-delay:.2s; }
.xt-face[data-face="speaking"] .xt-eye { height:14px; width:20px; border-radius:10px 10px 3px 3px; }
.xt-face[data-face="asleep"] .xt-eye { height:3px; width:18px; border-radius:2px; opacity:.6; box-shadow:none; }
@keyframes xt-blink { 0%,93%,100% { transform:scaleY(1) } 96% { transform:scaleY(.12) } }
@keyframes xt-think { 0%,100% { opacity:1 } 50% { opacity:.35 } }
.xt-wave { display:flex; align-items:center; gap:5px; height:28px; }
.xt-wave i { width:4px; height:6px; border-radius:2px; background:${CY}; transition:height 80ms linear; }
.xt-wave[data-quiet="true"] i { opacity:.35; }
.xt-pill { display:flex; align-items:center; gap:8px; height:44px; padding:0 20px; border-radius:9999px; font-size:15px; color:${CY}; box-shadow:inset 0 0 0 1px rgba(98,230,211,.32); }
.xt-pill i { width:8px; height:8px; border-radius:50%; background:${CY}; }
.xt-disc { display:grid; place-items:center; width:72px; height:72px; border-radius:50%; background:${CY}; box-shadow:0 0 28px rgba(98,230,211,.45); }
.xt-disc i { width:18px; height:18px; border-radius:50%; background:${TALK_BG}; }
.xt-disc[data-face="hearing"] { animation:xt-think .9s ease-in-out infinite; }
.xt-disc[data-face="thinking"], .xt-disc[data-face="off"] { opacity:.6; }
.xt-pill[data-face="hearing"] i { animation:xt-think .8s ease-in-out infinite; }
.xt-main { height:48px; min-width:176px; padding:0 24px; border-radius:9999px; font-size:16px; font-weight:500; color:${TALK_BG}; background:${CY}; }
.xt-main:disabled { opacity:.4; }
.xt-field { flex:1; min-width:0; height:44px; padding:0 16px; border-radius:9999px; font-size:16px; color:${INK}; background:rgba(230,240,238,.06); outline:none; }
.xt-field::placeholder { color:${I2}; }
.xt-field:focus { box-shadow:inset 0 0 0 1px rgba(98,230,211,.5); }
@media (prefers-reduced-motion: reduce) { .xt *, .xt *::before { animation:none !important; transition:none !important; } }
`

function KeyboardIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <rect x="3" y="6" width="18" height="12" rx="2.5" />
            <path d="M7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8" />
        </svg>
    )
}

function PowerIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <path d="M12 3.5v8" /><path d="M7.05 6.6a7 7 0 1 0 9.9 0" />
        </svg>
    )
}

function MoonIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M19.5 14.6A7.6 7.6 0 0 1 9.4 4.5a7.6 7.6 0 1 0 10.1 10.1Z" />
        </svg>
    )
}

/** 免打扰：开着时「需要你」的新事项只让悬浮物亮琥珀点，不出声、不弹气泡。 */
function DndButton({ xiaoha, label }: { xiaoha: Xiaoha; label?: boolean }) {
    const { t } = useTranslation()
    const [dnd, setDnd] = useDnd(xiaoha)
    const name = t(dnd ? 'companion.dnd.on' : 'companion.dnd.off')
    return label ? (
        <button type="button" className="xt-hit xt-dnd" aria-pressed={dnd} data-orb-dnd title={name} onClick={() => setDnd(!dnd)}>
            <MoonIcon /><span>{t('companion.dnd.name')}</span>
        </button>
    ) : (
        <button type="button" className="xt-hit xt-ring" aria-pressed={dnd} aria-label={name} title={name} data-orb-dnd onClick={() => setDnd(!dnd)}>
            <MoonIcon />
        </button>
    )
}

/** The panel's top bar: close · 对话/背面 · 看着我 · fold. Shared by both faces. */
export function TalkBar({ view, setView, close, fold, watching, starting, toggleCamera, grabber }: {
    view: 'talk' | 'back'
    setView: (view: 'talk' | 'back') => void
    close: () => void
    fold: () => void
    watching: boolean
    starting: boolean
    toggleCamera: () => void
    grabber?: ReactNode
}) {
    const { t } = useTranslation()
    return (
        <div className="xt shrink-0">
            {/* The bar is in both faces, so it carries the panel's styles. */}
            <style>{css}</style>
            {grabber}
            <div className="flex items-center justify-between px-2">
                <button type="button" className="xt-hit" aria-label={t('companion.panel.close')} data-orb-close onClick={close}>
                    <CloseIcon className="h-5 w-5" />
                </button>
                <div className="xt-seg" role="tablist" aria-label={t('companion.panel.views')}>
                    {(['talk', 'back'] as const).map(v => (
                        <button key={v} type="button" role="tab" aria-selected={view === v} data-orb-view={v} onClick={() => setView(v)}>
                            <span>{t('companion.panel.' + v)}</span>
                        </button>
                    ))}
                </div>
                <div className="flex">
                    <button type="button" className="xt-hit" aria-pressed={watching || starting} data-orb-camera
                        aria-label={t(watching || starting ? 'companion.camera.off' : 'companion.camera.on')} onClick={toggleCamera}>
                        <EyeIcon className="h-5 w-5" />
                    </button>
                    <button type="button" className="xt-hit" aria-label={t('companion.panel.fold')} data-orb-fold onClick={fold}>
                        <ChevronDownIcon className="h-5 w-5" />
                    </button>
                </div>
            </div>
        </div>
    )
}

/** Seven bars. Hearing follows the microphone, speaking follows what plays, otherwise they rest low. */
function Wave({ face, xiaoha }: { face: Face; xiaoha: Xiaoha }) {
    const bars = useRef<(HTMLElement | null)[]>([])
    const { room } = xiaoha
    useEffect(() => {
        const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        const shape = [.45, .7, 1, .8, .95, .6, .4]
        let frame = 0
        const draw = () => {
            // At rest the bars keep their shape, low and dim, like the design.
            const level = face === 'speaking' ? Math.max(.25, room.voiceLevel()) : face === 'hearing' ? Math.max(.25, room.snapshot().level) : .25
            const t = performance.now() / 180
            bars.current.forEach((bar, i) => {
                if (!bar) return
                const wobble = reduced ? 1 : .75 + .25 * Math.sin(t + i * 1.3)
                bar.style.height = Math.round(6 + 22 * Math.min(1, level * 1.6) * shape[i] * wobble) + 'px'
            })
            if (!reduced && (face === 'speaking' || face === 'hearing')) frame = requestAnimationFrame(draw)
        }
        draw()
        return () => cancelAnimationFrame(frame)
    }, [face, room])
    return (
        <div className="xt-wave" data-quiet={face === 'off' || face === 'asleep'} aria-hidden>
            {Array.from({ length: 7 }, (_, i) => <i key={i} ref={el => { bars.current[i] = el }} />)}
        </div>
    )
}

export function TalkView({ xiaoha, closed, mobile }: { xiaoha: Xiaoha; closed?: boolean; mobile: boolean }) {
    const { t } = useTranslation()
    const { room } = xiaoha
    const s = useSyncExternalStore(room.subscribe, room.snapshot)
    const face = faceOf(s)
    const [typing, setTyping] = useState(false)
    const [draft, setDraft] = useState('')
    const field = useRef<HTMLInputElement>(null)
    useEffect(() => { if (typing) field.current?.focus() }, [typing])
    useEffect(() => { if (!s.calling) setTyping(false) }, [s.calling])

    const live = s.calling && s.stage === 'listening' ? s.transcript : ''
    const question = live || (s.stage !== 'idle' && s.stage !== 'speaking' ? s.transcript : '') || s.turn?.question || ''
    const answer = live ? '' : s.turn?.answer.text ?? ''
    const status = s.reconnecting ? t('companion.reconnecting')
        : s.calling && s.stage === 'starting' ? t('companion.realtimeConnecting')
        : s.cameraStarting ? t('companion.camera.starting')
        : face === 'asleep' ? t('companion.panel.asleep')
        : face === 'hearing' ? t('companion.panel.hearing')
        : face === 'thinking' ? t('companion.panel.thinking')
        : face === 'speaking' ? t('companion.panel.speaking')
        // The phone's disc has no text: say 待命中 under the captions instead.
        : face === 'standby' && mobile ? t('companion.panel.standby') : ''
    const warn = s.issue && s.issue !== 'silent' ? t('companion.' + s.issue) : s.cameraIssue ? t('companion.camera.' + s.cameraIssue)
        : closed && !s.calling ? t('companion.roomClosed') : ''
    const start = () => void room.startCall(xiaoha.call)
    const stateLabel = t(s.stage === 'starting' || s.reconnecting ? 'companion.panel.connecting' : face === 'hearing' ? 'companion.panel.hearing' : 'companion.panel.standby')

    return (
        <div className="xt flex min-h-0 flex-1 flex-col" data-orb-talk data-face={face}>
            <div className={'flex min-h-0 flex-1 flex-col items-center gap-5 overflow-y-auto px-6 text-center ' + (mobile ? 'justify-center' : 'justify-start pt-6')}>
                <div className="xt-face xt-screen" data-face={face} role="img" aria-label={t('companion.panel.face.' + face)}>
                    <i className="xt-eye" /><i className="xt-eye" />
                </div>
                <Wave face={face} xiaoha={xiaoha} />
                <div className="w-full max-w-[360px] space-y-2" aria-live="polite">
                    {question ? <p className="break-words text-[15px] leading-snug" style={{ color: I2 }} data-orb-question>{question}</p> : null}
                    {answer ? <p className="break-words text-[18px] leading-snug" data-orb-answer>{answer}</p> : null}
                    {status ? <p className="text-[13px]" style={{ color: I2 }} role="status">{status}</p> : null}
                    {warn ? <p className="text-[13px]" style={{ color: AM }} role="status">{warn}</p> : null}
                </div>
            </div>
            <div className={'shrink-0 px-5 pt-3 ' + (mobile ? 'pb-[max(20px,env(safe-area-inset-bottom))]' : 'pb-5')}>
                {typing && s.calling ? (
                    <form className="flex items-center gap-2" onSubmit={e => {
                        e.preventDefault()
                        e.stopPropagation()
                        if (!draft.trim()) return
                        room.type(draft)
                        setDraft('')
                    }}>
                        <button type="button" className="xt-hit xt-ring" aria-label={t('companion.voice')} onClick={() => setTyping(false)}>
                            <ChevronDownIcon className="h-5 w-5" />
                        </button>
                        <input ref={field} className="xt-field" value={draft} maxLength={200} autoComplete="off" enterKeyHint="send"
                            aria-label={t('companion.type')} placeholder={t('companion.type')} onChange={e => setDraft(e.target.value)} />
                        <button type="submit" className="xt-hit" style={{ color: draft.trim() ? CY : undefined }} aria-label={t('companion.ask')} disabled={!draft.trim()}>
                            <SendArrowIcon className="h-5 w-5" />
                        </button>
                    </form>
                ) : s.calling ? (
                    <div className="flex items-center justify-center gap-4">
                        <button type="button" className="xt-hit xt-ring" aria-label={t('companion.keyboard')} data-orb-keyboard onClick={() => setTyping(true)}>
                            <KeyboardIcon />
                        </button>
                        {mobile ? (
                            // Phone (design ②): a big cyan disc in the middle, the state in its label.
                            <div className="xt-disc" data-face={face} role="status" data-orb-state aria-label={stateLabel}><i /></div>
                        ) : (
                            <div className="xt-pill" data-face={face} role="status" data-orb-state><i />{stateLabel}</div>
                        )}
                        <DndButton xiaoha={xiaoha} />
                        <button type="button" className="xt-hit xt-ring" aria-label={t('companion.hangup')} data-orb-hangup onClick={room.endCall}>
                            <PowerIcon />
                        </button>
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-2">
                        <button type="button" className="xt-main" data-orb-call disabled={closed || s.stage === 'starting'} onClick={start}>
                            {t(face === 'asleep' ? 'companion.panel.wake' : 'companion.call')}
                        </button>
                        <p className="max-w-sm text-[12px] leading-snug" style={{ color: I2 }}>{t('companion.brainConsent')}</p>
                        <DndButton xiaoha={xiaoha} label />
                    </div>
                )}
            </div>
        </div>
    )
}
