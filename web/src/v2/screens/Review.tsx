import { ANSWER_NOTE_MAX } from '@matemind/protocol/v2'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useAnswerAsk, useArchiveMemory, useAsks, useConversation, useDispatch, useMuteAsk, useReopenAsk, useReply, useReport, useTakeBackMessage, useItem } from '../api/hooks'
import { itemOfAsk, type Ask as AskItem, type Marked } from '../api/desk'
import type { Attachment } from '../api/model'
import { hintOf } from '../api/hub'
import { byAdvice, useMatters, type Matter } from '../api/matters'
import { roundsOf } from '../api/rounds'
import { Ask, Button, Clamp, Dock, Fail, FullScreen, Head, IconAsk, IconButton, IconDone, IconMute, IconPause, IconSay, Load, Markdown, P, Page, Row, Rows, Section, SentFiles, Settled, Slot, TextButton, Work, Xiaoha, choicesHeld, clearToast, formatSize, jumpTo, listError, notesBack, parseReport, plain, refsFor, returnDraft, saysNo, stamp, toast, useBack, useEmployeeMap, useEmployeeName, useGo, useNoteSets, orAgain, why } from '../kit'
import { Advice, ELSEWHERE, KEPT, LockMark, WENT, adviceOf, answerNow, answerOut, askedToast, asksAbout, youSaid, decidedElsewhere, doneElsewhere, goneDone, keepForLater, online, takeKept, useKept, type Done } from './answering'
import { DROPPED, aboutOld, useAskMarks } from './askMarks'
import { LostQuestion, asMessage, begun, lostOf, useFates, useTell, type LostAsk } from './lostAsk'
import { HeldNote } from './heldNote'
import { snoozes } from './itemActions'
import { ItemReports } from './itemReports'
import { By, ReportArticle, Title, askDecision } from './reading'

/** The matters as the hub has them now: their questions follow the report, their order and what is not there any more stay. The same list when nothing changed. */
export function follow(queue: Matter[], live: AskItem[]): Matter[] {
    const now = new Map(live.map((a) => [a.id, a]))
    const next = queue.map((m) => {
        const known = new Set(m.asks.map((a) => a.id)), asks = m.asks.map((a) => now.get(a.id) ?? a), more = m.itemId || m.reportId ? live.filter((a) => (m.itemId ? itemOfAsk(a) === m.itemId : a.reportId === m.reportId) && !known.has(a.id)) : []
        return more.length || asks.some((a, n) => a !== m.asks[n]) ? { ...m, asks: [...asks, ...more] } : m
    })
    return next.some((m, n) => m !== queue[n]) ? next : queue
}

/** 过一遍: one report at a time, whole on the left, all its questions on the right. The order is fixed on entry. */
export function ReviewPage(props: { ask?: string }) {
    const asks = useMatters(), exit = useBack()
    const [queue, setQueue] = useState<Matter[] | null>(null)
    useEffect(() => { if (asks.data && !queue) setQueue(asks.data) }, [asks.data, queue])
    return (
        <Page nav="home" title="过一遍" detail>
            {queue ? <Run queue={queue} start={props.ask} onExit={exit} />
                : <FullScreen title="过一遍" onExit={exit}><Work><Load q={{ ...asks, error: listError(asks.error) }} what="要你定的">{() => null}</Load></Work></FullScreen>}
        </Page>
    )
}

function Run(props: { queue: Matter[]; start?: string; onExit: () => void }) {
    const live = useAsks().data, [queue, setQueue] = useState(props.queue)
    const first = queue.find((m) => m.asks.some((a) => a.id === props.start)) ?? queue[0]
    const [at, setAt] = useState<string | null>(first?.id ?? null)
    // The question that has the number keys. turn counts the moves, so its slot scrolls to it; 0 = the page just opened.
    const [here, setHere] = useState<{ ask: string | null; turn: number }>(() => { const to = first?.asks.find((a) => a.id === props.start); return { ask: to?.id ?? first?.asks[0]?.id ?? null, turn: to && to !== first!.asks[0] ? 1 : 0 } })
    const [done, setDone] = useState<Done[]>([]), [later, setLater] = useState<string[]>([]), [failed, setFailed] = useState<{ id: string; error: unknown; again: () => void } | null>(null), [saying, setSaying] = useState(false), [sending, setSending] = useState<string[]>([])
    const answer = useAnswerAsk(), reopen = useReopenAsk(), mute = useMuteAsk(), forget = useArchiveMemory(), marks = useAskMarks()
    const i = queue.findIndex((m) => m.id === at), matter = queue[i]
    // Read by handlers that run after the screen has moved on.
    const now = useRef({ done, later, queue })
    now.current = { done, later, queue }
    const isDone = (id: string) => now.current.done.some((d) => d.ask.id === id)
    const matterOf = (a: AskItem) => now.current.queue.find((m) => m.asks.some((x) => x.id === a.id))!

    useEffect(() => { if (props.start && queue.length && !queue.some((m) => m.asks.some((a) => a.id === props.start))) toast('那件已经定过了') }, [props.start]) // eslint-disable-line react-hooks/exhaustive-deps

    const goTo = (a: AskItem) => { setAt(matterOf(a).id); setHere((h) => ({ ask: a.id, turn: h.turn + 1 })) }
    const after = <T extends { id: string }>(list: T[], x: T) => { const n = list.findIndex((y) => y.id === x.id); return [...list.slice(n + 1), ...list.slice(0, n)] }
    /** The next open question of this report; none left = the next report; none left = the list of results. */
    const next = (from: AskItem) => {
        const m = matterOf(from), more = after(m.asks, from).find((a) => !isDone(a.id))
        if (more) goTo(more); else nextMatter(m)
    }
    const nextMatter = (from: Matter) => {
        const m = after(now.current.queue, from).find((x) => !now.current.later.includes(x.id) && x.asks.some((a) => !isDone(a.id)))
        setAt(m?.id ?? null); setHere({ ask: m?.asks.find((a) => !isDone(a.id))?.id ?? null, turn: 0 })
    }
    const keep = (list: Done[]) => { now.current.done = list; setDone(list) }
    const record = (...ds: Done[]) => { keep([...now.current.done.filter((x) => !ds.some((d) => d.ask.id === x.ask.id)), ...ds]); setFailed(null) }
    const drop = (id: string) => keep(now.current.done.filter((d) => d.ask.id !== id))

    // The employee changes the report while the user looks at it: the page follows. A question that went away says why
    // and stays while the user is at it, or while it holds a choice or words of theirs; else it folds with the reason.
    const [lost, setLost] = useState<Map<string, LostAsk>>(new Map()), { tell } = useTell(), people = useEmployeeMap()
    const lose = (a: AskItem, l: Omit<LostAsk, 'ask'>) => setLost((m) => new Map(m).set(a.id, { ...m.get(a.id), ...l, ask: a }))
    const vanish = (id: string) => setQueue((q) => q.map((m) => (m.asks.some((a) => a.id === id) ? { ...m, asks: m.asks.filter((a) => a.id !== id) } : m)).filter((m) => m.asks.length))
    useEffect(() => {
        if (!live) return
        setQueue((q) => follow(q, live))
        // It is asked again: whatever was said of its going is over.
        const back = (id: string) => live.some((a) => a.id === id)
        setLost((m) => ([...m.keys()].some(back) ? new Map([...m].filter(([id]) => !back(id))) : m))
        if (now.current.done.some((d) => d.gone && !d.told && back(d.ask.id))) keep(now.current.done.filter((d) => !(d.gone && !d.told && back(d.ask.id))))
    }, [live]) // eslint-disable-line react-hooks/exhaustive-deps
    const missing = live ? queue.flatMap((m) => m.asks).filter((a) => !live.some((x) => x.id === a.id) && !done.some((d) => d.ask.id === a.id) && !sending.includes(a.id) && !lost.has(a.id)) : []
    useFates(missing, (fates) => {
        for (const f of fates) {
            const a = missing.find((x) => x.id === f.id)
            if (!a || isDone(a.id) || flying.current.has(a.id)) continue
            if (f.state === 'gone') lose(a, f.lost ?? { why: '报告里没有这道题了' })
            // An answer made it needless, or it was asked again. In front of the user, or with words of theirs, it says so in its place; else it is gone.
            else if (f.state === 'closed' && f.lost) { if (begun(a) || (at === matterOf(a).id && here.ask === a.id)) lose(a, f.lost); else vanish(a.id) }
            else if (f.state === 'closed') keep([...now.current.done, { ask: a, said: DROPPED }])
            else if (f.state === 'answered') keep([...now.current.done, { ...doneElsewhere(a), ...(f.answer ? { said: f.answer } : {}) }])
        }
    })
    useEffect(() => {
        const over = [...lost.values()].filter((l) => !(at === matterOf(l.ask)?.id && here.ask === l.ask.id) && !l.pick && !begun(l.ask) && !isDone(l.ask.id))
        if (over.length) keep([...now.current.done, ...over.map((l) => goneDone(l.ask, l.why))])
    }, [lost, at, here.ask]) // eslint-disable-line react-hooks/exhaustive-deps
    /** The user is through with it. told: their words went to the employee as a sentence. */
    const closeLost = (a: AskItem, told?: string) => { const l = lost.get(a.id); record({ ...goneDone(a, told ? `发给他了：${plain(told, 40)}` : l?.why ?? ''), ...(told ? { told: true } : {}) }); next(a) }

    /** Writes of one question go out one after the other: a change of mind must not overtake the first answer. */
    const line = useRef(new Map<string, Promise<unknown>>())
    const inTurn = (id: string, work: () => Promise<unknown>) => { const p = (line.current.get(id) ?? Promise.resolve()).catch(() => undefined).then(work); line.current.set(id, p); return p }
    const back = async (d: Done) => { await reopen.mutateAsync([d.ask.id]); if (d.memoryId) await forget.mutateAsync([d.memoryId]).catch(() => undefined) }
    /** Off the screen at once when it never went out; else the hub takes it back first. */
    const undo = async (d: Done) => {
        const k = takeKept(d.ask.id)
        if (k) { if (k.was) record(k.was); else drop(d.ask.id); goTo(d.ask); return toast('撤回了') }
        if (!online()) return toast('没有网络，连上再撤回')
        try { await inTurn(d.ask.id, () => back(d)); drop(d.ask.id); goTo(d.ask); toast('撤回了') } catch (e) { toast(`没撤回：${why(e)}`, ...orAgain(e, '重试', () => void undo(d))) }
    }
    const undoAll = async (ds: Done[]) => {
        const left: Done[] = []
        for (const d of ds) {
            if (takeKept(d.ask.id)) drop(d.ask.id)
            else if (!online()) left.push(d)
            else await inTurn(d.ask.id, () => back(d)).then(() => drop(d.ask.id), () => { left.push(d) })
        }
        goTo(ds[0]!.ask)
        if (left.length) toast(`${left.length} 个没撤回`, { label: '重试', run: () => void undoAll(left) }); else toast(`${ds.length} 个都撤回了`)
    }
    // One question has one answer on its way at a time.
    const flying = useRef(new Set<string>())
    const post = (d: Done, was?: Done) => {
        flying.current.add(d.ask.id); setSending([...flying.current])
        return inTurn(d.ask.id, async () => { if (was) await back(was); return answer.mutateAsync([d.ask.id, answerNow(d)]) })
            .finally(() => { flying.current.delete(d.ask.id); setSending([...flying.current]) }) as Promise<{ stillOpen?: boolean; asked?: boolean } | void>
    }
    /** Somebody answered it before: it stands as decided, with the way back to that answer. The screen stays where it is. */
    const elsewhere = (a: AskItem, said = ELSEWHERE) => { const e = doneElsewhere(a); record(e); toast(said, { label: '撤回那次', run: () => void undo(e) }) }
    /** The answer is on its way while the screen moves on. A failure brings the question back with its reason, and the words into the box. */
    const landed = (d: Done) => (r: { stillOpen?: boolean; asked?: boolean } | void) => { if (r?.stillOpen) { drop(d.ask.id); goTo(d.ask); toast(stillOpen(d.ask, r.asked)) } }
    const stillOpen = (a: AskItem, asked?: boolean) => (asked ? askedToast(people.get(a.employeeId ?? '')?.name ?? '员工') : '记下了你的话。这件还要你选一个')
    const fell = (d: Done) => (error: unknown) => {
        if (decidedElsewhere(error)) { if (d.note) returnDraft(draftOf(d.ask), d.note); return elsewhere(d.ask) }
        const gone = lostOf(error)
        if (gone) { drop(d.ask.id); if (d.note) returnDraft(`own:${d.ask.id}`, d.note); lose(d.ask, { ...gone, pick: d.note ? undefined : d.said }); goTo(d.ask); return toast('有一个没定成，回到它了') }
        drop(d.ask.id); goTo(d.ask)
        if (d.note) returnDraft(draftOf(d.ask), d.note)
        setFailed({ id: d.ask.id, error, again: () => (d.note ? void say(d.ask, d.note).catch(() => undefined) : pick(d.ask, d.optionId!)) }); toast('有一个没定成，回到它了')
    }
    const send = (d: Done, was?: Done) => post(d, was).then(landed(d), fell(d))
    /** What the hub has of it. Of a question that is gone it has nothing. */
    const stands = (a: AskItem) => now.current.done.find((x) => x.ask.id === a.id && !x.gone)
    /** Without a network the answer waits on this device. The hub still has `was`, so a change of mind takes that one back first. */
    const give = (d: Done) => {
        const k = takeKept(d.ask.id), was = k ? k.was : stands(d.ask)
        record(d)
        if (was && was.optionId === d.optionId && was.note === d.note) return
        if (online()) void send(d, was); else keepForLater(d.ask.id, { was, out: answerOut(d, was, draftOf(d.ask)), done: landed(d), failed: fell(d) })
    }
    const pick = (a: AskItem, optionId: string) => {
        if (flying.current.has(a.id)) return
        const cur = now.current.done.find((x) => x.ask.id === a.id), d: Done = { ask: a, said: a.options.find((o) => o.id === optionId)?.label ?? '', optionId }
        if (cur?.optionId !== optionId) { give(d); toast(online() ? plain(d.said, 24) : KEPT, { label: '撤回', run: () => void undo(d) }) }
        next(a)
    }
    const takeAdvice = (m: Matter) => {
        const ds = byAdvice(m.asks.filter((a) => !isDone(a.id) && !lost.has(a.id) && !flying.current.has(a.id))).map(adviceOf)
        if (!ds.length) return
        ds.forEach(give)
        toast(online() ? `${ds.length} 个都按推荐定了` : `${ds.length} 个${KEPT}`, { label: '撤回', run: () => void undoAll(ds) })
        const rest = m.asks.find((a) => !isDone(a.id))
        if (rest) goTo(rest); else nextMatter(m)
    }
    /** The user's own words. With a network it waits for the server, so the words stay in the box when it fails. */
    const say = async (a: AskItem, note: string, decided?: true) => {
        // The box of the dialogue at the bottom has no limit of its own, and here its words are an answer.
        if (note.length > ANSWER_NOTE_MAX) { toast(`多了 ${note.length - ANSWER_NOTE_MAX} 字，最多 ${ANSWER_NOTE_MAX} 字。字还在框里`); throw new Error('too long') }
        if (lost.has(a.id)) { if (!(await tell(a, people.get(a.employeeId ?? '')?.name ?? '员工', { words: note }, a.lineId ?? null))) throw new Error('not sent'); return closeLost(a, note) }
        const was = stands(a), d: Done = { ask: a, said: youSaid(note), note, ...(decided && asksAbout(a, note) ? { decided } : {}) }
        if (!online()) { give(d); next(a); return toast(KEPT, { label: '撤回', run: () => void undo(d) }) }
        let went: { stillOpen?: boolean; asked?: boolean } | void
        setSaying(true)
        try { went = await post(d, was) } catch (error) { if (decidedElsewhere(error)) { elsewhere(a, '这件在别处定过了。你的话还在框里'); throw error } const gone = lostOf(error); if (gone) { drop(a.id); lose(a, gone); throw error } if (was) drop(a.id); setFailed({ id: a.id, error, again: () => void say(a, note, decided).catch(() => undefined) }); throw error } finally { setSaying(false) }
        if (went?.stillOpen) { drop(a.id); return toast(stillOpen(a, went.asked)) }
        record(d); next(a)
        toast('照你说的办', { label: '撤回', run: () => void undo(d) })
    }
    const never = async (a: AskItem) => {
        if (!online()) return toast('没有网络，连上再点')
        try {
            const r = await mute.mutateAsync([a.id]), d: Done = { ask: a, said: '以后别问我', memoryId: r.memoryId }
            record(d); next(a)
            toast(`记成规矩了：${r.rule}`, { label: '撤回', run: () => void undo(d) })
        } catch (error) { const gone = lostOf(error); if (decidedElsewhere(error)) { elsewhere(a); next(a) } else if (gone) lose(a, gone); else setFailed({ id: a.id, error, again: () => void never(a) }) }
    }
    /** How a question stands that 不用定了 or 先放着 had nothing to do for. */
    const overOf = (l: AskItem[], r: Marked) => l.flatMap((a) => { const g = r.gone.find((x) => x.id === a.id); return g ? [goneDone(a, g.why)] : r.decided.includes(a.id) ? [doneElsewhere(a)] : [] })
    /** 不用定了: no answer is given and nobody is told now. All: every open question of the report. */
    const dropThem = async (l: AskItem[]) => {
        const open = l.filter((a) => !isDone(a.id) && !flying.current.has(a.id))
        if (!open.length || marks.busy) return
        const r = await marks.drop(open, (back) => { back.forEach((a) => drop(a.id)); goTo(back[0]!) })
        if (!r) return
        const over = overOf(open, r)
        record(...open.map((a): Done => over.find((d) => d.ask === a) ?? { ask: a, said: DROPPED })); next(open.at(-1)!)
    }
    const skip = () => { if (!matter) return
        const m = matter, open = m.asks.filter((a) => !isDone(a.id)), out = () => { now.current.later = now.current.later.filter((x) => x !== m.id); setLater(now.current.later) }
        now.current.later = [...now.current.later, m.id]; setLater(now.current.later); nextMatter(m)
        // Kept on the hub, so it does not stand there again after a reload. Without that it is only passed over here.
        if (open.length) marks.putOff(open, snoozes()[0]!.at, () => { out(); goTo(open[0]!) }, (r) => { const over = overOf(open, r); keep([...now.current.done.filter((d) => !over.some((x) => x.ask.id === d.ask.id)), ...over]) })
    }
    const skipNow = useRef(skip)
    skipNow.current = skip
    useEffect(() => {
        const on = (e: KeyboardEvent) => {
            if (e.key.toLowerCase() !== 's' || e.metaKey || e.ctrlKey || e.altKey || e.repeat || (e.target as HTMLElement).closest('input, textarea, select, [data-v2-overlay]')) return
            e.preventDefault(); skipNow.current()
        }
        window.addEventListener('keydown', on)
        return () => window.removeEventListener('keydown', on)
    }, [])

    if (!matter) return <Finished queue={queue} done={done} onUndo={calm((d: Done) => void undo(d))} onBack={(a) => { if (choicesHeld()) return; const m = matterOf(a); if (now.current.later.includes(m.id)) { now.current.later = now.current.later.filter((x) => x !== m.id); setLater(now.current.later); void marks.back(m.asks.filter((x) => !isDone(x.id))).catch(() => undefined) } goTo(a) }} onExit={props.onExit} />
    return (
        <FullScreen title="过一遍" onExit={props.onExit} center={`第 ${i + 1} 件，共 ${queue.length} 件`} end={<TextButton onClick={skip}>先放着<span className="m-desk-only"><kbd className="m-kbd">S</kbd></span></TextButton>}>
            {/* A picked option is still on its way when the next question shows: that must not lock the next one. */}
            <One key={matter.id} matter={matter} lost={lost} onLost={closeLost} done={done} here={here} busy={mute.isPending || saying} sending={sending} failed={failed} onOpen={calm(goTo)} onPick={pick} onAdvice={() => takeAdvice(matter)} onSay={say} onNever={calm((a: AskItem) => void never(a))} onUndo={calm((d: Done) => void undo(d))} onDrop={calm((l: AskItem[]) => void dropThem(l))} />
        </FullScreen>
    )
}

/** Not in the moment after the screen changed: that click was meant for what stood there before. */
const calm = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => { if (!choicesHeld()) f(...a) }

/** Words not sent yet stay with their question. */
const draftOf = (a: AskItem) => `ask:${a.id}`

function One(props: { matter: Matter; done: Done[]; lost: Map<string, LostAsk>; onLost: (a: AskItem, told?: string) => void; here: { ask: string | null; turn: number }; busy: boolean; sending: string[]; failed: { id: string; error: unknown; again: () => void } | null; onOpen: (a: AskItem) => void; onPick: (a: AskItem, optionId: string) => void; onAdvice: () => void; onSay: (a: AskItem, note: string, decided?: true) => Promise<void>; onNever: (a: AskItem) => void; onUndo: (d: Done) => void; onDrop: (l: AskItem[]) => void }) {
    const m = props.matter, active = m.asks.find((a) => a.id === props.here.ask) ?? m.asks[0]!, many = m.asks.length > 1
    // The report follows the question at hand; the user may turn to another one of the item, and the questions stay as they are.
    const [turned, setTurned] = useState<{ ask: string; report: string } | null>(null), shown = turned?.ask === active.id ? turned.report : active.reportId ?? m.reportId
    const report = useReport(shown ?? '', { enabled: !!shown }), reply = useReply(), start = useDispatch(), sets = useNoteSets([shown, ...m.asks.map((a) => a.reportId)]), name = useEmployeeName(m.employeeId)
    const go = useGo(), [asked, setAsked] = useState<{ ask: AskItem; text: string; /** What they wrote, without the report and the question in front of it. */ words?: string; /** 批注, and where they went. */ noted?: string; /** Words that went with files, and where. */ sent?: Sent; /** The new item a question opened, when the old one was over for good. */ at?: string }[]>([]), [noTalk, setNoTalk] = useState(false)
    const md = report.data?.page ? null : report.data?.markdown ?? report.data?.body
    const refs = useMemo(() => { const p = md ? parseReport(md) : null; return new Map(m.asks.map((a) => [a.id, p ? refsFor(p, `${a.question} ${a.why ?? ''} ${a.options.map((o) => o.label).join(' ')}`) : []])) }, [md, m])
    const end = useRef<HTMLDivElement>(null)
    useEffect(() => { if (asked.length) end.current?.scrollIntoView({ block: 'end' }) }, [asked.length])
    /** The thing was over for good, so the words opened a new one. The answer comes there, and also stands here: the questions stay at hand. */
    const tellWent = (item: string | void) => { if (!item) return undefined; toast(WENT, { label: '去看', run: () => go(P.item(item)) }); return item }
    /** 批注 go to the thing the report belongs to. They never decide the question: that takes a pick or words alone. */
    const sendNotes = async (text: string, files: Attachment[]) => {
        const to = active.lineId ?? m.lineId ?? report.data?.itemId, who = report.data?.employeeId ?? m.employeeId, about = active
        if (!to && !who) { toast('这份报告不属于哪件事，批注发不出去。批注都留着'); throw new Error('no line') }
        let at = to
        try { if (to) at = tellWent(await reply.mutateAsync([to, text, files])) ?? to; else await start.mutateAsync([{ text, employeeId: who!, attachments: files }]) } catch (e) { toast(`没发出去：${why(e)}。批注都留着`); throw e }
        if (at) setAsked((l) => [...l, { ask: about, text, noted: at }]); else toast(`批注交给${name}了`)
    }
    /** An answer carries no files, so words with files go to the employee as a message, and the question stays open. */
    const sendFiles = async (words: string, files: Attachment[]) => {
        const to = active.lineId ?? m.lineId ?? report.data?.itemId, who = report.data?.employeeId ?? m.employeeId, about = active, text = asMessage(about, { words })
        if (!to && !who) { toast('这题没有对应的事项，发不出去。字和附件都还在框里'); throw new Error('no line') }
        let line = to, went: string | undefined
        try { if (to) { went = (await reply.mutateAsync([to, text, files])) || undefined; line = went ?? to } else line = (await start.mutateAsync([{ text, employeeId: who!, attachments: files }])).itemId } catch (e) { toast(`没发出去：${why(e)}。字和附件都还在框里`); throw e }
        clearToast() // 「没发出去」 of the try before
        if (!tellWent(went) && props.lost.has(about.id)) toast(`发给${name}了`)
        if (props.lost.has(about.id)) return props.onLost(about, words)
        setAsked((l) => [...l, { ask: about, text, sent: { line: line!, words, files } }])
    }
    const send = async (text: string, files: Attachment[], noted?: true) => {
        if (noted) return sendNotes(text, files)
        if (files.length) return sendFiles(text, files)
        return say(active, text)
    }
    /** From the box at the bottom and from the one of a question. What only asks never closes the decision (asksBack.ts); it says which question it is about. */
    const say = async (about: AskItem, words: string) => {
        if (!asksAbout(about, words)) return props.onSay(about, words)
        // Whoever asked it, also a helper under the item. It waits in the box when there is nowhere to ask it.
        const line = about.lineId ?? m.lineId, text = asMessage(about, { words })
        if (!line) { setNoTalk(true); throw new Error('no line') }
        const post = async () => { try { return tellWent(await reply.mutateAsync([line, text, []])) } catch (e) { toast(`没问出去：${why(e)}。字还在框里`); throw e } }
        let at: string | undefined
        if (online()) at = await post()
        else keepForLater(askedKey(about, text), { out: { kind: 'say', line, text, files: [], draft: draftOf(about) }, done: (r) => { const went = tellWent(r?.went); if (went) setAsked((l) => l.map((x) => (x.text === text && x.ask.id === about.id ? { ...x, at: went } : x))); return !!went }, failed: () => setAsked((l) => l.filter((x) => x.text !== text)) })
        setAsked((l) => [...l, { ask: about, text, words, at }])
    }
    const saidOf = (a: AskItem) => props.done.find((d) => d.ask.id === a.id)
    const open = m.asks.filter((a) => !saidOf(a) && !props.lost.has(a.id)), left = m.asks.filter((a) => a !== active && !saidOf(a)).length
    // On a phone the questions fold while the user reads the report. Another question, a failure or a note in there opens them again.
    const waits = m.asks.filter((a) => !saidOf(a)), fold = { key: [m.id, props.here.turn, props.failed?.id ?? '', noTalk].join(' '), n: waits.length, first: (waits.includes(active) ? active : waits[0])?.question ?? '' }
    return (
        <Work fold={fold} dock={<Dock draft={draftOf(active)} placeholder={many ? `说说「${plain(active.question, 12)}」` : '问一句，或者说怎么改'} onSend={send} busy={reply.isPending || start.isPending} files notes={{ sets, about: active.question }} />} side={
            <>
                <Advice open={open} onTake={props.onAdvice} busy={props.busy} />
                <HeldNote line={m.lineId ?? report.data?.itemId} />
                {aboutOld({ asks: open }) ? <p className="m-note">{aboutOld({ asks: open })}</p> : null}
                {m.asks.map((a) => {
                    const d = saidOf(a), on = a === active, gone = d ? undefined : props.lost.get(a.id)
                    if (gone) return <Slot key={a.id} here={on} turn={props.here.turn}>{on ? <LostQuestion lost={gone} line={m.lineId ?? report.data?.itemId} on={left ? '下一题' : '下一件'} onClose={() => props.onLost(a)} onTold={(t) => props.onLost(a, t)} /> : <Settled question={a.question} answer={gone.why} onOpen={() => props.onOpen(a)} />}</Slot>
                    return (
                        <Slot key={a.id} here={on} turn={props.here.turn} mark={on && !d && many}>
                            {d && (!on || d.gone) ? <Settled question={a.question} answer={d.said} onOpen={d.gone ? undefined : () => props.onOpen(a)} /> : (
                                <Ask decision={askDecision(a)} hint={d ? undefined : hintOf(a)} why={a.why ?? undefined} from={m.itemId && a.reportId && m.asks.some((x) => x.reportId !== a.reportId) ? { title: a.title, when: stamp(a.createdAt), onOpen: () => { if (on) setTurned(null); else props.onOpen(a) } } : undefined} refs={refs.get(a.id)?.map((r) => ({ label: r.label, onJump: () => jumpTo(r.id) }))} keys={on} quiet={!on} chosen={d?.optionId} onOpen={on ? undefined : () => props.onOpen(a)} onPick={(o) => props.onPick(a, o)} own={{ draft: `own:${a.id}`, said: d?.note, onSay: (t) => say(a, t) }} busy={props.busy || props.sending.includes(a.id)}
                                    tools={a.lock ? <LockMark ask={a} /> : on && !d && a.options.some((o) => o.recommended) ? <IconButton label="按推荐的做，以后别问我" onClick={() => props.onNever(a)} disabled={props.busy}><IconMute /></IconButton> : null}
                                    foot={d ? <TextButton onClick={() => props.onUndo(d)}>{d.elsewhere ? '在别处定过了，撤回那次' : d.optionId ? '撤回' : d.said === DROPPED ? `${DROPPED}，撤回` : `${plain(d.said, 24)}，撤回`}</TextButton>
                                        : on ? <TextButton disabled={props.busy || props.sending.includes(a.id)} onClick={() => props.onDrop([a])}>{DROPPED}</TextButton> : null} />
                            )}
                            {!d && asked.some((x) => x.ask.id === a.id && x.words) ? <p className="m-note m-askedback" role="status">{askedToast(name)}</p> : null}
                            {props.failed?.id === a.id ? <Fail what="没定成" error={props.failed.error} onRetry={saysNo(props.failed.error) ? undefined : props.failed.again} /> : null}
                        </Slot>
                    )
                })}
                {open.length > 1 ? <TextButton disabled={props.busy} onClick={() => props.onDrop(open)}>{open.length} 题都{DROPPED}</TextButton> : null}
                {noTalk ? <p className="m-note" role="alert">这件没有对应的事项，问不了。你可以直接说怎么定。</p> : null}
            </>
        }>
            {shown ? <ReportArticle key={shown} id={shown} who={m.employeeId} beside={m.asks.map((a) => a.question)} under={<ItemReports item={m.itemId} current={shown} onPick={(id) => setTurned({ ask: active.id, report: id })} />} /> : <NoReport ask={active} asked={asked.map((x) => x.text)} />}
            {asked.map((x) => x.noted ? <Noted key={x.text} line={x.noted} who={m.employeeId} text={x.text} draft={draftOf(x.ask)} onBack={() => setAsked((l) => l.filter((y) => y !== x))} /> : <Asked key={[x.text, ...(x.sent?.files ?? []).map((f) => f.id)].join(' ')} ask={x.ask} text={x.text} words={x.words} sent={x.sent} at={x.at} open={!saidOf(x.ask) && !props.lost.has(x.ask.id)} onDecide={() => props.onSay(x.ask, x.sent?.words ?? x.words ?? x.text, true)} />)}
            <div ref={end} />
        </Work>
    )
}

/** No report came with it: the title, and the last thing its employee said about the item. The reason stands beside it. */
function NoReport(props: { ask: AskItem; asked: string[] }) {
    const a = props.ask
    return (
        <>
            <Title title={a.title} who={a.employeeId} state="wait" />
            {a.lineId ? <LastAnswer lineId={a.lineId} asked={props.asked} /> : null}
        </>
    )
}

function LastAnswer(props: { lineId: string; asked: string[] }) {
    const c = useConversation(props.lineId)
    // The answers to what the user asked here stand below, under the question.
    const rounds = roundsOf(c.data?.turns ?? []).filter((r) => !r.q || !props.asked.includes(r.q.text))
    const last = rounds.flatMap((r) => r.a).filter((t) => t.text.trim()).at(-1)
    return last ? <Section title="它最近的答复" note={last.when}><Markdown text={last.text} /></Section> : null
}

const askedKey = (a: AskItem, text: string) => `talk:${a.id}:${text}`

/** words: what the user wrote, without the report and the question that go out in front of it. */
type Sent = { line: string; words: string; files: Attachment[] }

/** A question asked from here, or words that went with files, and the answer when it comes. open: the user still has to decide it. */
function Asked(props: { ask: AskItem; text: string; words?: string; sent?: Sent; at?: string; open: boolean; onDecide: () => Promise<void> }) {
    const { sent } = props, c = useConversation(sent?.line ?? props.at ?? props.ask.lineId!), name = useEmployeeName(props.ask.employeeId)
    const round = roundsOf(c.data?.turns ?? []).filter((r) => r.q?.text === props.text).at(-1)
    const answers = round?.a.filter((t) => t.text.trim()) ?? [], waits = useKept().has(askedKey(props.ask, props.text))
    return (
        <>
            <p className="m-quote">{sent?.words ?? props.words ?? props.text}</p>
            {sent ? <SentFiles files={sent.files.map((f) => ({ name: f.name, size: formatSize(f.size), url: f.ref }))} /> : null}
            {answers.length ? answers.map((t) => <div key={t.id}><By who={props.ask.employeeId} state="done">{t.when}</By><Markdown text={t.text} /></div>)
                : sent ? <><By who={props.ask.employeeId} state="busy">{props.open ? '发过去了，答复会出现在这里。这题还等你定' : '发过去了，答复会出现在这里'}</By>{props.open ? <TextButton onClick={() => void props.onDecide().catch(() => undefined)}>不等答复，就按这句定</TextButton> : null}</>
                : <><By who={props.ask.employeeId} state="busy">{waits ? KEPT : '问了，答复会出现在这里'}</By><TextButton onClick={() => void props.onDecide().catch(() => undefined)}>不是在问，就按这句告诉{name}</TextButton></>}
        </>
    )
}

/** 批注 sent from here. Until the employee reads them they can come back onto the report. */
function Noted(props: { line: string; who: string | null; text: string; draft: string; onBack: () => void }) {
    const c = useConversation(props.line), item = useItem(props.line).data, back = useTakeBackMessage(), round = roundsOf(c.data?.turns ?? []).filter((r) => r.q?.text === props.text).at(-1), q = round?.q, answers = round?.a.filter((t) => t.text.trim()) ?? []
    const undo = () => back.mutateAsync([q!.id]).then(() => { returnDraft(props.draft, notesBack(q!.text) ?? ''); props.onBack(); toast('撤回了，批注放回报告上了') }, (e: unknown) => toast(`没撤回：${why(e)}`))
    return (
        <>
            <Clamp lines={3} quote>{props.text}</Clamp>
            {answers.length ? answers.map((t) => <div key={t.id}><By who={props.who} state="done">{t.when}</By><Markdown text={t.text} /></div>)
                : <By who={props.who} state={q?.waiting ? 'done' : 'busy'} end={q?.waiting && !q.job ? <TextButton disabled={back.isPending} onClick={() => void undo()}>撤回</TextButton> : null}>{item?.paused ? '批注先存着，放开后他会看到' : '批注发过去了，答复会出现在这里'}</By>}
        </>
    )
}

/** What was decided, by report. Each answer goes back on its own; what is still open can be decided now. */
function Finished(props: { queue: Matter[]; done: Done[]; onUndo: (d: Done) => void; onBack: (a: AskItem) => void; onExit: () => void }) {
    const saidOf = (a: AskItem) => props.done.find((d) => d.ask.id === a.id)
    const decided = props.queue.filter((m) => m.asks.some(saidOf)), left = props.queue.filter((m) => !m.asks.every(saidOf))
    // Notes that were written and never sent: the way back to their report.
    const noted = useNoteSets(props.queue.map((m) => m.reportId)).flatMap((s) => { const m = props.queue.find((x) => x.reportId && (x.reportId === s.id || s.keys.includes(x.reportId))); return m ? [{ m, n: s.notes.length }] : [] })
    const kept = useKept(), waits = props.done.filter((d) => kept.has(d.ask.id)).length
    // Every line here has its own 撤回.
    useEffect(clearToast, [])
    const line = (a: AskItem) => { const d = saidOf(a)!; return <li key={a.id}><Settled question={a.question} answer={d.said} onOpen={d.gone ? undefined : () => props.onBack(a)} end={d.gone ? undefined : <TextButton onClick={() => props.onUndo(d)} label={`撤回：${d.said}`}>撤回</TextButton>} /></li> }
    const single = decided.filter((m) => m.asks.length === 1), several = decided.filter((m) => m.asks.length > 1)
    const count = props.done.filter((d) => !d.gone).length, still = left.reduce((n, m) => n + m.asks.filter((a) => !saidOf(a)).length, 0)
    return (
        <FullScreen title="过完了" onExit={props.onExit}>
            <div className="m-done">
                <Head lead={<Xiaoha size={28} />} title={props.queue.length ? '过完了' : '没有要你定的了'} stats={[{ icon: IconDone, n: count, label: '定了' }, { icon: IconPause, n: still, label: '先放着' }]}
                    note={waits ? `${waits} 个还存着，连上就发。` : undefined} end={<Button small kind="primary" onClick={props.onExit}>回收件箱</Button>} />
                {[...new Set(decided.flatMap((m) => m.lineId ?? []))].map((id) => <HeldNote key={id} line={id} named />)}
                {several.map((m) => <Section key={m.id} title={m.title}><Rows label={m.title}>{m.asks.filter(saidOf).map(line)}</Rows></Section>)}
                {single.length ? <Section title={several.length ? '其余的' : '你定的'}><Rows label="你定的">{single.map((m) => line(m.asks[0]!))}</Rows></Section> : null}
                {noted.length ? <Section title="批注还没发"><Rows label="批注还没发">{noted.map(({ m, n }) => <Row key={m.id} who={m.employeeId} state="wait" title={m.title} stats={[{ icon: IconSay, n, label: '没发的批注' }]} onClick={() => props.onBack(m.asks[0]!)} end="›" />)}</Rows></Section> : null}
                {left.length ? <Section title="先放着的"><Rows label="先放着的">{left.map((m) => { const open = m.asks.filter((a) => !saidOf(a)); return <Row key={m.id} who={m.employeeId} state="wait" title={m.asks.length > 1 ? m.title : open[0]!.question} stats={m.asks.length > 1 ? [{ icon: IconAsk, n: open.length, label: '还要你定的', tone: 'wait' }] : undefined} onClick={() => props.onBack(open[0]!)} end="›" /> })}</Rows></Section> : null}
            </div>
        </FullScreen>
    )
}
