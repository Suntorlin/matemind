import type { ReactNode } from 'react'
import { isYours, type Employee, type Item } from '../api/model'
import { localZone, momentWords } from '../api/scheduleTime'
import { BunchRow, Chip, IconRepeat, P, PartOf, Stat, TextButton, useGo } from '../kit'
import { backAt, flat, isBack, isBusy, isHanded, isPaused, isSnoozed, type useItemActions } from './itemActions'
import type { LeftList, usePicked } from './ItemList'

export type ShelfName = 'back' | 'snoozed' | 'pinned' | 'ask' | 'stuck' | 'given' | 'busy' | 'handed' | 'notes' | 'paused' | 'seen' | 'done'
/** The group of the list an item stands in, by what it needs now. */
export const shelfOf = (i: Item, people: Map<string, Employee>, now: number): ShelfName => (i.side === 'done' ? 'done' : isSnoozed(i, now) ? 'snoozed' : i.side === 'seen' && !i.pinned ? 'seen' : isBack(i, now) ? 'back' : i.pinned ? 'pinned' : isPaused(i) ? 'paused' : i.side === 'ask' || i.side === 'stuck' || i.side === 'given' || i.side === 'seen' ? i.side : i.side === 'team' ? 'busy' : isHanded(i, people) ? 'handed' : 'notes')

/** Who needs the user most comes first. A pin says nothing about that. */
const NEED: ShelfName[] = ['back', 'ask', 'stuck', 'given', 'busy', 'handed', 'notes', 'paused', 'seen', 'snoozed', 'done'], EYES = { stuck: 0, wait: 1, busy: 2, done: 3, off: 3 }

/**
 * The list with one row for all items that are one thing. That row is an item too, so it is grouped, counted and sorted as
 * they are: it stands where the one that needs the user most would stand. An item whose others are not here stays itself.
 */
export function bunched(list: Item[], people: Map<string, Employee>, now = Date.now()): Item[] {
    const items = runsTogether(list, people, now)
    const by = new Map<string, Item[]>()
    for (const i of items) if (i.group) by.set(i.group.id, [...(by.get(i.group.id) ?? []), i])
    return items.flatMap((i) => {
        const all = i.group ? by.get(i.group.id)! : [i], group = i.group
        if (!group || all.length < 2) return [i]
        if (all[0] !== i) return []
        const need = (m: Item) => NEED.indexOf(shelfOf({ ...m, pinned: undefined }, people, now)) * 10 + EYES[m.state]
        const [lead, ...rest] = [...all].sort((a, b) => need(a) - need(b) || b.updatedAt - a.updatedAt) as [Item, ...Item[]], newest = [lead, ...rest].reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a))
        const summary = all.find((m) => m.id === group.summaryLineId) ?? null, members = all.filter((m) => m !== summary).sort((a, b) => group.lineIds.indexOf(a.id) - group.lineIds.indexOf(b.id))
        return [{ ...lead, id: `g:${group.id}`, title: group.title, group, updatedAt: newest.updatedAt, when: newest.when, pinned: Math.max(...all.map((m) => m.pinned ?? 0)) || undefined, bunch: { group, members, summary, lead } }]
    })
}

/** The runs of one schedule as one row, also when only one of them needs the user. A run the user put with other things stays there. */
export function runsTogether(items: Item[], people: Map<string, Employee>, now = Date.now()): Item[] {
    const by = new Map<string, Item[]>()
    for (const i of items) if (i.schedule && !i.group) by.set(i.schedule.id, [...(by.get(i.schedule.id) ?? []), i])
    return items.flatMap((i) => {
        const all = i.schedule && !i.group ? by.get(i.schedule.id)! : [i]
        if (all.length < 2) return [i]
        if (all[0] !== i) return []
        const members = [...all].sort((a, b) => b.schedule!.at - a.schedule!.at), { id, name } = members[0]!.schedule!, title = members[0]!.title || name
        const need = (m: Item) => NEED.indexOf(shelfOf({ ...m, pinned: undefined }, people, now)), lead = [...members].sort((a, b) => need(a) - need(b))[0]!, newest = members.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a))
        const group = { id: `s:${id}`, title, lineIds: members.map((m) => m.id), summaryLineId: null, createdAt: members.at(-1)!.schedule!.at, closedAt: null }
        return [{ ...lead, id: group.id, title, updatedAt: newest.updatedAt, when: newest.when, pinned: Math.max(...all.map((m) => m.pinned ?? 0)) || undefined, bunch: { group, members, summary: null, lead, schedule: id } }]
    })
}

/** Where a click on the row goes: the part that asks the user something or is stuck. Handed in is not asking. None does = the summary, when there is one. */
export function goesTo({ lead, members, summary }: NonNullable<Item['bunch']>): Item {
    const asks = members.filter((m) => m.state === 'stuck' || (isYours(m) && !m.paused && !m.handedIn))
    return asks.find((m) => m.state === 'stuck') ?? asks.find((m) => m === lead) ?? asks[0] ?? summary ?? lead
}

/** How many of them are over, or with the user. */
export const inOf = (members: Item[]) => members.filter((m) => m.handedIn ?? m.side === 'done').length

/** What the words find. The name of a thing finds all of it; words of one part find that part alone. */
export function hitsOf(rows: Item[], find: string, people: Map<string, Employee>): Item[] {
    const key = find.trim().toLowerCase(), has = (t: string) => t.toLowerCase().includes(key), one = (i: Item) => has(`${i.title}${i.last ?? ''}${people.get(i.employeeId ?? '')?.name ?? ''}`)
    return rows.flatMap((i) => (i.bunch ? (has(i.title) ? [i] : flat([i]).filter(one)) : one(i) ? [i] : []))
}

/** It asks and hangs as well: the question comes first, and the row says both. */
export const hangMark = (i: Item) => (i.side === 'ask' && i.hangs ? <Chip mark>卡住</Chip> : null)

/** What one part says at the end of its row where it does not stand under the others. */
export const partOf = (i: Item, alone: boolean) => (alone && i.group ? <PartOf>{i.group.title}</PartOf> : null)

const RUNS_SHOWN = 10
/** The runs of one schedule. It opens on the newest of them; all of them, with their reports, are on the page of the schedule. */
function RunsRow(props: Parameters<typeof Bunched>[0]) {
    const { face, left, picked, narrow } = props, { members, lead, schedule } = face.bunch!, go = useGo(), open = left.isOpen(face.id), on = members.filter((m) => picked.ids.has(m.id)).length
    const all = P.schedule(schedule!), shown = open ? members.slice(0, RUNS_SHOWN) : []
    return (
        <BunchRow id={face.id} to={isYours(lead) || isBusy(lead) ? P.item(lead.id) : all} current={!open && members.some((m) => m.id === props.current)} title={face.title} faces={[{ id: lead.employeeId, state: lead.state }]} note={props.note}
            count={<Stat icon={IconRepeat} n={members.length} label="做了几次" />} end={narrow ? hangMark(face) : <>{hangMark(face)}{face.when}</>} pinned={!!face.pinned && narrow} narrow={narrow} open={open} onFlip={() => left.flip(face.id)}
            {...(picked.on ? { picked: on === members.length ? true : on ? 'mixed' as const : false, onPick: () => picked.all(members) } : narrow ? { onMore: (from: HTMLElement) => props.act.open(face, from) } : {})}>
            {shown.map((m) => props.row(m, `${momentWords(m.schedule!.at, localZone())}${narrow && m.last ? `，${m.last}` : ''}`))}
            {open ? <li><TextButton onClick={() => go(all)}>{members.length > RUNS_SHOWN ? `全部 ${members.length} 次和报告 ›` : '每次的结果和报告 ›'}</TextButton></li> : null}
        </BunchRow>
    )
}

/** One thing in several hands. row: how the page shows one item; as: what it is called here. */
export function Bunched(props: { face: Item; left: LeftList; picked: ReturnType<typeof usePicked>; act: ReturnType<typeof useItemActions>; note?: ReactNode; narrow?: boolean; current?: string; row: (i: Item, as?: string) => ReactNode }) {
    if (props.face.bunch!.schedule) return <RunsRow {...props} />
    const { face, left, picked, narrow } = props, { members, summary, lead } = face.bunch!, all = flat([face]), open = left.isOpen(face.id)
    const on = all.filter((m) => picked.ids.has(m.id)).length, faces = [lead, ...members.filter((m) => m !== lead)].filter((m) => m !== summary || members.length < 2)
    return (
        <BunchRow id={face.id} to={P.item(goesTo(face.bunch!).id)} current={!open && all.some((m) => m.id === props.current)} title={face.title} faces={faces.filter((m, n, l) => l.findIndex((x) => x.employeeId === m.employeeId) === n).map((m) => ({ id: m.employeeId, state: m.state }))} note={props.note} n={inOf(members)} of={members.length}
            end={narrow ? hangMark(face) : <>{hangMark(face)}{isSnoozed(face) ? backAt(face.snoozedUntil!) : face.when}</>} pinned={!!face.pinned && narrow} narrow={narrow} open={open} onFlip={() => left.flip(face.id)}
            {...(picked.on ? { picked: on === all.length ? true : on ? 'mixed' as const : false, onPick: () => picked.all(all) } : narrow ? { onMore: (from: HTMLElement) => props.act.open(face, from) } : {})}>
            {summary ? props.row(summary, '汇总') : null}
            {members.map((m) => props.row(m))}
        </BunchRow>
    )
}
