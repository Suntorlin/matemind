import { inTwo } from '@/i18n/runtime'
import { useState, type ReactNode } from 'react'
import { useDeleteSchedule, useEditSchedule, useRerunSchedule, useRestoreSchedule } from '../api/hooks'
import type { Schedule, ScheduleChange, ScheduleWas } from '../api/model'
import { SourceError } from '../api/source'
import { Button, ContextMenu, Fail, IconButton, IconCheck, IconInbox, IconMute, IconPause, IconRename, IconRepeat, IconRun, IconTrash, IconX, Sheet, StickyBar, plain, saysNo, toast, useEmployeeMap, why, type MenuEntry, type Point, type ToastAction } from '../kit'
import type { usePicked } from './ItemList'

/** It has a time that comes: it can be on or off. */
export const canTurn = (s: Schedule) => s.kind !== 'manual' && !s.past
/** Some came from the old version without their words: they were in a file on another machine. */
export const isBlank = (s: Schedule) => s.prompt !== undefined && !s.prompt.trim()
const BLANK = '还没写要做什么', NOBODY = '还没指定谁来做', BOTH = '还没写要做什么，也没指定谁来做'
/** During the trial nothing is done, whatever the switch says. The switch is kept, and counts after that. */
export const HELD = '试用期都先不做，放开后才开始'
/** When it runs next, in words, for right after a change. */
export const nextOf = (s: Schedule) => (s.past ? '时间已经过了，换个时间才会做' : s.held ? (s.paused ? '还暂停着，试用期也都先不做' : HELD) : s.kind === 'manual' ? '点「现在做一次」才做' : s.paused ? '还暂停着，打开后才做' : s.next === '马上' ? '马上就做' : `下次 ${s.next}`)

/** As it was before a change: chosen, or not chosen yet. */
const reportsOf = (s: Schedule) => (s.reports ? true : s.reportsChosen ? false : null)

/** What the change replaced, to put it back. A time goes back with whose clock it was on. */
function before(s: Schedule, c: ScheduleChange): ScheduleChange {
    return {
        ...(c.name !== undefined ? { name: s.name ?? s.what } : {}),
        ...(c.prompt !== undefined ? { prompt: `${s.prompt ?? ''}${s.filesText ?? ''}` } : {}),
        ...(c.cron !== undefined || c.timezone !== undefined ? { cron: s.cron, timezone: s.timezone } : {}),
        ...(c.employeeId !== undefined ? { employeeId: s.employeeId || null, ...(s.targetLineId ? { targetLineId: s.targetLineId } : {}) } : {}),
        ...(c.paused !== undefined ? { paused: s.paused } : {}),
        ...(c.reports !== undefined ? { reports: reportsOf(s) } : {}),
    }
}

/** The same for the hub, which refuses the change when one of these is something else by now. */
function began(s: Schedule, c: ScheduleChange): ScheduleWas {
    const { paused: _, targetLineId: __, reports: ___, ...was } = before(s, c)
    return was
}

/**
 * What the user can do with schedules, one or several: 现在做一次, 打开, 暂停, 改, 删除. Each says what happened and when it
 * runs next, and takes it back with 撤回. 删除 asks first. `node` is what these need on the page: render it once.
 */
export function useScheduleActions(options: { onOpen: (s: Schedule) => void; onSelect: (s: Schedule) => void; /** The one that is open. */ open?: string; /** These are about to be deleted. */ onDelete?: (ids: string[]) => void; onLeave?: (ids: string[]) => void }) {
    const edit = useEditSchedule(), del = useDeleteSchedule(), back = useRestoreSchedule(), rerun = useRerunSchedule(), names = useEmployeeMap()
    /** What it needs before it can be done. Somebody who left counts as nobody. */
    const lacks = (s: Schedule) => { const nobody = !s.employeeId || (names.size > 0 && !names.has(s.employeeId)); return isBlank(s) ? (nobody ? BOTH : BLANK) : nobody ? NOBODY : null }
    const [menu, setMenu] = useState<{ s: Schedule; at: Point | HTMLElement } | null>(null), [deleting, setDeleting] = useState<Schedule[] | null>(null)
    const undo = (run: () => Promise<unknown>): ToastAction => ({ label: '撤回', run: () => { run().then(() => toast('撤回了'), (e) => toast(`没撤回：${why(e)}`, ...(saysNo(e) ? [] : [{ ...undo(run), label: '再试' }]))) } })
    const name = (l: Schedule[]) => (l.length > 1 ? `${l.length} 个定时` : `「${plain(l[0]!.what, 16)}」`)
    /** One after the other. What did work stays, and 撤回 is about those only. */
    const each = async (list: Schedule[], fn: (s: Schedule) => Promise<unknown>) => {
        const did: Schedule[] = []
        let error: unknown
        for (const s of list) { try { await fn(s); did.push(s) } catch (e) { error = e } }
        if (!did.length) throw error
        return { did, rest: error ? `，${list.length - did.length} 个没成：${why(error)}` : '' }
    }

    const actions = {
        /** done: what to say, before when it runs next. Rejects when it was not saved: the place of the change says why. */
        change: async (s: Schedule, c: ScheduleChange, done: string) => {
            const now = await edit.mutateAsync([s.id, c, began(s, c)]), put = undo(() => edit.mutateAsync([s.id, before(s, c), began(now, c)]))
            const off = now.paused && canTurn(now) && c.cron !== undefined
            toast(`${done}，${nextOf(now)}`, ...(off ? [{ label: '打开', run: () => actions.turn([now], true) }] : []), put)
        },
        turn: (list: Schedule[], on: boolean) => {
            const wanted = list.filter((s) => canTurn(s) && s.paused === on), l = wanted.filter((s) => !on || !lacks(s)), last: Schedule[] = []
            const stay = on ? wanted.filter(lacks) : [], kinds = ([[BLANK, '没写要做什么'], [NOBODY, '没指定员工'], [BOTH, '两样都没有']] as const).map(([k, short]) => [stay.filter((s) => lacks(s) === k).length, k, short] as const).filter(([n]) => n)
            // One: what is missing, and the way to it. Several: how many stayed off, and why.
            const off = list.length > 1 ? `${stay.length} 个没打开：${kinds.length > 1 ? kinds.map(([n, , short]) => `${n} 个${short}`).join('，') : kinds[0]?.[1] ?? ''}` : ''
            if (!l.length) {
                const one = stay[0]
                if (off && one) toast(off)
                else if (one) toast(`没打开：${lacks(one)}`, ...(options.open === one.id ? [] : [{ label: lacks(one) === NOBODY ? '去选一位' : '去写', run: () => options.onOpen(one) }]))
                return
            }
            void each(l, async (s) => { last.push(await edit.mutateAsync([s.id, { paused: !on }, {}])) }).then(({ did, rest }) => {
                const said = did.length > 1 || list.length > 1 ? `${did.length} 个定时${on ? `打开了${last.every((s) => s.held) ? `，${HELD}` : ''}` : '暂停了'}` : on ? `打开了，${nextOf(last[0]!)}` : '暂停了'
                toast(`${said}${stay.length ? `。${off}` : ''}${rest}`, undo(() => each(did, (s) => edit.mutateAsync([s.id, { paused: on }, {}]))))
            }, (e) => toast(`没${on ? inTwo('打开', 'Turning it on') : inTwo('暂停', 'Pausing it')}：${why(e)}`, ...(saysNo(e) ? [] : [{ label: '再试', run: () => actions.turn(list, on) }])))
        },
        /** 要汇报, or not. It counts from the next result on; what is in 收件箱 already stays there. */
        report: (list: Schedule[], on: boolean) => {
            const l = list.filter((s) => s.reports !== on || !s.reportsChosen)
            if (!l.length) return toast(on ? '本来就要汇报' : '本来就不用汇报')
            void each(l, (s) => edit.mutateAsync([s.id, { reports: on }, {}])).then(({ did, rest }) => {
                toast(`${did.length > 1 ? `${did.length} 个定时` : ''}${on ? '要汇报：做完放进收件箱' : '不用汇报：做完自己关，出问题才找你'}${rest}`, undo(() => each(did, (s) => edit.mutateAsync([s.id, { reports: reportsOf(s) }, {}]))))
            }, (e) => toast(`没改成：${why(e)}`, ...(saysNo(e) ? [] : [{ label: '再试', run: () => actions.report(list, on) }])))
        },
        runNow: async (s: Schedule) => { const no = lacks(s); if (no) throw new SourceError(no, 'invalid_input'); await rerun.mutateAsync([s.id]); toast('开始做了') },
        remove: setDeleting,
    }
    const wipe = async (l: Schedule[]) => {
        options.onDelete?.(l.map((s) => s.id))
        const { did, rest } = await each(l, (s) => del.mutateAsync([s.id])), ids = did.map((s) => s.id)
        options.onLeave?.(ids)
        toast(`${name(did)}删掉了${rest}`, undo(() => each(did, (s) => back.mutateAsync([s.id]))))
    }
    const entries = (s: Schedule): MenuEntry[] => [
        // On trial the hub says no every time, so it is not offered.
        ...(s.held ? [] : [{ label: '现在做一次', icon: <IconRun />, onPick: () => void actions.runNow(s).catch((e) => toast(`没开始：${why(e)}`)) }]),
        ...(canTurn(s) ? [s.paused ? { label: '打开', icon: <IconRepeat />, onPick: () => actions.turn([s], true) } : { label: '暂停', icon: <IconPause />, onPick: () => actions.turn([s], false) }] : []),
        // Nobody chose yet: both are offered, so that the one it has can be confirmed.
        ...(s.reports === undefined ? [] : [true, false].filter((on) => on !== s.reports || !s.reportsChosen).map((on) => ({ label: on ? '要汇报' : '不用汇报', icon: on ? <IconInbox /> : <IconMute />, onPick: () => actions.report([s], on) }))),
        { label: '改', icon: <IconRename />, onPick: () => options.onOpen(s) },
        { label: '多选', icon: <IconCheck />, onPick: () => options.onSelect(s) },
        { label: '删除', icon: <IconTrash />, onPick: () => setDeleting([s]), gap: true, danger: true },
    ]
    const node: ReactNode = (
        <>
            {menu ? <ContextMenu at={menu.at} label={menu.s.what} items={entries(menu.s)} onClose={() => setMenu(null)} /> : null}
            {deleting ? <Delete list={deleting} onClose={() => setDeleting(null)} onYes={async () => { await wipe(deleting); setDeleting(null) }} /> : null}
        </>
    )
    return { ...actions, node, show: options.onOpen, open: (s: Schedule, at: Point | HTMLElement) => setMenu({ s, at }), turning: edit.isPending, starting: rerun.isPending }
}
export type ScheduleActions = ReturnType<typeof useScheduleActions>

function Delete(props: { list: Schedule[]; onClose: () => void; onYes: () => Promise<unknown> }) {
    const [busy, setBusy] = useState(false), [error, setError] = useState<unknown>(null), n = props.list.length
    const yes = async () => { setBusy(true); setError(null); try { await props.onYes() } catch (e) { setError(e); setBusy(false) } }
    return (
        <Sheet title={n > 1 ? `删除这 ${n} 个定时？` : `删除「${plain(props.list[0]!.what, 20)}」？`} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不删</Button><Button kind="primary" busy={busy} onClick={() => void yes()}>删除</Button></>}>
            <p>以后到时间不再做。以前做过的事和报告都留着。</p>
            {error ? <Fail what="没删掉" error={error} onRetry={() => void yes()} /> : null}
        </Sheet>
    )
}

/** What to do with the ticked ones. */
export function ScheduleBatch(props: { picked: ReturnType<typeof usePicked>; all: Schedule[]; act: ScheduleActions }) {
    const { picked, act } = props, list = props.all.filter((s) => picked.ids.has(s.id)), can = list.filter(canTurn)
    if (!picked.on) return null
    return (
        <StickyBar>
            <div className="m-batch m-batch--plans" role="toolbar" aria-label="选中的">
                <span className="m-note">选了 {list.length} 个</span>
                <Button small disabled={!can.some((s) => s.paused)} onClick={() => { act.turn(list, true); picked.stop() }}>打开</Button>
                <Button small disabled={!can.some((s) => !s.paused)} onClick={() => { act.turn(list, false); picked.stop() }}>暂停</Button>
                {list.some((s) => s.reports === undefined) ? null : <>
                    <Button small disabled={!list.length} onClick={() => { act.report(list, true); picked.stop() }}>要汇报</Button>
                    <Button small disabled={!list.length} onClick={() => { act.report(list, false); picked.stop() }}>不用汇报</Button>
                </>}
                <Button small disabled={!list.length} onClick={() => act.remove(list)}>删除</Button>
                <IconButton label="退出多选" onClick={picked.stop}><IconX /></IconButton>
            </div>
        </StickyBar>
    )
}
