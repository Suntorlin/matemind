import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { CallOptions } from './call'
import { roomBrain, type BrainProgress } from './cerebellum'
import { empathy, type Wellbeing } from './wellbeing'
import { BACKSIDE_BG, StatusView } from './StatusView'
import type { ApiClient } from '@/api/client'
import { Button } from '@/components/ui/button'
import { FitText } from '@/components/ui/FitText'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/IconButton'
import { StatusMessage } from '@/components/ui/StatusText'
import { Switch } from '@/components/ui/Switch'
import { TextField } from '@/components/ui/TextField'
import {
    ChatBubbleIcon, ChevronDownIcon, CloseIcon, EyeIcon, MicIcon, MicWaveIcon,
    MoreHorizontalIcon, SendArrowIcon, SpeakerIcon, StopSquareIcon
} from '@/components/mobile/icons'
import { useTranslation } from '@/lib/use-translation'
import { keyFor, type Scope, type Turn } from './dialogue'
import { CompanionSession, type VoicePort } from './session'
import { H01, H01Icon } from './H01'

type Props = { api: ApiClient | null; scope: Scope; compact?: boolean; title?: string }

export function VoiceCompanion(props: Props) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    if (!props.api) return null
    const label = t('companion.open')
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {props.scope.kind === 'overview' ? (
                    // The chats header: an icon like its neighbours, so the subtitle keeps one line at 360.
                    <IconButton label={label}>
                        <span className="h-6 w-6"><H01Icon /></span>
                    </IconButton>
                ) : props.scope.kind !== 'session' ? (
                    <Button variant="secondary" size="sm" aria-label={label}>
                        <span className="h-6 w-6"><H01Icon /></span>
                        {label}
                    </Button>
                ) : (
                    <IconButton label={label} size={props.compact ? 'sm' : 'default'}>
                        <MicWaveIcon className="h-6 w-6" />
                    </IconButton>
                )}
            </DialogTrigger>
            {open ? <VoiceRoom key={keyFor(props.scope)} api={props.api} scope={props.scope}
                title={props.title} close={() => setOpen(false)} /> : null}
        </Dialog>
    )
}

export function VoiceRoom({ api, scope, title, close, standalone, preview, legacy }: {
    api: VoicePort; scope: Scope; title?: string; close: () => void; standalone?: boolean
    preview?: { options: CallOptions; settings: ReactNode }
    /** The old single-turn room (dictation + /api/voice/companion with a local model). No entry passes it; kept for the local model. */
    legacy?: boolean
}) {
    const { t } = useTranslation()
    // The web app swaps its ApiClient when the token refreshes (about every 14 minutes).
    // Keep one room per scope and look up the latest client on each call.
    const latest = useRef(api)
    latest.current = api
    const port = useMemo(() => new Proxy({} as VoicePort, {
        get: (_, key) => (...args: unknown[]) => (latest.current as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[key](...args)
    }), [])
    const room = useMemo(() => new CompanionSession(port, scope), [port, keyFor(scope)])
    const { stage, mode, turn, transcript, issue, loop, barge, armed, readAloud, level, calling, brain, reconnecting,
        watching, wellbeing, cameraIssue } =
        useSyncExternalStore(room.subscribe, room.snapshot)
    const [draft, setDraft] = useState('')
    const [typing, setTyping] = useState(false)
    const [settings, setSettings] = useState(false)
    const [stats, setStats] = useState(false)
    const [details, setDetails] = useState<{ turn: Turn; open: boolean }>()
    const field = useRef<HTMLInputElement>(null)
    const stop = room.interrupt
    // Every entry is the brain room: Gemini Live is the cerebellum, the Matemind 小哈 session is the brain.
    // One continuous call, consent before the microphone opens. The voice preview passes its own client;
    // the main app reaches the same routes on its Hub with its own login.
    // The old single-turn path (run → /api/voice/companion) stays behind `legacy`; no entry opens it.
    const brainRoom = !legacy
    const call = useMemo<CallOptions>(() => preview?.options ?? { engine: 'brain', brain: roomBrain(port.voiceRoomFetch) }, [port, preview?.options])
    // The main app asks its Hub whether the room is open (a Gemini key and a brain employee are set).
    const [closed, setClosed] = useState<'roomClosed' | 'notReady'>()
    useEffect(() => {
        if (preview || !brainRoom) return
        const cancel = new AbortController()
        void port.voiceRoomFetch('/api/voice/room', { cache: 'no-store', signal: cancel.signal })
            .then(async res => {
                if (!res.ok) throw Error()
                const info = await res.json() as { brain?: boolean }
                setClosed(info.brain === true ? undefined : 'roomClosed')
            })
            .catch(() => { if (!cancel.signal.aborted) setClosed('notReady') })
        return () => cancel.abort()
    }, [port, preview, brainRoom])
    const run = (typed?: string, replay?: Turn) => room.run(typed, replay)

    useEffect(() => {
        setDraft('')
        setTyping(false)
        setSettings(false)
        window.speechSynthesis?.getVoices()
        const hide = () => room.reset()
        // A call stays up in the background and across a lost network; it reconnects by itself.
        // Only the hang-up button, closing the page or a long silence ends it.
        const hidden = () => { if (document.hidden && !room.snapshot().calling) hide() }
        const offline = () => { if (!room.snapshot().calling) room.reset(true) }
        document.addEventListener('visibilitychange', hidden)
        window.addEventListener('pagehide', hide)
        window.addEventListener('offline', offline)
        return () => {
            document.removeEventListener('visibilitychange', hidden)
            window.removeEventListener('pagehide', hide)
            window.removeEventListener('offline', offline)
            room.reset()
        }
    }, [room])
    useEffect(() => { setDetails(undefined) }, [turn])
    useEffect(() => { if (typing) field.current?.focus() }, [typing])

    const listening = stage === 'listening'
    const speaking = stage === 'speaking'
    const busy = stage !== 'idle'
    const submitting = stage === 'submitting'
    const result = busy && !speaking ? undefined : turn
    const proposing = Boolean(result?.receipt?.confirmation)
    const expanded = !!result && (proposing || (details?.turn === result ? details.open : result.answer.expand))
    const Title = standalone ? 'h1' : DialogTitle
    const Description = standalone ? 'p' : DialogDescription
    const pending = stage === 'transcribing' || stage === 'checking' || stage === 'chatting'
    const status = reconnecting ? 'reconnecting' : armed ? 'armed' : listening ? 'listening' : stage === 'starting'
        ? brainRoom ? 'realtimeConnecting' : 'starting' : undefined
    const action = submitting ? 'submitting' : listening ? 'finish' : speaking ? 'interrupt' : busy ? 'cancel' : 'start'

    function back() {
        if (settings) setSettings(false)
        else if (calling) room.endCall()
        else if (expanded && result && !proposing) setDetails({ turn: result, open: false })
        else if (typing && !proposing) setTyping(false)
        else return false
        return true
    }

    const content = (
        <>
            <div className="flex shrink-0 items-center justify-between gap-2">
                <IconButton label={t(preview ? 'companion.clear' : 'companion.close')} onClick={() => {
                    room.reset()
                    close()
                }}><CloseIcon className="h-5 w-5" /></IconButton>
                <Title className="text-center text-headline font-medium">
                    {settings ? t('companion.settings') : t('companion.name')}
                    {!settings && scope.kind !== 'overview' ? ' · ' + t('companion.' + scope.kind) : null}
                </Title>
                {settings ? <Button variant="ghost" className="px-2" onClick={() => setSettings(false)}>{t('companion.done')}</Button> :
                    <IconButton label={t('companion.settings')} disabled={proposing || (!calling && busy && !speaking)} onClick={() => {
                        if (calling) room.endCall()
                        else if (speaking) stop()
                        setSettings(true)
                    }}>
                        <MoreHorizontalIcon className="h-6 w-6" />
                    </IconButton>}
            </div>
            <Description className="sr-only">{t(brainRoom ? 'companion.previewPrivacy' : 'companion.privacy')}</Description>
            {stats ? (
                // The back of 小哈: a full-screen sheet with its own scroll, over the room. Always dark, like the design.
                <div className="fixed inset-0 z-20 overflow-y-auto" style={{ background: `radial-gradient(420px 380px at 50% 230px, rgba(98,230,211,.08), transparent 70%) local, ${BACKSIDE_BG}` }}>
                    <div className="mx-auto w-full max-w-[390px] px-6 pt-[max(16px,env(safe-area-inset-top))] pb-[max(40px,env(safe-area-inset-bottom))]">
                        <StatusView log={room.log} back={() => setStats(false)}
                            live={{ calling: Boolean(calling), reconnecting: Boolean(reconnecting), watching: Boolean(watching), brainRoom }} />
                    </div>
                </div>
            ) : settings ? (
                <div className="space-y-4 px-2 text-body">
                    {preview?.settings ?? (brainRoom ? <p>{t('companion.brainConsent')}</p> : null)}
                    {!brainRoom ? <div>
                        <div className="flex min-h-12 items-center justify-between gap-3">{t('companion.speak')}
                            <Switch ariaLabel={t('companion.speak')} checked={readAloud} onCheckedChange={v => room.setSound(v)} />
                        </div>
                        {!preview ? <div className="flex min-h-12 items-center justify-between gap-3">{t('companion.loop')}
                            <Switch ariaLabel={t('companion.loop')} checked={loop} disabled={!readAloud} onCheckedChange={v => room.setLoop(v)} />
                        </div> : null}
                        {!preview && loop ? <div className="flex min-h-12 items-center justify-between gap-3">{t('companion.barge')}
                            <Switch ariaLabel={t('companion.barge')} checked={barge} onCheckedChange={v => room.setBarge(v)} />
                        </div> : null}
                    </div> : null}
                    {!preview ? <div className="space-y-2 text-footnote text-[var(--social-fg-muted)]">
                        {loop ? <p>{t('companion.continuous')}</p> : null}
                        {barge ? <p>{t('companion.bargeTip')}</p> : null}
                        <p>{t('companion.privacy')}</p>
                    </div> : null}
                </div>
            ) : (
                <>
                    <div className="flex shrink-0 grow flex-col items-center justify-center gap-3">
                        <div className="relative w-full">
                            <H01 mode={mode} level={level} large={standalone && !typing} compact={expanded} voice={room.voiceLevel}
                                onBack={brainRoom ? () => setStats(true) : undefined}
                                gaze={watching && wellbeing?.present ? wellbeing.gaze : undefined} expression={empathy(watching ? wellbeing?.mood : undefined)} />
                            {watching ? <SelfView stream={room.cameraStream()} /> : null}
                        </div>
                        {watching && wellbeing ? <MoodLine wellbeing={wellbeing} /> : null}
                        {cameraIssue ? <StatusMessage tone="caution" className="text-footnote">{t('companion.camera.' + cameraIssue)}</StatusMessage> : null}
                        {brainRoom ? <Button variant="ghost" className="h-8 text-footnote" onClick={() => setStats(true)}>{t('companion.stats.open')}</Button> : null}
                        <div role="status" className="text-center text-body text-[var(--social-fg-muted)] empty:hidden">
                            {status ? t('companion.' + status) : pending ? <WaitCue /> : calling
                                ? t(speaking ? 'companion.cutIn' : 'companion.listening') : null}
                        </div>
                        {result ? (
                            <>
                                <p aria-live="polite" className={'w-full whitespace-pre-line text-balance break-words text-center ' + (proposing ? 'text-headline' : 'text-title')}>
                                    {result.answer.text}
                                </p>
                                {!expanded && result.receipt?.area === 'attention' && result.receipt.outcome === 'read'
                                    && result.receipt.rows.length === 1 ? (
                                    <FitText kind="preview" lines={2} text={result.receipt.rows[0].label}
                                        className="w-full text-center text-body text-[var(--social-fg-muted)]" />
                                ) : null}
                                <div className="flex items-center justify-center gap-1 empty:hidden">
                                    {!proposing ? (
                                        <Button variant="ghost" aria-expanded={expanded} onClick={() => setDetails({ turn: result, open: !expanded })}>
                                            {t(expanded ? 'companion.hide' : result.receipt?.outcome === 'draft' ? 'companion.showDraft'
                                                : result.checked ? 'companion.show' : 'companion.details')}
                                            <ChevronDownIcon className={expanded ? 'h-4 w-4 rotate-180' : 'h-4 w-4'} />
                                        </Button>
                                    ) : null}
                                    {(!proposing || speaking) && !calling && !brainRoom ? (
                                        <IconButton label={speaking ? t('companion.stop') : t('companion.play')}
                                            onClick={() => speaking ? stop() : void run(undefined, result)}>
                                            {speaking ? <StopSquareIcon className="h-5 w-5" /> : <SpeakerIcon className="h-5 w-5" />}
                                        </IconButton>
                                    ) : null}
                                </div>
                                {expanded ? <Details turn={result} title={title} select={brainRoom ? undefined : i => {
                                    if (calling) room.endCall()
                                    void run('第' + (i + 1) + '项')
                                }} /> : null}
                            </>
                        ) : (pending || calling && listening) && transcript ? <p className="w-full break-words text-center text-body">{transcript}</p> : null}
                        {issue ? <StatusMessage tone="caution" className="text-body">{t('companion.' + issue)}</StatusMessage>
                            : closed && !calling ? <StatusMessage tone="caution" className="text-body">{t('companion.' + closed)}</StatusMessage> : null}
                        {brain?.map(item => <BrainLine key={item.startedAt} item={item} />)}
                    </div>
                    {proposing ? (
                        <div className="shrink-0 space-y-3">
                            <p className="text-center text-footnote text-[var(--social-fg-muted)]">{t('companion.expiry')}</p>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="secondary" className="grow" onClick={() => void room.decide('cancel')}>{t('companion.decline')}</Button>
                                <Button className="grow" onClick={() => void room.decide('apply')}>{t('companion.apply')}</Button>
                            </div>
                        </div>
                    ) : calling ? (
                        <div className="flex min-h-24 shrink-0 flex-col items-center gap-1">
                            <Button size="lg" className="min-w-44" onClick={room.endCall}>
                                <StopSquareIcon className="h-5 w-5" />{t('companion.hangup')}
                            </Button>
                            <div className="flex items-center gap-1">
                                {speaking || pending ? <Button variant="ghost" onClick={room.quiet}>{t('companion.quiet')}</Button>
                                    : brainRoom ? null : <Button variant="ghost" onClick={() => { room.endCall(); setTyping(true) }}>
                                        <ChatBubbleIcon className="h-4 w-4" />{t('companion.keyboard')}
                                    </Button>}
                                {brainRoom ? <Button variant="ghost" aria-pressed={Boolean(watching)} onClick={() => void room.toggleCamera()}>
                                    <EyeIcon className="h-4 w-4" />{t(watching ? 'companion.camera.off' : 'companion.camera.on')}
                                </Button> : null}
                            </div>
                        </div>
                    ) : typing && (!busy || speaking) ? (
                        <form className="flex shrink-0 items-center gap-2" onSubmit={e => {
                            e.stopPropagation()
                            e.preventDefault()
                            if (!draft.trim()) return
                            void run(draft)
                            setDraft('')
                        }}>
                            <IconButton label={t('companion.voice')} onClick={() => { stop(); setTyping(false) }}>
                                <MicIcon className="h-5 w-5" />
                            </IconButton>
                            <TextField ref={field} wrapperClassName="min-w-0 flex-1" variant="pill" value={draft} autoComplete="off" maxLength={200}
                                onChange={e => setDraft(e.target.value)} aria-label={t('companion.type')} placeholder={t('companion.type')} />
                            <IconButton type="submit" label={t('companion.ask')} disabled={!draft.trim()} variant="filled">
                                <SendArrowIcon className="h-5 w-5" />
                            </IconButton>
                        </form>
                    ) : (
                        <div className="flex min-h-24 shrink-0 flex-col items-center gap-1">
                            {brainRoom ? <p className="max-w-sm px-3 pb-2 text-center text-footnote text-[var(--social-fg-muted)]">
                                {t('companion.brainConsent')}
                            </p> : null}
                            <Button size="lg" className="min-w-44" disabled={submitting || (brainRoom && Boolean(closed))}
                                onClick={() => listening ? room.finishSpeaking() : busy && !speaking ? stop() :
                                    brainRoom ? void room.startCall(call) : void run()}>
                                {busy && !speaking ? <StopSquareIcon className="h-5 w-5" /> : <MicIcon className="h-5 w-5" />}
                                {t(brainRoom ? 'companion.startRealtime' : 'companion.' + action)}
                            </Button>
                            {brainRoom ? null
                                : listening ? <Button variant="ghost" onClick={stop}>{t('companion.cancel')}</Button>
                                : !busy || speaking ? <Button variant="ghost" onClick={() => { stop(); setTyping(true) }}>
                                    <ChatBubbleIcon className="h-4 w-4" />{t('companion.keyboard')}
                                </Button> : null}
                        </div>
                    )}
                </>
            )}
        </>
    )
    if (standalone) {
        return (
            <main className="h-full overflow-y-auto bg-[var(--social-surface)]" onKeyDown={e => {
                if (e.key === 'Escape' && back()) e.stopPropagation()
            }}>
                <div className="mx-auto flex min-h-full w-full max-w-lg flex-col gap-4 px-5 pt-[max(12px,env(safe-area-inset-top))] pb-[max(28px,env(safe-area-inset-bottom))]">
                    {content}
                </div>
            </main>
        )
    }
    return (
        <DialogContent className="flex max-h-[90dvh] max-w-md flex-col gap-3 overflow-y-auto p-5"
            onOpenAutoFocus={e => e.preventDefault()} onKeyDown={e => e.stopPropagation()}
            onEscapeKeyDown={e => { if (back()) e.preventDefault() }}>
            {content}
        </DialogContent>
    )
}

/** One quiet cue per slow turn, shared by transcription, planning and lookup. */
function WaitCue() {
    const { t } = useTranslation()
    const [show, setShow] = useState(false)
    useEffect(() => {
        const timer = setTimeout(() => setShow(true), 900)
        return () => clearTimeout(timer)
    }, [])
    return show ? t('companion.wait') : null
}

function Details({ turn, title, select }: { turn: Turn; title?: string; select?: (index: number) => void }) {
    const { t } = useTranslation()
    const { receipt, checked, subject, answer } = turn
    const at = receipt?.at ?? checked
    const source = receipt ? t(receipt.source === 'Mate' && receipt.outcome === 'read' ? 'companion.mateRead' : 'companion.outcome.' + receipt.outcome)
        : turn.calculation ? t('companion.localMath') + ' · ' + turn.calculation.formula
        : turn.cloud ? t('companion.cloudAnswer') : turn.chat ? t('companion.modelOnly') : checked ? t('companion.source.work') : undefined
    return (
        <div className="w-full space-y-2 break-words rounded-tile bg-[var(--social-muted)] p-3 text-footnote text-[var(--social-fg-muted)]">
            <p>{turn.question}</p>
            {source ? <p data-outcome={receipt?.outcome}>
                {checked && (subject || title) ? (subject || title) + ' · ' : null}
                {source}{at ? ' · ' + new Date(at).toLocaleTimeString() : null}
            </p> : null}
            {answer.evidence.length ? (
                <ol className={receipt?.confirmation ? 'space-y-2' : 'max-h-48 space-y-2 overflow-y-auto'}>
                    {answer.evidence.map((fact, i) => (
                        <li key={fact.key} className={fact.target && select ? undefined : 'flex flex-wrap items-baseline justify-between gap-x-3'}>
                            {fact.target && select ? (
                                <Button variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal px-0 text-left"
                                    onClick={() => select(i)}>
                                    {i + 1}. {fact.label}
                                </Button>
                            ) : (
                                <div className="text-body font-medium text-[var(--social-fg)]">
                                    {!receipt || receipt.outcome === 'read' ? (i + 1) + '. ' : ''}{fact.label}
                                </div>
                            )}
                            <div>{fact.evidence}</div>
                        </li>
                    ))}
                </ol>
            ) : null}
        </div>
    )
}

/** 一件还在等 Matemind 的事。秒数每秒刷新，步数来自大脑会话里的工具调用次数。 */
function BrainLine({ item }: { item: BrainProgress }) {
    const { t } = useTranslation()
    const [, tick] = useState(0)
    useEffect(() => {
        const timer = setInterval(() => tick(v => v + 1), 1000)
        return () => clearInterval(timer)
    }, [])
    const seconds = Math.max(0, Math.round((performance.now() - item.startedAt) / 1000))
    return (
        <div className="w-full rounded-tile bg-[var(--social-muted)] px-4 py-2 text-center text-footnote text-[var(--social-fg-muted)]" role="status">
            <p className="break-words">{t('companion.brainWaiting', { question: item.question })}</p>
            <p>{t('companion.brainSteps', { steps: String(item.steps), seconds: String(seconds) })}</p>
        </div>
    )
}

/** The user's own camera, small and mirrored, so it is always visible that the camera is on. */
function SelfView({ stream }: { stream?: MediaStream }) {
    const { t } = useTranslation()
    const video = useRef<HTMLVideoElement>(null)
    useEffect(() => {
        const element = video.current
        if (!element || !stream) return
        element.srcObject = stream
        void element.play().catch(() => {})
        return () => { element.srcObject = null }
    }, [stream])
    return (
        <video ref={video} muted playsInline aria-label={t('companion.camera.preview')}
            className="absolute bottom-1 left-1 h-14 w-14 -scale-x-100 rounded-full border-2 border-[var(--social-surface)] object-cover shadow" />
    )
}

/** What 小哈 reads from the camera, in the same rough words it would say. */
function MoodLine({ wellbeing }: { wellbeing: Wellbeing }) {
    const { t } = useTranslation()
    return (
        <p className="text-center text-footnote text-[var(--social-fg-muted)]" role="status">
            {t('companion.mood.' + wellbeing.mood)}{wellbeing.present && wellbeing.seatedMinutes > 0 ? ' · ' + t('companion.mood.seated', { minutes: String(wellbeing.seatedMinutes) }) : ''}
        </p>
    )
}
