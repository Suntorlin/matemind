import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useArrangeStaff, useEmployees, useItems } from '../api/hooks'
import { matterLine, useMatters, type Matter } from '../api/matters'
import { arrangeStaff, isYours, staffOrder, type Employee, type Item, type StaffChange } from '../api/model'
import { Avatar, BarHead, Body, Button, Empty, IconBack, IconGear, IconNext, IconPin, IconSay, Load, P, Page, StaffWall, Xiaoha, toast, useGo, useTalk, orAgain, why, type DeskAct, type DeskOf, type StatOf } from '../kit'
import { isSnoozed } from './itemActions'
import { NO_DRAFT, NewStaff } from './NewStaff'
import { useNumbers } from './numbers'

/** 员工: the wall of desks. Pinned first, then the user's own order; until there is one, who waits for the user. Who waits has its own ground in any place. */
export function StaffPage() {
    const q = useEmployees({ states: true }), [adding, setAdding] = useState(false), [draft, setDraft] = useState(NO_DRAFT)
    return (
        <Page nav="staff" title="员工">
            <Body><Load q={q} what="员工">{(list) => <Desks list={list} add={<Button small onClick={() => setAdding(true)}>新建员工</Button>} />}</Load></Body>
            {adding ? <NewStaff draft={draft} onDraft={setDraft} onClose={() => setAdding(false)} /> : null}
        </Page>
    )
}

type Seat = { e: Employee; ask?: Matter; item?: Item; is: 'wait' | 'busy' | 'free' | 'held' }
const FACE = { wait: 'wait', busy: 'busy', free: 'done', held: 'off' } as const
const ORDER = { wait: 0, busy: 1, free: 2, held: 3 } as const

/**
 * The arrangement of the staff. A change is on screen at once and goes out one after the other; one that was refused goes
 * back to where it was. 撤回 of the first drag gives the automatic order back.
 */
function useArrange(saved: Employee[]) {
    const write = useArrangeStaff(), [open, setOpen] = useState<StaffChange[]>([])
    const done = useRef(new Set<StaffChange>()), line = useRef<Promise<unknown>>(Promise.resolve())
    // A saved change stays on until the list itself has it, so nothing jumps back in between.
    useEffect(() => setOpen((o) => (o.some((c) => done.current.has(c)) ? o.filter((c) => !done.current.has(c)) : o)), [saved])
    const list = useMemo(() => open.reduce(arrangeStaff, saved), [open, saved])
    const put = async (change: StaffChange, said: string, undo?: StaffChange) => {
        setOpen((o) => [...o, change])
        const sent = line.current.then(() => write.mutateAsync([change]))
        line.current = sent.catch(() => undefined)
        try {
            await sent
            done.current.add(change)
            toast(said, ...(undo ? [{ label: '撤回', run: () => void put(undo, '撤回了') }] : []))
        } catch (e) {
            setOpen((o) => o.filter((c) => c !== change))
            toast(`没存上，放回原处了：${why(e)}`, ...orAgain(e, '重试', () => void put(change, said, undo)))
        }
    }
    return { list, put }
}

function Desks(props: { list: Employee[]; add: ReactNode }) {
    const { list, put } = useArrange(props.list), go = useGo(), talk = useTalk()
    // The wall stands on the employees alone; what each one does fills in when it arrives.
    const asks = useMatters().data ?? [], items = (useItems().data?.items ?? []).filter((i) => !isSnoozed(i)), numbers = useNumbers()
    const overseer = list.find((e) => e.position === 'overseer')
    const seats: Seat[] = list.filter((e) => e !== overseer).map((e) => {
        const ask = asks.find((a) => a.employeeId === e.id)
        const mine = items.filter((i) => i.employeeId === e.id && !i.paused)
        const you = mine.find((i) => isYours(i) && !i.helper?.of)
        const team = mine.find((i) => i.side === 'team' && !i.helper) ?? mine.find((i) => i.side === 'team')
        const is = ask || you || e.state === 'wait' || e.state === 'stuck' ? 'wait' : e.pauseReason ? 'held' : team || e.state === 'busy' ? 'busy' : 'free'
        return { e, ask, item: is === 'wait' ? you : team, is }
    })
    // Where the user has not said: 主管 after the others, then who waits. 小哈 takes no work and is always last; its desk takes the rest of the line.
    seats.sort((a, b) => staffOrder(a.e, b.e) || Number(a.e.position === 'supervisor') - Number(b.e.position === 'supervisor') || ORDER[a.is] - ORDER[b.is])
    const count = (is: Seat['is']) => seats.filter((s) => s.is === is).length
    const held = count('held'), trial = seats.some((s) => s.e.pauseReason === 'trial'), all = held === seats.length
    const title = ([[count('wait'), '位在等你'], [count('busy'), '位在忙'], [count('free'), '位空着'], [held && !trial ? held : 0, '位暂停']] as const).filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join('，')
    if (!seats.length) return <><BarHead title="员工" end={props.add} /><Empty title="还没有员工">建一位，跟他说第一件事。</Empty></>

    const ids = [...seats.map((s) => s.e.id), ...(overseer ? [overseer.id] : [])]
    const move = (id: string, to: string) => {
        const next = ids.filter((x) => x !== id)
        next.splice(ids.indexOf(to), 0, id)
        void put({ ids: next }, '顺序存好了', { ids: list.some((e) => typeof e.order === 'number') ? ids : [] })
    }
    const acts = (e: Employee, n?: number): DeskAct[] => {
        const beside = (by: -1 | 1) => (n === undefined || !seats[n + by] || !!seats[n + by].e.pinned !== !!e.pinned ? [] : [{ label: by < 0 ? '往前移' : '往后移', icon: by < 0 ? <IconBack /> : <IconNext />, run: () => move(e.id, seats[n + by].e.id) }])
        return [
            ...(n === undefined ? [] : [{ label: e.pinned ? '取消置顶' : '置顶', icon: <IconPin />, run: () => void put({ id: e.id, pinned: !e.pinned }, e.pinned ? `${e.name}不置顶了` : `${e.name}置顶了`, { id: e.id, pinned: !!e.pinned }) }]),
            ...beside(-1), ...beside(1),
            ...(e.mainConversationId ? [{ label: '跟他说', icon: <IconSay />, run: () => talk(e.mainConversationId!) }] : []),
            { label: '看他的设置', icon: <IconGear />, run: () => go(P.person(e.id, 'set')) },
        ]
    }
    const desks: DeskOf[] = seats.map((s, n) => ({ ...deskOf(s, numbers(s.e.id)), last: !overseer && n === seats.length - 1, acts: acts(s.e, n) }))
    if (overseer) desks.push({ id: overseer.id, zone: 'fixed', to: P.person(overseer.id), face: <Xiaoha size={28} />, name: overseer.name, stats: numbers(overseer.id), last: true, quiet: true, children: '只和你说话，替你盯着所有员工', acts: acts(overseer) })
    return (
        <>
            <BarHead title={all ? `${seats.length} 位员工` : title || `${seats.length} 位员工`} note={!held ? null : trial ? (all ? 'v2 还在试用，员工都暂停着，等你放开' : `v2 还在试用，${held} 位暂停，等你放开`) : all ? '员工都暂停着' : null} end={props.add} />
            <StaffWall label="员工" desks={desks} onMove={move} />
        </>
    )
}

function deskOf(seat: Seat, stats: StatOf[]): Omit<DeskOf, 'acts'> {
    const { e, ask, item, is } = seat
    const role = e.role?.replace(/[（(][^）)]*…$/, '') ?? '还没写职责'
    const now = ask ? matterLine(ask) : item ? `${item.title}：${item.status}` : is === 'busy' || is === 'wait' ? (e.now.split('·').at(is === 'wait' ? -1 : 0) ?? '').trim() : null
    return {
        id: e.id, zone: e.pinned ? 'pinned' : 'rest', to: P.person(e.id), name: e.name, stats, tip: e.role ?? undefined, waiting: is === 'wait', quiet: !now, children: now ?? role,
        face: <Avatar id={e.id} state={FACE[is] === 'wait' && e.state === 'stuck' ? 'stuck' : FACE[is]} size={28} />,
    }
}
