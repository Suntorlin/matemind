import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref, type UIEvent } from 'react'
import { createPortal } from 'react-dom'
import type { AgentState, Attachment, Decision } from '../api/model'
import { AttachmentChips, useAttachments, useDropFiles } from './attachments'
import { DRAFTED, both, dropDraft, readDraft, returnDraft, writeDraft } from './draft'
import { useAutoGrow } from './autoGrow'
import { Avatar } from './Avatar'
import { Button, IconButton, Options, Pick, TextButton, type Own } from './Controls'
import { IconAsk, IconBack, IconCheck, IconClip, IconDone, IconDown, IconMic, IconMore, IconNext, IconPin } from './Icons'
import { Stats, type StatOf } from './Layout'
import { plain } from './words'
import { A, P, useGo } from './links'
import { NotesLine } from './parts/notes'
import { AskAbout, AskPictures } from './parts/ask'
import { AskedIn } from './parts/card'
import { Refs, Settled, type Jump } from './parts/read'
import { notesSent, packNotes, type NoteSet } from './noteStore'
import { useOnline } from './Shell'
import { toast } from './Overlays'
import { useSpeech } from './speech'

/** Reading on by this much folds what stands below the text on a phone. */
const READING = 24
/**
 * The reading layout: the text on the left, what the user decides on the right, the dialogue below. No `side` = one column.
 * fold: on a phone the side stands below the text and takes its room. It becomes one line, how many and the first question,
 * as soon as the user reads on; a tap opens it. A new `key` opens it again.
 */
export function Work(props: { side?: ReactNode; fold?: { key: string | number; n: number; first: string }; dock?: ReactNode; mainRef?: Ref<HTMLDivElement>; children: ReactNode }) {
    const { fold } = props, [folded, setFolded] = useState<string | number | null>(null), shut = !!fold && folded === fold.key
    // Only what the finger does counts: a jump to a report also scrolls.
    const way = useRef({ top: 0, sum: 0, byHand: false }), hand = () => { way.current.byHand = true }
    useEffect(() => { way.current = { top: 0, sum: 0, byHand: false } }, [fold?.key])
    const scroll = (e: UIEvent<HTMLDivElement>) => {
        const w = way.current, top = e.currentTarget.scrollTop, by = top - w.top
        w.top = top; w.sum = by > 0 && w.byHand ? w.sum + by : 0
        if (fold && !shut && w.sum > READING) { w.sum = 0; setFolded(fold.key) }
    }
    return (
        <div className={`m-work${props.side ? '' : ' m-work--one'}`}>
            <div className="m-work__main" ref={props.mainRef} onScroll={scroll} onTouchMove={hand} onWheel={hand} onKeyDown={hand}><article className="m-work__doc">{props.children}</article></div>
            {props.side ? <aside className="m-work__side" aria-label="要你定的" data-folded={shut || undefined}>
                {fold ? <button type="button" className="m-oneline" aria-expanded={!shut} aria-label={fold.n ? `${fold.n} 个要你定` : '都定了'} onClick={() => { way.current.sum = 0; setFolded(shut ? null : fold.key) }}>{fold.n ? <IconAsk /> : <IconDone />}{fold.n ? <span className="m-num">{fold.n}</span> : null}<span className="m-clamp1">{!fold.n ? '都定了' : shut ? fold.first : '要你定的'}</span><IconDown /></button> : null}
                {props.side}
            </aside> : null}
            {props.dock}
        </div>
    )
}

/**
 * A wide window (see useWide): what to switch between on the left, the open one (a Work) next to it. The list stands outside
 * the Work, so it keeps its place and what is unfolded while the user switches. No list = only the Work.
 */
export function WithList(props: { list?: ReactNode; children: ReactNode }) {
    return props.list ? <div className="m-three">{props.list}{props.children}</div> : <>{props.children}</>
}

const scrolled = new Map<string, number>()
/** The list of `Work`: its head stays, its rows scroll. It keeps its place when the user leaves and comes back. ↑ ↓ walk the rows. */
export function WorkList(props: { label: string; head: ReactNode; foot?: ReactNode; /** Listeners for all rows (a right click). */ box?: HTMLAttributes<HTMLDivElement>; ready: boolean; children: ReactNode }) {
    const box = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        if (!props.ready || !box.current) return
        const was = scrolled.get(props.label)
        if (was !== undefined) box.current.scrollTop = was
        else box.current.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' })
    }, [props.ready, props.label])
    const walk = (e: KeyboardEvent) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        const all = [...(box.current?.querySelectorAll<HTMLElement>('a[href], .m-bunch__b') ?? [])], i = all.indexOf(document.activeElement as HTMLElement)
        if (i < 0) return
        e.preventDefault()
        all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))].focus()
    }
    return (
        <nav className="m-work__list" aria-label={props.label} onKeyDown={walk}>
            {props.head}
            <div className="m-work__rows" ref={box} {...props.box} onScroll={(e) => scrolled.set(props.label, e.currentTarget.scrollTop)}>{props.children}</div>
            {props.foot}
        </nav>
    )
}

/**
 * One thing in a WorkList: who, what, when. The whole title is the tooltip. onMore: 「更多」 comes in the place of the time
 * under the pointer. picked: the list is in 多选, and the row is a tick box instead of a link.
 */
export function ListRow(props: { who?: string | null; state?: AgentState; title: string; end?: ReactNode; pinned?: boolean; to: string; current?: boolean; onMore?: (from: HTMLElement) => void; picked?: boolean; onPick?: () => void }) {
    if (props.onPick) return <li><button type="button" role="checkbox" aria-checked={!!props.picked} className="m-listrow" onClick={props.onPick}><span className="m-tick" data-on={props.picked || undefined}>{props.picked ? <IconCheck /> : null}</span><span className="m-clamp1" title={props.title}>{props.title}</span><span className="m-note">{props.end}</span></button></li>
    return <li className="m-listli"><A to={props.to} className="m-listrow" current={props.current}>{props.who !== undefined ? <Avatar id={props.who} state={props.state} size={24} /> : null}<span className="m-clamp1" title={props.title}>{props.title}</span><span className="m-note m-listrow__end">{props.pinned ? <IconPin role="img" aria-hidden={false} aria-label="置顶" /> : null}{props.end}</span></A>{props.onMore ? <button type="button" className="m-iconbtn m-listmore" aria-label={`更多：${props.title}`} onClick={(e) => props.onMore!(e.currentTarget)}><IconMore /></button> : null}</li>
}

/** One part of the right column, under a title of the size of the other columns. */
export function SidePart(props: { title: string; n?: number; children: ReactNode }) {
    return <section className="m-sidepart"><div className="m-sidehead"><h2 className="m-heading">{props.title}</h2>{props.n ? <span className="m-note m-num">{props.n}</span> : null}</div>{props.children}</section>
}

/** One thing that was handed in: a report opens here, a link in a new tab. */
export function Good(props: { icon: ReactNode; title: string; stats?: StatOf[]; end?: ReactNode; current?: boolean; onClick?: () => void; href?: string }) {
    const body = <>{props.icon}<span className="m-clamp2" title={props.title}>{props.title}</span><span className="m-note m-good__e">{props.stats ? <Stats list={props.stats} /> : null}{props.end}</span></>
    return <li>{props.href ? <a className="m-good" href={props.href} target="_blank" rel="noopener noreferrer">{body}</a> : <button type="button" className="m-good" aria-current={props.current || undefined} onClick={props.onClick}>{body}</button>}</li>
}

/** The other ones: one line that stays in its place, and the list opens under it. */
export function OlderGoods(props: { say: string; open: boolean; onFlip: () => void; children: ReactNode }) {
    return <><button type="button" className="m-link m-stepsum" aria-expanded={props.open} onClick={props.onFlip}>{props.say}<IconDown className={props.open ? 'm-chev m-chev--up' : 'm-chev'} /></button>{props.open ? props.children : null}</>
}

let talkAt = 0
/** 跟他说: opens a dialogue with the cursor in its box, whenever the page is there. */
export function useTalk() {
    const go = useGo()
    return (id: string) => { talkAt = Date.now(); go(P.item(id)) }
}

/**
 * The dialogue box under the text: type, speak, and (files) attach, paste or drop files. Enter sends, Shift+Enter breaks
 * the line; the box grows with the words. The words come back when sending fails, and files stay until they are sent.
 * draft: what the words are about (an item, a question). They stay on this device under that name until they are sent.
 * onStop: the employee is at work now; while the box is empty its button stops it.
 * notes: 批注 that are not sent yet. They go out with the words as one message (noted), and stay when that fails. about: the question the words are about.
 */
export function Dock(props: { placeholder: string; onSend: (text: string, attachments: Attachment[], noted?: true) => unknown; busy?: boolean; disabled?: boolean; draft?: string; files?: boolean; onStop?: () => void; notes?: { sets: NoteSet[]; onOpen?: (s: NoteSet) => void; about?: string } }) {
    const { draft } = props, [v, show] = useState(() => readDraft(draft)), about = useRef(draft)
    const files = useAttachments(), area = useRef<HTMLTextAreaElement>(null), pick = useRef<HTMLInputElement>(null)
    const add = (list: FileList | File[]) => { if (props.files) { files.add(list); area.current?.focus({ preventScroll: true }) } }
    const dropping = useDropFiles(add)
    useEffect(() => {
        if (about.current !== draft) { about.current = draft; show(readDraft(draft)) }
        const on = (e: Event) => { if ((e as CustomEvent).detail === draft) show(readDraft(draft)) }
        window.addEventListener(DRAFTED, on)
        return () => window.removeEventListener(DRAFTED, on)
    }, [draft])
    // The user came here to talk. A page that took longer than this to open must not take the cursor from something else.
    useEffect(() => { if (!props.disabled && Date.now() - talkAt < 15_000) { talkAt = 0; area.current?.focus({ preventScroll: true }) } }, [props.disabled])
    /** Two Enters in one moment are one message. */
    const going = useRef(false)
    const setV = (t: string) => { show(t); writeDraft(draft, t) }
    const words = useRef(v)
    words.current = v
    const speech = useSpeech((t) => setV(words.current + t), (reason) => toast(`听不了：${reason}。先打字吧`))
    const shown = v + speech.interim, typed = shown.trim().length > 0, open = files.files.length > 0, sets = props.notes?.sets ?? [], noted = sets.length > 0
    useAutoGrow(area, shown)
    const send = async () => {
        const t = shown.trim()
        if ((!t && !noted) || props.busy || props.disabled || going.current) return
        if (speech.listening) speech.cancel()
        if (open && !navigator.onLine) { setV(t); toast('没有网络，附件传不上。字还在框里'); return }
        if (noted && !navigator.onLine) { setV(t); toast('没有网络。批注和字都留着，连上再发'); return }
        if (files.held()) { setV(t); return }
        // On disk the words stay until they are really sent: the page may close on the way.
        writeDraft(draft, t); show('')
        const went = files.files.map((f) => f.key)
        going.current = true
        try { if (noted) { const all = packNotes(sets, t, props.notes?.about); await props.onSend(all, files.ready, true); notesSent(all, sets, t) } else await props.onSend(t, files.ready); files.clear(went); if (readDraft(draft) === t) writeDraft(draft, '') } catch { if (about.current === draft) setV(both(t, words.current)); else if (draft) returnDraft(draft, t) } finally { going.current = false }
    }
    return (
        <div className="m-dock">{noted ? <NotesLine sets={sets} onOpen={props.notes?.onOpen} /> : null}<form onSubmit={(e) => { e.preventDefault(); void send() }}>
            <AttachmentChips files={files.files} onRemove={files.remove} onRetry={files.retry} />
            {props.files ? <><IconButton label="附件" disabled={props.disabled} onClick={() => pick.current?.click()}><IconClip /></IconButton><input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files) add(e.target.files); e.target.value = '' }} /></> : null}
            <textarea ref={area} rows={1} value={shown} disabled={props.disabled} aria-label={props.placeholder} onChange={(e) => { if (speech.listening) speech.cancel(); setV(e.target.value) }}
                placeholder={dropping && props.files ? '松手就加进来' : speech.listening ? '在听，说完点一下' : open ? '再写一句，要它拿附件做什么' : noted ? (props.notes?.about ? `关于「${plain(props.notes.about, 12)}」，还有要说的` : '还有要说的') : props.placeholder}
                onPaste={(e) => { if (props.files && e.clipboardData?.files.length) { e.preventDefault(); add(e.clipboardData.files) } }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } if (e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur() } }} />
            {speech.supported && (speech.listening || !typed) ? <button type="button" className="m-iconbtn m-dock__mic" aria-pressed={speech.listening} aria-label={speech.listening ? '说完了' : '说话'} title={speech.listening ? '说完了' : '说话'} disabled={props.disabled} onClick={speech.toggle}><IconMic /></button> : null}
            {props.onStop && !typed && !open && !noted ? <Button small onClick={props.onStop}>停下</Button> : <Button submit small kind="primary" busy={props.busy} disabled={props.disabled || (!typed && !noted) || files.uploading}>{files.uploading ? '在传' : noted ? '一起发' : '发送'}</Button>}
        </form></div>
    )
}

/** In the place of the box, where nothing more can be said. left: words that were still in it; they are the user's, so they stay in sight. */
export function NoDock(props: { left?: string; children: ReactNode }) {
    return <div className="m-dock m-dock--over"><p className="m-note">{props.children}</p>{props.left ? <p className="m-note">没发出去的字：<span className="m-dock__left">{props.left}</span></p> : null}</div>
}

/**
 * One question to the user: the question with its small tools at the end of the line (依据 and `tools`), one line of why, the options.
 * Answered = one line, 「question → answer」 with `foot`. onOpen: see Options.
 */
export function Ask(props: { decision: Decision; why?: string; refs?: Jump[]; tools?: ReactNode; onPick: (optionId: string) => void; keys?: boolean; busy?: boolean; quiet?: boolean; chosen?: string; onOpen?: () => void; foot?: ReactNode; /** None of the options: the words of the user decide. */ own?: Own; /** What the user should know before they choose. */ hint?: string; /** Its report, when others stand beside it: the line opens it. */ from?: { title: string; when: string; onOpen: () => void } }) {
    const d = props.decision
    if (d.answer) return <section className="m-ask" aria-label={d.question}><Settled question={d.question} answer={d.answer} end={props.foot} /></section>
    return (
        <section className="m-ask" aria-label={d.question}>
            <div className="m-ask__h"><h2>{d.question}</h2>{props.refs?.length || props.tools ? <span className="m-ask__tools">{props.refs?.length ? <Refs list={props.refs} /> : null}{props.tools}</span> : null}</div>
            {props.from ? <AskedIn {...props.from} /> : null}
            {props.hint ? <p className="m-note m-ask__hint">{props.hint}</p> : null}
            <AskAbout text={d.background ?? props.why} detail={d.detail} folded={!!props.onOpen} />
            {props.onOpen ? null : <AskPictures list={d.pictures} report={d.reportId} />}
            <Options options={d.options} onPick={props.onPick} keys={props.keys} disabled={props.busy} quiet={props.quiet} chosen={props.chosen} onOpen={props.onOpen} own={props.own} />
            {props.foot}
        </section>
    )
}

/** Which question of a dialogue is open: ‹ 11 / 11 ›, the same way as the swipe. The number opens the list, newest first. pages: one line a page. */
export function Pager(props: { index: number; pages: string[]; /** Older ones are still being read: the count is not the whole one yet. */ more?: boolean; onGo: (index: number) => void }) {
    const { index, pages } = props
    if (pages.length < 2) return null
    return (
        <div className="m-pager">
            <span className="m-desk-only"><IconButton label="上一问" disabled={index <= 0} onClick={() => props.onGo(index - 1)}><IconBack /></IconButton></span>
            <Pick label="第几问" find="找一问" value={String(index)} onPick={(v) => props.onGo(Number(v))} show={<span className="m-note m-num">{index + 1} / {pages.length}{props.more ? '+' : ''}</span>}
                options={pages.map((sub, n) => ({ value: String(n), label: `第 ${n + 1} 问`, sub })).reverse()} />
            <span className="m-desk-only"><IconButton label="下一问" disabled={index >= pages.length - 1} onClick={() => props.onGo(index + 1)}><IconNext /></IconButton></span>
        </div>
    )
}

/** A full-screen flow over the app (过一遍). Esc leaves; focus stays inside. */
export function FullScreen(props: { title: string; onExit: () => void; center?: ReactNode; end?: ReactNode; children: ReactNode }) {
    const root = useRef<HTMLDivElement>(null), exit = useRef(props.onExit), online = useOnline()
    exit.current = props.onExit
    useEffect(() => {
        const before = document.activeElement as HTMLElement | null
        root.current?.focus({ preventScroll: true })
        const on = (e: globalThis.KeyboardEvent) => {
            if (document.querySelector('.m-scrim, .m-menu')) return
            if (e.key === 'Escape') { e.preventDefault(); exit.current() }
            if (e.key !== 'Tab') return
            const all = [...(root.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), summary, video, audio, iframe, [tabindex="0"]') ?? [])]
            if (!all.length) return
            // Only the two ends turn around. Anything else inside is the browser's to walk, also what this list does not know.
            const at = document.activeElement as HTMLElement, i = all.indexOf(at), out = i < 0 && (at === root.current || !root.current?.contains(at))
            if (out || (e.shiftKey ? i === 0 : i === all.length - 1)) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0].focus() }
        }
        document.addEventListener('keydown', on)
        return () => { document.removeEventListener('keydown', on); if (before?.isConnected) before.focus({ preventScroll: true }) }
    }, [])
    return createPortal(
        <div ref={root} className="m-app m-over" role="dialog" aria-modal="true" aria-label={props.title} tabIndex={-1}>
            <div>
                <div className="m-over__bar"><span><TextButton onClick={props.onExit}>退出</TextButton></span><span className="m-note m-num">{props.center}</span><span>{props.end}</span></div>
                {online ? null : <div className="m-bar" role="status">没有网络。你选的和写的先存着，连上就发。</div>}
            </div>
            {props.children}
        </div>, document.body)
}
