import { useState, type ReactNode } from 'react'
import type { Ask as AskItem } from '../api/desk'
import { hintOf } from '../api/hub'
import type { Matter } from '../api/matters'
import { AskAbout, AskPictures, Avatar, CardAsk, CardLine, Fail, IconAsk, ItemCard, Options, P, Settled, Stat, TextButton, saysNo, stamp } from '../kit'
import { AskedBack, useAnswers } from './answering'
import { aboutOf, optionsOf } from './askDecision'
import { MoreOf, aboutOld } from './askMarks'
import { useItemReports } from './itemReports'
import { LostQuestion, useLost } from './lostAsk'

/** So many open questions stand on a card at once. */
const FIRST = 3

/** Beside the question is room for a few short options, with nothing under them. */
const isLong = (a: AskItem) => !!a.pictures?.length || a.options.some((o) => o.note) || (aboutOf(a) ?? '').length > 60 || a.options.length > 3 || a.options.reduce((n, o) => n + o.label.length, 0) > 24

/** Where a question was asked: its report, opened at that very question. */
const fromOf = (a: AskItem) => (a.reportId ? { title: a.title, when: stamp(a.createdAt), to: P.report(a.reportId, a.id) } : undefined)

/**
 * One item with all its open questions, or one question alone. Each says what it is about and
 * what an option costs, so that nobody has to open the report first. An answered one becomes one line
 * until the page is left. One that an answer made needless is simply gone: why, and the way back, stand in 概览 of the item.
 */
export function MatterCard(props: { m: Matter; live: AskItem[]; mark?: ReactNode; /** A question that is not there any more, when this card goes with it: the page says so. */ onLost?: ReturnType<typeof useLost>['late'] }) {
    const { m } = props, answers = useAnswers((...x) => (props.onLost && m.asks.length === 1 ? props.onLost : lost.late)(...x)), reports = useItemReports(m.itemId), top = reports.at(-1)
    const asks = answers.arrange(m.asks), lost = useLost(answers.shown().filter((a) => !answers.settled.has(a.id)), props.live)
    const open = m.asks.filter((a) => !answers.settled.has(a.id)), [all, setAll] = useState(false)
    // The newest ones; the others open in place. What was answered here keeps its line, so nothing moves away under the hand.
    const waits = asks.filter((a) => !answers.settled.has(a.id)), shown = new Set((all ? waits : waits.slice(0, FIRST)).map((a) => a.id)), more = waits.length - shown.size
    return (
        <ItemCard lead={<Avatar id={m.employeeId} state="wait" size={24} />} title={m.title} to={m.itemId ? P.item(m.itemId) : P.review(m.asks[0]!.id)} latest={top ? { title: top.title, when: top.when, to: P.report(top.id) } : undefined}
            end={<>{props.mark}<Stat icon={IconAsk} n={open.length} label="问题" /></>} more={<MoreOf m={m} />}>
            {asks.filter((a) => shown.has(a.id) || answers.settled.has(a.id)).map((a, n, all) => { const d = answers.settled.get(a.id); return d ? <CardLine key={a.id}><Settled question={a.question} answer={d.said} end={<TextButton onClick={() => answers.undo(a)}>撤回</TextButton>} /></CardLine> : <Question key={a.id} a={a} title={m.title} said={n > 0 && !answers.settled.has(all[n - 1]!.id) && aboutOf(all[n - 1]!) === aboutOf(a) && all[n - 1]!.detail === a.detail} answers={answers} hint={m.asks.length === 1 ? hintOf(a) ?? aboutOld(m) : undefined} /> })}
            {lost.list.map((l) => <CardLine key={l.ask.id}><LostQuestion lost={l} on="收起" quiet onClose={() => lost.close(l.ask.id)} onTold={() => lost.close(l.ask.id)} /></CardLine>)}
            {more > 0 || (all && waits.length > FIRST) ? <CardLine><TextButton onClick={() => setAll(!all)}>{more ? `还有 ${more} 道 ›` : '收起'}</TextButton></CardLine> : null}
        </ItemCard>
    )
}

function Question(props: { a: AskItem; answers: ReturnType<typeof useAnswers>; /** What the user should know before they choose. */ hint?: string; /** What the card is called: a report of that name needs no second line. */ title: string; /** The question above says what it is about in the same words: once is enough. */ said?: boolean }) {
    const { a, answers, hint } = props, failed = answers.errors.get(a.id), asked = answers.asked.get(a.id)
    return (
        <CardAsk id={a.id} long={isLong(a)} question={a.question} about={<>{hint ? <p className="m-note">{hint}</p> : null}{props.said ? null : <AskAbout text={aboutOf(a)} detail={a.detail} />}</>} pictures={a.pictures?.length ? <AskPictures list={a.pictures} report={a.reportId} /> : undefined} from={a.title === props.title ? undefined : fromOf(a)} foot={failed ? <Fail what="没定成" error={failed.error} onRetry={saysNo(failed.error) ? undefined : failed.again} /> : asked ? <AskedBack who={a.employeeId} words={asked} busy={answers.busy} onDecide={() => void answers.say(a, asked, [], true)} /> : null}>
            <Options options={optionsOf(a)} quiet onPick={(o) => answers.pick(a, o)} own={{ draft: `own:${a.id}`, onSay: (t) => answers.say(a, t) }} disabled={answers.busy} />
        </CardAsk>
    )
}
