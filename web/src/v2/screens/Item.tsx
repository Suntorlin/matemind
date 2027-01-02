import { inTwo } from '@/i18n/runtime'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useAnswerAsk, useAsks, useAsksOfItem, useConversation, useDangers, useMarkAsks, useNotAsked, useDecide, useEarlier, useItem, useItems, usePauseItem, useReopenAsk, useReopenItem, useSetRun, useModelList, useStopWork, useTakeBackMessage, useReport, useReports, useReportsHere, useUndoDecision } from '../api/hooks'
import { isAsked, type Ask as AskItem, type ItemAsk } from '../api/desk'
import { matterLine, mattersOf, useItemNames } from '../api/matters'
import { arrivedIn, landed, lastSeen, takeOut, useOuts, useSay, useWaits, type Out } from '../api/outbox'
import { pauseWhy, type Attachment, type Conversation, type Decision, type Item, type ItemDetail, type Turn } from '../api/model'
import { hangWords, hintOf, needsAnother } from '../api/hub'
import { aboutAsked, cleanQuestion, leadReport, newestOf, reportsOf, roundsOf, type Round } from '../api/rounds'
import { cannotRun, modelName, type WorkStep } from '@matemind/protocol/v2'
import { A, Ask, Asked, Avatar, Blank, Button, Clamp, Clock, Cut, Dock, DoneSteps, LiveSteps, NewerWords, OlderWords, type StepLine, Fail, Good, Half, OlderGoods, IconApart, IconAsk, IconBack, IconButton, IconClock, IconDone, IconFile, IconMore, IconNext, IconNote, IconRedo, IconRun, IconTerminal, KV, Load, Markdown, NoDock, NoteAsk, OpenLine, P, Page, PeerSteps, Pager, Pick, Raw, Row, Rows, Section, Sheet, SentFiles, SidePart, Slot, TextButton, Work, addsTo, clearToast, draftIn, dropDraft, notesBack, plain, returnDraft, toast, useBack, useEmployeeMap, useEmployeeName, useGo, useNoteSets, formatSize, sameQuestion, useSwipe, useWide, WentAlong, WithList, spaced, orAgain, saysNo, why, type Choice, untilDone } from '../kit'
import { Advice, AskedBack, KEPT, LockMark, WENT, answerWords, askedToast, sameOptions, useAnswers, youSaid } from './answering'
import { useApart } from './apart'
import { liveSteps, spent, stepWords, stepsShown, workLine, type Work as Done } from '../api/steps'
import { RunPick, runWords } from './RunPick'
import { useWhereRuns } from './whereRuns'
import { ItemList, keepOpen, useHandOver } from './ItemList'
import { HeldNote } from './heldNote'
import { Release } from './release'
import { LostQuestion, useLost } from './lostAsk'
import { backAt, canGoOn, canPause, goOnWord, isHanded, isSnoozed, useItemActions, withRow } from './itemActions'
import { inOf } from './Bunch'
import { By, Get, ReportArticle, askDecision, cameFromReport } from './reading'
import { OpRecord } from './opRecord'

type Ref = { key: string; title: string }
/** key: stays the same while older pages come in front of it. out: said here, and the dialogue does not have it yet. */
type TalkPage = { key: string; round: Round; refs: Ref[]; out?: Out }
type Thinking = Extract<Turn, { role: 'agent' }>

/**
 * One item as a dialogue, one question a page. The report of a page is open on it; what is still open stands on the right.
 * A wide window has the other things on the left, and on the right, always, what is open, 交付物 and 概览.
 * Pages turn sideways: a swipe on the trackpad or the phone, ← →, or the two arrows.
 */
export function ItemPage(props: { id: string; report?: string }) {
    const talk = useConversation(props.id), back = useBack(), wide = useWide()
    const list = wide ? <ItemList current={talk.data?.itemId ?? props.id} /> : undefined
    return (
        <Page nav="items" title={talk.data ? nameOf(talk.data) : '事项'} detail fixed>
            <WithList list={list}>{talk.data ? <Talk key={props.id} id={props.id} c={talk.data} report={props.report} onBack={back} wide={wide} />
                : <Work>{wide ? null : <div className="m-work__head"><IconButton label="返回" onClick={back}><IconBack /></IconButton></div>}<Get q={talk} what="这件事">{() => null}</Get><Waiting line={props.id} /></Work>}</WithList>
        </Page>
    )
}

/** Opened without a network: the dialogue is not there, but what the user said here and nobody has yet is. */
function Waiting(props: { line: string }) {
    const list = useWaits().flatMap((o) => (o.kind === 'say' && o.line === props.line ? [o] : []))
    return <>{list.map((o) => <div key={o.id}><Question text={o.text} /><p className="m-note">{KEPT}</p></div>)}</>
}

/** An employee's own dialogue has no title of its own. */
const isChat = (c: Conversation) => c.lineKind === 'main' || c.lineKind === 'key'
const nameOf = (c: Conversation) => (isChat(c) ? '对话' : c.title)

/** The page the user is on, by the entry of the history: a reload and 返回 come back to it, a new visit opens the newest. */
function useKeptPage() {
    const router = useRouter(), entry = (router.history.location.state as { __TSR_key?: string; key?: string }), key = `matemind.at.${entry.__TSR_key ?? entry.key ?? router.history.location.href}`
    const [first] = useState(() => { try { return sessionStorage.getItem(key) } catch { return null } })
    return { first, keep: (at: string | null) => { try { if (at) sessionStorage.setItem(key, at); else sessionStorage.removeItem(key) } catch { /* then a reload opens the newest */ } } }
}

/** Older words are read by themselves up to here; beyond it when the user gets to the first page. */
const EARLIER_PARTS = 5
/** The first page that does not wait for an answer any more, counted from the end: what is open belongs on it and on all after it. */
const newestAnswer = (pages: TalkPage[]) => pages.reduce((n, p, i) => (p.round.a.length ? i : n), 0)

function Talk(props: { id: string; c: Conversation; report?: string; onBack: () => void; wide: boolean }) {
    const { c, wide } = props, own = (useItems().data?.items ?? []).find((x) => x.id === (c.itemId ?? props.id)), item = useItem(c.itemId ?? props.id), act = useItemActions({ onLeave: () => { if (!wide) props.onBack() } }), asks = useAsks(), { say, busy } = useSay(), reopen = useReopenItem(), apart = useApart(), name = useEmployeeName(c.employeeId)
    const place = useKeptPage(), box = `item:${c.id}`
    const [at, setAt] = useState<string | null>(place.first), [over, setOver] = useState(false)
    // The report to bring to the top. Not when the user comes from that very report: the question it answers shows where they are.
    const [seek, setSeek] = useState(() => (place.first || cameFromReport(props.report) ? null : props.report ?? null)), asked = useRef(props.report)
    useEffect(() => { if (asked.current === props.report) return; asked.current = props.report; setAt(null); setSeek(props.report ?? null) }, [props.report])
    // The same report is on both pages, so the words say that this is another place.
    useEffect(() => { if (cameFromReport(props.report)) toast(`到它所属的事项了：${plain(isChat(c) ? `和${name}的对话` : c.title, 20)}`) }, []) // eslint-disable-line react-hooks/exhaustive-deps
    // The report in the address: when no page of the dialogue has it, it gets a page of its own at the end.
    const wanted = useReport(props.report ?? '', { enabled: !!props.report })
    const token = /\/share\/r\/([^/?#]+)/.exec(wanted.data?.shareUrl ?? '')?.[1]
    const isWanted = (r: Ref) => r.key === props.report || (!!token && r.key === token)

    // What was said here and is not in the dialogue yet: on its way, or kept until there is a network.
    const said = useOuts().filter((o) => o.kind === 'say' && o.line === c.id), waits = useWaits(), there = arrivedIn(c.turns, said)
    useEffect(() => { if (there.length) landed(there) }, [there.join()]) // eslint-disable-line react-hooks/exhaustive-deps
    const outs = said.filter((o) => !there.includes(o.id)), outKey = outs.map((o) => o.id).join()
    const pages = useMemo(() => {
        const out: TalkPage[] = roundsOf(c.turns).map((round) => ({ key: round.q?.id ?? round.a[0]?.id ?? '', round, refs: reportsOf(round) }))
        // Work done before the dialogue moved here left its reports and no words: one page a report, oldest first.
        if (!out.length) for (const d of [...(item.data?.deliveries ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) if (d.reportId && !out.some((p) => p.refs[0]!.key === d.reportId)) out.push({ key: d.reportId, round: { q: null, a: [] }, refs: [{ key: d.reportId, title: d.title }] })
        for (const o of outs) if (o.kind === 'say') out.push({ key: o.id, round: { q: { id: o.id, role: 'me', text: o.text, files: o.files.map((f) => ({ name: f.name, size: formatSize(f.size), url: f.ref })) }, a: [] }, refs: [], out: o })
        return out
    }, [c.turns, outKey, item.data?.deliveries]) // eslint-disable-line react-hooks/exhaustive-deps
    const found = props.report ? pages.findIndex((p) => p.refs.some(isWanted)) : -1
    const alone = !!props.report && found < 0 && (wanted.isSuccess || wanted.isError || !pages.length)
    const all: TalkPage[] = alone ? [...pages, { key: `r:${props.report}`, round: { q: null, a: [] }, refs: [{ key: props.report!, title: wanted.data?.title ?? '' }] }] : pages
    // A page is found by any turn on it: older words can come in front of its first one.
    const last = all.length - 1, kept = at === null ? -1 : all.findIndex((p) => p.key === at || p.round.a.some((t) => t.id === at)), i = Math.min(at !== null ? (kept >= 0 ? kept : last) : alone ? last : found >= 0 ? found : last, last), page = all[i]
    // A new page opens at its top.
    const main = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => { if (main.current) main.current.scrollTop = 0 }, [page?.key])
    const [from, setFrom] = useState<1 | -1 | undefined>()
    const show = (n: number) => { const key = all[n]?.key ?? null; setAt(key); place.keep(n === last ? null : key) }
    const turn = (n: number) => { if (n === i) return; setSeek(null); setFrom(n > i ? 1 : -1); show(n) }
    const turnNow = useRef(turn)
    turnNow.current = turn

    // Older words: the first parts right away, so the count is the real one; the rest when the user gets there.
    const earlier = useEarlier(props.id), parts = useRef(0)
    useEffect(() => { if (c.earlier && !earlier.isPending && !earlier.isError && (i === 0 || parts.current < EARLIER_PARTS)) { parts.current++; earlier.mutate() } }, [c, i, earlier.isPending, earlier.isError]) // eslint-disable-line react-hooks/exhaustive-deps

    const count = useRef(all.length)
    count.current = all.length
    const now = useRef(i)
    now.current = i
    useEffect(() => {
        const on = (e: KeyboardEvent) => {
            if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || document.querySelector('[data-v2-overlay]') || (e.target as HTMLElement).closest('input, textarea, select, video, audio, pre, .m-table')) return
            const n = now.current + (e.key === 'ArrowLeft' ? -1 : 1)
            if (n >= 0 && n < count.current) { e.preventDefault(); turnNow.current(n) }
        }
        window.addEventListener('keydown', on)
        return () => window.removeEventListener('keydown', on)
    }, [])

    useSwipe(main, (by) => { const n = now.current + by; if (n < 0 || n >= count.current) return false; turnNow.current(n); return true })

    const send = async (text: string, files: Attachment[] = []) => {
        clearToast()
        setSeek(null)
        // The words open a finished thing again, and it goes on here.
        if (again) try { await reopen.mutateAsync([c.itemId ?? c.id]) } catch (e) { toast(`没能重启：${why(e)}。字还在框里`); throw e }
        // From here on the words are kept as a message, so the box must not have them once more after a reload.
        try { await say({ line: c.id, text, files, draft: box, seen: lastSeen(c.turns) }, { kept: (o) => { dropDraft(box, text); setAt(o.id); place.keep(null) }, went: (id) => { toast(WENT); open.go(P.item(id)) } }) }
        catch (e) { toast(`没发出去：${why(e)}。字还在框里`); throw e }
    }
    const takeBack = (o: Out) => {
        if (o.kind !== 'say' || !takeOut(o.key)) { toast('没撤回：刚发出去了'); return }
        const words = notesBack(o.text)
        returnDraft(box, words ?? o.text)
        toast(o.files.length ? '撤回了，字放回框里了，附件要重新加' : '撤回了，字放回框里了')
    }
    const thinking = (c.turns.find((t) => t.role === 'agent' && t.thinking) as Thinking | undefined) ?? null
    // The page he works on: the last one whose words do not wait. Those after it wait their turn.
    const live = pages.findLastIndex((p) => !p.out && !p.round.q?.waiting), queued = !!thinking && live >= 0 && i > live && !!(page?.out || page?.round.q?.waiting)
    const setRun = useSetRun(), byDefault = useModelList().data?.default ?? null
    const ended = item.data?.side === 'done' && !isChat(c) ? item.data : null, again = !!ended?.reopens, closed = again ? null : ended, paused = !closed && !!item.data?.paused
    const isLast = i === pages.length - 1, answered = newestAnswer(pages), newest = i >= answered
    const open = useOpen({ item: isChat(c) ? '-' : c.itemId ?? props.id, ids: [props.id, c.itemId], refs: page?.refs ?? [], blocks: [...(page?.round.a ?? []), ...(newest && i !== answered && !alone ? pages[answered]?.round.a ?? [] : [])].flatMap((t) => t.blocks.flatMap((b) => (b.kind === 'ask' ? [b.decision] : []))), latest: newest || alone, asks: asks.data ?? [], loaded: !!asks.data, pageKeys: all.flatMap((p) => p.refs.map((r) => r.key)) })
    /** names: every name the report goes by. The page that has it, else a page of its own. */
    const report = (...names: string[]) => { setOver(false); const n = all.findIndex((p) => p.refs.some((r) => names.includes(r.key))); if (n >= 0) { show(n); setSeek(all[n]!.refs.find((r) => names.includes(r.key))!.key) } else open.go(P.item(props.id, names[0]!)) }
    useEffect(() => { if (wide && own) keepOpen(own.id) }, [wide, own])
    const title = isChat(c) ? name : c.title, note = own?.side === 'note' && own.pauseReason !== 'user' ? own : null
    // Only written down: letting the trial go does not start it, a hand-over does.
    const people = useEmployeeMap(), loose = note && !isHanded(note, people) ? note : null, when = loose ? '交出去后' : own?.pauseReason === 'user' ? '点继续后' : '放开后', stop = useStopWork()
    // Every report the dialogue brought: old items have their reports in the words and not as a hand-over.
    const goods = useMemo(() => [...all].reverse().flatMap((p) => p.refs).filter((r, n, l) => l.findIndex((x) => x.key === r.key) === n), [all.length, c.turns]) // eslint-disable-line react-hooks/exhaustive-deps
    // What this page brought. A page can also be a report with no words.
    const mine = new Set((!page ? [] : page.round.a.length ? reportsOf(aboutAsked(page.round)) : page.refs).map((r) => r.key))
    // 批注 on any report of this thing go out together, so none is left behind on another page.
    const sets = useNoteSets([...open.here, ...goods.map((r) => r.key), ...open.list.flatMap((o) => o.ask?.reportId ?? [])])
    const questions = open.list.length || open.lost.list.length ? <Side key={i} open={open} head={wide} line={isChat(c) ? null : c.itemId} /> : undefined, unsaid = open.list.filter((o) => !o.decision.answer)
    // The item went to somebody else before this was answered: the one it was asked did not get to the end.
    const goneFrom = page?.round.q && !page.round.q.moved && !page.round.q.waiting && !page.round.a.length ? pages[i + 1]?.round.q?.moved : undefined
    const out = page?.out, keeps = !!out && waits.some((o) => o.id === out.id), leftover = closed ? draftIn(box) : ''
    return (
        <>
            <Work mainRef={main} side={wide ? <>{questions}<Goods item={item} refs={goods} here={mine} said={page ? aboutAsked(page.round).a.map((t) => t.text).join('\n') : ''} onReport={report} /><About item={item} session={c.sessionId} note={note} isItem={!!own && !own.resident} give={act.give} /></> : questions}
                fold={wide ? undefined : { key: page?.key ?? '', n: unsaid.length + open.lost.list.length, first: unsaid[0]?.decision.question ?? open.lost.list[0]?.ask.question ?? '' }}
                dock={closed ? <NoDock left={leftover}>{closed.status}，不能接着说了</NoDock>
                    : <Dock draft={box} placeholder={again ? `${ended!.status}，再说就重启` : paused ? `接着说，${when}它会看到` : '接着说'} onSend={send} busy={busy} files notes={{ sets, onOpen: (s) => report(s.keys.find((k) => goods.some((g) => g.key === k)) ?? s.id) }} onStop={(thinking || c.busy) && !paused && !c.stopping ? () => void untilDone(stop.mutateAsync([c.id])).then(() => toast('正在停下'), (e: unknown) => toast(`没停下：${why(e)}`)) : undefined} />}>
                <div className="m-work__head">
                    {wide ? <h2 className="m-heading m-clamp1" title={title}>{title}</h2> : <>
                        <IconButton label="返回" onClick={props.onBack}><IconBack /></IconButton>
                        <Switch id={c.itemId ?? props.id} title={title} asks={asks.data ?? []} who={c.employeeId} />
                    </>}
                    <Pager index={i} pages={all.map(lineOf)} more={c.earlier} onGo={turn} />
                    {own ? <Quick item={own} act={act} wide={wide} onOverview={() => setOver(true)} session={c.sessionId} /> : <>{c.sessionId ? <IconButton label="终端和文件" onClick={() => open.go(P.tools(c.sessionId!))}><IconTerminal /></IconButton> : null}{wide ? null : <Button small onClick={() => setOver(true)}>概览</Button>}</>}
                </div>
                {own?.hangs && !c.stopping ? <p className="m-note" role="status">{hangWords(own.hangs)}　<Release line={own.hangs.line} who={c.employeeId} begin={own.hangs.why === 'unopened'} plain /></p> : null}
                {i === 0 && c.earlier ? earlier.isError ? <Fail what="更早的没取到" error={earlier.error} onRetry={() => earlier.mutate()} /> : <p className="m-note" role="status">在取更早的</p> : null}
                {page ? <div key={page.round.q?.id ?? page.key} className="m-turn" data-from={from}><PageBody main={main} round={page.round} refs={page.refs} wanted={(page.refs.find((r) => r.key === seek) ?? page.refs.find(isWanted))?.key} seek={!!seek} who={goneFrom ?? c.employeeId} beside={open.list.map((o) => o.decision.question)}
                    onApart={isLast && (i > 0 || c.earlier || isChat(c) || page.round.q?.waiting) && !keeps && !ended && c.employeeId && !apart.busy ? (q) => void apart.run(q, { lineId: c.id, employeeId: c.employeeId! }) : undefined}
                    onKept={keeps ? () => takeBack(out) : undefined}
                    onMoveBack={own && !ended && page.round.q?.moved && page === pages.findLast((x) => x.round.q?.moved) ? (was) => void act.give(own, was).catch((e: unknown) => toast(`没撤回：${why(e)}`)) : undefined}
                    work={!keeps && (i === live || queued) && !paused ? thinking?.work : undefined}
                    queue={queued && !keeps && !paused ? { ahead: i - live - 1, onGo: () => turn(live) } : undefined}
                    doing={!keeps && !queued && (out || (i === live && thinking)) ? (paused ? `收到了，现在暂停着，${when}再做` : `在做${thinking?.doing ? `，${thinking.doing}` : ''}`) : null}
                    stopping={i === live || queued || isLast ? c.stopping : undefined} line={c.id}
                    stopped={paused} broken={(isLast && !!c.stopped) || !!goneFrom} when={when} over={!!closed} asks={c.asksXiaoha && !closed} draft={box} onAgain={closed ? undefined : (t) => void send(t).catch(() => returnDraft(box, t))}
                    byDefault={byDefault} onSwap={closed || !item.data?.runs ? undefined : (t, model) => void setRun.mutateAsync([item.data!.id, { model, effort: item.data!.runs!.own?.effort ?? null }]).then(() => send(t).catch(() => returnDraft(box, t)), (e: unknown) => toast(`没换成：${why(e)}`))} /></div>
                    : <Blank title={closed ? `还没有和${name}说过` : wide && loose ? '记下了，还没开工' : note && !loose ? spaced(`已经交给${name}`) : `还没有和${name}说过`} text={closed ? `这件${closed.status}。` : wide && loose ? '交给一位员工，或者先在下面补一句。' : note && !loose ? '放开后他就开工。要补充就在下面说。' : '在下面说一句就开始。'}>{wide && loose ? <HandOver item={loose} give={act.give} /> : null}</Blank>}
            </Work>
            {over && !wide ? <Overview item={item} session={c.sessionId} note={note} isItem={!!own && !own.resident} give={act.give} onClose={() => setOver(false)} onReport={report} /> : null}
            {act.node}
        </>
    )
}

type Act = ReturnType<typeof useItemActions>
/** The quick actions of the open item, the same as in the menu of its row. */
function Quick(props: { item: Item; act: Act; wide: boolean; onOverview: () => void; session: string | null }) {
    const { item: i, act } = props, go = useGo(), session = props.session
    const tools = session ? [{ label: '终端和文件', icon: <IconTerminal />, onPick: () => go(P.tools(session)) }] : []
    return (
        <span className="m-quick">
            {props.wide && i.side !== 'done' ? isSnoozed(i) ? <IconButton label={`取消挂起，${backAt(i.snoozedUntil!)}`} disabled={act.busy} onClick={() => act.wake(i)}><IconRedo /></IconButton> : <IconButton label="挂起" disabled={act.busy} onClick={(e) => act.openSnooze([i], e.currentTarget)}><IconClock /></IconButton> : null}
            {props.wide && canGoOn(i) && !isSnoozed(i) ? <IconButton label={goOnWord(i)} disabled={act.busy} onClick={() => act.resume(i)}><IconRun /></IconButton> : null}
            {!props.wide ? null : i.side !== 'done' ? <IconButton label="关闭" disabled={act.busy} onClick={() => act.close([i])}><IconDone /></IconButton> : i.reopens && !i.resident ? <IconButton label="重启" disabled={act.busy} onClick={() => act.restart([i])}><IconRedo /></IconButton> : null}
            <IconButton label="更多" onClick={(e) => act.open(i, e.currentTarget, props.wide ? tools : [{ label: '概览', icon: <IconNote />, onPick: props.onOverview }, ...tools])}><IconMore /></IconButton>
        </span>
    )
}

function HandOver(props: { item: Item; give: Act['give'] }) {
    const { control, foot } = useHandOver(props.item, props.give)
    return <>{control}{foot}</>
}

/** One page in the list of questions: what was asked, or the report it brought. */
const lineOf = (p: TalkPage) => plain(p.round.q ? cleanQuestion(p.round.q.text).text : p.refs[0]?.title || p.round.a.at(-1)?.text, 40) || (p.round.p?.length ? peersOf(p.round.p) : '没有字的一问')

type Peers = NonNullable<Round['p']>
const WAY = { asked: '问', said: '说', gave: '交回' }
const peersOf = (l: Peers) => spaced(`和${[...new Set(l.map((x) => x.who))].join('、')}来往 ${l.length} 句`)

/** The title is the switch: click it, pick another thing. */
function Switch(props: { id: string; title: string; asks: AskItem[]; who: string }) {
    const items = useItems(), go = useGo(), staff = useEmployeeMap(), names = useItemNames()
    const by = (id: string | null) => (id ? { lead: <Avatar id={id} size={24} />, end: staff.get(id)?.name } : {})
    const team = withRow(items.data?.items ?? []).filter((x) => x.side === 'team' && !x.paused && x.id !== props.id)
    const options: Choice[] = [
        ...mattersOf(props.asks, names).map((m) => ({ value: `ask:${m.asks[0]!.id}`, label: matterLine(m), ...by(m.employeeId), group: '要你定的' })),
        { value: props.id, label: props.title, ...by(props.who || null), group: '在看的' },
        ...team.map((x) => ({ value: x.id, label: x.title, ...by(x.employeeId), group: '在做的' })),
    ]
    return <div className="m-work__title"><Pick label="换一件事" find="找一件事" value={props.id} options={options} show={<span>{props.title}</span>} onPick={(v) => go(v.startsWith('ask:') ? P.review(v.slice(4)) : P.item(v))} /></div>
}

/** Longer than this, and the line under it is most often below the first screen of a phone. */
const LONG = 240
/** A page that has just opened still gets its newest words from the hub. */
const OPENING = 5_000
/**
 * The words on top stay while the user reads them; what comes meanwhile is `newer`, until they ask for it. Not reading: the page has
 * just opened, or it stands at its top in a tab nobody looks at. Words said on the way make room at once.
 */
function useKept(a: Round['a'], main: RefObject<HTMLDivElement | null>) {
    const now = newestOf(a), id = (now.failed ?? now.top)?.id, [opened] = useState(Date.now), [s, set] = useState({ newest: id, shown: id })
    const reading = () => (main.current?.scrollTop ?? 0) > 8 || (!document.hidden && Date.now() - opened > OPENING)
    const was = a.find((t) => t.id === s.shown), stays = s.newest === id ? s.shown !== id && !!was : !!was && !was.aside && was.id !== id && reading()
    if (s.newest !== id || (!stays && s.shown !== id)) set({ newest: id, shown: stays ? s.shown : id })
    return { shown: stays ? s.shown : undefined, newer: stays ? a.find((t) => t.id === id) : undefined, show: () => set({ newest: id, shown: id }) }
}

const lineOfStep = (s: WorkStep, i: number): StepLine => ({ key: `${s.at}-${i}`, text: stepWords(s), done: s.done, soft: s.tool === 'think' || s.tool === 'say' })

function PageBody(props: { /** What scrolls. */ main: RefObject<HTMLDivElement | null>; round: Round; /** The user said stop, and it still runs. */ stopping?: Conversation['stopping']; line: string; refs: Ref[]; wanted?: string; seek: boolean; who: string; beside: string[]; doing: string | null; /** What it did so far, while it works. */ work?: Done; /** He is at an earlier one: how many wait in front of this one, and the way there. */ queue?: { ahead: number; onGo: () => void }; /** It waits on this device; this takes it back. */ onKept?: () => void; /** 另开一件: these words are not for this item. */ onApart?: (q: { id: string; waiting?: boolean; text: string; files?: { name: string; url?: string }[] }) => void; stopped: boolean; /** The item goes back to the one who had it before. */ onMoveBack?: (was: string) => void; /** The user broke this answer off. */ broken?: boolean; /** What it stands still for. */ when: string; over: boolean; /** 小哈 has the question. */ asks?: boolean; draft: string; onAgain?: (text: string) => void; /** The account cannot run the model of this item: once more with the one that always runs. */ onSwap?: (text: string, model: string) => void; /** What runs when nobody chose. */ byDefault?: string | null }) {
    const { q, a } = props.round
    // The newest words that say how it stands are on top. All else that was said is one line under them.
    const kept = useKept(a, props.main), { top, failed, rest, first } = newestOf(a, kept.shown), newer = kept.newer, older = rest.filter((t) => t !== newer)
    const [all, setAll] = useState(false), back = useTakeBackMessage()
    const before = !top || !older.some((t) => a.indexOf(t) > a.indexOf(top)), olderSay = spaced(before ? `以前的 ${older.length} 条` : `还有 ${older.length} 条`), olderId = `older-${q?.id ?? top?.id}`
    const waits = !!q?.waiting
    const swapTo = (raw?: string) => (raw && needsAnother(raw) && q && props.onSwap ? [props.byDefault, 'claude-opus-5-5'].find((x) => x && x !== cannotRun(raw)) : undefined)
    // 另开一件: not on 批注 of a report of this item, nor on what this very button said here.
    const apart = q?.moved ? props.onMoveBack ? <TextButton onClick={() => props.onMoveBack!(q.moved!)}>撤回</TextButton> : null : props.onApart && q && !q.job && !q.from && !cleanQuestion(q.text).from && !q.background && !/^(?:\d+ 条批注，请逐条处理|刚才那句不算这件的|\d+ notes?[,:.]|That message does not belong to this item)/.test(q.text) ? <IconButton label="这句另开一件，不算这件的" onClick={() => props.onApart!({ ...q, text: cleanQuestion(q.text).text })}><IconApart /></IconButton> : null
    // A stop that is under way is said on every page of the turn and of the words behind it: that is where the user pressed it.
    const halt = props.stopping ? props.stopping.stuck ? <>{props.queue ? '上一句停不下来，已经 ' : '停不下来，已经 '}<Clock since={props.stopping.since} say={spent} />没反应</> : props.queue ? '正在停下上一句' : '正在停下' : null
    const free = props.stopping?.stuck ? <Release line={props.line} who={props.who} plain /> : null
    // Until the user picks another one: the report that goes with the words on top.
    const [open, setOpen] = useState(props.wanted)
    useEffect(() => { if (props.wanted) setOpen(props.wanted) }, [props.wanted])
    const titles = useReports(props.refs.length > 1 ? props.refs.map((r) => r.key) : [])
    // What only the newer words bring comes with them, not under the text that is being read.
    const others = newer ? reportsOf({ q: null, a: a.filter((t) => t !== newer) }) : [], notYet = newer ? reportsOf({ q: null, a: [newer] }).filter((r) => !others.some((x) => x.key === r.key)).map((r) => r.key) : []
    const refs = props.refs.map((r, n) => ({ ...r, id: titles[n]?.data?.id ?? r.key, name: titles[n]?.data?.title ?? r.title })).filter((r) => !notYet.includes(r.key))
    // One report can be named twice, by its number and by its link, or by two links.
    const reports = refs.map((r) => ({ ...r, name: r.name || '报告' })).filter((r, n, l) => l.findLastIndex((x) => x.id === r.id) === n)
    const picked = open ?? (a.length ? leadReport({ q: null, a: a.filter((t) => t !== newer) }, top) : refs.at(-1)?.key), shown = reports.find((r) => r.key === picked || r.id === refs.find((x) => x.key === picked)?.id)?.key ?? picked
    const one = (t: (typeof a)[number], end: ReactNode = null) => (
        <div key={t.id}>
            <By who={t.employeeId || props.who} state={t.error ? 'stuck' : 'done'} end={<>{end}{t.work ? <DoneSteps say={workLine(t.work)} steps={stepsShown(t.work).map(lineOfStep)} /> : null}</>}>{t.when}</By>
            {t.text.trim() ? <Markdown text={t.text} /> : null}
            {t.error ? <Fail what="没答完" error={{ message: t.error }} {...(swapTo(t.raw) ? { again: `换 ${modelName(swapTo(t.raw)!)} 再试`, onRetry: () => props.onSwap!(cleanQuestion(q!.text).text, swapTo(t.raw)!) } : { onRetry: q && props.onAgain ? () => props.onAgain!(cleanQuestion(q.text).text) : undefined })} /> : null}
            {t.raw ? <Raw label="看原文">{t.raw}</Raw> : null}
        </div>
    )
    return (
        <>
            {q ? <Question text={q.text} from={q.from} files={q.files} background={q.background} end={apart} /> : null}
            {props.round.p?.length ? <PeerSteps say={peersOf(props.round.p)} words={props.round.p.map((x) => ({ key: x.id, lead: x.way === 'told' ? `回${x.who}` : `${x.who}${WAY[x.way]}`, text: x.text }))} /> : null}
            {failed ? one(failed) : null}
            {top ? one(top, top.text.length > LONG && !all && older.some((t) => !t.aside) ? <TextButton onClick={() => { setAll(true); document.getElementById(olderId)?.scrollIntoView({ block: 'start' }) }}>{olderSay}</TextButton> : null) : null}
            {older.length ? <OlderWords id={olderId} say={olderSay} first={`${first!.when} ${plain(first!.error ?? first!.text, 60)}`} open={all} onFlip={() => setAll(!all)}>{older.map((t) => one(t))}</OlderWords> : null}
            {props.onKept ? <By who={props.who} state="done" end={<TextButton onClick={props.onKept}>撤回</TextButton>}>{KEPT}</By>
                : waits && props.over ? <By who={props.who} state="done">他没看到这句，事情就结束了</By>
                : waits ? <By who={props.who} state={halt && props.stopping!.stuck ? 'stuck' : 'done'} end={<>{free}{q?.job || q?.moved ? null : <TextButton disabled={back.isPending} onClick={() => { back.mutateAsync([q!.id]).then(() => { const words = notesBack(q!.text); returnDraft(props.draft, words ?? q!.text); toast(words !== null ? '撤回了，批注放回报告上了' : q!.files?.length ? '撤回了，字放回框里了，附件要重新加' : '撤回了，字放回框里了') }, (e: unknown) => toast(`没撤回：${why(e)}`)) }}>撤回</TextButton>}</>}>{halt ?? (props.queue ? <InQueue queue={props.queue} work={props.work} /> : props.stopped ? `先存着，${props.when}他会看到` : q?.moved ? '在接手' : '发过去了，他马上会看到')}</By>
                : props.queue && !halt ? <By who={props.who} state="done"><InQueue queue={props.queue} work={props.work} /></By>
                : props.asks && !top ? <p className="m-note m-by" role="status">等小哈回答，答了就出现在这里</p>
                : halt ? <By who={props.who} state={props.stopping!.stuck ? 'stuck' : 'busy'} end={free}>{halt}</By>
                : props.doing ? <><By who={props.who} state="busy">{props.doing}{props.work ? <>，已经 <Clock since={props.work.since} say={spent} /></> : null}</By>{props.work ? <LiveSteps steps={liveSteps(props.work).map(lineOfStep)} /> : null}</> : q && !q.moved && !top && !props.refs.length && !props.round.p?.length ? <By who={props.who} state="done">{props.stopped ? '还没答，现在暂停着' : props.broken ? '停下了，没做完' : '还没答'}</By> : props.broken && top ? <By who={props.who} state="done">停下了，没做完</By> : null}
            {/* None open: they are about something else that came in meanwhile. */}
            {reports.length > 1 || (reports.length && !shown) ? <Rows label="这次交的报告">{reports.map((r) => <Row key={r.key} small title={r.name} end={r.key === shown ? '正在看' : '看 ›'} onClick={() => setOpen(r.key)} />)}</Rows> : null}
            {shown ? <ReportArticle key={shown} id={shown} who={props.who} beside={props.beside} bare={!!top} tab seek={props.seek && shown === props.wanted} /> : null}
            {newer ? <NewerWords say={`${newer.when} ${plain(newer.error ?? newer.text, 40)}`} onShow={() => { setAll(false); setOpen(undefined); kept.show(); if (props.main.current) props.main.current.scrollTop = 0 }} /> : null}
        </>
    )
}

/** Words that wait behind others: nothing was broken off, and the clock shows that he goes on. */
function InQueue(props: { queue: { ahead: number; onGo: () => void }; work?: Done }) {
    const { ahead, onGo } = props.queue
    return <>排着队，{ahead ? `前面还有 ${ahead + 1} 句` : '他做完上一句就看'}。<TextButton onClick={onGo} label="看他正在做的那句">{props.work ? <>上一句在做，已经 <Clock since={props.work.since} say={spent} /></> : '看上一句的进度'} ›</TextButton></>
}

function Question(props: { text: string; from?: string; background?: string; end?: ReactNode; files?: { name: string; size: string; url?: string }[] }) {
    const clean = cleanQuestion(props.text), { text } = clean, from = clean.from ?? props.from
    return (
        <>
            <Asked end={props.end}><Clamp lines={3} quote>{from ? <span className="m-note">{spaced(`来自${from}`)}　</span> : null}{text}</Clamp></Asked>
            {props.files?.length ? <SentFiles files={props.files} /> : null}
            {props.background ? <WentAlong text={props.background} /> : null}
        </>
    )
}

/* ------------------------------------------------ what is open on this page */
type Open = { decision: Decision; why?: string; /** Its report is not on this page: 看依据 opens it. */ elsewhere?: string; quiet?: boolean; onPick: (optionId: string) => void; onUndo?: () => void; onDrop?: () => void; onSay?: (text: string) => Promise<unknown>; /** What the user asked back here, and to take it as their decision after all. */ asked?: { who?: string | null; words: string; onDecide: () => void }; ask?: AskItem; /** From a report of the old system. */ old?: boolean; /** It was not decided: why, and once more. */ fault?: { error: unknown; again: () => void } }

/**
 * The same question in two reports of one page is asked once; the others go with it. It is the same when the options are
 * the same, or when the other one is from a report of the old system, where the same question was asked in an earlier version.
 */
function once<T extends AskItem>(list: T[], same: (a: T, b: T) => boolean = (a, b) => sameOptions(a, b) || !!(b as Partial<ItemAsk>).old): { ask: T; twins: T[] }[] {
    const out: { ask: T; twins: T[] }[] = []
    for (const a of list) { const at = out.find((x) => sameQuestion(x.ask.question, a.question) && same(x.ask, a)); if (at) at.twins.push(a); else out.push({ ask: a, twins: [] }) }
    return out
}

/**
 * The questions of one page: those of its reports, those its answers ask, and on the newest page the ones tied to no report.
 * What the user picks here stays, with 撤回, until they leave.
 */
function useOpen(p: { item: string; ids: (string | null)[]; refs: Ref[]; blocks: Decision[]; latest: boolean; asks: AskItem[]; /** The list of open ones is there. */ loaded: boolean; pageKeys: string[] }) {
    const late = useRef<ReturnType<typeof useLost>['late']>(() => undefined), answers = useAnswers((...x) => late.current(...x)), decide = useDecide(), undoDecision = useUndoDecision(), answerAsk = useAnswerAsk(), go = useGo()
    const reports = useReports(p.refs.map((r) => r.key))
    const [blockError, setBlockError] = useState<{ id: string; error: unknown; again: () => void } | null>(null), [blockAsked, setBlockAsked] = useState<{ id: string; words: string } | null>(null)
    const here = new Set([...p.refs.map((r) => r.key), ...reports.flatMap((r) => (r.data ? [r.data.id] : []))])
    const known = [...new Set([...reports.flatMap((r) => (r.data ? [r.data.id] : [])), ...p.refs.map((r) => r.key)])].filter((k) => reports.some((r) => r.data?.id === k))
    const all = useAsksOfItem(p.item, known).data ?? [], reopen = useReopenAsk()
    const inboxId = (id: string) => id.replace(/^inbox:/, '')
    const blockIds = new Set(p.blocks.map((d) => d.id))
    const mine = (a: AskItem) => (a.reportId ? here.has(a.reportId) || (p.latest && p.ids.includes(a.lineId) && !p.pageKeys.includes(a.reportId)) : blockIds.has(inboxId(a.id)) || (p.latest && p.ids.includes(a.lineId)))
    const asks = answers.arrange(p.asks).filter(mine), waiting = asks.filter((a) => !answers.settled.has(a.id))
    const choose = (d: Decision, optionId: string) => {
        setBlockError(null)
        decide.mutateAsync([d.id, optionId]).then(() => toast(d.options.find((o) => o.id === optionId)?.label ?? '', { label: '撤回', run: () => undoDecision.mutate([d.id]) }), (e: unknown) => { const again = () => choose(d, optionId); setBlockError({ id: d.id, error: e, again }); toast(`「${plain(d.question, 16)}」没定成${saysNo(e) ? `：${why(e)}` : ''}`, ...orAgain(e, '重试', again)) })
    }
    /** The same in the user's own words. */
    const sayTo = async (d: Decision, note: string, decided?: true) => {
        setBlockError(null)
        try { const r = await answerAsk.mutateAsync([`inbox:${d.id}`, { note, ...(decided ? { decided } : {}) }]); if (r?.asked) { setBlockAsked({ id: d.id, words: note }); toast(askedToast(inTwo('员工', 'the employee'))); return } setBlockAsked(null); toast(plain(youSaid(note), 24), { label: '撤回', run: () => undoDecision.mutate([d.id]) }) }
        catch (e) { setBlockError({ id: d.id, error: e, again: () => void sayTo(d, note, decided).catch(() => undefined) }); throw e }
    }
    // Questions of the reports on this page that the list of open ones does not have: answered before, or from the old system.
    const rest = all.filter((a) => a.reportId && here.has(a.reportId) && !asks.some((x) => x.id === a.id))
    const before = rest.filter((a) => a.answer !== null && !answers.settled.has(a.id))
    // The newest version first: it is the one that is asked. What was decided in a later report is not asked again in the older one.
    const oldOnes = answers.arrange(rest.filter((a) => isAsked(a) && !(a.old && before.some((b) => sameQuestion(b.question, a.question))))).filter((a) => !asks.some((x) => x.id === a.id)).sort((a, b) => b.createdAt - a.createdAt)
    // Shown on this page and in no list any more: its employee took it out of the report.
    const lost = useLost(answers.shown().filter((a) => mine(a) && !answers.settled.has(a.id) && !p.asks.some((x) => x.id === a.id) && ![...answers.settled.values()].some((d) => sameQuestion(d.ask.question, a.question))), p.loaded ? [...p.asks, ...all] : undefined)
    late.current = lost.late
    let dark = true
    const single = once([...asks, ...oldOnes]), faultOf = (l: AskItem[]) => l.map((a) => answers.errors.get(a.id)).find(Boolean)
    const list: Open[] = [
        ...single.map(({ ask: a, twins }): Open => {
            const said = answers.settled.get(a.id)?.said, quiet = !dark, mine = !oldOnes.includes(a), old = !mine && !!(a as Partial<ItemAsk>).old
            if (!said) dark = false
            return { ask: a, quiet, old, decision: { ...askDecision(a), answer: said }, why: a.why ?? undefined, elsewhere: mine && !said && a.reportId && !here.has(a.reportId) ? a.id : undefined, onPick: (o) => answers.pick(a, o, twins), onUndo: said ? () => answers.undo(a, twins) : undefined, onDrop: said ? undefined : () => answers.drop(a, twins), onSay: (t) => answers.say(a, t, twins), asked: said || !answers.asked.has(a.id) ? undefined : { who: a.employeeId, words: answers.asked.get(a.id)!, onDecide: () => void answers.say(a, answers.asked.get(a.id)!, twins, true) }, fault: said ? undefined : faultOf([a, ...twins]) }
        }),
        ...once(before, (a, b) => a.answer === b.answer).map(({ ask: a, twins }): Open => ({ ask: a, decision: { ...askDecision(a), answer: answerWords({ answer: a.answer!, options: a.options }) }, onPick: () => undefined, onUndo: () => { Promise.all([a, ...twins].map((x) => reopen.mutateAsync([x.id]))).then(() => toast('撤回了'), (e: unknown) => toast(`没撤回：${why(e)}`)) } })),
        ...p.blocks.filter((d) => !asks.some((a) => inboxId(a.id) === d.id)).map((d): Open => {
            const quiet = !dark
            if (!d.answer) dark = false
            return { quiet, decision: d.answer ? { ...d, answer: answerWords({ answer: d.answer, options: d.options }) } : d, fault: blockError?.id === d.id ? blockError : undefined, onPick: (o) => choose(d, o), onSay: (t) => sayTo(d, t), asked: !d.answer && blockAsked?.id === d.id ? { words: blockAsked.words, onDecide: () => void sayTo(d, blockAsked.words, true).catch(() => undefined) } : undefined, onUndo: d.answer ? () => { undoDecision.mutateAsync([d.id]).then(() => toast('撤回了'), (e: unknown) => toast(`没撤回：${why(e)}`)) } : undefined }
        }),
    ]
    return { list, lost, here, waiting: once(waiting).map((x) => x.ask), advise: () => answers.advise(waiting), busy: answers.busy || decide.isPending, go }
}

function Side(props: { open: ReturnType<typeof useOpen>; /** With the title of the column (wide windows). */ head?: boolean; line: string | null }) {
    const { list, lost, waiting, advise, busy, go } = props.open
    return (
        <>
            {props.head ? <div className="m-sidehead"><h2 className="m-heading">{inTwo('要你定的', 'To decide')}</h2><Advice open={waiting} onTake={advise} busy={busy} /></div> : <Advice open={waiting} onTake={advise} busy={busy} />}
            <HeldNote line={props.line} />
            {list.some((o) => o.old && !o.decision.answer) ? <p className="m-note">旧系统迁来的报告，有的你可能已经定过</p> : null}
            {lost.list.map((l) => <Slot key={l.ask.id} here={false} turn={0}><LostQuestion lost={l} line={props.line} on="收起" quiet onClose={() => lost.close(l.ask.id)} onTold={() => lost.close(l.ask.id)} /></Slot>)}
            {list.map((o) => <Slot key={o.decision.id} here={false} turn={0}><Ask decision={o.decision} hint={o.ask && !o.decision.answer ? hintOf(o.ask) : undefined} quiet={o.quiet} why={o.decision.answer ? undefined : o.why} onPick={o.onPick} own={o.onSay && !o.decision.answer ? { draft: `own:${o.decision.id}`, onSay: o.onSay } : undefined} busy={busy} refs={o.elsewhere && !o.onUndo ? [{ label: '它的报告', onJump: () => go(P.review(o.elsewhere)) }] : undefined} tools={o.ask?.lock || o.ask?.reportId ? <>{o.ask.lock ? <LockMark ask={o.ask} /> : null}{o.ask.reportId ? <NoteAsk report={o.ask.reportId} question={o.decision.question} /> : null}</> : null} foot={o.onUndo ? <TextButton onClick={o.onUndo}>撤回</TextButton> : o.onDrop ? <TextButton disabled={busy} onClick={o.onDrop}>不用定了</TextButton> : null} />{o.fault ? <Fail what="没定成" error={o.fault.error} onRetry={saysNo(o.fault.error) ? undefined : o.fault.again} /> : null}{o.asked ? <AskedBack who={o.asked.who} words={o.asked.words} busy={busy} onDecide={o.asked.onDecide} /> : null}</Slot>)}
        </>
    )
}

/* ---------------------------------------------------------------- 概览 */
/** Pause and go on, with 撤回. */
function useToggle(it?: ItemDetail) {
    const pause = usePauseItem()
    const toggle = () => { if (!it) return; const to = !it.paused; pause.mutateAsync([it.id, to]).then(() => toast(to ? '暂停了' : '继续做了', { label: '撤回', run: () => pause.mutate([it.id, !to]) }), () => undefined) }
    return { toggle, pause }
}

const goalOf = (it: ItemDetail) => (addsTo(it.title, it.summary) && it.summary !== it.status ? it.summary : '')

type Handed = { key: string; /** Every name it goes by; none = a link. */ names: string[]; url?: string; title: string; when?: string; at: number }
/** What came out of the item, newest first: what was handed over, and the reports the dialogue brought. Only what opens counts; missing = named in the dialogue, but not here. */
function useGoods(item: ItemDetail | undefined, refs: Ref[]): { list: Handed[]; missing: number } {
    const given = (item?.deliveries ?? []).filter((d) => d.reportId || d.url)
    const asked = [...new Set([...given.flatMap((d) => d.reportId ?? []), ...refs.map((r) => r.key)])], here = useReportsHere(asked).data
    const reports = (here ?? []).map((r): Handed => { const d = given.find((x) => x.reportId && r.refs.includes(x.reportId)); return { key: r.id, names: [r.id, ...r.refs], title: d?.title ?? r.title, when: d?.when ?? r.when, at: d?.at ?? r.at } })
    const links = given.filter((d) => !d.reportId).map((d): Handed => ({ key: d.url!, names: [], url: d.url!, title: d.title, when: d.when, at: d.at ?? 0 }))
    const list = [...reports, ...links.filter((d, n) => links.findIndex((x) => x.key === d.key) === n)].sort((a, b) => b.at - a.at)
    return { list, missing: here ? asked.filter((k) => !here.some((r) => r.refs.includes(k))).length : 0 }
}

/**
 * 交付物: those of the page the user is on; a page without any says so. All others are one line.
 * No report takes the place of another: the pages are the versions. here, said: the reports and the words of this page.
 */
function Goods(props: { item: ReturnType<typeof useItem>; refs: Ref[]; here: Set<string>; said: string; onReport: (...names: string[]) => void }) {
    const [all, setAll] = useState(false), { list, missing } = useGoods(props.item.data, props.refs)
    const mine = list.filter((d) => (d.url ? props.said.includes(d.url) : d.names.some((k) => props.here.has(k)))), others = list.filter((d) => !mine.includes(d))
    const asks = useAsksOfItem(props.item.data?.id ?? '-', [...mine, ...(all ? others : [])].flatMap((d) => (d.names.length && /^[0-9a-f-]{36}$/.test(d.key) ? [d.key] : []))).data ?? []
    if (!list.length && !missing) return null
    const open = (id: string) => asks.filter((a) => a.reportId === id && isAsked(a))
    const one = (d: Handed) => { const q = open(d.key); return <Good key={d.key} icon={d.url ? <IconNext /> : <IconFile />} title={d.title} end={d.when} stats={[{ icon: IconAsk, n: q.length, label: '没定的问题', tone: q.some((a) => !a.old) ? 'wait' : undefined }]} {...(d.url ? { href: d.url } : { onClick: () => props.onReport(...d.names) })} /> }
    const lost = missing ? <p className="m-note">另有 {missing} 份没迁来</p> : null
    return (
        <SidePart title="交付物">
            {mine.length ? <ul className="m-goods" aria-label="交付物">{mine.map(one)}</ul> : <p className="m-note">这一轮没有交付物</p>}
            {others.length ? <OlderGoods say={`还有 ${others.length} 份`} open={all} onFlip={() => setAll(!all)}><ul className="m-goods" aria-label="其他轮的交付物">{others.map(one)}</ul>{lost}</OlderGoods> : lost}
        </SidePart>
    )
}

/** The thing this item is a part of, and who has the rest of it. Null: it stands alone, or the others are gone. */
function useOthers(id: string) {
    const all = useItems().data?.items ?? [], group = all.find((i) => i.id === id)?.group, summary = group?.summaryLineId
    const members = group?.lineIds.flatMap((m) => all.find((i) => i.id === m) ?? []) ?? [], others = [...all.filter((i) => i.id === summary), ...members].filter((i) => i.id !== id)
    return group && others.length ? { title: group.title, members, others, summary } : null
}

/** onReport: with the list of reports, where the page has no 交付物 beside it (a phone). */
function Facts(props: { d: ItemDetail; session?: string | null; who?: ReactNode; onReport?: (id: string) => void; onLeave?: () => void }) {
    /** Put away on the list, the dialogue of an employee goes on as before. */
    const over = props.d.side === 'done' && !props.d.resident, where = useWhereRuns(over ? null : props.session, props.d.id)
    const { d } = props, setRun = useSetRun(), byDefault = useModelList().data?.default ?? null, go = useGo(), goal = goalOf(d), staff = useEmployeeMap()
    const reports = d.deliveries.filter((x) => x.reportId).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)), whole = useOthers(d.id), [flipped, setOthers] = useState<boolean | null>(null), others = flipped ?? (whole?.members.length ?? 9) <= 3
    return (
        <>
            <KV items={[['现在', d.paused && !over ? pauseWhy(d.pauseReason) ?? '暂停。' : d.status], ...(props.who ? [['归谁', props.who] as [string, ReactNode]] : []), ...(d.runs && !over ? [['模型', <RunPick key="r" accounts={!props.session} value={d.runs.own} as={`跟${(d.employeeId && staff.get(d.employeeId)?.name) || inTwo('员工', 'the employee')}一样${runWords({ ...d.runs, model: d.runs.model ?? byDefault }) ? `，${runWords({ ...d.runs, model: d.runs.model ?? byDefault })}` : ''}`} onPick={(w) => void setRun.mutateAsync([d.id, w]).then(() => toast(runWords(w) ? `换成 ${runWords(w)}，从你下一句话开始` : '跟员工的设置走，从你下一句话开始'), (e: unknown) => toast(`没换成：${why(e)}`))} />] as [string, ReactNode]] : []), ...where, ...(d.asleep && d.side !== 'done' ? [['对话', '休眠，你说句话它就醒'] as [string, ReactNode]] : []), ...(goal ? [['为了', <Clamp key="g" lines={props.onReport ? 1 : 3}>{goal}</Clamp>] as [string, ReactNode]] : []), ...(whole ? [['属于', <OpenLine key="w" open={others} onFlip={() => setOthers(!others)} count={`${inOf(whole.members)}/${whole.members.length}`}>{whole.title}</OpenLine>] as [string, ReactNode]] : [])]} />
            {whole && others ? <Rows label="另一半">{whole.others.map((i) => <Half key={i.id} who={i.employeeId} state={i.state} name={`${staff.get(i.employeeId ?? '')?.name ?? inTwo('员工', 'the employee')}${i.id === whole.summary ? '，汇总' : ''}`} title={i.title} status={i.status} last={addsTo(i.status, i.last)} to={P.item(i.id)} />)}</Rows> : null}
            {d.memories.length ? <Section title="守了哪些规矩"><Rows label="守了哪些规矩">{d.memories.slice(0, 8).map((m) => <Row key={m.id} small title={m.text} end="›" onClick={() => { props.onLeave?.(); go(P.memoryEntry(m.id)) }} />)}</Rows></Section> : null}
            <NotAskedOf id={d.id} />
            <RecordsOf id={d.id} />
            {props.onReport && reports.length ? <Section title="交过的报告"><Rows label="交过的报告">{reports.slice(0, 12).map((r) => <Row key={r.id} small title={r.title} end={r.when} onClick={() => props.onReport!(r.reportId!)} />)}</Rows></Section> : null}
        </>
    )
}

/** Questions that did not come to the user, with the words they stand on. */
function NotAskedOf(props: { id: string }) {
    const list = useNotAsked(props.id).data ?? [], mark = useMarkAsks()
    const bring = (id: string) => void mark.mutateAsync([[id], { op: 'open' }]).then(() => toast('找回了，还等你定'), (e: unknown) => toast(`没找回：${why(e)}`))
    if (!list.length) return null
    return <Section title="没来问你的" note={list.length}><Cut items={list} label="没来问你的" unit="条">{(x) => <Row key={x.id} small title={x.question} note={x.why} end={x.when} more={x.askId ? <TextButton label={`${x.question}：找回`} disabled={mark.isPending} onClick={() => bring(x.askId!)}>找回</TextButton> : null} />}</Cut></Section>
}

/** 操作记录 of this item and its helpers. The dialogue of an employee is no item: those stand in 运行情况 only. */
function RecordsOf(props: { id: string }) {
    const isItem = !!useItems().data?.items.some((i) => i.id === props.id && !i.resident), list = useDangers(isItem ? props.id : null).data ?? []
    return list.length ? <OpRecord list={list} /> : null
}

/** 归谁. A thing not handed over yet has 交给 here. Nobody on record: no line. */
function ownerOf(d: ItemDetail, note: Item | null, isItem: boolean, give: Act['give'], name: string): ReactNode {
    return note ? <HandOver item={note} give={give} /> : d.side !== 'done' && isItem && d.employeeId ? <HandOver item={d} give={give} /> : d.employeeId ? <A to={P.person(d.employeeId)}>{name} ›</A> : undefined
}

/** 概览 in the right column of a wide window. */
function About(props: { item: ReturnType<typeof useItem>; session: string | null; note: Item | null; isItem: boolean; give: Act['give'] }) {
    const name = useEmployeeName(props.item.data?.employeeId ?? '')
    return (
        <SidePart title="概览">
            <Load q={props.item} what="概览" rows={3}>{(d) => <Facts d={d} session={props.session} who={ownerOf(d, props.note, props.isItem, props.give, name)} />}</Load>
        </SidePart>
    )
}

function Overview(props: { item: ReturnType<typeof useItem>; session: string | null; note: Item | null; isItem: boolean; give: Act['give']; onClose: () => void; onReport: (id: string) => void }) {
    const it = props.item.data, { toggle, pause } = useToggle(it), name = useEmployeeName(it?.employeeId ?? '')
    return (
        <Sheet title="概览" onClose={props.onClose} foot={<>{it && (canGoOn(it) || canPause(it)) ? <Button onClick={toggle} busy={pause.isPending}>{it.paused ? goOnWord(it) : '暂停'}</Button> : null}<Button kind="primary" onClick={props.onClose}>好</Button></>}>
            <Load q={props.item} what="概览" rows={4}>{(d) => (
                <div className="m-overview">
                    <Facts d={d} session={props.session} who={ownerOf(d, props.note, props.isItem, props.give, name)} onReport={props.onReport} onLeave={props.onClose} />
                    {pause.isError ? <Fail what={d.paused ? '没能继续' : '没暂停成'} error={pause.error} onRetry={toggle} /> : null}
                </div>
            )}</Load>
        </Sheet>
    )
}
