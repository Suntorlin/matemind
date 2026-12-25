import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { RunWith } from '@matemind/protocol/v2'
import type { Attachment, Employee } from '../api/model'
import { useEmployees } from '../api/hooks'
import { AttachmentChips, keepFiles, useAttachments, useDropFiles } from './attachments'
import { Avatar } from './Avatar'
import { IconButton, Pick, TextButton } from './Controls'
import { IconClip, IconMic } from './Icons'
import { useAutoGrow } from './autoGrow'
import { toast } from './Overlays'
import { useSpeech } from './speech'

const DRAFT = 'matemind.draft'
/** Set while the draft waits for the network: who it is for ('' = whoever fits). It goes out when the box is on screen and online. */
const WAITS = 'matemind.draft.waits'
export const draftWaits = () => localStorage.getItem(WAITS) !== null && !!localStorage.getItem(DRAFT)
/** Whom the user picked, and the files that are up. They stay on this device with the draft. */
const TO = 'matemind.draft.to', FILES = 'matemind.draft.files', BACK = 'matemind:draftBack'
/** asWork: the user says it is work, whatever it sounds like. again: sends the words that are in the box now that way. */
export type ComposerInput = { text: string; employeeId: string | null; attachments: Attachment[]; asWork?: boolean; again?: () => void; /** What it runs with, picked beside the box. */ with?: RunWith }

const keepText = (key: string, value: string) => { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key) }
/** 撤回: what was sent goes back into the box, in front of what is there now. */
export function putBack(b: Pick<ComposerInput, 'text' | 'employeeId' | 'attachments'>) {
    const now = localStorage.getItem(DRAFT) ?? ''
    keepText(DRAFT, now.trim() ? `${b.text}\n${now}` : b.text)
    if (!now.trim()) keepText(TO, b.employeeId ?? '')
    if (b.attachments.length) keepFiles(FILES, b.attachments)
    window.dispatchEvent(new Event(BACK))
}
/** What the user typed while the words were on their way stays. */
const rest = (now: string, sent: string) => (now.startsWith(sent) ? now.slice(sent.length) : now.replace(sent, '')).trimStart()

/** What an employee looks after, in words, without the areas that only repeat its name. */
function areas(e: Employee): string | undefined {
    if (e.domains === '还没有领域') return undefined
    return e.domains.split('·').map((x) => x.trim()).filter((x) => x && x.toLowerCase() !== e.name.toLowerCase()).join('、') || undefined
}

/** Everyone who takes work, for a 交给谁 list. 小哈 only talks with the user, so it is not in it. */
export function useStaffChoices() {
    const { data = [] } = useEmployees()
    return data.filter((e) => e.position !== 'overseer').map((e) => ({ value: e.id, label: e.name, sub: areas(e), lead: <Avatar id={e.id} size={28} /> }))
}

/**
 * The box of 收件箱: one thing or many, typed, spoken or dropped in. Desktop: on top. Phone: above the tab bar, one line
 * until it is used. It keeps the draft on this device until it is sent. The text stays while onSend is pending and when
 * it rejects.
 */
export function Composer(props: { onSend: (input: ComposerInput) => Promise<unknown>; busy?: boolean; autoFocus?: boolean; /** More to pick for these words, beside 交给谁. */ tools?: ReactNode }) {
    const [text, setText] = useState(() => localStorage.getItem(DRAFT) ?? '')
    const [waits, setWaits] = useState(draftWaits)
    const [to, setTo] = useState(() => localStorage.getItem(TO) ?? ''), [near, setNear] = useState(false)
    const files = useAttachments(FILES), staff = useStaffChoices(), { reload } = files
    const dropping = useDropFiles(files.add)
    const speech = useSpeech((t) => setText((v) => v + t), (reason) => toast(`听不了：${reason}。先打字吧`))
    const form = useRef<HTMLFormElement>(null), area = useRef<HTMLTextAreaElement>(null), pick = useRef<HTMLInputElement>(null)
    const shown = text + speech.interim
    useAutoGrow(area, shown)
    const holds = text.trim() !== '' || files.files.length > 0
    useEffect(() => keepText(DRAFT, text), [text])
    // A pick alone is not kept: days later it would send new words to somebody by surprise.
    useEffect(() => keepText(TO, holds ? to : ''), [holds, to])
    useEffect(() => { if (to && staff.length && !staff.some((s) => s.value === to)) setTo('') }, [to, staff])
    useEffect(() => {
        const back = () => { setText(localStorage.getItem(DRAFT) ?? ''); setTo(localStorage.getItem(TO) ?? ''); reload() }
        window.addEventListener(BACK, back)
        return () => window.removeEventListener(BACK, back)
    }, [reload])
    useEffect(() => { if (waits) localStorage.setItem(WAITS, to); else localStorage.removeItem(WAITS) }, [waits, to])
    useEffect(() => { if (props.autoFocus) area.current?.focus({ preventScroll: true }) }, [props.autoFocus])
    // Folding on blur would move the button away under the finger, so only a touch elsewhere folds the box.
    useEffect(() => {
        if (!near) return
        const away = (e: Event) => { const n = e.target as Element; if (!form.current?.contains(n) && !n.closest?.('[data-v2-overlay]')) setNear(false) }
        document.addEventListener('pointerdown', away, true)
        return () => document.removeEventListener('pointerdown', away, true)
    }, [near])
    const typed = shown.trim().length > 0
    const open = near || typed || speech.listening || files.files.length > 0 || !!to
    /** Two Enters in one moment are one thing. */
    const going = useRef(false)
    const send = async (asWork = false) => {
        if (!typed || props.busy || going.current) return
        const words = shown
        if (speech.listening) { speech.cancel(); setText(words) }
        if (!navigator.onLine) {
            // Files cannot be kept for later on this device, so words that go with a file are not promised.
            if (files.files.length > files.ready.length) toast('没有网络，附件传不上。字还在框里')
            else setWaits(true)
            return
        }
        setWaits(false)
        if (files.held()) return
        const went = files.files.map((f) => f.key)
        going.current = true
        try {
            await props.onSend({ text: words.trim(), employeeId: to || null, attachments: files.ready, asWork, again: () => void now.current(true) })
            // Read from the device, not from this render: the page may have gone, and more was typed since.
            const left = rest(localStorage.getItem(DRAFT) ?? '', words)
            keepText(DRAFT, left); keepText(TO, '')
            setText(left); setTo(''); files.clear(went)
            if (!left) setNear(false)
        } catch { area.current?.focus({ preventScroll: true }) /* the page says why; the text stays, ready to change */ } finally { going.current = false }
    }
    const now = useRef(send)
    now.current = send
    useEffect(() => {
        if (!waits || props.busy) return
        let t: ReturnType<typeof setTimeout> | undefined
        // The browser says online a moment before requests get through.
        // The same words may wait in another tab too. The mark is on the device: the tab that takes it sends, the others let go.
        const take = () => { if (localStorage.getItem(WAITS) === null) { setWaits(false); setText(localStorage.getItem(DRAFT) ?? ''); return false } localStorage.removeItem(WAITS); return true }
        const mine = () => (navigator.locks ? navigator.locks.request(WAITS, take) : Promise.resolve(take()))
        const go = () => { clearTimeout(t); t = setTimeout(() => { if (navigator.onLine) void mine().then((ok) => (ok ? now.current() : undefined)) }, 800) }
        if (navigator.onLine) go()
        window.addEventListener('online', go)
        return () => { clearTimeout(t); window.removeEventListener('online', go) }
    }, [waits, props.busy])
    return (
        <form ref={form} className="m-prompt" data-open={open || undefined} onSubmit={(e) => { e.preventDefault(); void send() }}>
            <AttachmentChips files={files.files} onRemove={files.remove} onRetry={files.retry} />
            <textarea ref={area} rows={1} value={shown} aria-label="交代事情" onFocus={() => setNear(true)}
                onChange={(e) => { if (speech.listening) speech.cancel(); setWaits(false); setText(e.target.value) }}
                placeholder={dropping ? '松手就加进来' : speech.listening ? '在听，说完点一下' : '说一件事，或者一口气说很多件'}
                onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); files.add(e.clipboardData.files) } }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send() } }} />
            {waits ? <div className="m-prompt__waits m-note" role="status">先存着，连上就发<TextButton onClick={() => setWaits(false)}>先不发</TextButton></div> : null}
            <div className="m-prompt__bar">
                <IconButton label="附件" onClick={() => pick.current?.click()}><IconClip /></IconButton>
                <input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files) files.add(e.target.files); e.target.value = '' }} />
                <Pick look="pill" label="交给谁" value={to} onPick={setTo} options={[{ value: '', label: '自动', sub: '分给对的人' }, ...staff]} />
                {props.tools}
                <span className="m-prompt__send">
                    {speech.listening || (speech.supported && !typed) ? <button key="mic" type="button" className={`s-btn s-btn--${speech.listening ? 'primary' : 'secondary'}`} aria-pressed={speech.listening} aria-label={speech.listening ? '说完了' : '说话'} title={speech.listening ? '说完了' : '说话'} onClick={speech.toggle}><span className="s-btn__icon"><IconMic /></span>{speech.listening ? '说完了' : null}</button>
                        : <button key="send" type="submit" className="s-btn s-btn--primary" disabled={!typed || props.busy || files.uploading} aria-busy={props.busy || undefined}>{files.uploading ? '在传' : '交代'}</button>}
                </span>
            </div>
        </form>
    )
}
