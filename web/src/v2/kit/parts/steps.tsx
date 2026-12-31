import { useEffect, useId, useState, type ReactNode } from 'react'
import { IconCheck, IconDown, IconStaff } from '../Icons'
import { Clamp } from './read'

export type StepLine = { key: string; text: string; done: boolean; soft?: boolean }
const LAST = 4

/** The words of the user, with what can still be done with them beside them, never on a line of its own. */
export const Asked = (props: { children: ReactNode; end?: ReactNode }) => (props.end ? <div className="m-said1">{props.children}{props.end}</div> : <>{props.children}</>)

/** How long it takes already, second by second. */
export function Clock(props: { since: number; say: (ms: number) => string }) {
    const [now, setNow] = useState(Date.now)
    useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
    return <span className="m-num">{props.say(Math.max(0, now - props.since))}</span>
}

const line = (s: StepLine, live: boolean) => <li key={s.key} data-now={live || undefined} data-soft={s.soft || undefined}>{live ? <i className="m-pulse" aria-hidden="true" /> : <IconCheck />}<span className="m-clamp2">{s.text}</span></li>

/** What is being done now: the last steps, the newest one alive. The older ones open on a click. */
export function LiveSteps(props: { steps: StepLine[] }) {
    const [all, setAll] = useState(false), { steps } = props, shown = all ? steps : steps.slice(-LAST), more = steps.length - shown.length
    if (!steps.length) return null
    return <ol className="m-steplist m-note" aria-label="正在做的步骤" aria-live="polite">{more ? <li><button type="button" className="m-link" onClick={() => setAll(true)}>前面还有 {more} 步</button></li> : null}{shown.map((s, i) => line(s, !s.done || i === shown.length - 1))}</ol>
}

/** How an answer came about: one line, all steps on a click. */
export function DoneSteps(props: { say: string; steps: StepLine[] }) {
    const [open, setOpen] = useState(false), id = useId()
    if (!props.steps.length) return <span className="m-note">{props.say}</span>
    return (
        <>
            <button type="button" className="m-link m-stepsum" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{props.say}<IconDown className={open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
            {open ? <ol id={id} className="m-steplist m-note" aria-label="做过的步骤">{props.steps.map((s) => line(s, false))}</ol> : null}
        </>
    )
}

/** What else was said on a page: one line under the newest words, with how it began; all of it on a click, right here. */
export function OlderWords(props: { id: string; say: string; first: string; open: boolean; onFlip: () => void; children: ReactNode }) {
    const id = useId()
    return (
        <div className="m-later" id={props.id}>
            <button type="button" className="m-link m-stepsum" aria-expanded={props.open} aria-controls={id} onClick={props.onFlip}><span className="m-later__n">{props.say}</span>{props.open ? null : <span className="m-note m-clamp1">{props.first}</span>}<IconDown className={props.open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
            {props.open ? <div id={id} role="group" aria-label={props.say}>{props.children}</div> : null}
        </div>
    )
}

/** Something newer came while the user reads: said at the lower edge of the text, so that nothing on the page moves. A click shows it. */
export const NewerWords = (props: { say: string; onShow: () => void }) => <div className="m-newer" role="status"><button type="button" onClick={props.onShow}><b>有新的</b><span className="m-clamp1">{props.say}</span><span className="m-newer__go">看 ›</span></button></div>

/** What an employee had with the others for this question: one line, their words on a click. */
export function PeerSteps(props: { say: string; words: { key: string; lead: string; text: string }[] }) {
    const [open, setOpen] = useState(false), id = useId()
    return (
        <div className="m-peers">
            <button type="button" className="m-link m-stepsum" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><IconStaff />{props.say}<IconDown className={open ? 'm-chev m-chev--up' : 'm-chev'} /></button>
            {open ? <ol id={id} className="m-steplist m-note" aria-label="员工之间说的">{props.words.map((w) => <li key={w.key}><IconCheck /><div><b>{w.lead}</b><Clamp lines={3}>{w.text}</Clamp></div></li>)}</ol> : null}
        </div>
    )
}
