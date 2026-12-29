import { useHandover } from '../api/hooks'
import type { Handover } from '../api/desk'
import { BarHead, BriefCard, Dock, Few, Fold, IconDone, IconHalf, IconRedo, IconRepeat, IconSettled, Load, P, Page, Row, Section, Work, addsTo, listError, useEmployeeMap, type StatOf } from '../kit'
import { useCompose } from './Plan'

/** 「昨晚的交班」, or the day when the last one is older than today. */
export const handoverName = (at: number) => `${nightOf(at)}的交班`
function nightOf(at: number): string {
    const d = new Date(at)
    return d.toDateString() === new Date().toDateString() ? '昨晚' : `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

/** Shown on 收件箱 when there is one. Nothing when there is none or it did not load. */
export function HandoverCard(props: { data: Handover | null | undefined }) {
    const h = props.data
    if (!h) return null
    return <BriefCard title={nightOf(h.at)} to={P.handover} stats={nightStats(h)} text={h.lead} />
}

/** The night in numbers, the same on the card and on the page. */
const nightStats = (h: Handover): StatOf[] => [
    { icon: IconDone, n: h.done, label: '做完' }, { icon: IconHalf, n: h.unfinished, label: '没做完' },
    { icon: IconSettled, n: h.held.length, label: '没来问你，它们自己处理了' }, { icon: IconRedo, n: h.redone.length, label: '退回重做' },
]

/** What the counts and the list below do not say: the sentence that only names the finished things is left out. */
export function leadUnder(lead: string): string {
    return lead.replace(/^(?:Nothing was finished last night|Finished last night, \d+[^.]*|Done: (?:《[^》]*》、?)+(?: and more)?)\.\s*/, '').replace(/^(?:昨晚没有做完的事|昨晚做完 \d+ 件(?:：(?:《[^》]*》、?)+等?)?|做完的有(?:《[^》]*》、?)+等?)[。，]?/, '').trim()
}

/** 交班: 小哈's morning report, a line a thing. One comment at the bottom is split among the people it concerns. */
export function HandoverPage() {
    const q = useHandover(), { send, busy, layer } = useCompose(), h = q.data
    return (
        <Page nav="home" title="交班" detail fixed>
            <Work dock={h ? <Dock placeholder="说一段总评，小哈分给对应的人" busy={busy} files onSend={(text, attachments) => send({ text, employeeId: null, attachments })} /> : undefined}>
                <BarHead back={{ label: '收件箱' }} title={h ? handoverName(h.at) : h === null ? '还没有交班' : '交班'} stats={h ? nightStats(h) : undefined} />
                <Load q={{ ...q, error: listError(q.error) }} what="交班">{(d) => (d ? <Letter h={d} /> : <p className="m-soft">小哈每天早上写一份：做完了什么，哪些没来问你，哪些退回重做。写好了会出现在收件箱。</p>)}</Load>
            </Work>
            {layer}
        </Page>
    )
}

/** Up to 20 lines are listed whole; more start with 15. */
const show = (list: unknown[]) => (list.length > 20 ? 15 : 20)

function Letter(props: { h: Handover }) {
    const h = props.h, names = useEmployeeMap()
    const text = `${leadUnder(h.lead)}${h.costUsd === null ? '' : `花了 ${Number(h.costUsd.toFixed(2))} 美元。`}`
    return (
        <div className="m-report">
            {text ? <p>{text}</p> : null}
            {h.items.length ? (
                <Section title="值得看的" note={h.items.length}>
                    <Few items={h.items} rowsLabel="值得看的">{(i) => <Row key={`${i.lineId}${i.reportId}${i.title}`} who={i.employeeId} state={i.state} title={i.title} note={addsTo(i.title, i.note)} stats={i.runs ? [{ icon: IconRepeat, n: i.runs, label: '做了几次' }] : undefined} to={i.lineId ? P.item(i.lineId, i.reportId ?? undefined) : i.reportId ? P.report(i.reportId) : undefined} />}</Few>
                </Section>
            ) : null}
            {h.held.length ? (
                <Section title="没来问你的" note={h.held.length}>
                    <Few items={h.held} rowsLabel="没来问你的" unit="个">{(x) => <li key={x.id}><Fold who={x.employeeId} title={x.question} note={x.how}><p>{x.question}</p><p className="m-soft">{x.how}</p></Fold></li>}</Few>
                </Section>
            ) : null}
            {h.redone.length ? (
                <Section title="退回重做的" note={h.redone.length}>
                    <Few items={h.redone} rowsLabel="退回重做的">{(r) => <li key={`${r.employeeId}${r.text}`}><Fold who={r.employeeId} title={r.text} end={names.get(r.employeeId ?? '')?.name}><p>{r.text}</p></Fold></li>}</Few>
                </Section>
            ) : null}
        </div>
    )
}
