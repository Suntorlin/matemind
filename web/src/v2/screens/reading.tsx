import { useEffect, useRef, type ReactNode } from 'react'
import type { Ask as AskItem } from '../api/desk'
import type { AgentState, Decision } from '../api/model'
import { useReport } from '../api/hooks'
import { Avatar, Contents, Fail, Headline, Load, NewTab, P, ReportView, useEmployeeName } from '../kit'

/** What the reading pages share: 过一遍, one item, one report. */

/** Words that ask instead of deciding. When in doubt it is a question: a question never closes the decision. */
export const isQuestion = (t: string) => /[？?]\s*$/.test(t.trim()) || /^(?:what|why|how|which|who|when|where|is|are|do|does|did|can|could|should|would|will)\b/i.test(t.trim()) || /(吗|呢|什么|多少)/.test(t.replace(/没什么|什么都/g, ''))

/** An open ask as the side shows it. */
export const askDecision = (a: AskItem): Decision => ({ id: a.id, question: a.question, options: a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended })) })

export function By(props: { who: string | null; state?: AgentState; children?: ReactNode; end?: ReactNode }) {
    const name = useEmployeeName(props.who)
    // Old reports have no writer on record: say when, and nothing about who.
    if (!props.who) return props.children ? <p className="m-note m-by">{props.children}</p> : null
    return <div className="m-by"><Avatar id={props.who} state={props.state} size={24} /><span className="m-note">{name}{props.children ? <>，{props.children}</> : null}</span>{props.end}</div>
}

/** The title of a report or a matter, with its writer in front and the time behind. */
export function Title(props: { title: string; who: string | null; state?: AgentState; when?: string }) {
    const name = useEmployeeName(props.who)
    return <Headline title={props.title} lead={props.who ? <Avatar id={props.who} state={props.state ?? 'done'} size={24} /> : undefined} note={[props.who ? name : '', props.when].filter(Boolean).join('，')} />
}

/** Load, but what is gone for good has no 重试: another try cannot bring it back. */
export function Get<T>(props: Parameters<typeof Load<T>>[0]) {
    const { q } = props
    return q.data === undefined && q.isError && (q.error as { code?: string } | null)?.code === 'not_found' ? <Fail what={`${props.what}没取到`} error={q.error} /> : <Load {...props} />
}

let left = { report: '', at: 0 }
/** Remembers that the user goes from a report page to its item, where the same report would look as if nothing happened. */
export const leaveReport = (report: string) => { left = { report, at: Date.now() } }
export const cameFromReport = (report?: string) => !!report && left.report === report && Date.now() - left.at < 5_000

const Titled = (props: { children: ReactNode; end: ReactNode }) => (props.end ? <div className="m-titled">{props.children}{props.end}</div> : <>{props.children}</>)

/** One report as an article: who, when, the title, the whole text. bare: who and when already stand above it. seek: comes to the top when it is there. */
export function ReportArticle(props: { id: string; beside?: string[]; who?: string | null; bare?: boolean; seek?: boolean; /** With a way to its own page in a new tab. */ tab?: boolean; /** 返回 and a way on, in one line with the title. */ back?: ReactNode; on?: ReactNode; /** Nobody to send 批注 to. */ noNotes?: boolean }) {
    const q = useReport(props.id), top = useRef<HTMLDivElement>(null), there = q.data !== undefined
    useEffect(() => { if (props.seek && there) top.current?.scrollIntoView?.({ block: 'start' }) }, [props.seek, there])
    const bar = (title: ReactNode, toc?: ReactNode) => (props.back ? <div className="m-work__head m-work__head--title">{props.back}{title}{toc}{props.on}</div> : <>{title}{toc}</>)
    const tab = (id: string) => (props.tab ? <NewTab to={P.report(id)} label="在新标签页打开这份报告" /> : null)
    return (
        <>
        {there ? null : bar(null)}
        <Get q={q} what="报告" rows={9}>{(r) => (
            <>
                <div ref={top} className="m-anchor" />
                {r.html && !props.bare && !props.back ? <By who={r.employeeId ?? props.who ?? null} state="done">{r.date}</By> : null}
                {/* A web page has its own title on it. */}
                {bar(r.html && !props.back ? <h1 className="m-sr">{r.title}</h1> : <Titled end={tab(r.id)}><Title title={r.title} who={props.bare ? null : r.employeeId ?? props.who ?? null} when={props.bare ? '' : r.date} /></Titled>, <Contents report={r} beside={props.beside} bar={!!props.back} />)}
                <ReportView report={r} beside={props.beside} notes={props.noNotes ? undefined : props.id} end={tab(r.id)} />
            </>
        )}</Get>
        </>
    )
}
