import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAskStates } from '../api/hooks'
import type { Ask as AskItem, AskFate, Lost } from '../api/desk'
import { useSay } from '../api/outbox'
import { Button, Options, P, TextButton, draftIn, plain, toast, useEmployeeName, useGo, why } from '../kit'
import { KEPT, WENT } from './answering'
import { askDecision } from './askDecision'

/** pick: what the user chose before the page knew that the question is gone. It was not recorded, and must not be lost. */
export type LostAsk = Lost & { ask: AskItem; pick?: string }
/** The cursor of the user is in its box, also when nothing is written yet. */
const atIt = (a: AskItem) => document.activeElement?.closest('[data-ask]')?.getAttribute('data-ask') === a.id && !!document.activeElement?.closest('.m-sayown')

/** The error of an answer to a question that is not there: what became of it. */
export const lostOf = (e: unknown): Lost | null => { const x = e as { code?: string; lost?: Lost } | null; return x?.code === 'not_found' ? x.lost ?? { why: why(e) } : null }
/** Words the user began about a question, in its own box or in the box of the page. */
export const begun = (a: AskItem) => !!(draftIn(`own:${a.id}`) || draftIn(`ask:${a.id}`))
/** One sentence for the employee. It is no answer any more, so it names the report and the question. */
export const asMessage = (a: AskItem, said: { pick: string } | { words: string }) => `《${a.title}》「${plain(a.question, 200)}」${'pick' in said ? `我选「${said.pick}」` : `：${said.words}`}`

/** Asks what became of questions that left the list. Runs `then` once with each fresh answer of the hub, never with an old one. */
export function useFates(missing: AskItem[], then: (fates: AskFate[]) => void) {
    const q = useAskStates(missing.map((a) => a.id)), run = useRef(then), qc = useQueryClient()
    run.current = then
    useEffect(() => {
        if (!q.data || q.isFetching) return
        run.current(q.data)
        // The text beside it is an old one then, also when the event of the change was missed.
        if (q.data.some((f) => f.state === 'gone')) void qc.invalidateQueries({ queryKey: ['v2', 'report'] })
    }, [q.data, q.isFetching, qc])
}

/**
 * For a page whose list follows the hub by itself (收件箱, 事项, 报告): a question of `shown` that left it is not simply gone from under
 * the user. here: which of them the page still has. Answered, closed and put off ones leave as before.
 */
export function useLost(shown: AskItem[], live: AskItem[] | undefined) {
    const [lost, setLost] = useState<Map<string, LostAsk>>(new Map()), [picks, setPicks] = useState<Map<string, string>>(new Map()), [closed, setClosed] = useState<string[]>([])
    const has = (id: string) => !!live?.some((a) => a.id === id)
    const missing = live ? shown.filter((a) => !has(a.id) && !lost.has(a.id) && !closed.includes(a.id)) : []
    useFates(missing, (fates) => { const gone = fates.flatMap((f) => { const ask = missing.find((a) => a.id === f.id); if (!ask) return []
        // It went by itself: without a word, the reason stands in 概览. Not from under their hand: words they are writing stay where they are.
        if (f.state === 'closed' && f.lost && (begun(ask) || atIt(ask))) return [{ ...f.lost, ask }]
        return f.state === 'gone' ? [{ ...(f.lost ?? { why: '报告里没有这道题了' }), ask }] : [] }); if (gone.length) setLost((m) => new Map([...m, ...gone.map((l) => [l.ask.id, l] as const)])) })
    return {
        /** Without those that are asked again. */
        list: [...lost.values()].filter((l) => !has(l.ask.id) && !closed.includes(l.ask.id)).map((l): LostAsk => ({ ...l, pick: picks.get(l.ask.id) })),
        /** An answer came too late: what was picked is kept for the moment the question goes. */
        late: (a: AskItem, l: Lost, pick?: string) => { if (pick) setPicks((m) => new Map(m).set(a.id, pick)); setLost((m) => new Map(m).set(a.id, { ...l, ask: a })) },
        close: (id: string) => setClosed((l) => [...l, id]),
    }
}

/** Sends one sentence to the item the question belongs to. */
export function useTell() {
    const { say, busy } = useSay(), go = useGo()
    /** True = it is on its way, or waits here for the network. */
    const tell = async (a: AskItem, name: string, said: { pick: string } | { words: string }, line = a.lineId): Promise<boolean> => {
        if (!line) { toast('这题没有对应的事项，发不出去。字还在'); return false }
        let went = ''
        try { const r = await say({ line, text: asMessage(a, said), files: [], draft: `own:${a.id}` }, { went: (id) => { went = id } }); if (went) toast(WENT, { label: '去看', run: () => go(P.item(went)) }); else toast(r === 'kept' ? KEPT : `发给${name}了`); return true } catch (e) { toast(`没发出去：${why(e)}。你选的还在这里`); return false }
    }
    return { tell, busy }
}

/**
 * A question that its employee took out of the report while the user looked at it. It says who changed what, and the
 * user goes on. What they chose or wrote is still here: one press sends it as a sentence. Never by itself: the employee may have
 * settled it with an answer the user gave elsewhere.
 */
export function LostQuestion(props: { lost: LostAsk; line?: string | null; /** What the way on is called. */ on: string; /** Other things on the page have the one dark button. */ quiet?: boolean; onClose: () => void; onTold: (words: string) => void }) {
    const { ask: a, why: reason, said } = props.lost, name = useEmployeeName(a.employeeId), { tell, busy } = useTell()
    const [pick, setPick] = useState(props.lost.pick), [other, setOther] = useState(() => begun(a))
    // Read before this takes the place of the question: keys typed on must not fall on the page.
    const [writing] = useState(() => !!document.activeElement?.closest('.m-sayown'))
    useEffect(() => { if (props.lost.pick) setPick(props.lost.pick) }, [props.lost.pick])
    const send = async (x: { pick: string } | { words: string }) => { const ok = await tell(a, name, x, a.lineId ?? props.line); if (ok) props.onTold('pick' in x ? x.pick : x.words); return ok }
    return (
        <section className="m-ask" aria-label={a.question}>
            <div className="m-ask__h"><h2>{a.question}</h2></div>
            <p className="m-note" aria-live="polite">{reason}{said ? `。${said}` : ''}{pick ? `。你刚选的「${plain(pick, 40)}」没记下` : ''}</p>
            {other && !pick ? <Options options={askDecision(a).options} quiet onPick={(id) => setPick(a.options.find((o) => o.id === id)?.label)} disabled={busy} own={{ draft: `own:${a.id}`, go: '发过去', focus: writing, onSay: (t) => send({ words: t }) }} /> : null}
            <div className="m-lost">
                {pick ? <Button small kind={props.quiet ? 'secondary' : 'primary'} busy={busy} onClick={() => void send({ pick })}>{`告诉${name}我选这个`}</Button> : null}
                <Button small kind={props.quiet || pick || other ? 'secondary' : 'primary'} onClick={props.onClose}>{props.on}</Button>
                {pick || !other ? <TextButton onClick={() => { setPick(undefined); setOther(true) }}>我要改</TextButton> : null}
            </div>
        </section>
    )
}
