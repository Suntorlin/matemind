import { useState } from 'react'
import { useAsksLater, useMarkAsks } from '../api/hooks'
import type { Ask as AskItem, Marked } from '../api/desk'
import { mattersOf, matterLine, useItemNames, type Matter } from '../api/matters'
import { ContextMenu, IconButton, IconClock, IconMore, IconX, OpenRow, Row, Rows, TextButton, plain, toast, orAgain, why } from '../kit'
import { markedWords, nameOfAsks, online } from './answering'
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
    /** Null = the hub does not have it. A question that needs nothing any more is no failure, and there is nothing to take back of it. `then` runs after 撤回 worked, with what it brought back. */
    const run = async (l: AskItem[], what: Parameters<typeof mark.mutateAsync>[0][1], done: (l: AskItem[]) => string, failed: string, then?: (l: AskItem[]) => void): Promise<Marked | null> => {
        if (!online()) { toast('没有网络，连上再点'); return null }
        const back = (was: AskItem[]) => void mark.mutateAsync([was.map((a) => a.id), { op: 'open' }]).then(() => { then?.(was); toast('撤回了') }, (e: unknown) => toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', () => back(was))))
        try { const r = await mark.mutateAsync([l.map((a) => a.id), what]), { text, changed } = markedWords(l, r, done); toast(text, ...(changed.length ? [{ label: '撤回', run: () => back(changed) }] : [])); return r } catch (e) { toast(`${failed}：${why(e)}`, ...orAgain(e, '再试', () => void run(l, what, done, failed, then))); return null }
    }
    return {
        busy: mark.isPending,
        drop: (l: AskItem[], then?: (l: AskItem[]) => void) => run(l, { op: 'close' }, (x) => `${nameOfAsks(x)}不用定了`, '没关掉', then),
        later: (l: AskItem[], until: number, then?: (l: AskItem[]) => void) => run(l, { op: 'later', until }, () => `先放着，${backAt(until)}`, '没放成', then),
        /** 先放着 while the screen moves on: said at once, and said again when it was not kept. over: some of them need nothing any more. */
        putOff: function putOff(l: AskItem[], until: number, then: () => void, over: (r: Marked) => void): void {
            if (!online()) return toast('没有网络，这次先跳过')
            const ids = l.map((a) => a.id), kept = mark.mutateAsync([ids, { op: 'later', until }])
            const said = `先放着，${backAt(until)}`, back = () => void kept.then(() => mark.mutateAsync([ids, { op: 'open' }])).then(() => { then(); toast('撤回了') }, (e: unknown) => toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', back)))
            toast(said, { label: '撤回', run: back })
            kept.then((r) => {
                const { text, changed } = markedWords(l, r, () => said)
                if (changed.length === l.length) return
                over(r); toast(text, ...(changed.length ? [{ label: '撤回', run: back }] : []))
            }, (e: unknown) => toast(`没存住：${why(e)}。${nameOfAsks(l)}还在「要你定的」里`, ...orAgain(e, '再试', () => putOff(l, until, then, over))))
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
    const later = useAsksLater().data ?? [], act = useAskMarks(), names = useItemNames()
    if (!later.length) return null
    const list = mattersOf(later, names)
    return (
        <Rows label="先放着的"><OpenRow title={`先放着 ${list.length} 件`}><Rows label="放着的事">{list.map((m) => (
            <Row key={m.id} small title={matterLine(m)} end={backAt(Math.min(...m.asks.map((a) => a.snoozedUntil ?? 0)))}
                more={<TextButton label={`${matterLine(m)}：现在定`} disabled={act.busy} onClick={() => void act.back(m.asks).then((r) => toast(markedWords(m.asks, r, () => '放回列表了').text), (e: unknown) => toast(`没拿回来：${why(e)}`))}>现在定</TextButton>} />
        ))}</Rows></OpenRow></Rows>
    )
}
