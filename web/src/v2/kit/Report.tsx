import { memo, useMemo, useState, type ReactNode } from 'react'
import { ReportFrame } from '@/components/AssistantChat/ReportFrame'
import type { Report } from '../api/model'
import { Pick } from './Controls'
import { Markdown } from './Markdown'
import { Notable, WholeNotes } from './parts/notes'
import { PageFrame, ReportFrom } from './parts/read'
import { parseReport, pictureFor, shownParts, unmark, type Part } from './reportParts'
export { parseReport, refsFor, sameQuestion, type Parsed } from './reportParts'

const lines = (t: string) => t.split('\n').map((l) => l.trim()).filter(Boolean)
const cells = (l: string) => l.split('|').map((c) => c.trim())
const keyed = (l: string) => (l.startsWith('*') && !l.startsWith('**') ? { key: true, rest: l.slice(1).trim() } : { key: false, rest: l })
const pieces = (t: string) => t.split(/^\s*---\s*$/m).map((p) => p.trim()).filter(Boolean)
const Inline = (p: { text: string }) => <Markdown text={p.text} inline />
const STEP: Record<string, string> = { done: 'done', 完成: 'done', 已完成: 'done', 通过: 'done', now: 'now', 进行中: 'now', 当前: 'now', 现在: 'now', blocked: 'blocked', 阻塞: 'blocked', 卡住: 'blocked', 失败: 'blocked' }

/** 「- label: x | value: y | note: z」 is what the tool's own fields look like; the same three cells as 「y | x | z」. */
function statOf(line: string) {
    const { key, rest } = keyed(line.replace(/^-\s+/, '')), c = cells(rest)
    const of = (k: string) => c.map((x) => new RegExp(`^${k}\\s*[:：]\\s*(.*)$`, 'i').exec(x)?.[1]).find((x) => x !== undefined)
    return of('value') === undefined ? { key, v: c[0] ?? '', k: c[1] ?? '', n: c[2] ?? '' } : { key, v: of('value')!, k: of('label') ?? '', n: of('note') ?? '' }
}

/** The same fields on lines of their own (「- label: x」, then 「  value: y」) become one line a tile. */
const statLines = (t: string) => (/^\s*(-\s+)?(label|value)\s*:/m.test(t) && !/\|/.test(t) ? t.split(/^\s*-\s+/m).filter((x) => x.trim()).map((x) => lines(x).join(' | ')) : lines(t))

/** The markdown inside a card, a column or a fold. It can hold blocks again. */
const Inner = (p: { text: string }) => <ReportParts parts={parseReport(p.text.replace(/^# /, '### ')).parts} />

function Block(props: { part: Exclude<Part, { kind: 'md' }> }) {
    const { part } = props
    const [open, setOpen] = useState(false)
    switch (part.kind) {
        case 'head': return <h2><Inline text={part.text} /></h2>
        case 'decide': return <>{part.decisions.map((d) => <div key={d.id} className="m-asked"><p>{d.question}</p>{d.options.length ? <ul>{d.options.map((o) => <li key={o.id}>{o.label}{o.primary ? '，推荐' : ''}{o.note ? <span className="m-note"> {o.note}</span> : null}</li>)}</ul> : null}</div>)}</>
        case 'stats': return <dl className="m-stats">{statLines(part.text).map((l, i) => { const { key, v, k, n } = statOf(l); return <div key={i} data-key={key || undefined}><dt><Inline text={k} />{n ? <span className="m-note"> <Inline text={n} /></span> : null}</dt><dd className="m-num"><Inline text={v} /></dd></div> })}</dl>
        case 'bars': {
            const rows = lines(part.text).map((l) => { const { key, rest } = keyed(l); const [k = '', v = ''] = cells(rest); return { key, k, v, n: Math.abs(Number(v.replace(/,/g, '').match(/-?\d+(\.\d+)?/)?.[0] ?? 0)) } })
            const max = Math.max(...rows.map((r) => r.n), 0) || 1
            return <ul className="m-bars">{rows.map((r, i) => <li key={i} data-key={r.key || undefined}><span><Inline text={r.k} /></span><span><i style={{ width: `${Math.max(1, (r.n / max) * 70)}%` }} /><b className="m-num"><Inline text={r.v} /></b></span></li>)}</ul>
        }
        case 'timeline': return <ol className="m-steps">{lines(part.text).map((l, i) => { const [t = '', w = '', s = ''] = cells(l); return <li key={i} data-s={s ? STEP[s.toLowerCase()] ?? 'next' : undefined}><span className="m-note"><Inline text={t} /></span><span><Inline text={w} /></span></li> })}</ol>
        case 'split': return <div className="m-split">{pieces(part.text).map((p, i) => <div key={i}><Inner text={p} /></div>)}</div>
        case 'cards': return <div className="m-cards">{pieces(part.text).map((p, i) => <div key={i}><Inner text={p.replace(/^#{1,2} /gm, '### ')} /></div>)}</div>
        case 'details': return <details className="m-details" onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open) }}><summary><span><Inline text={part.info || '更多'} /></span></summary>{open ? <div><Inner text={part.text} /></div> : null}</details>
    }
}

function ReportParts(props: { parts: Part[] }) {
    return <>{props.parts.map((p, i) => (p.kind === 'md' ? <Markdown key={i} text={p.text} bare /> : <Block key={i} part={p} />))}</>
}

/**
 * The text of a report in the page's own type, one block a section. The H1 is left out: the page shows the title.
 * beside: the questions that stand next to the text now, so the text does not ask them again. Other questions stay in the text.
 * It draws again only when its words change: a new message in the dialogue must not take away what the user has selected.
 */
export const ReportBody = memo(function ReportBody(props: { markdown: string; beside?: string[] }) {
    const parsed = useMemo(() => parseReport(props.markdown), [props.markdown])
    const secs: { id?: string; parts: Part[] }[] = []
    for (const p of shownParts(parsed.parts, props.beside ?? [])) {
        if (p.kind === 'head') secs.push({ id: p.id, parts: [p] })
        else if (secs.length) secs[secs.length - 1]!.parts.push(p)
        else secs.push({ parts: [p] })
    }
    return <div className="m-doc">{secs.map((s, i) => (s.id ? <section key={s.id} id={s.id} className="m-sec"><ReportParts parts={s.parts} /></section> : <ReportParts key={i} parts={s.parts} />))}</div>
}, (a, b) => a.markdown === b.markdown && (a.beside ?? []).join('\n') === (b.beside ?? []).join('\n'))

/**
 * One whole report without its title: its text, or its own web page in a frame when it is one.
 * notes: the name it was opened by, when the user can write 批注 on it. Words in a frame cannot be reached, so there the note is on the whole.
 */
export function ReportView(props: { report: Report; beside?: string[]; notes?: string; /** Stands at the end of the first line of a web page, which has no title of ours. */ end?: ReactNode }) {
    const r = props.report, text = (r.markdown ?? `${r.lead}\n\n${r.body}`).trim()
    const share = r.shareUrl ? /^(.*)\/share\/r\/([^/?#]+)/.exec(r.shareUrl) : null
    const whole = props.notes ? <WholeNotes report={r} name={props.notes} quiet={!r.html && !(r.page && share)} /> : null
    if (r.html) return <>{props.end ? <div className="m-titled"><div>{whole}</div>{props.end}</div> : whole}<div className="m-frame"><PageFrame html={r.html} title={r.title} /></div></>
    if (r.page && share) return <>{whole}<div className="m-frame"><ReportFrame token={decodeURIComponent(share[2]!)} hubUrl={(p) => `${share[1]}${p}`} /></div></>
    const body = <ReportBody markdown={text} beside={props.beside} />
    return (
        <ReportFrom.Provider value={r}>
            {whole}
            {r.page ? <p className="m-note">这份报告是一个网页，没有能打开的地址。{text ? '下面是它的文字。' : ''}</p> : null}
            {text ? props.notes ? <Notable report={r} name={props.notes}>{body}</Notable> : body : r.page ? null : <p className="m-soft">这份报告没有正文。</p>}
        </ReportFrom.Provider>
    )
}

/** This question of the report is about a picture in it. A report that is a web page of its own cannot be asked. */
export const hasPicture = (r: Report, a: { question: string; options: { label: string }[] }) => !r.page && !r.html && pictureFor(parseReport(r.markdown ?? r.body), a)

/** From this many sections on a report has a 目录, as on the share page. */
const CONTENTS_FROM = 3
/** 目录: the sections of a report that are on screen; a pick goes there. bar: it stands in a bar that is always in sight, so it needs no line of its own. */
export function Contents(props: { report: Report; beside?: string[]; bar?: boolean }) {
    const r = props.report, text = r.html || (r.page && r.shareUrl) ? '' : r.markdown ?? `${r.lead}\n\n${r.body}`, beside = (props.beside ?? []).join('\n')
    const heads = useMemo(() => shownParts(parseReport(text.trim()).parts, beside ? beside.split('\n') : []).flatMap((p) => (p.kind === 'head' ? [{ value: p.id, label: unmark(p.text) }] : [])), [text, beside])
    if (heads.length < CONTENTS_FROM) return null
    return <nav className={`m-toc${props.bar ? ' m-toc--bar' : ''}`} aria-label="报告的目录"><Pick label="目录" show="目录" find="找一节" value="" options={heads} onPick={jumpTo} /></nav>
}

/** Scrolls to a section of the report on screen and marks it until the next jump. */
export function jumpTo(id: string) {
    const el = document.getElementById(id)
    if (!el) return
    el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    document.querySelectorAll('.m-hit').forEach((n) => n.classList.remove('m-hit'))
    el.classList.add('m-hit')
}
