import { useState } from 'react'
import { useAsksLater, useMarkAsks } from '../api/hooks'
import type { Ask as AskItem } from '../api/desk'
import { mattersOf, matterLine, type Matter } from '../api/matters'
import { ContextMenu, IconButton, IconClock, IconMore, IconX, OpenRow, Row, Rows, TextButton, plain, toast, why } from '../kit'
import { online } from './answering'
import { backAt, snoozes } from './itemActions'

/** What the user does with a question other than answer it. Nobody is woken for it, and nothing counts as chosen. */
export const DROPPED = '不用定了'

/** What the row says about older and newer reports that ask the same. */
export const aboutOld = (m: { asks: AskItem[] }) => {
    const hint = m.asks.find((a) => a.maybeOld)?.maybeOld, older = new Set(m.asks.flatMap((a) => a.older?.map((o) => o.reportId) ?? [])).size
    return hint ? `可能过时，新的在「${plain(hint.title, 16)}」` : older ? `${older} 份旧报告的同一题并进来了` : undefined
}

export function useAskMarks() {
    const mark = useMarkAsks()
    const name = (l: AskItem[]) => (l.length > 1 ? `${l.length} 题` : `「${plain(l[0]!.question, 16)}」`)
    /** True = the hub has it. `then` runs after 撤回 worked. */
    const run = async (l: AskItem[], what: Parameters<typeof mark.mutateAsync>[0][1], done: string, failed: string, then?: () => void): Promise<boolean> => {
        if (!online()) { toast('没有网络，连上再点'); return false }
        const back = () => void mark.mutateAsync([l.map((a) => a.id), { op: 'open' }]).then(() => { then?.(); toast('撤回了') }, (e: unknown) => toast(`没撤回：${why(e)}`, { label: '再试', run: back }))
        try { await mark.mutateAsync([l.map((a) => a.id), what]); toast(done, { label: '撤回', run: back }); return true } catch (e) { toast(`${failed}：${why(e)}`, { label: '再试', run: () => void run(l, what, done, failed, then) }); return false }
    }
    return {
        busy: mark.isPending,
        drop: (l: AskItem[], then?: () => void) => run(l, { op: 'close' }, `${name(l)}不用定了`, '没关掉', then),
        later: (l: AskItem[], until: number, then?: () => void) => run(l, { op: 'later', until }, `先放着，${backAt(until)}`, '没放成', then),
        /** 先放着 while the screen moves on: said at once, and said again when it was not kept. */
        putOff: (l: AskItem[], until: number, then: () => void) => {
            if (!online()) return toast('没有网络，这次先跳过')
            const ids = l.map((a) => a.id), kept = mark.mutateAsync([ids, { op: 'later', until }])
            const back = () => void kept.then(() => mark.mutateAsync([ids, { op: 'open' }])).then(() => { then(); toast('撤回了') }, (e: unknown) => toast(`没撤回：${why(e)}`, { label: '再试', run: back }))
            toast(`先放着，${backAt(until)}`, { label: '撤回', run: back })
            kept.catch((e: unknown) => toast(`没存住：${why(e)}。它还在「要你定的」里`))
        },
        back: (l: AskItem[]) => mark.mutateAsync([l.map((a) => a.id), { op: 'open' }]),
    }
}

/** 「…」 at the end of a thing to decide: the whole of it goes at once, without opening it. */
export function MoreOf(props: { m: Matter }) {
    const { m } = props, act = useAskMarks(), [at, setAt] = useState<HTMLElement | null>(null), many = m.asks.length > 1
    return (
        <>
            <IconButton label={`${matterLine(m)}：更多`} onClick={(e) => setAt(e.currentTarget)} disabled={act.busy}><IconMore /></IconButton>
            {at ? <ContextMenu at={at} label="更多" onClose={() => setAt(null)} items={[
                { label: many ? `${m.asks.length} 题都${DROPPED}` : DROPPED, icon: <IconX />, onPick: () => void act.drop(m.asks) },
                { label: '先放着', icon: <IconClock />, sub: snoozes().map((s) => ({ label: s.label, onPick: () => void act.later(m.asks, s.at) })) },
            ]} /> : null}
        </>
    )
}

/** What the user put off: one line under the list, with the time each comes back. */
export function PutOff() {
    const later = useAsksLater().data ?? [], act = useAskMarks()
    if (!later.length) return null
    const list = mattersOf(later)
    return (
        <Rows label="先放着的"><OpenRow title={`先放着 ${list.length} 件`}><Rows label="放着的事">{list.map((m) => (
            <Row key={m.id} small title={matterLine(m)} end={backAt(Math.min(...m.asks.map((a) => a.snoozedUntil ?? 0)))}
                more={<TextButton label={`${matterLine(m)}：现在定`} disabled={act.busy} onClick={() => void act.back(m.asks).then(() => toast('放回列表了'), (e: unknown) => toast(`没拿回来：${why(e)}`))}>现在定</TextButton>} />
        ))}</Rows></OpenRow></Rows>
    )
}
