import type { RunWith } from '@matemind/protocol/v2'
import { RunPick } from './RunPick'
import { useMemo, useRef, useState } from 'react'
import { useAnswerAsk, useDismissInbox, useHandover, useHome, useItems, useOpenItems, useReopenAsk, useReport, useUndoDecision } from '../api/hooks'
import type { Ask as AskItem } from '../api/desk'
import { useMatters, useMinutes, type Matter } from '../api/matters'
import { hintOf, when } from '../api/hub'
import { OPEN_ISSUE, type InboxEntry, type Item } from '../api/model'
import { Ago, Avatar, BarHead, Body, Button, Chip, Cols, Composer, Fail, Few, IconAsk, IconButton, IconClock, IconMore, IconNext, IconPause, IconPin, IconStuck, Load, NowRow, Options, P, Page, Row, Rows, Section, Slot, Stat, TextButton, Xiaoha, addsTo, hasPicture, listError, toast, useEmployeeName, useGo, orAgain, saysNo, why, plain } from '../kit'
import { MoreOf, PutOff, aboutOld } from './askMarks'
import { ELSEWHERE, KEPT, decidedElsewhere, keepForLater, online, takeKept, useKept, youSaid } from './answering'
import { HandoverCard } from './Handover'
import { MatterCard } from './MatterCard'
import { LostQuestion, begun, lostOf, useLost } from './lostAsk'
import { InstallLine } from './Install'
import { canPause, isSnoozed, useItemActions } from './itemActions'
import { useCompose } from './Plan'
import { Release } from './release'

/** A leftover the system found in its own check, not work for the user. Known by its fixed opening, or by having no employee and no page where the user can put it right. */
const isLeftover = (e: InboxEntry) => OPEN_ISSUE.test(e.say) || (e.group === 'stuck' && !e.employeeId && !e.decision && !e.hang && e.to?.kind !== 'url')

/** One line of 收件箱. item: the thing it is about. card: what the hub wrote about it, its words. A thing answered without a hand-in has no card; an alert may belong to no item. */
export type HomeRow = { id: string; item?: Item; card?: InboxEntry; at: number; /** So many results of one schedule are not read; this is the newest. */ unread?: number }
/**
 * What stands under 卡住了, 交给你看的 and 在做. Items stand where the hub says (Item.side) and nowhere else; a card only lends its words.
 * hung: every line that hangs, for the mark on a question. What is over or 挂起 is off the page.
 */
export function homeOf(inbox: InboxEntry[], items: Item[], asksLoaded: boolean): { stuck: HomeRow[]; given: HomeRow[]; doing: Item[]; leftovers: number; hung: Set<string> } {
    const rest = inbox.filter((e) => !e.brief && !(asksLoaded && e.decision)), cards = rest.filter((e) => !isLeftover(e)), byId = new Map(items.map((i) => [i.id, i]))
    const here = items.filter((i) => !isSnoozed(i)), idOf = (e: InboxEntry) => e.item ?? (e.to?.kind === 'item' ? e.to.id : ''), of = (e: InboxEntry) => byId.get(idOf(e)), newest = (list: InboxEntry[]) => list.reduce<InboxEntry | undefined>((a, b) => (a && a.createdAt >= b.createdAt ? a : b), undefined)
    const rows = (side: Item['side'], mine: (e: InboxEntry) => boolean) => here.filter((i) => i.side === side).map((i): HomeRow => { const card = newest(cards.filter((e) => mine(e) && idOf(e) === i.id)); return { id: i.id, item: i, card, at: i.resultAt ?? card?.createdAt ?? i.updatedAt } })
    const alone = (keep: (e: InboxEntry, i: Item | undefined) => boolean) => cards.filter((e) => keep(e, of(e))).map((card): HomeRow => ({ id: card.id, card, item: card.hang || card.handIn ? undefined : of(card), at: card.createdAt }))
    /** Several results of one schedule are one row, the newest. 知道了 on it brings the one before, so none is lost. */
    const byRun = (list: HomeRow[]) => { const first = new Map<string, HomeRow>(); return list.filter((r) => { const id = r.item?.side === 'given' ? r.item.schedule?.id : r.card?.handIn ? r.card.schedule : undefined, has = id && first.get(id); if (has) has.unread = (has.unread ?? 1) + 1; else if (id) first.set(id, r); return !has }) }
    const sorted = (list: HomeRow[]) => list.sort((a, b) => (b.item?.pinned ?? 0) - (a.item?.pinned ?? 0) || b.at - a.at)
    return {
        // A dialogue of an employee is no item, and one that never started is over: their card stands for them.
        stuck: sorted([...rows('stuck', (e) => !!e.hang), ...alone((e, i) => !!e.hang && (!i || (i.side === 'done' && i.state === 'stuck')))]),
        given: byRun(sorted([...rows('given', (e) => !!e.handIn), ...alone((e, i) => !e.hang && (e.handIn ? !i : !i || !!e.schedule || !(i.side === 'done' || isSnoozed(i))))])),
        doing: here.filter((i) => i.side === 'team' && !i.paused && !i.schedule?.quiet).sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0) || b.updatedAt - a.updatedAt),
        leftovers: rest.length - cards.length,
        hung: new Set([...items.flatMap((i) => (i.hangs ? [i.id, i.hangs.line] : [])), ...cards.flatMap((e) => (e.hang && e.to?.kind === 'item' ? [e.to.id] : []))]),
    }
}

/**
 * The cards whose thing is known while only the open items are here. The others (their thing is over, or it is no item) wait
 * for the whole list: which of them stand on the page depends on it.
 */
export const settledCards = (inbox: InboxEntry[], open: Item[]) => { const ids = new Set(open.map((i) => i.id)); return inbox.filter((e) => { const id = e.item ?? (e.to?.kind === 'item' ? e.to.id : ''); return !id || ids.has(id) || isLeftover(e) }) }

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
    // The page stands on the open ones; the long list of what is done comes after them, so it does not hold the page up.
    const open = useOpenItems(), items = useItems({ enabled: !open.isPending }), act = useItemActions(), all = items.data?.items ?? open.data, part = !items.data
    const lists = useMemo(() => { const inbox = home.data?.inbox ?? []; return all ? homeOf(part ? settledCards(inbox, all) : inbox, all, !!asks.data) : null }, [home.data, all, part, asks.data])
    // A question answered right here, with words begun in its box: when its report loses it, the words stay in sight.
    const flat = useMemo(() => asks.data?.flatMap((m) => m.asks), [asks.data]), seen = useRef(new Map<string, AskItem>())
    flat?.forEach((a) => seen.current.set(a.id, a))
    const lost = useLost(flat ? [...seen.current.values()].filter((a) => !flat.some((x) => x.id === a.id) && begun(a)) : [], flat)
    // Once one of these failed the page says so until it is there: without a word the user would think that there is nothing.
    const again = () => { void home.refetch(); void (open.data ? items : open).refetch() }
    const below = { data: home.data && lists ? lists : undefined, isPending: true, isError: home.isError || open.isError || items.isError, error: home.error ?? open.error ?? items.error, errorUpdateCount: home.errorUpdateCount + open.errorUpdateCount + items.errorUpdateCount, refetch: again }
    const down = !asks.data && !home.data && !!asks.errorUpdateCount && !!home.errorUpdateCount
    return (
        <Page nav="home" title="收件箱">
            <Body>
                <Composer onSend={(x) => send({ ...x, with: run }).then((r) => { setRun({}); return r })} busy={busy} tools={<RunPick accounts value={run} onPick={setRun} />} />
                <Cols side={<><HandoverCard data={handover.data} /><Doing list={lists?.doing ?? []} act={act} /></>}>
                    {down ? <><BarHead title="收件箱" /><Load q={{ ...below, data: undefined, refetch: () => { void asks.refetch(); again() } }} what="收件箱">{() => null}</Load></> : <>
                        {asks.data ? null : <BarHead title="收件箱" />}
                        {lost.list.map((l) => <Slot key={l.ask.id} here={false} turn={0}><LostQuestion lost={l} on="收起" quiet onClose={() => lost.close(l.ask.id)} onTold={() => lost.close(l.ask.id)} /></Slot>)}
                        <Load q={{ ...asks, error: listError(asks.error) }} what="要你定的">{(list) => (list.length ? <Decide list={list} onLost={lost.late} hung={lists?.hung} /> : <BarHead title="没有要你定的了" />)}</Load>
                        <PutOff />
                        {below.data || below.errorUpdateCount ? <Load q={below} what="交给你看的">{(l) => <Given lists={l} act={act} />}</Load> : null}
                    </>}
                </Cols>
                <InstallLine />
            </Body>
            {layer}
            {act.node}
        </Page>
    )
}

/** 「小文 卡住 35 分钟了，1 条消息在等」: who and how long, then the rest under it. */
const inTwoParts = (say: string) => { const [head, ...rest] = say.split(/[，,]\s*/); return { head: head!, rest: rest.join('，') } }

/** Also in 运行情况: the same rows, so both pages say the same number. */
export function Stuck(props: { row: HomeRow; act: Act }) {
    const { item: i, card: e } = props.row, words = e ? inTwoParts(e.say) : { head: i!.title, rest: i!.status }, line = i?.hangs?.line ?? e?.release, who = i?.employeeId ?? e?.employeeId ?? null
    const go = line ? <Release line={line} who={who} begin={i?.hangs?.why === 'unopened'} /> : <Seen card={e!} />
    return <Row who={who} state="stuck" tall noted title={words.head} note={words.rest || undefined} more={<>{go}{i ? <MoreOfItem item={i} act={props.act} /> : null}</>} end={<>{i?.pinned ? <Pinned /> : null}{e?.when ?? i!.when}</>} to={i ? { kind: 'item', id: i.id } : e!.to ?? (who ? P.person(who) : undefined)} />
}

/** A card that belongs to no item in this list, or one that never started: 知道了 puts the card itself away. */
function Seen(props: { card: InboxEntry }) {
    const dismiss = useDismissInbox(), undo = useUndoDecision()
    return <Button small label={`知道了：${plain(props.card.say, 40)}`} disabled={dismiss.isPending} onClick={() => dismiss.mutate([props.card.id], { onSuccess: () => toast('知道了，不再提', { label: '撤回', run: () => undo.mutate([props.card.id]) }), onError: (e) => toast(`没收起来：${why(e)}`) })}>知道了</Button>
}

/**
 * What an item came to last, and when: not the words of its last hand-in, which may be hours older than its last answer
 *. An alert, or a note of an employee's own dialogue, has only its card.
 */
function GivenRow(props: { row: HomeRow; act: Act }) {
    const { row: { item, card: e, at }, act } = props, i = item?.side === 'given' ? item : null
    /** The newest result, and that there are more of them. */
    const noteOf = (text: string) => (props.row.unread ? `${props.row.unread} 次没看：${text}` : text)
    if (i) return <Row tall noted who={i.employeeId} state="done" title={i.title} note={noteOf(addsTo(i.title, i.last ?? i.status) ?? '') || undefined} end={<>{i.pinned ? <Pinned /> : null}{when(at)}</>} to={{ kind: 'item', id: i.id }}
        more={<><Button small label={`知道了：${plain(i.title, 40)}`} disabled={act.busy} onClick={() => act.see(i)}>知道了</Button><MoreOfItem item={i} act={act} /></>} />
    return <Row tall noted who={e!.employeeId} state={e!.state} title={e!.say} note={noteOf(addsTo(e!.say, e!.ctx) ?? '') || undefined} end={<>{item?.pinned ? <Pinned /> : null}{e!.when}</>} to={e!.to ?? (e!.employeeId ? P.person(e!.employeeId) : undefined)}
        more={<><Seen card={e!} />{item ? <MoreOfItem item={item} act={act} /> : null}</>} />
}

function Given(props: { lists: ReturnType<typeof homeOf>; act: Act }) {
    const { stuck, given, leftovers } = props.lists
    return (
        <>
            {stuck.length ? <Section title="卡住了" note={stuck.length}><Few items={stuck} rowsLabel="卡住了的" unit="件">{(r) => <Stuck key={r.id} row={r} act={props.act} />}</Few></Section> : null}
            {given.length ? <Section title="交给你看的" note={given.length}><Few items={given} rowsLabel="交给你看的" unit="条">{(r) => <GivenRow key={r.id} row={r} act={props.act} />}</Few></Section> : null}
            {leftovers ? <Rows label="系统自查"><Row lead={<Xiaoha size={24} />} title="系统自查出的遗留问题" stats={[{ icon: IconStuck, n: leftovers, label: '遗留问题' }]} to={P.runtime} /></Rows> : null}
        </>
    )
}

type OnLost = ReturnType<typeof useLost>['late']

function Decide(props: { list: Matter[]; onLost: OnLost; hung?: Set<string> }) {
    return props.list.length ? <Waits list={props.list} onLost={props.onLost} hung={props.hung} /> : <BarHead title="没有要你定的了" />
}

function Waits(props: { list: Matter[]; onLost: OnLost; hung?: Set<string> }) {
    const { list } = props, go = useGo(), minutes = useMinutes(list), live = useMemo(() => list.flatMap((m) => m.asks), [list]), cards = useRef(new Set<string>()), hangs = (m: Matter) => !!m.lineId && !!props.hung?.has(m.lineId)
    // It stays a card while the page is open, also with one question left: it says there what became of the others.
    const isCard = (m: Matter) => { if (m.itemId && m.asks.length > 1) cards.current.add(m.id); return cards.current.has(m.id) }
    return (
        <section>
            <BarHead title={`${list.length} 件要你定`} stats={minutes ? [{ icon: IconClock, n: `${minutes} 分`, label: '大约要' }] : undefined} end={<Button kind="primary" onClick={() => go(P.review())}>开始过一遍</Button>} />
            <Few items={list} rowsLabel="要你定的">{(m) => (isCard(m) ? <MatterCard key={m.id} m={m} live={live} mark={hangs(m) ? <Hangs /> : undefined} /> : m === list[0] && canPickHere(m) ? <Now key={m.asks[0]!.id} ask={m.asks[0]!} m={m} hangs={hangs(m)} onLost={props.onLost} /> : <Waiting key={m.id} m={m} hangs={hangs(m)} first={m === list[0]} />)}</Few>
        </section>
    )
}

/** Only a single question with a few short options fits beside its title. The others open beside their report. */
const canPickHere = (m: Matter) => m.asks.length === 1 && m.asks[0]!.options.length > 0 && m.asks[0]!.options.length <= 3 && m.asks[0]!.options.every((o) => o.label.length <= 10)

/** The question comes first, and its employee hangs as well: the row says both. */
const Hangs = () => <Chip mark>卡住</Chip>

function Waiting(props: { m: Matter; first: boolean; hangs: boolean }) {
    const { m } = props, a = m.asks[0]!, one = m.asks.length === 1, hint = one ? hintOf(a) : undefined
    return <Row tall who={m.employeeId} state="wait" title={one ? a.question : m.title} note={hint ?? aboutOld(m) ?? (one ? addsTo(a.question, a.title) : undefined)} noted={!!hint || !!aboutOld(m)} more={<MoreOf m={m} />} end={<>{props.hangs ? <Hangs /> : null}{props.first && m.reportId ? <Chip>看报告</Chip> : null}<Stat icon={IconAsk} n={m.asks.length} label="问题" /><Ago>{when(m.createdAt)}</Ago></>} to={P.review(a.id)} />
}

/** The first thing to decide, answerable right here. */
function Now(props: { ask: AskItem; m: Matter; hangs: boolean; onLost: OnLost }) {
    const a = props.ask, go = useGo(), name = useEmployeeName(a.employeeId), report = useReport(a.reportId ?? '', { enabled: !!a.reportId }).data, look = !!report && hasPicture(report, a)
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
    return <NowRow lead={<Avatar id={a.employeeId} state="wait" size={24} />} title={a.question} mark={props.hangs ? <Hangs /> : undefined} note={hintOf(a) ?? aboutOld(props.m) ?? a.why ?? addsTo(a.question, a.title)}
        options={look ? <Button small onClick={() => go(P.report(a.reportId!, a.id))}>看报告</Button> : <Options options={a.options.map((o) => ({ id: o.id, label: o.label, primary: o.recommended }))} onPick={pick} quiet chosen={picked} own={{ draft: `own:${a.id}`, onSay: say }} disabled={waits || answer.isPending || answer.isSuccess} />}
        more={<span className="m-now__more"><MoreOf m={props.m} />{a.reportId ? <IconButton label="看依据" onClick={() => go(P.review(a.id))}><IconNext /></IconButton> : null}</span>}
        foot={waits ? <span className="m-kept m-note">{KEPT}<TextButton onClick={() => void undo()}>撤回</TextButton></span> : failed ? <Fail what="没定成" error={failed} /> : null} />
}

function Doing(props: { list: Item[]; act: Act }) {
    const { list, act } = props
    if (!list.length) return null
    return (
        <Section title="在做" note={list.length}>
            <Few items={list} rowsLabel="在做的事">{(i) => <Row key={i.id} small tall={i.waits} noted={i.waits} who={i.employeeId} state={i.state} title={i.title} note={addsTo(i.title, i.status)} more={<MoreOfItem doing item={i} act={act} />} end={i.pinned ? <Pinned /> : undefined} to={{ kind: 'item', id: i.id }} />}</Few>
        </Section>
    )
}
