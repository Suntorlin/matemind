import { useState } from 'react'
import { AssetMedia, Clamp, ReportFrom } from './read'

export type AskPicture = { src: string; alt: string }

/** What a question is about, in the words of its employee. detail: all of it, when text is a part; a tap shows it in the place of the part. folded: not the question at hand, so one line. */
export function AskAbout(props: { text?: string; detail?: string; folded?: boolean }) {
    const { text, detail } = props, [all, setAll] = useState(false)
    if (!text && !detail) return null
    if (props.folded) return text ? <p className="m-askabout m-clamp1" title={text}>{text}</p> : null
    if (!detail) return <div className="m-askabout"><Clamp lines={5}>{text}</Clamp></div>
    return <div className="m-askabout">{all ? detail : text}{all || text ? ' ' : null}<button type="button" className="m-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '收起' : '详细'}</button></div>
}

/** The pictures a question asks about, right beside it. A tap makes one large. report: the one they are in. */
export function AskPictures(props: { list?: AskPicture[]; report?: string | null }) {
    const { list } = props
    if (!list?.length) return null
    return <ReportFrom.Provider value={props.report ? { id: props.report } : null}><div className="m-askpics" data-n={list.length}>{list.map((p) => <AssetMedia key={p.src} src={p.src} alt={p.alt} />)}</div></ReportFrom.Provider>
}
