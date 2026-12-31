import { inTwo } from '@/i18n/runtime'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useCloseItem, useCreateGroup, useDispatch, useMarkItems, usePauseItem, useRenameItem, useReopenItem, useSnoozeWork, useTakeBackItem, useUpdateGroup } from '../api/hooks'
import type { ItemGroup } from '../api/desk'
import { nameFor } from '../api/together'
import { ITEM_TITLE_MAX, SNOOZE_FOREVER } from '@matemind/protocol/v2'
import { isUnstarted, type Employee, type Item } from '../api/model'
import { Button, ContextMenu, Fail, Field, IconApart, IconCheck, IconClock, IconDone, IconFile, IconGive, IconJoin, IconPin, IconRedo, IconRename, IconRepeat, IconRun, P, Sheet, clearToast, plain, saysNo, toast, useEmployeeMap, useGo, useStaffChoices, orAgain, untilDone, why, type MenuEntry, type Point } from '../kit'

const RESTARTED = '重启了，说一句就接着做'
export const isPaused = (i: Item) => (i.side === 'team' && !!i.paused) || (i.side === 'note' && i.pauseReason === 'user')
/** What has a row on 事项. Not what an employee sent out by itself: that is on the page of the employee. */
export const withRow = (items: Item[]) => items.filter((i) => !i.helper)
export const isBusy = (i: Item) => i.side === 'team' && !i.paused
/**
 * Handed over, but not started: on trial the hub changes the owner and keeps the hold. Read from what the hub returns, so
 * it is the same after a reload. The draft hold is gone, or it has
 * another owner than before (handed), or a thing written down here (its owner is 主管) has another owner.
 */
export function isHanded(i: Item, people: Map<string, Employee>): boolean {
    if (i.side !== 'note' || isPaused(i)) return false
    if (i.pauseReason && !isUnstarted(i.pauseReason)) return true
    if (i.handed !== undefined) return i.handed
    const owner = people.get(i.employeeId ?? '')
    return !i.migrated && !!owner && owner.position !== 'supervisor'
}

/** The items behind rows: a row of several stands for all of them, the summary first. */
export const flat = (rows: Item[]): Item[] => rows.flatMap((i) => (i.bunch ? [...(i.bunch.summary ? [i.bunch.summary] : []), ...i.bunch.members] : [i]))

/** 挂起: off the list now, back by itself at that time. */
export function snoozes(now = new Date()): { label: string; at: number }[] {
    const day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n, 8).getTime()
    const monday = ((8 - now.getDay()) % 7) || 7
    return [{ label: '明天早上', at: day(1) }, { label: '两天后', at: day(2) }, { label: '三天后', at: day(3) }, ...(monday > 3 ? [{ label: '下周一早上', at: day(monday) }] : []), { label: '先不管，我自己拿出来', at: SNOOZE_FOREVER }]
}
export const isSnoozed = (i: Item, now = Date.now()) => (i.snoozedUntil ?? 0) > now
/** 挂起 that ended less than a day ago: it stands on top, so the user sees that it is back. */
export const isBack = (i: Item, now = Date.now()) => !!i.snoozedUntil && i.snoozedUntil <= now && now - i.snoozedUntil < 86_400_000
/** 今天 20:30, 明天 08:00, 12/28 08:00, 2027/1/4 08:00. */
function dayClock(until: number, now = new Date()): string {
    const d = new Date(until), days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000)
    return `${days === 0 ? '今天' : days === 1 ? '明天' : `${d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()}`} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
/** When it comes back, in words. */
export const backAt = (until: number, now = new Date()) => (until >= SNOOZE_FOREVER ? '等你拿出来' : `${dayClock(until, now)} 回来`)

const ASKED = 'matemind:closeAsked'
const wasAsked = () => { try { return localStorage.getItem(ASKED) === '1' } catch { return false } }
const keepAsked = () => { try { localStorage.setItem(ASKED, '1') } catch { /* no storage: it asks again */ } }
/** 重启 cannot bring back all of it. */
const forGood = (i: Item) => flat([i]).some((m) => m.side !== 'done' && !m.reopens)
/** 关闭 asks once when it breaks off work or takes several with it. What 重启 cannot bring back asks always. */
const asksFirst = (i: Item) => !i.resident && (forGood(i) || ((isBusy(i) || !!i.running || !!i.bunch) && !wasAsked()))
const isNote = (i: Item) => i.side === 'note' && i.pauseReason !== 'user'
/** Work that can stand still for a while: handed over and not done. A thing only written down stands still already. The dialogue of an employee does not: that would stop all their work. */
export const canPause = (i: Item) => !i.resident && i.side !== 'done' && !isNote(i) && !i.paused && !i.quick
export const canGoOn = (i: Item) => i.side !== 'done' && !!i.paused && (!isNote(i) || isStopped(i))
/** Handed over and then stopped by somebody else than the user (维护, 试用): it stood under 「等放开」 with nothing to press. */
const isStopped = (i: Item) => i.side === 'note' && !!i.pauseReason && i.pauseReason !== 'user' && !isUnstarted(i.pauseReason)
export const goOnWord = (i: Item) => (isStopped(i) ? '放开' : '继续')

/** 撤回 of one action on several things: each gets back what it had itself, not one value for all. */
async function putBack<V>(l: Item[], had: (i: Item) => V, put: (ids: string[], v: V) => Promise<unknown>) {
    const by = new Map<V, string[]>()
    for (const i of l) by.set(had(i), [...(by.get(had(i)) ?? []), i.id])
    for (const [v, ids] of by) await put(ids, v)
}

/**
 * What the user can do with items, one or several: 挂起, 关闭, 重启, 置顶, 重命名, 交给. Each says what happened and takes it
 * back with 撤回. 关闭 and 重启 are one pair: each is what takes the other back. `node` is what these need on the page (the menu, the two
 * small windows): render it once.
 */
export function useItemActions(options: { onSelect?: (i: Item) => void; onLeave?: (ids: string[]) => void } = {}) {
    const mark = useMarkItems(), pause = usePauseItem(), stop = useSnoozeWork(), rename = useRenameItem(), close = useCloseItem(), reopen = useReopenItem(), give = useDispatch(), takeBack = useTakeBackItem(), create = useCreateGroup(), update = useUpdateGroup()
    const staff = useStaffChoices(), people = useEmployeeMap(), go = useGo()
    const [menu, setMenu] = useState<{ item: Item; at: Point | HTMLElement; first: MenuEntry[]; only?: string[] } | null>(null), [naming, setNaming] = useState<Item | null>(null), [closing, setClosing] = useState<Item[] | null>(null), [joining, setJoining] = useState<Item[] | null>(null), [timing, setTiming] = useState<Item[] | null>(null), [snoozing, setSnoozing] = useState<{ items: Item[]; at: HTMLElement } | null>(null)
    const say = (done: string, undo?: () => Promise<unknown>, undone = '撤回了', word = '撤回') => {
        const back = () => void undo!().then(() => toast(undone), (e) => toast(`没${word}：${why(e)}`, ...orAgain(e, '再试', back)))
        toast(done, ...(undo ? [{ label: word, run: back }] : []))
    }
    const run = (what: string, fn: () => Promise<unknown>, done: string, undo?: () => Promise<unknown>, word?: '重启' | '关闭') => void untilDone(fn()).then(() => (word ? say(done, undo, word === '重启' ? RESTARTED : '关了，在「做完的」里', word) : say(done, undo)), (e) => toast(`${what}：${why(e)}`, ...orAgain(e, '再试', () => run(what, fn, done, undo, word))))
    const name = (l: Item[]) => (l.length > 1 ? `${l.length} 件` : `「${plain(l[0]!.title, 16)}」`)

    /** The one way to close: what runs is broken off, the words and the reports stay. */
    const shut = async (l: Item[]) => { for (const i of l) if (i.bunch?.schedule) { for (const m of i.bunch.members) if (m.side !== 'done') await close.mutateAsync([m.id]) } else await (i.bunch ? update.mutateAsync([i.bunch.group.id, { op: 'close' }]) : close.mutateAsync([i.id])); options.onLeave?.(flat(l).map((i) => i.id)) }
    /** The one way back: into the list, and not still paused or 挂起 from before. Nothing starts: the next words do. */
    const restartAll = async (l: Item[]) => { for (const i of l) { await reopen.mutateAsync([i.id]); if (i.paused && (i.pauseReason === 'user' || i.pauseReason === 'snooze')) await pause.mutateAsync([i.id, false]) } }
    const restarted = (l: Item[]) => (l.length > 1 ? `${l.length} 件重启了，说一句就接着做` : RESTARTED)
    const closed = (l: Item[]) => `${name(l)}关了，在「做完的」里`
    /** What 重启 opens again: not what was closed before, and only when all of it can be. */
    const backOf = (l: Item[]) => { const open = flat(l).filter((i) => i.side !== 'done'); return open.length && open.every((i) => i.reopens !== false) ? () => restartAll(open) : undefined }

    const actions = {
        /** 知道了: read. It stays open, and something new brings it back. */
        see: (i: Item) => run('没收起来', () => mark.mutateAsync([[i.id], { seen: i.resultAt ?? i.updatedAt }]), '知道了，收在事项的「不用你看的」里', () => mark.mutateAsync([[i.id], { seen: null }])),
        pin: (i: Item) => run('没改成', () => mark.mutateAsync([[i.id], { pinned: !i.pinned }]), i.pinned ? '取消置顶了' : '置顶了', () => mark.mutateAsync([[i.id], { pinned: i.pinned ?? false }])),
        /** Work that goes on stops for that time and goes on by itself; a thing that stands still only leaves the list. What is
         *  挂起 already gets the new time, also for its stop. 撤回 gives each its own time back. */
        snooze: (l: Item[], at: number) => {
            const ids = l.map((i) => i.id), end = (t?: number) => (t === undefined || t >= SNOOZE_FOREVER ? undefined : t), until = end(at), held = (i: Item) => !!i.paused && i.pauseReason === 'snooze', going = l.filter((i) => canPause(i) || held(i))
            const put = async () => { for (const i of going) await stop.mutateAsync([i.id, until]); await mark.mutateAsync([ids, { snoozedUntil: at }]); options.onLeave?.(ids) }
            run('没挂起', put, `${name(l)}挂起了，${until ? backAt(at) : '想看的时候去「挂起的」里拿'}`, async () => { await putBack(l, (i) => i.snoozedUntil ?? null, (some, snoozedUntil) => mark.mutateAsync([some, { snoozedUntil }])); for (const i of going) await stop.mutateAsync([i.id, held(i) ? end(i.snoozedUntil) : null]) })
        },
        /** Out of 挂起 now. Work that stopped for it goes on; a thing that stood still before stands still:
         *  only the stop of 挂起 is let go, and that also when another reason came on top of it. */
        wake: (i: Item) => { const until = i.snoozedUntil ?? SNOOZE_FOREVER, held = i.pauseReason === 'snooze'; run('没拿出来', async () => { await stop.mutateAsync([i.id, null]); await mark.mutateAsync([[i.id], { snoozedUntil: null }]) }, held ? '拿出来了，接着做' : '拿出来了', async () => { if (held) await stop.mutateAsync([i.id, until >= SNOOZE_FOREVER ? undefined : until]); await mark.mutateAsync([[i.id], { snoozedUntil: until }]) }) },
        askTime: setTiming,
        pause: (i: Item) => run('没暂停', () => pause.mutateAsync([i.id, true]), '暂停了', () => pause.mutateAsync([i.id, false])),
        resume: (i: Item) => run('没能继续', () => pause.mutateAsync([i.id, false]), '接着做了', () => pause.mutateAsync([i.id, true])),
        rename: setNaming, close: (l: Item[]) => (l.some(asksFirst) ? setClosing(l) : run('没关闭', () => shut(l), closed(l), backOf(l), '重启')),
        /** 合成一件事. One that is in another thing already cannot be in two, so the page says where it is. */
        join: (l: Item[]) => {
            const [held] = l.filter((i) => i.group), all = l.length > 1 && l.every((i) => i.group && i.group.id === held?.group!.id)
            if (all) return toast(`它们已经是一件事了：「${plain(held!.group!.title, 16)}」`)
            if (held) return toast(`「${plain(held.title, 16)}」已经在「${plain(held.group!.title, 16)}」里了，先从那件里拿出来`)
            clearToast()
            setJoining(l)
        },
        /** 撤回 makes it once more: a new tie with the same name. */
        apart: (g: ItemGroup) => run('没拆开', () => update.mutateAsync([g.id, { op: 'dissolve' }]), `「${plain(g.title, 16)}」拆开了，几件事照常做`, () => create.mutateAsync([g.title, g.lineIds, g.summaryLineId])),
        /** With two in it, nothing is left of it when one goes. */
        leave: (i: Item) => {
            const g = i.group!
            run('没拿出来', () => update.mutateAsync([g.id, { op: 'remove', lineIds: [i.id] }]), `从「${plain(g.title, 16)}」拿出来了`, () => (g.lineIds.length > 2 ? update.mutateAsync([g.id, { op: 'add', lineIds: [i.id] }]) : create.mutateAsync([g.title, g.lineIds, g.summaryLineId])))
        },
        restart: (l: Item[]) => run('没重启', () => restartAll(l), restarted(l), () => shut(l), '关闭'),
        sumUp: (i: Item) => {
            const { group, members } = i.bunch!, n = members.filter((m) => m.handedIn ?? m.side === 'done').length
            run('没汇总', () => update.mutateAsync([group.id, { op: 'summarize' }]), `主管去汇总了${n === members.length ? '' : n ? `，先按交了的 ${n} 份` : '，现在还没有一份交'}`)
        },
        give: async (i: Item, employeeId: string) => {
            const e = people.get(employeeId), was = i.employeeId, handed = isHanded(i, people)
            // What it stood still for. Handed over already: nothing of its own, so 撤回 must not turn it into a thing only written down.
            const hold = isUnstarted(i.pauseReason) ? i.pauseReason! : handed ? null : 'draft'
            // Work that was begun only changes hands: no words go along, also when it is theirs already by now.
            if (isNote(i)) await untilDone(give.mutateAsync([{ text: i.title, employeeId, attachments: [], itemId: i.id }]))
            else await untilDone(takeBack.mutateAsync([i.id, employeeId, null]))
            say(`交给${e?.name ?? inTwo('员工', 'the employee')}了${e?.pauseReason ? '。员工还暂停着，放开后开工' : ''}`, isNote(i) || was ? () => takeBack.mutateAsync([i.id, was, isNote(i) ? hold : null]) : undefined, handed || !isNote(i) ? `撤回了，还是给${people.get(was ?? '')?.name ?? '原来那位'}` : '撤回了，还在「先记下的」里')
        },
    }
    const snoozeEntries = (l: Item[]): MenuEntry[] => [...snoozes().map((s) => ({ label: s.label, end: s.at < SNOOZE_FOREVER ? dayClock(s.at) : undefined, onPick: () => actions.snooze(l, s.at) })), { label: '自己选时间', icon: undefined, onPick: () => setTiming(l), gap: true }]
    const bunch = (i: Item): MenuEntry[] => {
        const { group, summary } = i.bunch!, open = flat([i]).some((m) => m.side !== 'done')
        return [
            ...(!group.closedAt && !(summary && isBusy(summary)) ? [{ label: summary ? '再汇总一次' : '汇总一下', icon: <IconFile />, onPick: () => actions.sumUp(i) }] : []),
            { label: '重命名', icon: <IconRename />, onPick: () => setNaming(i) },
            ...(options.onSelect ? [{ label: '多选', icon: <IconCheck />, onPick: () => options.onSelect!(i) }] : []),
            { label: '拆开', icon: <IconApart />, onPick: () => actions.apart(group), gap: true },
            ...(open ? [{ label: '关闭', icon: <IconDone />, onPick: () => actions.close([i]) }] : []),
        ]
    }
    /** The runs of a schedule: what it is called and when it runs is changed on its own page. */
    const runs = (i: Item): MenuEntry[] => [
        { label: '打开这个定时', icon: <IconRepeat />, onPick: () => go(P.schedule(i.bunch!.schedule!)) },
        ...(options.onSelect ? [{ label: '多选', icon: <IconCheck />, onPick: () => options.onSelect!(i) }] : []),
        ...(flat([i]).some((m) => m.side !== 'done') ? [{ label: '关闭', icon: <IconDone />, onPick: () => actions.close([i]), gap: true }] : []),
    ]
    const entries = (i: Item): MenuEntry[] => i.bunch ? (i.bunch.schedule ? runs(i) : bunch(i)) : [
        ...(isNote(i) ? [{ label: '交给', icon: <IconGive />, sub: staff.map((s) => ({ label: s.label, icon: s.lead, onPick: () => void actions.give(i, s.value).catch((e) => toast(`没交出去：${why(e)}`)) })) }] : []),
        ...(isSnoozed(i) ? [{ label: '取消挂起', icon: <IconClock />, onPick: () => actions.wake(i) }] : i.side !== 'done' ? [{ label: '挂起', icon: <IconClock />, sub: snoozeEntries([i]) }] : []),
        ...(canGoOn(i) && !isSnoozed(i) ? [{ label: goOnWord(i), icon: <IconRun />, onPick: () => actions.resume(i) }] : []),
        ...(i.side === 'given' && !isSnoozed(i) ? [{ label: '知道了', icon: <IconCheck />, onPick: () => actions.see(i) }] : []),
        { label: i.pinned ? '取消置顶' : '置顶', icon: <IconPin />, onPick: () => actions.pin(i) },
        ...(i.resident ? [] : [{ label: '重命名', icon: <IconRename />, onPick: () => setNaming(i) }]),
        ...(options.onSelect ? [{ label: '多选', icon: <IconCheck />, onPick: () => options.onSelect!(i) }] : []),
        ...(i.group && i.group.summaryLineId !== i.id ? [{ label: '从这件里拿出来', icon: <IconApart />, onPick: () => actions.leave(i) }] : i.group === null && options.onSelect ? [{ label: '合成一件事', icon: <IconJoin />, onPick: () => { options.onSelect!(i); toast('再选几件，点下面的「合成一件事」') } }] : []),
        ...(i.side !== 'done' ? [{ label: '关闭', icon: <IconDone />, onPick: () => actions.close([i]), gap: true }] : i.reopens && !i.resident ? [{ label: '重启', icon: <IconRedo />, onPick: () => actions.restart([i]), gap: true }] : []),
    ]
    const node: ReactNode = (
        <>
            {menu ? <ContextMenu at={menu.at} label={menu.item.title} items={[...menu.first, ...entries(menu.item).filter((e) => !menu.only || menu.only.includes(e.label))]} onClose={() => setMenu(null)} /> : null}
            {snoozing ? <ContextMenu at={snoozing.at} label="挂起到什么时候" items={snoozeEntries(snoozing.items)} onClose={() => setSnoozing(null)} /> : null}
            {timing ? <Until items={timing} onClose={() => setTiming(null)} onYes={(at) => { setTiming(null); actions.snooze(timing, at) }} /> : null}
            {naming ? <Rename item={naming} onClose={() => setNaming(null)} onSave={async (title) => { const was = naming.title, g = naming.bunch?.group.id, put = (t: string): Promise<unknown> => (g ? update.mutateAsync([g, { op: 'rename', title: t }]) : rename.mutateAsync([naming.id, t])); await put(title); setNaming(null); say('改好了', () => put(was)) }} /> : null}
            {joining ? <Join items={joining} onClose={() => setJoining(null)} onSave={async (title) => { const ids = joining.map((i) => i.id), g = await create.mutateAsync([title, ids]); setJoining(null); options.onLeave?.(ids); say(`合成「${plain(title, 16)}」了`, () => update.mutateAsync([g.id, { op: 'dissolve' }])) }} /> : null}
            {closing ? <Close items={closing} onClose={() => setClosing(null)} onYes={async () => { const l = closing, back = backOf(l); await shut(l); if (!l.some(forGood)) keepAsked(); say(closed(l), back, RESTARTED, '重启'); setClosing(null) }} /> : null}
        </>
    )
    return { ...actions, node, /** The times of 挂起, under a button. */ openSnooze: (items: Item[], at: HTMLElement) => setSnoozing({ items, at }), /** only: the entries by their words, for a list that offers a few of them. */ open: (item: Item, at: Point | HTMLElement, first: MenuEntry[] = [], only?: string[]) => setMenu({ item, at, first, only }), busy: pause.isPending || mark.isPending || close.isPending || reopen.isPending }
}

const Rename = (props: { item: Item; onClose: () => void; onSave: (title: string) => Promise<unknown> }) => <Name head="重命名" was={props.item.title} no="不改了" yes="改好" what="没改成" {...props} />
/** Its name begins with what the names of the items have in common. */
const Join = (props: { items: Item[]; onClose: () => void; onSave: (title: string) => Promise<unknown> }) => (
    <Name head={`${props.items.length} 件合成一件事`} first={nameFor(props.items.map((i) => i.title))} no="不合了" yes="合成" what="没合成" {...props}><p className="m-note">{props.items.map((i) => plain(i.title, 16)).join('、')}</p></Name>
)

/** was: the name it has. first: the name the box begins with. */
function Name(props: { head: string; was?: string; first?: string; no: string; yes: string; what: string; children?: ReactNode; onClose: () => void; onSave: (title: string) => Promise<unknown> }) {
    const [v, setV] = useState(props.was ?? props.first ?? ''), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null), t = v.trim(), long = t.length > ITEM_TITLE_MAX, ok = !!t && !long && t !== props.was
    const save = async () => { setBusy(true); setError(null); try { await props.onSave(t) } catch (e) { setError(e); setBusy(false) } }
    return (
        <Sheet title={props.head} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>{props.no}</Button><Button kind="primary" busy={busy} disabled={!ok} onClick={() => void save()}>{props.yes}</Button></>}>
            <Field label={long ? `名字，最多 ${ITEM_TITLE_MAX} 字，现在 ${t.length} 字` : '名字'} value={v} onChange={setV} onEnter={() => { if (ok) void save() }} />
            {props.children}
            {error ? <Fail what={props.what} error={error} onRetry={saysNo(error) ? undefined : () => void save()} /> : null}
        </Sheet>
    )
}

/** 挂起 until a time the user sets. It starts at tomorrow morning. */
function Until(props: { items: Item[]; onClose: () => void; onYes: (at: number) => void }) {
    const two = (n: number) => String(n).padStart(2, '0'), local = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}` }
    const [v, setV] = useState(() => local(snoozes()[0]!.at)), at = new Date(v).getTime(), ok = Number.isFinite(at) && at > Date.now()
    return (
        <Sheet title={props.items.length > 1 ? `${props.items.length} 件挂起到什么时候` : '挂起到什么时候'} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不挂了</Button><Button kind="primary" disabled={!ok} onClick={() => props.onYes(at)}>挂起</Button></>}>
            <Field label={v && !ok ? '回来时间，要晚于现在' : '回来时间'} type="datetime-local" value={v} onChange={setV} onEnter={() => { if (ok) props.onYes(at) }} />
        </Sheet>
    )
}

function Close(props: { items: Item[]; onClose: () => void; onYes: () => Promise<unknown> }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null), n = props.items.length
    /** One row that stands for several: say how many go with it, and which. */
    const with_ = (props.items[0]?.bunch?.members ?? []).filter((m) => m.side !== 'done')
    const yes = async () => { setBusy(true); setError(null); try { await props.onYes() } catch (e) { setError(e); setBusy(false) } }
    return (
        <Sheet title={n > 1 ? `关闭这 ${n} 件？` : `关闭「${plain(props.items[0]!.title, 20)}」？`} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不关</Button><Button kind="primary" busy={busy} onClick={() => void yes()}>关闭</Button></>}>
            {with_.length ? <p>会一起关掉 {with_.length} 件：{with_.map((m) => `「${plain(m.title, 20)}」`).join('')}。</p> : null}
            <p>员工不再做，对话和报告都留着，在「做完的」里能看。{props.items.some(forGood) ? '关了不能重启。' : '想接着做就重启。以后点关闭直接关，不再问。'}</p>
            {error ? <Fail what="没关成" error={error} onRetry={() => void yes()} /> : null}
        </Sheet>
    )
}

/**
 * Right click and long press on any row that opens an item: the row is found by its link, so rows need nothing for it.
 * Rows that are not links say what they are with data-row. Returns the props of the box around the rows.
 */
export function useRowMenu<T extends { id: string }>(items: T[], open: (item: T, at: Point) => void) {
    const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), held = useRef(false)
    useEffect(() => () => clearTimeout(wait.current), [])
    const of = (from: EventTarget) => { const row = (from as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row; if (row) return (from as HTMLElement).closest('input, textarea') ? undefined : items.find((i) => i.id === row); const id = /^\/items\/([^?]+)/.exec((from as HTMLElement).closest('a[href^="/items/"]')?.getAttribute('href') ?? '')?.[1]; return id ? items.find((i) => i.id === decodeURIComponent(id)) : undefined }
    const stop = () => clearTimeout(wait.current)
    return {
        onContextMenu: (e: React.MouseEvent) => { const i = of(e.target); if (i) { e.preventDefault(); if (!held.current) open(i, { x: e.clientX, y: e.clientY }) } },
        onTouchStart: (e: React.TouchEvent) => { const i = of(e.target), t = e.touches[0]; held.current = false; stop(); if (i && t) wait.current = setTimeout(() => { held.current = true; open(i, { x: t.clientX, y: t.clientY }) }, 480) },
        onTouchMove: stop, onTouchEnd: stop, onTouchCancel: stop,
        // The finger that opened the menu goes up: that is not a tap on the row.
        onClickCapture: (e: React.MouseEvent) => { if (held.current) { held.current = false; e.preventDefault(); e.stopPropagation() } },
    }
}
