import type { ReactNode } from 'react'
import { Pick } from '../Controls'
import { IconNext } from '../Icons'
import { A } from '../links'

/** One thing with everything it still needs from the user: what it is, its newest hand-in, and its questions under it. */
export function ItemCard(props: { lead: ReactNode; title: string; to: string; /** Its newest report, one line. The line opens it. */ latest?: { title: string; when: string; to: string }; end?: ReactNode; more?: ReactNode; children: ReactNode }) {
    const { latest } = props
    return (
        <li className="m-icard" aria-label={props.title}>
            <div className="m-icard__h">
                {props.lead}
                <A to={props.to} className="m-icard__t m-rowtitle m-clamp2">{props.title}</A>
                <span className="m-icard__e m-note">{props.end}</span>
                {props.more}
            </div>
            {latest ? <A to={latest.to} className="m-icard__l"><span className="m-note">最新</span><span className="m-clamp1">{latest.title}</span><span className="m-note">{latest.when}</span><IconNext /></A> : null}
            <ul className="m-icard__q">{props.children}</ul>
        </li>
    )
}

/** One question on the card: its words, where it was asked, and its options at the end of the line. Phone: the options go under it. */
export function CardAsk(props: { id: string; /** Its options do not fit beside it: they stand under it. */ long?: boolean; question: string; /** What it is about (AskAbout). */ about?: ReactNode; /** Beside the words and the options; on a phone between them. */ pictures?: ReactNode; from?: { title: string; when: string; to: string }; children: ReactNode; foot?: ReactNode }) {
    const { from } = props
    return (
        <li className={`m-cask${props.long ? ' m-cask--long' : ''}${props.pictures ? ' m-cask--pics' : ''}`} data-ask={props.id}>
            <div className="m-cask__b">
                <h3 className="m-rowtitle">{props.question}</h3>
                {props.about}
                {from ? <A to={from.to} className="m-cask__f m-note" label={`看出处：《${from.title}》，${from.when}`}><span className="m-clamp1">出自《{from.title}》</span><span>{from.when}</span><IconNext /></A> : null}
            </div>
            {props.pictures ? <div className="m-cask__p">{props.pictures}</div> : null}
            <div className="m-cask__o">{props.children}</div>
            {props.foot ? <div className="m-cask__x">{props.foot}</div> : null}
        </li>
    )
}

/** The same line where the reports stand on this page: it turns to that one. */
export const AskedIn = (props: { title: string; when: string; onOpen: () => void }) => <button type="button" className="m-cask__f m-note" onClick={props.onOpen}><span className="m-clamp1">出自《{props.title}》</span><span>{props.when}</span><IconNext /></button>

/** A question of the card that needs nothing any more: one line. */
export const CardLine = (props: { children: ReactNode }) => <li className="m-cask m-cask--over">{props.children}</li>

export type ReportTab = { id: string; title: string; when: string }
/** So many stand side by side; the others are in the list behind them. */
const TABS = 4
/**
 * 这件事的报告: every report of one item, the oldest first, and which one is on screen. One report = nothing. A phone has one line that
 * opens the list. Below it, on an older one: which is the newest.
 */
export function ReportTabs(props: { list: ReportTab[]; current: string; onPick: (id: string) => void }) {
    const { list, current } = props, last = list.at(-1), n = list.findIndex((r) => r.id === current)
    if (list.length < 2 || !last) return null
    const shown = list.length > TABS ? list.slice(-TABS) : list, old = n >= 0 && n < list.length - 1
    const options = [...list].reverse().map((r) => ({ value: r.id, label: r.title, end: r === last ? `${r.when} 最新` : r.when }))
    return (
        <nav className="m-reps" aria-label="这件事的报告">
            <div className="m-reps__d"><span className="m-note">这件事的报告</span>{shown.map((r) => <button key={r.id} type="button" className="m-reps__t" aria-current={r.id === current ? 'page' : undefined} title={r.title} onClick={() => { if (r.id !== current) props.onPick(r.id) }}><span className="m-clamp1">{r.title}</span><span className="m-note">{r.when}{r === last ? '，最新' : ''}</span></button>)}{list.length > TABS ? <Pick label="这件事的全部报告" show={`全部 ${list.length} 份`} value={current} options={options} onPick={props.onPick} /> : null}</div>
            <div className="m-reps__p"><Pick label="这件事的报告" show={old ? `共 ${list.length} 份，在看第 ${n + 1} 份` : `共 ${list.length} 份，最新`} value={current} options={options} onPick={props.onPick} /></div>
            {old ? <button type="button" className="m-reps__old" onClick={() => props.onPick(last.id)}><span className="m-clamp2">这份不是最新的。最新的是《{last.title}》，{last.when}</span><IconNext /></button> : null}
        </nav>
    )
}
