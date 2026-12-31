import { inTwo } from '@/i18n/runtime'
import { useMemo, useRef } from 'react'
import { useIsHandbook, useKeepHandbook } from '@/hooks/queries/useGallery'
import { useAsks, useAsksOfItem, useDispatch, useReopenAsk, useReply, useReport } from '../api/hooks'
import { isAsked, type Ask as AskItem, type ItemAsk } from '../api/desk'
import type { Attachment, Report } from '../api/model'
import { Ask, Dock, Fail, IconBack, IconButton, P, Page, Slot, TextButton, Work, NoteAsk, jumpTo, parseReport, refsFor, toast, useBack, useEmployeeMap, useGo, useNoteSets, useOptionalApi, saysNo, why } from '../kit'
import { hintOf } from '../api/hub'
import { HeldNote } from './heldNote'
import { LostQuestion, useLost } from './lostAsk'
import { Advice, AskedBack, LockMark, WENT, answerWords, online, useAnswers } from './answering'
import { ItemReports } from './itemReports'
import { ReportArticle, askDecision, leaveReport } from './reading'

/** A report that belongs to no item: the text on the left, what it still asks on the right, the dialogue below. */
export function ReportPage(props: { id: string; /** The question it was opened for. */ ask?: string }) {
    const api = useOptionalApi()
    useKeepHandbook(api, props.id, useIsHandbook(api, props.id))
    const q = useReport(props.id), back = useBack(), go = useGo(), asks = useAsks(), late = useRef<ReturnType<typeof useLost>['late']>(() => undefined), answers = useAnswers((...x) => late.current(...x))
    const r = q.data, all = useAsksOfItem('-', r ? [r.id] : []).data ?? [], now = (asks.data ?? []).filter((a) => a.reportId && (a.reportId === props.id || a.reportId === r?.id))
    // Also what the list of open ones does not have: questions of a report of the old system, and what was answered before.
    const more = r ? all.filter((a) => !now.some((x) => x.id === a.id)) : [], open = answers.arrange([...now, ...more.filter(isAsked)])
    const before = more.filter((a) => a.answer !== null && !answers.settled.has(a.id)), unsaid = open.filter((a) => !answers.settled.has(a.id))
    const lost = useLost(answers.shown().filter((a) => !answers.settled.has(a.id)), asks.data ? [...now, ...all] : undefined)
    late.current = lost.late
    return (
        <Page nav="items" title={r?.title ?? '报告'} detail fixed>
            <Work fold={{ key: props.id, n: unsaid.length + lost.list.length, first: unsaid[0]?.question ?? lost.list[0]?.ask.question ?? '' }} side={r && open.length + before.length + lost.list.length ? <Side report={r} lost={lost} asks={open} here={props.ask} before={before} native={now} answers={answers} /> : undefined} dock={r ? <Say report={r} /> : undefined}>
                <ReportArticle id={props.id} noNotes={r && nobody(r)} beside={open.map((a) => a.question)} under={r ? <ItemReports item={r.item} current={r.id} onPick={(id) => go(P.report(id), true)} /> : null} back={<IconButton label="返回" onClick={back}><IconBack /></IconButton>}
                    on={r?.itemId ? <TextButton label="看它所属的事项" onClick={() => { leaveReport(r.id); go(P.item(r.itemId!, r.id)) }}>事项 ›</TextButton> : null} />
            </Work>
        </Page>
    )
}

/** The report itself says what it is about, and has the pictures. */
const ALONE = { background: '', detail: undefined, pictures: undefined }

function Side(props: { report: Report; lost: ReturnType<typeof useLost>; asks: AskItem[]; /** Comes to the top, and is the one at hand. */ here?: string; /** Answered on another day. */ before: ItemAsk[]; /** The ones that really wait: only these are taken by 全部按推荐. */ native: AskItem[]; answers: ReturnType<typeof useAnswers> }) {
    const reopen = useReopenAsk()
    const { settled, asked, pick, say, undo, drop, advise, busy, errors } = props.answers
    const parsed = useMemo(() => (props.report.page ? null : parseReport(props.report.markdown ?? props.report.body)), [props.report])
    const open = props.asks.filter((a) => !settled.has(a.id)), at = open.find((a) => a.id === props.here) ?? open[0], waiting = open.filter((a) => props.native.some((x) => x.id === a.id))
    return (
        <>
            <Advice open={waiting} onTake={() => advise(waiting)} busy={busy} />
            <HeldNote line={props.report.itemId} />
            {open.length > waiting.length ? <p className="m-note">旧系统迁来的报告，有的你可能已经定过</p> : null}
            {props.lost.list.map((l) => <Slot key={l.ask.id} here={false} turn={0}><LostQuestion lost={l} line={props.report.itemId} on="收起" quiet onClose={() => props.lost.close(l.ask.id)} onTold={() => props.lost.close(l.ask.id)} /></Slot>)}
            {props.asks.map((a) => {
                const said = settled.get(a.id)?.said
                const refs = parsed && !said ? refsFor(parsed, `${a.question} ${a.why ?? ''} ${a.options.map((o) => o.label).join(' ')}`) : []
                return <Slot key={a.id} here={a.id === at?.id} turn={props.here && at?.id === props.here ? 1 : 0} mark={!said && a.id === props.here && props.asks.length > 1}><Ask decision={{ ...askDecision(a), ...(a.background === undefined ? {} : ALONE), answer: said }} hint={said ? undefined : hintOf(a)} why={said ? undefined : a.why ?? undefined} refs={refs.map((x) => ({ label: x.label, onJump: () => jumpTo(x.id) }))} quiet={a !== at} onPick={(o) => pick(a, o)} own={said ? undefined : { draft: `own:${a.id}`, onSay: (t) => say(a, t) }} busy={busy} tools={nobody(props.report) ? a.lock ? <LockMark ask={a} /> : null : <>{a.lock ? <LockMark ask={a} /> : null}<NoteAsk report={props.report.id} question={a.question} /></>} foot={said ? <TextButton onClick={() => undo(a)}>撤回</TextButton> : <TextButton disabled={busy} onClick={() => drop(a)}>不用定了</TextButton>} />{!said && errors.has(a.id) ? <Fail what="没定成" error={errors.get(a.id)!.error} onRetry={saysNo(errors.get(a.id)!.error) ? undefined : errors.get(a.id)!.again} /> : null}{!said && asked.has(a.id) ? <AskedBack who={a.employeeId} words={asked.get(a.id)!} busy={busy} onDecide={() => void say(a, asked.get(a.id)!, [], true)} /> : null}</Slot>
            })}
            {props.before.map((a) => <Slot key={a.id} here={false} turn={0}><Ask decision={{ ...askDecision(a), answer: answerWords({ answer: a.answer!, options: a.options }) }} onPick={() => undefined} foot={<TextButton onClick={() => { reopen.mutateAsync([a.id]).then(() => toast('撤回了'), (e: unknown) => toast(`没撤回：${why(e)}`)) }}>撤回</TextButton>} /></Slot>)}
        </>
    )
}

const nobody = (r: Report) => !r.itemId && !r.employeeId

/** What the user says about it goes to its item, or opens a new one with the employee who wrote it. Nobody to tell = no box. */
function Say(props: { report: Report }) {
    const r = props.report, reply = useReply(), start = useDispatch(), go = useGo(), people = useEmployeeMap(), sets = useNoteSets([r.id])
    if (nobody(r)) return null
    // The one who wrote it was removed: the 主管 takes what is said about it.
    const gone = !r.itemId && people.size > 0 && !people.has(r.employeeId!), to = gone ? [...people.values()].find((e) => e.position === 'supervisor') : people.get(r.employeeId ?? ''), name = to?.name ?? inTwo('员工', 'the employee')
    // 批注 name their report themselves.
    const send = async (text: string, files: Attachment[], noted?: true) => {
        // It opens or goes to another page, so it cannot wait here: the words stay in the box.
        if (!online()) { toast('没有网络。字还在框里，连上再发'); throw new Error('offline') }
        try {
            if (r.itemId) {
                const went = await reply.mutateAsync([r.itemId, noted ? text : `关于报告「${r.title}」：${text}`, files])
                if (went) toast(WENT)
                go(P.item(went || r.itemId)); return
            }
            const item = await start.mutateAsync([{ text: noted ? text : `关于报告「${r.title}」${r.shareUrl ? `（${r.shareUrl}）` : ''}：${text}`, employeeId: to?.id ?? r.employeeId!, attachments: files }])
            toast(`交给${name}了`); go(P.item(item.itemId))
        } catch (e) { toast(`没发出去：${why(e)}。字还在框里`); throw e }
    }
    return <Dock draft={`report:${r.id}`} placeholder={gone ? `写报告的员工已经删除，会交给${name}` : '问一句，或者说怎么改'} onSend={send} busy={reply.isPending || start.isPending} files notes={{ sets }} />
}
