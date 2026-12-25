import type { ReactNode } from 'react'
import type { Employee, Item } from '../api/model'
import { BunchRow, P, PartOf } from '../kit'
import { backAt, flat, isBack, isHanded, isPaused, isSnoozed, type useItemActions } from './itemActions'
import type { LeftList, usePicked } from './ItemList'

export type ShelfName = 'back' | 'snoozed' | 'pinned' | 'you' | 'busy' | 'handed' | 'notes' | 'paused' | 'done'
/** The group of the list an item stands in, by what it needs now. */
export const shelfOf = (i: Item, people: Map<string, Employee>, now: number): ShelfName => (i.side === 'done' ? 'done' : isSnoozed(i, now) ? 'snoozed' : isBack(i, now) ? 'back' : i.pinned ? 'pinned' : isPaused(i) ? 'paused' : i.side === 'you' ? 'you' : i.side === 'team' ? 'busy' : isHanded(i, people) ? 'handed' : 'notes')

/** Who needs the user most comes first. A pin says nothing about that. */
const NEED: ShelfName[] = ['back', 'you', 'busy', 'handed', 'notes', 'paused', 'snoozed', 'done'], EYES = { stuck: 0, wait: 1, busy: 2, done: 3, off: 3 }

/**
 * The list with one row for all items that are one thing. That row is an item too, so it is grouped, counted and sorted as
 * they are: it stands where the one that needs the user most would stand. An item whose others are not here stays itself.
 */
export function bunched(items: Item[], people: Map<string, Employee>, now = Date.now()): Item[] {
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

/** Where a click on the row goes: the part that asks the user something or is stuck. Handed in is not asking. None does = the summary, when there is one. */
export function goesTo({ lead, members, summary }: NonNullable<Item['bunch']>): Item {
    const asks = members.filter((m) => m.state === 'stuck' || (m.side === 'you' && !m.paused && !m.handedIn))
    return asks.find((m) => m.state === 'stuck') ?? asks.find((m) => m === lead) ?? asks[0] ?? summary ?? lead
}

/** How many of them are over, or with the user. */
export const inOf = (members: Item[]) => members.filter((m) => m.handedIn ?? m.side === 'done').length

/** What the words find. The name of a thing finds all of it; words of one part find that part alone. */
export function hitsOf(rows: Item[], find: string, people: Map<string, Employee>): Item[] {
    const key = find.trim().toLowerCase(), has = (t: string) => t.toLowerCase().includes(key), one = (i: Item) => has(`${i.title}${i.last ?? ''}${people.get(i.employeeId ?? '')?.name ?? ''}`)
    return rows.flatMap((i) => (i.bunch ? (has(i.title) ? [i] : flat([i]).filter(one)) : one(i) ? [i] : []))
}

/** What one part says at the end of its row where it does not stand under the others. */
export const partOf = (i: Item, alone: boolean) => (alone && i.group ? <PartOf>{i.group.title}</PartOf> : null)

/** One thing in several hands. row: how the page shows one item; as: what it is called here. */
export function Bunched(props: { face: Item; left: LeftList; picked: ReturnType<typeof usePicked>; act: ReturnType<typeof useItemActions>; note?: ReactNode; narrow?: boolean; current?: string; row: (i: Item, as?: string) => ReactNode }) {
    const { face, left, picked, narrow } = props, { members, summary, lead } = face.bunch!, all = flat([face]), open = left.isOpen(face.id)
    const on = all.filter((m) => picked.ids.has(m.id)).length, faces = [lead, ...members.filter((m) => m !== lead)].filter((m) => m !== summary || members.length < 2)
    return (
        <BunchRow id={face.id} to={P.item(goesTo(face.bunch!).id)} current={!open && all.some((m) => m.id === props.current)} title={face.title} faces={faces.filter((m, n, l) => l.findIndex((x) => x.employeeId === m.employeeId) === n).map((m) => ({ id: m.employeeId, state: m.state }))} note={props.note} n={inOf(members)} of={members.length}
            end={narrow ? null : isSnoozed(face) ? backAt(face.snoozedUntil!) : face.when} pinned={!!face.pinned && narrow} narrow={narrow} open={open} onFlip={() => left.flip(face.id)}
            {...(picked.on ? { picked: on === all.length ? true : on ? 'mixed' as const : false, onPick: () => picked.all(all) } : narrow ? { onMore: (from: HTMLElement) => props.act.open(face, from) } : {})}>
            {summary ? props.row(summary, '汇总') : null}
            {members.map((m) => props.row(m))}
        </BunchRow>
    )
}
