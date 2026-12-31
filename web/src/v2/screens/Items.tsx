import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { useItems } from '../api/hooks'
import type { Item } from '../api/model'
import { Avatar, BarHead, Body, Button, Empty, IconAsk, IconFile, IconRun, IconStuck, Last, ListRow, Load, P, Page, Pick, Row, RowWith, SearchBox, Shelf, addsTo, useEmployeeMap, useGo, useKeptPlace, useWide, walkRows } from '../kit'
import { backAt, isPaused, isSnoozed, useItemActions, useRowMenu, withRow } from './itemActions'
import { Release } from './release'
import { Bunched, bunched, hangMark, hitsOf, partOf, runsTogether } from './Bunch'
import { Batch, Grouped, Kept, NO_ITEMS, NewNote, SEARCH_FROM, VIEWS, byPerson, countsOf, firstOpen, groupsOf, tickAll, useHandOver, useLeft, usePicked, type LeftList, type View } from './ItemList'

export { isHanded } from './itemActions'

/**
 * 事项: everything the user handed out or wrote down, by what it needs now. A row opens the item's dialogue,
 * and the list is as it was when the user comes back.
 * A wide window has room for the list and an item, so there this page opens the last one, with the list next to it.
 */
export function ItemsPage() {
    const q = useItems(), names = useEmployeeMap(), wide = useWide(), go = useGo(), now = useMinuteClock()
    const left = useLeft(), { view, setView, find, setFind } = left, [adding, setAdding] = useState(false), rows = useKeptPlace('items', !!q.data)
    const items = useMemo(() => withRow(q.data?.items ?? NO_ITEMS), [q.data]), list = useMemo(() => bunched(items, names, now), [items, names, now])
    const g = useMemo(() => groupsOf(list, names, now), [list, names, now]), n = useMemo(() => countsOf(items, names, now), [items, names, now])
    const first = wide && q.data ? firstOpen(items, names) : null
    useEffect(() => { if (first) go(P.item(first), true) }, [first, go])
    const hits = find.trim() ? hitsOf(list, find, names) : null
    const picked = usePicked(), act = useItemActions({ onSelect: picked.start, onLeave: picked.stop }), menu = useRowMenu(useMemo(() => [...list, ...items], [list, items]), act.open)
    /** alone: not under the others of its thing, so it says which one that is. */
    const one = (i: Item, o: { bare?: boolean; alone?: boolean; as?: string }) => (picked.on ? <ListRow key={i.id} title={o.as ?? i.title} end={partOf(i, !!o.alone) ?? i.notedAt ?? i.when} to={P.item(i.id)} picked={picked.ids.has(i.id)} onPick={() => picked.flip(i.id)} /> : <Any key={i.id} item={i} give={act.give} {...o} />)
    const row = (i: Item, bare?: boolean) => (i.bunch ? <Bunched key={i.id} face={i} left={left} picked={picked} act={act} note={noteOf(i)} row={(m, as) => one(m, { as })} /> : one(i, { bare, alone: true }))
    return (
        <Page nav="items" title="事项">
            <Body>
                <BarHead title="事项" stats={[{ icon: IconAsk, n: n.ask, label: '要你定', tone: 'wait' }, { icon: IconStuck, n: n.stuck, label: '卡住', tone: 'wait' }, { icon: IconFile, n: n.given, label: '交给你看的' }, { icon: IconRun, n: n.busy, label: '在做' },]}
                    end={<Button small label="记一件新的，先不开工" onClick={() => setAdding(!adding)}>记一件</Button>}>
                    {items.length > SEARCH_FROM ? <SearchBox value={find} onChange={setFind} placeholder="找一件事，或者一位员工" /> : null}
                    <Pick look="pill" label="怎么看" value={view} options={VIEWS} onPick={(v) => setView(v as View)} />
                </BarHead>
                {adding ? <NewNote onLeave={() => setAdding(false)} /> : null}
                <div ref={rows} {...menu} onKeyDown={walkRows}><Load q={q} what="事项" rows={12}>{() => (hits
                    ? hits.length ? <Shelf title="找到" n={hits.length} end={tickAll(picked, hits)}><Kept left={left} id="find" items={hits} rowsLabel="找到的事">{(i) => row(i)}</Kept></Shelf> : <Empty title={`没有找到「${find.trim()}」`} />
                    : view === 'who' ? <ByPerson items={items} row={(i) => row(i, true)} picked={picked} left={left} /> : Object.values(g).some((l) => l.length) ? <Grouped g={g} row={(i) => row(i)} picked={picked} left={left} /> : <Empty title="还没有在跟的事">在收件箱说一句，就交给员工了。</Empty>)}</Load></div>
                <Batch picked={picked} items={items} act={act} />
                {act.node}
            </Body>
        </Page>
    )
}

type Give = ReturnType<typeof useItemActions>['give']

function ByPerson(props: { items: Item[]; row: (i: Item) => ReactNode; picked: ReturnType<typeof usePicked>; left: LeftList }) {
    const people = useEmployeeMap(), groups = byPerson(runsTogether(props.items, people))
    if (!groups.length) return <Empty title="员工手上都没有事">在收件箱说一句，就交给员工了。</Empty>
    return (
        <>{groups.map(([id, list]) => {
            const e = people.get(id)
            return <Shelf key={id} title={e?.name ?? '还没有人接'} n={list.length} lead={id ? <Avatar id={id} size={24} /> : null} to={e ? P.person(id) : undefined} end={tickAll(props.picked, list)}><Kept left={props.left} id={id} items={list} rowsLabel={`${e?.name ?? '还没有人接'}的事`}>{props.row}</Kept></Shelf>
        })}</>
    )
}

/** After the title: where it stands, or what came out of it last. Never the title again. */
function noteOf(i: Item): ReactNode {
    if (i.side === 'note' || i.paused || i.side === 'done' || (i.schedule && i.side === 'seen')) return i.last && addsTo(i.title, i.last) ? <Last>{i.last}</Last> : null
    return addsTo(i.title, i.status)
}

type RowOf = { item: Item; bare?: boolean; alone?: boolean; as?: string }
const Any = (props: RowOf & { give: Give }) => (props.item.side === 'note' && !isPaused(props.item) && !isSnoozed(props.item) ? <NoteRow {...props} /> : <ItemRow {...props} />)

function ItemRow(props: RowOf) {
    const i = props.item
    return <Row who={props.bare ? undefined : i.employeeId} state={i.state} title={props.as ?? i.title} note={noteOf(i)} end={<>{hangMark(i)}{partOf(i, !!props.alone)}{isSnoozed(i) ? backAt(i.snoozedUntil!) : props.as && i.schedule ? null : i.when}</>} more={i.side === 'stuck' && i.hangs ? <Release line={i.hangs.line} who={i.employeeId} begin={i.hangs.why === 'unopened'} /> : null} to={P.item(i.id)} />
}

/** A thing written down: it opens like any item, and 交给 hands it over. Handed over already: the name is the control. */
function NoteRow(props: RowOf & { give: Give }) {
    const i = props.item, { control, foot } = useHandOver(i, props.give)
    return <RowWith lead={props.bare ? null : <Avatar id={i.employeeId} state="done" size={24} />} title={props.as ?? i.title} note={noteOf(i)} end={<>{partOf(i, !!props.alone)}{i.notedAt ?? i.when}</>} to={P.item(i.id)} control={control} foot={foot} />
}
