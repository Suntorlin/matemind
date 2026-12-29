import { useState, type ReactNode } from 'react'
import type { Ask as AskItem } from '../api/desk'
import { useReport } from '../api/hooks'
import type { Matter } from '../api/matters'
import { Avatar, Button, CardAsk, CardLine, Fail, IconAsk, ItemCard, Options, P, Settled, Stat, TextButton, hasPicture, saysNo, stamp, useGo } from '../kit'
import { useAnswers } from './answering'
import { MoreOf } from './askMarks'
import { useItemReports } from './itemReports'
import { LostQuestion, useLost } from './lostAsk'

/** So many open questions stand on a card at once. */
const FIRST = 3

/** Beside the question is room for a few short options. */
const isLong = (a: AskItem) => a.options.length > 3 || a.options.reduce((n, o) => n + o.label.length, 0) > 24

/** Where a question was asked: its report, opened at that very question. */
const fromOf = (a: AskItem) => (a.reportId ? { title: a.title, when: stamp(a.createdAt), to: P.report(a.reportId, a.id) } : undefined)

/**
 * One item with all its open questions. An answered one becomes one line
 * until the page is left. One that an answer made needless is simply gone: why, and the way back, stand in 概览 of the item.
 */
export function MatterCard(props: { m: Matter; live: AskItem[]; mark?: ReactNode }) {
    const { m } = props, answers = useAnswers((...x) => lost.late(...x)), reports = useItemReports(m.itemId), top = reports.at(-1)
    const asks = answers.arrange(m.asks), lost = useLost(answers.shown().filter((a) => !answers.settled.has(a.id)), props.live)
    const open = m.asks.filter((a) => !answers.settled.has(a.id)), [all, setAll] = useState(false)
    // The newest ones; the others open in place. What was answered here keeps its line, so nothing moves away under the hand.
    const waits = asks.filter((a) => !answers.settled.has(a.id)), shown = new Set((all ? waits : waits.slice(0, FIRST)).map((a) => a.id)), more = waits.length - shown.size
    return (
        <ItemCard lead={<Avatar id={m.employeeId} state="wait" size={24} />} title={m.title} to={P.item(m.itemId!)} latest={top ? { title: top.title, when: top.when, to: P.report(top.id) } : undefined}
            end={<>{props.mark}<Stat icon={IconAsk} n={open.length} label="问题" /></>} more={<MoreOf m={m} />}>
            {asks.filter((a) => shown.has(a.id) || answers.settled.has(a.id)).map((a) => { const d = answers.settled.get(a.id); return d ? <CardLine key={a.id}><Settled question={a.question} answer={d.said} end={<TextButton onClick={() => answers.undo(a)}>撤回</TextButton>} /></CardLine> : <Question key={a.id} a={a} answers={answers} /> })}
            {lost.list.map((l) => <CardLine key={l.ask.id}><LostQuestion lost={l} on="收起" quiet onClose={() => lost.close(l.ask.id)} onTold={() => lost.close(l.ask.id)} /></CardLine>)}
            {more > 0 || (all && waits.length > FIRST) ? <CardLine><TextButton onClick={() => setAll(!all)}>{more ? `还有 ${more} 道 ›` : '收起'}</TextButton></CardLine> : null}
        </ItemCard>
    )
}

function Question(props: { a: AskItem; answers: ReturnType<typeof useAnswers> }) {
    const { a, answers } = props, go = useGo(), report = useReport(a.reportId ?? '', { enabled: !!a.reportId }).data, failed = answers.errors.get(a.id)
    // Nobody can pick between pictures they do not see: then the way is into the report, where the options stand beside them.
    const look = !!report && hasPicture(report, a)
    return (
        <CardAsk id={a.id} long={!look && isLong(a)} question={a.question} note={a.why ?? undefined} from={fromOf(a)} foot={failed ? <Fail what="没定成" error={failed.error} onRetry={saysNo(failed.error) ? undefined : failed.again} /> : null}>
            {look ? <Button small onClick={() => go(P.report(a.reportId!, a.id))}>看报告</Button>
                : <Options options={a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended }))} quiet onPick={(o) => answers.pick(a, o)} own={{ draft: `own:${a.id}`, onSay: (t) => answers.say(a, t) }} disabled={answers.busy} />}
        </CardAsk>
    )
}
