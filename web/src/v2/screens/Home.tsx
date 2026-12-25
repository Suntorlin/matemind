import type { RunWith } from '@matemind/protocol/v2'
import { RunPick } from './RunPick'
import { useMemo, useRef, useState } from 'react'
import { useHandover, useHome, useItems, useAnswerAsk, useReopenAsk } from '../api/hooks'
import type { Ask as AskItem } from '../api/desk'
import { useMatters, useMinutes, type Matter } from '../api/matters'
import { saidWords, when } from '../api/hub'
import { OPEN_ISSUE, type InboxEntry, type Item } from '../api/model'
import { Ago, Avatar, BarHead, Body, Button, Chip, Cols, Composer, Fail, Few, IconAsk, IconButton, IconClock, IconMore, IconNext, IconPause, IconPin, IconStuck, Load, NowRow, Options, P, Page, Row, Rows, Section, Slot, Stat, TextButton, Xiaoha, addsTo, listError, toast, useEmployeeName, useGo, orAgain, saysNo, why, plain } from '../kit'
import { MoreOf, PutOff, aboutOld } from './askMarks'
import { ELSEWHERE, KEPT, decidedElsewhere, keepForLater, online, takeKept, useKept, youSaid } from './answering'
import { HandoverCard } from './Handover'
import { LostQuestion, begun, lostOf, useLost } from './lostAsk'
import { InstallLine } from './Install'
import { canPause, isSnoozed, useItemActions } from './itemActions'
import { useCompose } from './Plan'

/** A leftover the system found in its own check, not work for the user. Known by its fixed opening, or by having no employee. */
const isLeftover = (e: InboxEntry) => OPEN_ISSUE.test(e.say) || (e.group === 'stuck' && !e.employeeId && !e.decision)

/** What the inbox list shows: the decisions are above it, the morning report and the check-up belong to the handover. */
export function sortInbox(inbox: InboxEntry[], asksLoaded: boolean): { list: InboxEntry[]; leftovers: number } {
    const rest = inbox.filter((e) => !e.brief && !(asksLoaded && e.decision))
    return { list: rest.filter((e) => !isLeftover(e)), leftovers: rest.filter(isLeftover).length }
}

/** What was handed in, without the things the user put away (挂起, 关闭); 置顶 stands first. What belongs to no item stays as it is. */
export function givenOf(list: InboxEntry[], itemOf: (e: InboxEntry) => Item | undefined): InboxEntry[] {
    return pinnedFirst(list.filter((e) => { const i = itemOf(e); return !i || !(i.side === 'done' || isSnoozed(i)) }), itemOf)
}
const pinnedFirst = <T,>(list: T[], itemOf: (x: T) => Item | undefined) => [...list].sort((a, b) => (itemOf(b)?.pinned ?? 0) - (itemOf(a)?.pinned ?? 0))

const Pinned = () => <IconPin role="img" aria-hidden={false} aria-label="置顶" />

type Act = ReturnType<typeof useItemActions>
/** 「…」 at the end of a line: a few of the actions the page 事项 has for the same item. */
function MoreOfItem(props: { item: Item; act: Act; doing?: boolean }) {
    const { item: i, act } = props
    return <IconButton label={`${plain(i.title, 40)}：更多`} disabled={act.busy} onClick={(e) => act.open(i, e.currentTarget, props.doing && canPause(i) ? [{ label: '暂停', icon: <IconPause />, onPick: () => act.pause(i) }] : [], ['挂起', '取消挂起', '置顶', '取消置顶', '关闭'])}><IconMore /></IconButton>
}

/** Up to this many are listed whole; a longer list starts with FIRST. */
const WHOLE = 20, FIRST = 15
const first = (list: unknown[]) => (list.length > WHOLE ? FIRST : WHOLE)

/** 收件箱: what you must decide, then what was handed in, a line each. Work that needs nothing from you stays on the side. */
export function HomePage() {
    const asks = useMatters(), home = useHome(), handover = useHandover()
    const { send, busy, layer } = useCompose(), [run, setRun] = useState<RunWith>({})
    // The marks of the user (挂起, 置顶) stand on the items of the page 事项.
    const items = useItems(), act = useItemActions(), byId = useMemo(() => new Map((items.data?.items ?? []).map((i) => [i.id, i])), [items.data])
    // A question answered right here, with words begun in its box: when its report loses it, the words stay in sight.
    const flat = useMemo(() => asks.data?.flatMap((m) => m.asks), [asks.data]), seen = useRef(new Map<string, AskItem>())
    flat?.forEach((a) => seen.current.set(a.id, a))
    const lost = useLost(flat ? [...seen.current.values()].filter((a) => !flat.some((x) => x.id === a.id) && begun(a)) : [], flat)
    const down = asks.isError && !asks.data && home.isError && !home.data
    return (
        <Page nav="home" title="收件箱">
            <Body>
                <Composer onSend={(x) => send({ ...x, with: run }).then((r) => { setRun({}); return r })} busy={busy} tools={<RunPick accounts value={run} onPick={setRun} />} />
                <Cols side={<><HandoverCard data={handover.data} /><Doing byId={byId} act={act} /></>}>
                    {down ? <><BarHead title="收件箱" /><Fail what="收件箱没取到" error={home.error} onRetry={() => { void asks.refetch(); void home.refetch() }} /></> : <>
                        {asks.data ? null : <BarHead title="收件箱" />}
                        {lost.list.map((l) => <Slot key={l.ask.id} here={false} turn={0}><LostQuestion lost={l} on="收起" quiet onClose={() => lost.close(l.ask.id)} onTold={() => lost.close(l.ask.id)} /></Slot>)}
                        <Load q={{ ...asks, error: listError(asks.error) }} what="要你定的">{(list) => (list.length ? <Decide list={list} onLost={lost.late} /> : <BarHead title="没有要你定的了" />)}</Load>
                        <PutOff />
                        {home.data ? items.data || items.isError ? <Given inbox={home.data.inbox} asksLoaded={!!asks.data} byId={byId} act={act} /> : null : home.isError ? <Fail what="交给你看的没取到" error={home.error} onRetry={() => void home.refetch()} /> : null}
                    </>}
                </Cols>
                <InstallLine />
            </Body>
            {layer}
            {act.node}
        </Page>
    )
}

function Given(props: { inbox: InboxEntry[]; asksLoaded: boolean; byId: Map<string, Item>; act: Act }) {
    const { list: all, leftovers } = sortInbox(props.inbox, props.asksLoaded), itemOf = (e: InboxEntry) => (e.to?.kind === 'item' ? props.byId.get(e.to.id) : undefined), list = givenOf(all, itemOf)
    return (
        <>
            {list.length ? <Section title="交给你看的" note={list.length}><Few items={list} rowsLabel="交给你看的" unit="条">{(e) => <Row key={e.id} who={e.employeeId} state={e.state} title={e.say} note={addsTo(e.say, e.ctx)} more={itemOf(e) ? <MoreOfItem item={itemOf(e)!} act={props.act} /> : null} end={<>{itemOf(e)?.pinned ? <Pinned /> : null}{e.when}</>} to={e.to ?? (e.employeeId ? P.person(e.employeeId) : undefined)} />}</Few></Section> : null}
            {leftovers ? <Rows label="系统自查"><Row lead={<Xiaoha size={24} />} title="系统自查出的遗留问题" stats={[{ icon: IconStuck, n: leftovers, label: '遗留问题' }]} to={P.runtime} /></Rows> : null}
        </>
    )
}

type OnLost = ReturnType<typeof useLost>['late']
function Decide(props: { list: Matter[]; onLost: OnLost }) {
    const { list } = props, go = useGo(), minutes = useMinutes(list)
    return (
        <section>
            <BarHead title={`${list.length} 件要你定`} stats={minutes ? [{ icon: IconClock, n: `${minutes} 分`, label: '大约要' }] : undefined} end={<Button kind="primary" onClick={() => go(P.review())}>开始过一遍</Button>} />
            <Few items={list} rowsLabel="要你定的">{(m) => (m === list[0] && canPickHere(m) ? <Now key={m.asks[0]!.id} ask={m.asks[0]!} m={m} onLost={props.onLost} /> : <Waiting key={m.id} m={m} first={m === list[0]} />)}</Few>
        </section>
    )
}

/** Only a single question with a few short options fits beside its title. The others open beside their report. */
const canPickHere = (m: Matter) => m.asks.length === 1 && m.asks[0]!.options.length > 0 && m.asks[0]!.options.length <= 3 && m.asks[0]!.options.every((o) => o.label.length <= 10)

function Waiting(props: { m: Matter; first: boolean }) {
    const { m } = props, a = m.asks[0]!, one = m.asks.length === 1
    return <Row tall who={m.employeeId} state="wait" title={one ? a.question : m.title} note={(one && a.said ? saidWords(a.said) : aboutOld(m)) ?? (one ? addsTo(a.question, a.title) : undefined)} noted={!!aboutOld(m) || (one && !!a.said)} more={<MoreOf m={m} />} end={<>{props.first && m.reportId ? <Chip>看报告</Chip> : null}<Stat icon={IconAsk} n={m.asks.length} label="问题" /><Ago>{when(m.createdAt)}</Ago></>} to={P.review(a.id)} />
}

/** The first thing to decide, answerable right here. */
function Now(props: { ask: AskItem; m: Matter; onLost: OnLost }) {
    const a = props.ask, go = useGo(), name = useEmployeeName(a.employeeId)
    const answer = useAnswerAsk(), reopen = useReopenAsk(), waits = useKept().has(a.id), [picked, setPicked] = useState<string>(), [failed, setFailed] = useState<unknown>()
    // This block is gone by the time the user undoes: the next question took its place, so the words come from the promise.
    const undo = async () => {
        if (takeKept(a.id)) { setPicked(undefined); return toast('撤回了') }
        if (!online()) return toast('没有网络，连上再撤回')
        try { await reopen.mutateAsync([a.id]); toast('撤回了') } catch (e) { toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', () => void undo())) }
    }
    const landed = (said: string) => toast(`${plain(said, 24)}，已经告诉${name}`, { label: '撤回', run: () => void undo() })
    const fell = (e: unknown, pick?: string) => {
        setPicked(undefined)
        const gone = lostOf(e)
        if (decidedElsewhere(e)) toast(ELSEWHERE, { label: '撤回那次', run: () => void undo() })
        // The list drops this question the moment it loads again. What was picked or written stands above it then.
        else if (gone) props.onLost(a, gone, pick)
        else if (saysNo(e)) toast(`「${plain(a.question, 16)}」没定成：${why(e)}`)
        else setFailed(e)
    }
    const pick = (id: string) => {
        const said = a.options.find((o) => o.id === id)?.label ?? ''
        setFailed(undefined); setPicked(id)
        if (online()) return void answer.mutateAsync([a.id, { optionId: id }]).then(() => landed(said), (e: unknown) => fell(e, said))
        keepForLater(a.id, { out: { kind: 'answer', ask: a.id, optionId: id }, done: () => { landed(said); return true }, failed: (e) => fell(e, said) })
        toast(KEPT, { label: '撤回', run: () => void undo() })
    }
    const say = async (note: string) => {
        setFailed(undefined)
        if (!online()) { keepForLater(a.id, { out: { kind: 'answer', ask: a.id, note, draft: `own:${a.id}` }, done: () => { landed(youSaid(note)); return true }, failed: fell }); toast(KEPT, { label: '撤回', run: () => void undo() }); return }
        try { const r = await answer.mutateAsync([a.id, { note }]); if (r?.stillOpen) toast('记下了你的话。这件还要你选一个'); else landed(youSaid(note)) } catch (e) { fell(e); throw e }
    }
    return <NowRow lead={<Avatar id={a.employeeId} state="wait" size={24} />} title={a.question} note={(a.said ? saidWords(a.said) : aboutOld(props.m)) ?? a.why ?? addsTo(a.question, a.title)}
        options={<Options options={a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended }))} onPick={pick} quiet chosen={picked} own={{ draft: `own:${a.id}`, onSay: say }} disabled={waits || answer.isPending || answer.isSuccess} />}
        more={<span className="m-now__more"><MoreOf m={props.m} />{a.reportId ? <IconButton label="看依据" onClick={() => go(P.review(a.id))}><IconNext /></IconButton> : null}</span>}
        foot={waits ? <span className="m-kept m-note">{KEPT}<TextButton onClick={() => void undo()}>撤回</TextButton></span> : failed ? <Fail what="没定成" error={failed} /> : null} />
}

function Doing(props: { byId: Map<string, Item>; act: Act }) {
    const home = useHome()
    const list = pinnedFirst((home.data?.items ?? []).filter((i) => i.side === 'team' && !i.paused), (i) => props.byId.get(i.id))
    if (!list.length) return null
    return (
        <Section title="在做" note={list.length}>
            <Few items={list} rowsLabel="在做的事">{(i) => <Row key={i.id} small who={i.employeeId} state={i.state} title={i.title} note={addsTo(i.title, i.status)} more={props.byId.has(i.id) ? <MoreOfItem doing item={props.byId.get(i.id)!} act={props.act} /> : null} end={props.byId.get(i.id)?.pinned ? <Pinned /> : undefined} to={{ kind: 'item', id: i.id }} />}</Few>
        </Section>
    )
}
