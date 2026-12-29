import { useEffect, useRef, useState, type ReactNode, type SVGProps } from 'react'
import type { LinkTarget } from '../../api/model'
import { AttachmentChips, useDropFiles, type useAttachments } from '../attachments'
import { useAutoGrow } from '../autoGrow'
import { Button, IconButton, TextButton } from '../Controls'
import { IconClip, IconFile, IconInbox, IconMute } from '../Icons'
import { useKept } from '../keep'
import { Fail, Row } from '../Layout'
import { Moved } from './settings'

export const IconTrash = (p: SVGProps<SVGSVGElement>) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></svg>

/** The top of an opened schedule: its name, which can be changed, and what is done with the whole of it. */
export function PlanHead(props: { children: ReactNode; end: ReactNode }) {
    // The window takes the focus here, not in the name: opening one is not changing it, and a phone keeps its keyboard down.
    return <div className="m-planhead" tabIndex={-1} data-autofocus=""><div className="m-planhead__t">{props.children}</div>{props.end}</div>
}

/** A time next to whose clock it is on. */
export function PlanTime(props: { children: ReactNode }) {
    return <div className="m-plantime">{props.children}</div>
}

/**
 * Many lines of text, changed where they stand (LongEdit of memory is for one paragraph: there Enter saves). Leaving saves, and so does 保存; Esc or 不改了 puts the old text back.
 * What is typed is kept on this device under `keep` until it is saved. When the text was changed elsewhere since the user
 * began, nothing is saved by itself: both texts can be read and the user picks. onSave rejects when it fails.
 */
export function PlanText(props: { label: string; value: string; placeholder?: string; keep: string; onSave: (next: string) => Promise<unknown> }) {
    const { value } = props, [kept, setKept] = useKept(props.keep), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null)
    const area = useRef<HTMLTextAreaElement>(null), text = kept?.text ?? value, changed = !!text.trim() && text.trim() !== value.trim(), moved = changed && !!kept && kept.was !== value
    useAutoGrow(area, text)
    // Two pages keep under the same key: the one that saved cleared it, so what is still typed here is put down again.
    useEffect(() => { setError(null); setKept((d) => d) }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
    const drop = () => { setKept(() => undefined); setError(null) }
    const save = async () => {
        if (!changed) { if (kept) drop(); return }
        if (busy) return
        setBusy(true); setError(null)
        // What was typed while it went out is a new draft on top of the saved text.
        try { await props.onSave(text.trim()); setKept((d) => (d && d.text !== text ? { text: d.text, was: text.trim() } : undefined)) } catch (e) { setError(e) } finally { setBusy(false) }
    }
    return (
        <div className="m-plantext" onBlur={(e) => { if (!moved && !e.currentTarget.contains(e.relatedTarget)) void save() }}>
            {moved ? <Moved now={value}>这段刚在别处改过。下面是你写的，还没存。</Moved> : null}
            <textarea ref={area} rows={3} value={text} aria-label={props.label} placeholder={props.placeholder} spellCheck={false} onChange={(e) => { const next = e.target.value; setKept((d) => ({ text: next, was: d?.was ?? value })) }}
                onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === 'Escape' && kept && !moved) { e.stopPropagation(); drop() } if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !moved) { e.preventDefault(); void save() } }} />
            {error && !moved ? <Fail what="没改成" error={error} onRetry={() => void save()} /> : null}
            {/* The text keeps the focus while one of these is pressed: leaving it would save first. */}
            {changed ? <div className="m-plantext__do" onMouseDown={(e) => e.preventDefault()}><Button small busy={busy} onClick={() => void save()}>{moved ? '存我的，盖掉那边的' : '保存'}</Button><TextButton onClick={drop}>{moved ? '留那边的' : '不改了'}</TextButton></div> : null}
        </div>
    )
}

/** Many lines and files, for something new. Files come from the button, a paste or a drop. */
export function PlanWrite(props: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; files: ReturnType<typeof useAttachments> }) {
    const area = useRef<HTMLTextAreaElement>(null), pick = useRef<HTMLInputElement>(null), { files } = props, dropping = useDropFiles(files.add)
    useAutoGrow(area, props.value)
    return (
        <div className="m-plantext">
            <label className="m-field"><span className="m-note">{props.label}</span>
                <textarea ref={area} rows={3} data-autofocus="" value={props.value} placeholder={dropping ? '松手就加进来' : props.placeholder} onChange={(e) => props.onChange(e.target.value)}
                    onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); files.add(e.clipboardData.files) } }} />
            </label>
            <AttachmentChips files={files.files} onRemove={files.remove} onRetry={files.retry} />
            <div><IconButton label="附件" onClick={() => pick.current?.click()}><IconClip /></IconButton><input ref={pick} type="file" multiple hidden onChange={(e) => { if (e.target.files) files.add(e.target.files); e.target.value = '' }} /></div>
        </div>
    )
}

/** Files that go with it every time. */
export function PlanFiles(props: { files: { name: string; size: string }[] }) {
    return <ul className="m-planfiles m-note" aria-label="附件">{props.files.map((f, i) => <li key={`${i}-${f.name}`}><IconFile />{f.name}{f.size ? ` ${f.size}` : ''}</li>)}</ul>
}

export const REPORT_CHOICES = [{ value: 'yes', label: '要汇报', sub: '结果放进收件箱，只留最新一张' }, { value: 'no', label: '不用汇报', sub: '自己关掉，出问题或要你处理才找你' }]

/** 要汇报 or not, on the line of a schedule: a press turns it. unset: nobody chose it yet. */
export function ReportMark(props: { on: boolean; unset: boolean; label: string; busy?: boolean; onFlip: () => void }) {
    const unset = props.unset && !props.on, says = props.on ? '要汇报' : unset ? '还没选' : '不用汇报'
    return <button type="button" className="m-reportmark" data-on={props.on || undefined} data-unset={unset || undefined} aria-pressed={props.on} aria-label={`${props.label}：${says}`} title={`${says}。点一下改成${props.on ? '不用汇报' : '要汇报'}`} disabled={props.busy} onClick={props.onFlip}><span>{props.on ? <IconInbox /> : <IconMute />}<span className="m-desk-only">{says}</span></span></button>
}

/** The two controls at the end of the line of a schedule. */
export const PlanEnd = (props: { children: ReactNode }) => <span className="m-planend">{props.children}</span>

/** One run: when, and what came of it. It opens what was made. */
export function RunRow(props: { icon: ReactNode; when: string; note: string; end?: ReactNode; to?: LinkTarget | null }) {
    return <Row lead={props.icon} title={props.when} note={props.note} end={props.end} to={props.to ?? undefined} />
}

/** Keeps the bar of 多选 in sight while the list scrolls. */
export function StickyBar(props: { children: ReactNode }) {
    return <div className="m-crowbatch">{props.children}</div>
}
