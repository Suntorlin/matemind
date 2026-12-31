import { inTwo } from '@/i18n/runtime'
import { useEffect, useState } from 'react'
import { useEmployees, useHandover, useItems, useMemorySearch, useRunPlan } from '../api/hooks'
import { matterLine, useMatters } from '../api/matters'
import { Avatar, P, Palette, Sheet, Xiaoha, addsTo, onAskXiaoha, plain, toast, useGo, why, type Hit } from '../kit'
import { handoverName } from './Handover'

/** ⌘K: ask 小哈, or find an item, an employee, a memory. Mounted once, for every page (routes.tsx). */
export function AskXiaoha() {
    const [open, setOpen] = useState(false)
    useEffect(() => onAskXiaoha(() => setOpen(true)), [])
    // The page closed while a question waited for the network: it is still here, and only the user knows if it still counts.
    useEffect(() => { const q = unasked(); if (q) toast(`还有一句没问小哈：${plain(q, 20)}`, { label: '去问', run: () => setOpen(true) }, { label: '不问了', run: () => keepAsk('') }) }, [])
    return open ? <Search onClose={() => setOpen(false)} /> : null
}

type Goal = Hit & { to: string }
const ASK = 'ask', KEPT_ASK = 'matemind.ask'
const unasked = () => { try { return localStorage.getItem(KEPT_ASK) ?? '' } catch { return '' } }
const keepAsk = (q: string) => { try { if (q) localStorage.setItem(KEPT_ASK, q); else localStorage.removeItem(KEPT_ASK) } catch { /* no storage: it lives as long as the page */ } }
/** This page still has the question and sends it by itself, so the box must not show it once more. */
let going = 0
/** Typing here is not an employee using a memory. */
const JUST_LOOKING = { track: false } as const
/** The words read as a question, so Enter asks instead of opening the first match. */
const isQuestion = (q: string) => /[？?吗呢]$/.test(q)

function useLater(value: string, ms: number): string {
    const [v, setV] = useState(value)
    useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
    return v
}

/** The three places people open most, each with today's answer under it. */
function useShortcuts(): Goal[] {
    const items = useItems(), asks = useMatters(), handover = useHandover()
    const stuck = (items.data?.items ?? []).filter((i) => i.state === 'stuck' && i.side !== 'done' && !i.paused && !i.helper?.of), n = asks.data?.length ?? 0
    const say = (q: { isError: boolean; data: unknown }, text: string) => (q.data !== undefined ? text : q.isError ? '没取到' : '正在取')
    return [
        { id: 'stuck', title: '谁卡住了', note: say(items, stuck.length === 1 ? stuck[0].title : stuck.length ? `${stuck.length} 件卡住了` : '现在没有'), to: stuck.length === 1 ? P.item(stuck[0].id) : P.items },
        { id: 'asks', title: '要我定的', note: say(asks, n ? `${n} 件，第一件：${matterLine(asks.data![0]!)}` : '现在没有'), to: n ? P.review() : P.home },
        { id: 'handover', title: handover.data ? handoverName(handover.data.at) : '昨晚的交班', note: say(handover, handover.data?.lead ?? '还没有'), to: P.handover },
    ]
}

function Search(props: { onClose: () => void }) {
    const go = useGo(), run = useRunPlan()
    const [text, setText] = useState(() => (going ? '' : unasked()))
    const q = text.trim(), key = q.toLowerCase(), later = useLater(q, 300)
    const shortcuts = useShortcuts(), items = useItems(), staff = useEmployees(), memory = useMemorySearch(q ? later : '', JUST_LOOKING)
    const has = (...s: (string | null | undefined)[]) => s.some((x) => x?.toLowerCase().includes(key))

    const found: Goal[] = !q ? shortcuts : [
        ...(items.data?.items ?? []).filter((i) => has(i.title, i.status)).sort((a, b) => Number(!!a.helper) - Number(!!b.helper) || Number(has(b.title)) - Number(has(a.title)) || b.updatedAt - a.updatedAt).slice(0, 5)
            .map((i) => ({ id: `i-${i.id}`, group: '事项', title: i.title, note: addsTo(i.title, i.status), lead: <Avatar id={i.employeeId} state={i.state} size={28} />, to: P.item(i.id) })),
        ...(staff.data ?? []).filter((e) => e.position !== 'overseer' && has(e.name, e.domains, e.role)).slice(0, 3)
            .map((e) => ({ id: `e-${e.id}`, group: '员工', title: e.name, note: e.now, lead: <Avatar id={e.id} state={e.state} size={28} />, to: P.person(e.id) })),
        ...(memory.data && later === q ? memory.data.groups.flatMap((g) => g.entries).slice(0, 4) : [])
            .map((m) => ({ id: `m-${m.id}`, group: '记忆', title: plain(m.text, 60), note: m.addressLabel, to: P.memoryEntry(m.id) })),
    ]
    const hits: Hit[] = q ? [...found, { id: ASK, title: `问小哈：${q}`, lead: <Xiaoha size={28} /> }] : found
    const missing = q ? [items.isError && !items.data ? '事项' : '', staff.isError && !staff.data ? '员工' : '', memory.isError ? '记忆' : ''].filter(Boolean).join('、') : ''

    const pick = async (id: string) => {
        if (id !== ASK) { const hit = found.find((h) => h.id === id); if (hit) { props.onClose(); go(hit.to) } return }
        // Always a question to 小哈, whatever the words look like, so it does not go through the planner first.
        keepAsk(q); going++
        try {
            const r = await run.mutateAsync([[{ id: ASK, kind: 'question', title: q, points: [], employeeId: null, reason: '', lineId: null, segments: [0] }], []])
            keepAsk(''); props.onClose()
            const { note, lineId } = r.started[0] ?? {}
            toast(note ? `问小哈了。${note}` : '问小哈了，答案会出现在事项里', ...(lineId ? [{ label: inTwo('打开', 'Open'), run: () => go(P.item(lineId)) }] : []))
        } catch { /* said under the list; the words stay */ if (navigator.onLine) keepAsk('') } finally { going-- }
    }
    return (
        <Sheet title="问小哈" search onClose={props.onClose}>
            <Palette value={text} onChange={(v) => { setText(v); if (run.isError) run.reset() }} placeholder="问一句，或搜事项、员工、记忆" hits={hits} first={q && isQuestion(q) ? ASK : undefined} onPick={(id) => void pick(id)} busy={run.isPending}
                foot={run.isPaused ? <p className="m-note m-palette__g" role="status">先存着，连上就发</p> : run.isError ? <p className="m-note m-palette__g" role="alert">没问成：{why(run.error)}。按回车再试</p> : missing ? <p className="m-note m-palette__g">{missing}没取到，这里只找了其余的</p> : undefined} />
        </Sheet>
    )
}
