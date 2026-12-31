import { inTwo } from '@/i18n/runtime'
import { useEffect, useMemo, useReducer, useState, type ReactNode } from 'react'
import { useMinuteClock } from '@/hooks/useMinuteClock'
import { useDiscardNote, useItems, useNote, useSource } from '../api/hooks'
import { isYours, type Employee, type Item } from '../api/model'
import type { DataSource } from '../api/source'
import { AddLine, Button, Empty, FEW, Fail, Few, IconButton, IconPlus, IconX, ListRow, Load, P, Pick, SearchBox, Shelf, TextButton, WorkList, toast, useEmployeeMap, useStaffChoices, orAgain, why } from '../kit'
import { backAt, flat, isBusy, isHanded, isSnoozed, useItemActions, useRowMenu, withRow } from './itemActions'
import { Bunched, bunched, hangMark, hitsOf, partOf, runsTogether, shelfOf, type ShelfName } from './Bunch'

export type View = 'state' | 'who'
export const VIEWS = [{ value: 'state', label: '按状态看' }, { value: 'who', label: '按员工看' }]
/** From this many things on, looking is slower than typing. */
export const SEARCH_FROM = 12
export const NO_ITEMS: Item[] = []

export type Groups = Record<ShelfName, Item[]>
export function groupsOf(items: Item[], people: Map<string, Employee>, now = Date.now()): Groups {
    const g: Groups = { back: [], snoozed: [], pinned: [], ask: [], stuck: [], given: [], busy: [], handed: [], notes: [], paused: [], seen: [], done: [] }
    for (const i of items) g[shelfOf(i, people, now)].push(i)
    g.notes.sort((a, b) => (b.createdAt ?? b.updatedAt) - (a.createdAt ?? a.updatedAt))
    g.snoozed.sort((a, b) => a.snoozedUntil! - b.snoozedUntil!)
    g.back.sort((a, b) => b.snoozedUntil! - a.snoozedUntil!)
    g.pinned.sort((a, b) => b.pinned! - a.pinned!)
    g.done.sort((a, b) => b.updatedAt - a.updatedAt)
    return g
}

/** How many stand in each place, over single items: one that is pinned or in a bunch counts where it stands, so the number is the one of 收件箱 and 任务总览. */
export function countsOf(items: Item[], people: Map<string, Employee>, now = Date.now()): Record<ShelfName, number> {
    const n = { back: 0, snoozed: 0, pinned: 0, ask: 0, stuck: 0, given: 0, busy: 0, handed: 0, notes: 0, paused: 0, seen: 0, done: 0 }
    for (const i of items) n[shelfOf({ ...i, pinned: undefined, snoozedUntil: isSnoozed(i, now) ? i.snoozedUntil : undefined }, people, now)]++
    return n
}

export function NewNote(props: { onLeave: () => void }) {
    const note = useNote(), drop = useDiscardNote()
    const add = async (text: string) => {
        const it = await note.mutateAsync([text])
        const undo = () => { drop.mutateAsync([it.id]).then(() => toast('撤回了'), (e) => toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', undo))) }
        toast('记下了，先不开工', { label: '撤回', run: undo })
    }
    return <AddLine placeholder="记一件新的，先不开工" action="记下" onAdd={add} onLeave={props.onLeave} />
}

/** 交给: hands a thing written down over, with 撤回. Handed over already: the name is what shows. */
export function useHandOver(i: Item, give: ReturnType<typeof useItemActions>['give']) {
    const staff = useStaffChoices(), people = useEmployeeMap()
    const [state, setState] = useState<{ to: string; error?: unknown } | null>(null)
    const handed = isHanded(i, people), owner = people.get(i.employeeId ?? '')?.name ?? inTwo('员工', 'the employee')
    // The owner of now first: for work that came from before, that is most often the answer.
    const own = staff.find((s) => s.value === i.employeeId)
    const options = own ? [{ ...own, sub: handed ? undefined : '现在归这一位' }, ...staff.filter((s) => s !== own)] : staff
    // Work that was begun: its owner is a value like any other, and is changed where it stands.
    const begun = i.side !== 'note' || i.pauseReason === 'user'
    const hand = async (to: string) => { setState({ to }); try { await give(i, to); setState(null) } catch (error) { setState({ to, error }) } }
    return {
        control: begun ? <Pick label="归谁" show={state && !state.error ? '正在交' : owner} value={i.employeeId ?? ''} options={own ? [own, ...staff.filter((s) => s !== own)] : staff} onPick={(id) => void hand(id)} /> : <Pick look="pill" label="交给" show={state && !state.error ? '正在交' : handed ? `给${/^\w/.test(owner) ? ' ' : ''}${owner}` : '交给'} value={handed ? i.employeeId ?? '' : ''} options={options} onPick={(id) => void hand(id)} />,
        foot: state?.error ? <Fail what="没交出去" error={state.error} onRetry={() => void hand(state.to)} /> : null,
    }
}

/** By employee: the ones with something for the user first, then with work going on, then with the most. */
export function byPerson(items: Item[]): [string, Item[]][] {
    const groups = new Map<string, Item[]>(), order = (i: Item) => (isYours(i) ? ['ask', 'stuck', 'given'].indexOf(i.side) : isBusy(i) ? 3 : i.side === 'note' ? 4 : 5)
    for (const i of items) if (i.side !== 'done' && !isSnoozed(i)) { const k = i.employeeId ?? ''; groups.set(k, [...(groups.get(k) ?? []), i]) }
    const rank = (l: Item[]) => l.filter(isYours).length * 1000 + l.filter(isBusy).length * 100 + l.length
    return [...groups].sort((a, b) => rank(b[1]) - rank(a[1])).map(([id, l]) => [id, [...l].sort((a, b) => order(a) - order(b))])
}

/** What 事项 shows before the user picks one: the last one they had open, else the first of the list. */
let last: string | null = null
export const keepOpen = (id: string) => { last = id }
export function firstOpen(items: Item[], people: Map<string, Employee>): string | null {
    if (last && items.some((i) => i.id === last)) return last
    const g = groupsOf(bunched(items, people), people), top = [g.back, g.pinned, g.ask, g.stuck, g.given, g.busy, g.handed, g.notes, g.paused, g.seen, g.done].flat()[0]
    return (top?.bunch?.lead ?? top)?.id ?? null
}

type Left = { view: View; find: string; /** true: opened. An item id: shut while that one is on the right. */ open: Map<string, true | string> }
const left = new WeakMap<DataSource, Left>(), VIEW = 'matemind.items.view'
const savedView = (): View => { try { return localStorage.getItem(VIEW) === 'who' ? 'who' : 'state' } catch { return 'state' } }
/**
 * How the user left the list: the way to look, the words to find, and what is open. The page and the column share it, so it
 * is all still there after a look at an item. The way to look also stays after a reload. current: the item on the right.
 */
export function useLeft(current = '') {
    const s = useSource(), [, again] = useReducer((n: number) => n + 1, 0)
    const was = left.get(s) ?? { view: savedView(), find: '', open: new Map() }
    left.set(s, was)
    /** holds: the open item is in it, so it is open by itself, until the user shuts it. */
    const isOpen = (key: string, holds = false) => { const x = was.open.get(key); return x === true || (holds && x !== current) }
    return {
        view: was.view, setView: (v: View) => { was.view = v; try { localStorage.setItem(VIEW, v) } catch { /* no storage: as long as the page */ } again() },
        find: was.find, setFind: (t: string) => { was.find = t; was.open.delete('all:find'); again() },
        isOpen, flip: (key: string, holds = false) => { if (!isOpen(key, holds)) was.open.set(key, true); else if (holds) was.open.set(key, current); else was.open.delete(key); again() },
    }
}
export type LeftList = ReturnType<typeof useLeft>
/** Few, open or shut as the user left it. */
export function Kept(props: { left: LeftList; id: string; items: Item[]; rowsLabel: string; show?: (i: Item) => boolean; children: (i: Item) => ReactNode }) {
    const key = `all:${props.id}`, holds = !!props.show && props.items.findIndex(props.show) >= FEW
    return <Few items={props.items} rowsLabel={props.rowsLabel} open={props.left.isOpen(key, holds)} onFlip={() => props.left.flip(key, holds)}>{props.children}</Few>
}

/** 多选: which are ticked, or null when the list is not in 多选. Esc leaves it. */
export function usePicked() {
    const [ids, setIds] = useState<Set<string> | null>(null), on = ids !== null
    useEffect(() => {
        if (!on) return
        const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !document.querySelector('[data-v2-overlay]')) setIds(null) }
        document.addEventListener('keydown', esc)
        return () => document.removeEventListener('keydown', esc)
    }, [on])
    return {
        on, ids: ids ?? new Set<string>(),
        start: (i: { id: string; bunch?: Item['bunch'] }) => setIds(new Set(i.bunch ? flat([i as Item]).map((x) => x.id) : [i.id])), stop: () => setIds(null),
        flip: (id: string) => setIds((was) => { const n = new Set(was); if (!n.delete(id)) n.add(id); return n }),
        all: (list: { id: string }[]) => setIds((was) => { const n = new Set(was), every = list.every((i) => n.has(i.id)); list.forEach((i) => (every ? n.delete(i.id) : n.add(i.id))); return n }),
    }
}

/** 全选 of one group, only in 多选. */
export const tickAll = (picked: ReturnType<typeof usePicked>, list: Item[]) => (picked.on ? <TextButton onClick={() => picked.all(flat(list))}>{flat(list).every((i) => picked.ids.has(i.id)) ? '都不选' : '全选'}</TextButton> : undefined)

/** What to do with the ticked ones. They stay ticked until it is done: a 「不关」 or a failure loses nothing. */
export function Batch(props: { picked: ReturnType<typeof usePicked>; items: Item[]; act: ReturnType<typeof useItemActions> }) {
    const { picked, act } = props, list = props.items.filter((i) => picked.ids.has(i.id)), open = list.filter((i) => i.side !== 'done')
    if (!picked.on) return null
    const can = list.length > 0 && list.every((i) => i.group !== undefined)
    return (
        <div className={`m-batch${can ? ' m-batch--two' : ''}`} role="toolbar" aria-label="选中的">
            <span className="m-note m-clamp1" title={`选了 ${list.length} 件`}>{list.length} 件</span>
            {can ? <Button small disabled={list.length < 2} onClick={() => act.join(list)}>合成一件事</Button> : null}
            <span className="m-batch__do">
            <Button small disabled={!open.length} onClick={(e) => act.openSnooze(open, e.currentTarget)}>挂起</Button>
            <Button small disabled={!open.length} onClick={() => act.close(open)}>关闭</Button>
            </span>
            <IconButton label="退出多选" onClick={picked.stop}><IconX /></IconButton>
        </div>
    )
}

/** The items in their groups, the same on the page and in the column. 挂起的 and 做完的 are shut. */
export function Grouped(props: { g: Groups; row: (i: Item) => ReactNode; picked: ReturnType<typeof usePicked>; left: LeftList; show?: (i: Item) => boolean }) {
    const { g, row, picked, left, show } = props
    const rows = (title: string, list: Item[]) => <Kept left={left} id={title} items={list} rowsLabel={title} show={show}>{row}</Kept>
    const group = (title: string, list: Item[]) => (list.length ? <Shelf title={title} n={list.length} end={tickAll(picked, list)}>{rows(title, list)}</Shelf> : null)
    const shut = (title: string, list: Item[]) => {
        const holds = !!show && list.some(show), on = left.isOpen(title, holds)
        return list.length ? <Shelf title={title} n={list.length} end={on && picked.on ? tickAll(picked, list) : <TextButton onClick={() => left.flip(title, holds)}>{on ? '收起' : '列出来 ›'}</TextButton>}>{on ? rows(title, list) : null}</Shelf> : null
    }
    return <>{group('挂起到期，回来了', g.back)}{group('置顶的', g.pinned)}{group('要你定的', g.ask)}{group('卡住了的', g.stuck)}{group('交给你看的', g.given)}{group('在做的', g.busy)}{group('已经交给，等放开', g.handed)}{group('先记下的', g.notes)}{group('暂停的', g.paused)}{shut('不用你看的', g.seen)}{shut('挂起的', g.snoozed)}{shut('做完的', g.done)}</>
}

/** 事项 as the list next to the open one (wide windows). The same groups as the page, one short line a thing. */
export function ItemList(props: { current: string }) {
    const q = useItems(), people = useEmployeeMap(), picked = usePicked(), act = useItemActions({ onSelect: picked.start, onLeave: picked.stop }), now = useMinuteClock()
    const left = useLeft(props.current), { view, setView, find, setFind } = left, [adding, setAdding] = useState(false)
    const items = useMemo(() => withRow(q.data?.items ?? NO_ITEMS), [q.data]), rows = useMemo(() => bunched(items, people, now), [items, people, now]), menu = useRowMenu(useMemo(() => [...rows, ...items], [rows, items]), act.open)
    const g = useMemo(() => groupsOf(rows, people, now), [rows, people, now]), show = (i: Item) => flat([i]).some((m) => m.id === props.current)
    /** alone: not under the others of its thing, so it says which one that is, in the place of the time. */
    const one = (i: Item, alone: boolean, as?: string) => <ListRow key={i.id} who={i.employeeId} state={i.state} title={as ?? i.title} end={hangMark(i) ?? partOf(i, alone) ?? (isSnoozed(i) ? backAt(i.snoozedUntil!) : as && i.schedule ? undefined : i.notedAt ?? i.when)} pinned={!!i.pinned} to={P.item(i.id)} current={show(i)} onMore={(from) => act.open(i, from)} {...(picked.on ? { picked: picked.ids.has(i.id), onPick: () => picked.flip(i.id) } : {})} />
    const row = (i: Item) => (i.bunch ? <Bunched key={i.id} face={i} left={left} picked={picked} act={act} narrow current={props.current} row={(m, as) => one(m, false, as)} /> : one(i, true))
    const group = (title: string, list: Item[], id = title) => (list.length ? <Shelf key={id} title={title} n={list.length} end={tickAll(picked, list)}><Kept left={left} id={id} items={list} rowsLabel={title} show={show}>{row}</Kept></Shelf> : null)
    const hits = find.trim() ? hitsOf(rows, find, people) : null
    return (
        <WorkList label="事项" ready={q.isSuccess} foot={<Batch picked={picked} items={items} act={act} />} box={menu} head={
            <div className="m-work__listh">
                <div className="m-work__listt"><h1 className="m-heading">事项</h1><Pick look="pill" label="怎么看" value={view} options={VIEWS} onPick={(v) => setView(v as View)} /><IconButton label="记一件新的，先不开工" onClick={() => setAdding(!adding)}><IconPlus /></IconButton></div>
                {items.length > SEARCH_FROM ? <SearchBox value={find} onChange={setFind} placeholder="找一件事，或者一位员工" /> : null}
                {adding ? <NewNote onLeave={() => setAdding(false)} /> : null}
            </div>}>
            <Load q={q} what="事项" rows={12}>{() => (hits ? group('找到', hits, 'find') ?? <Empty title={`没有找到「${find.trim()}」`} />
                : view === 'who' ? byPerson(runsTogether(items, people, now)).map(([id, l]) => group(people.get(id)?.name ?? '还没有人接', l, id))
                    : <Grouped g={g} row={row} picked={picked} left={left} show={show} />)}</Load>
            {act.node}
        </WorkList>
    )
}
