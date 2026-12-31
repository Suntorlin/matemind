import { fromHub, inTwo } from '@/i18n/runtime'
import { asksBack } from '@matemind/protocol/v2'
import { useRef, useState } from 'react'
import { useAnswerAsk, useMarkAsks, useReopenAsk } from '../api/hooks'
import type { Ask as AskItem, Lost, Marked } from '../api/desk'
import { byAdvice } from '../api/matters'
import { keep as keepOut, online, takeOut, useFlush, useWaits, type Answer, type Say } from '../api/outbox'
import { Button, IconAsk, IconLock, IconStar, Stats, TextButton, choicesHeld, plain, returnDraft, saysNo, toast, orAgain, untilDone, useEmployeeMap, useEmployeeName, why } from '../kit'

export { online }

/* ------------------------------------------------ what waits for the network */
/**
 * was: the answer the hub has now, when this one changes it. out: what goes to the hub. It is on this device, so it goes
 * out also when the page was closed or loaded again. done, failed: what the page does then, while it is still open.
 */
type Kept = { was?: Done; out: Answer | Say; done?: (r: { stillOpen?: boolean; asked?: boolean; went?: string } | void) => boolean | void; failed?: (error: unknown) => void }
/** One question answered in this run, with how to take it back. */
export type Done = { ask: AskItem; said: string; optionId?: string; note?: string; /** They said so: these words decide, although they read like a question. */ decided?: true; memoryId?: string; /** Decided on another page or device: what was picked there is not known here. */ elsewhere?: boolean; /** The question is not in its report any more: put away, with nothing to take back. */ gone?: boolean; /** gone, and the user sent their choice to the employee as a sentence. */ told?: boolean }

/** The hub refused because the question has an answer already. Another try cannot help; taking that answer back can. */
export const decidedElsewhere = (e: unknown) => (e as { code?: string } | null)?.code === 'invalid_transition'
export const doneElsewhere = (ask: AskItem): Done => ({ ask, said: '在别处定过了', elsewhere: true })
export const ELSEWHERE = '这件在别处定过了，你刚才选的没算'

/** A question by its first words, several by their number. */
export const nameOfAsks = (l: AskItem[]) => (l.length > 1 ? `${l.length} 题` : `「${plain(l[0]!.question, 16)}」`)
/**
 * What to say after 不用定了 or 先放着. A question that its employee took out of the report, or that was answered meanwhile, needs
 * nothing any more: the user wanted it away and it is away. changed: only these can be taken back.
 */
export function markedWords(l: AskItem[], r: Marked, done: (changed: AskItem[]) => string): { text: string; changed: AskItem[] } {
    const over = new Set([...r.gone.map((g) => g.id), ...r.decided]), changed = l.filter((a) => !over.has(a.id)), reason = r.gone.find((g) => g.why)?.why
    const decided = r.decided.length ? `${changed.length || r.gone.length ? `另外 ${r.decided.length} 题` : nameOfAsks(l)}你已经定过了` : ''
    const gone = r.gone.length ? `${changed.length ? `另外 ${r.gone.length} 题` : r.decided.length ? `${r.gone.length} 题` : nameOfAsks(l)}收起了${reason ? `：${reason}` : ''}` : ''
    return { changed, text: [changed.length ? done(changed) : '', gone, decided].filter(Boolean).join('。') }
}
export const goneDone = (ask: AskItem, why: string): Done => ({ ask, said: why || '收起了', gone: true })

export const KEPT = '先存着，连上就发'
/** What the user spoke to was over and could not open again, so the hub opened a new item with the words. */
export const WENT = '原来那件已经结束，新开了一件接着做'

const before = new Map<string, Done | undefined>()
/** An answer as it waits on this device. draft: the box its words go back to when the hub says no. */
export const answerOut = (d: Done, was?: Done, draft?: string): Answer => ({ kind: 'answer', ask: d.ask.id, optionId: d.note ? undefined : d.optionId, note: d.note, ...(d.decided ? { decided: d.decided } : {}), again: !!was, draft })
/** The same for a call that goes out now. */
export const answerNow = (d: Done) => (d.note ? { note: d.note, ...(d.decided ? { decided: d.decided } : {}) } : { optionId: d.optionId })
/** Keeps one write until the network is back. */
export const keepForLater = (id: string, k: Kept) => { before.set(id, k.was); keepOut(id, k.out, { done: k.done, failed: k.failed }) }
/** Takes a write that was not sent yet out again. Undefined = there was none: it went out. */
export const takeKept = (id: string): { was?: Done } | undefined => (takeOut(id) ? { was: before.get(id) } : undefined)
export const useKept = () => new Set(useWaits().map((o) => o.key))

/** On every page: what waited goes out as soon as it can, and the user hears of it. What is refused goes back to its box. */
export function useSendWaiting() {
    useFlush({
        onSome: (n) => toast(n > 1 ? `先存着的 ${n} 条发出去了` : '先存着的那条发出去了'),
        onLost: (o, e, told) => {
            if (o.kind === 'say') { returnDraft(o.draft, o.text); toast(`先存着的那条没发出去：${why(e)}。字放回框里了`); return }
            if (told) return
            if (o.note && o.draft) returnDraft(o.draft, o.note)
            toast(`先存着的一个决定没定成：${why(e)}${(e as { code?: string } | null)?.code === 'not_found' ? '' : '。这题还在「要你定的」里'}`)
        },
    })
}

/* ------------------------------------------------------- 全部按推荐 */
const LOCKED = { money: '花钱', publish: '对外发布', delete: '删东西', access: '给权限' } as const

/** Takes every recommendation at once. Money, publishing, deleting and access stay for the user, one by one. */
export function Advice(props: { open: AskItem[]; onTake: () => void; busy?: boolean }) {
    const { open } = props, locked = open.filter((a) => a.lock)
    if (open.length < 2 || byAdvice(open).length < 2 || !open.every((a) => a.options.some((o) => o.recommended))) return null
    return (
        <div className="m-all">
            <Button small onClick={() => { if (!choicesHeld()) props.onTake() }} disabled={props.busy}><IconStar />全部按推荐</Button>
            <Stats list={[{ icon: IconAsk, n: open.length, label: '还要你定的' }, { icon: IconLock, n: locked.length, label: `${[...new Set(locked.map((a) => LOCKED[a.lock!]))].join('、')}，不算在内，要你单独点` }]} />
        </div>
    )
}

/** On a question only the user can answer: which kind it is. */
export const LockMark = (props: { ask: AskItem }) => (props.ask.lock ? <span className="m-lock" role="img" aria-label={`${LOCKED[props.ask.lock]}，要你单独点`} title={`${LOCKED[props.ask.lock]}，要你单独点`}><IconLock /></span> : null)

/** They ask something about this question and decide nothing. */
export const asksAbout = (a: AskItem, words: string) => asksBack(words, a.options.map((o) => o.label))
/** What the user wrote in the box of a question only asked something: it went to the employee, and the question waits for them still. */
export function AskedBack(props: { /** Who got it. */ who?: string | null; words: string; busy?: boolean; onDecide: () => void }) {
    const known = useEmployeeName(props.who), name = props.who ? known : inTwo('员工', 'the employee')
    return <p className="m-note m-askedback" role="status"><span>问给{name}了：「{plain(props.words, 60)}」。题还开着，等答复来了再选</span><TextButton disabled={props.busy} onClick={props.onDecide}>不是在问，就按这句定</TextButton></p>
}
export const askedToast = (name: string) => `问给${name}了，题还开着`

/** The decision was the user's own words and none of the options. */
export const youSaid = (note: string) => `你说：${note}`
/** An answer as the hub has it: words that are no option are the user's own. Marks of the hub (不用定了, 新报告里又问了…) stay as they are. */
export const answerWords = (a: { answer: string; options: { id?: string; label: string }[] }) => {
    // Picked, with a word more: the inbox keeps the key of the option in front.
    const by = a.options.find((o) => o.id && a.answer.startsWith(`${o.id}：`))
    if (by) return `${by.label}。补充：${a.answer.slice(by.id!.length + 1)}`
    return a.options.some((o) => a.answer.startsWith(o.label)) || /^(?:不用定了|新报告里又问了，在那边定|定过了)$/.test(a.answer) ? fromHub(a.answer) : youSaid(a.answer)
}

export const adviceOf = (a: AskItem): Done => { const o = a.options.find((x) => x.recommended)!; return { ask: a, said: o.label, optionId: o.id } }

/** Options read the same when only the marks between the words differ. */
const sameLabel = (a: string, b: string) => { const bare = (t: string) => t.replace(/[\s，。、：:；;,.（）()「」]/g, ''); return bare(a) === bare(b) }
export const sameOptions = (a: AskItem, b: AskItem) => a.options.length === b.options.length && a.options.every((o) => b.options.some((x) => sameLabel(o.label, x.label)))

/* ------------------------------------------- answers on a page that stays (事项、报告) */
/** Answers asks where they stand. An answered one keeps its place and says 你定了, with 撤回, until the user leaves. */
export function useAnswers(/** A question that is not there any more, and what was picked or written for it. */ onLost?: (a: AskItem, lost: Lost, pick?: string) => void) {
    const answer = useAnswerAsk(), reopen = useReopenAsk(), mark = useMarkAsks(), people = useEmployeeMap()
    /** What the user asked back, by question. */
    const [asked, setAsked] = useState<Map<string, string>>(new Map())
    const wentAsAsk = (a: AskItem, words: string, kept = false) => { setAsked((m) => new Map(m).set(a.id, words)); toast(kept ? KEPT : askedToast(people.get(a.employeeId ?? '')?.name ?? inTwo('员工', 'the employee'))) }
    const [settled, setSettled] = useState<Map<string, Done>>(new Map()), [flying, setFlying] = useState(0)
    /** What did not work, by question: it is said right under that question. */
    const [errors, setErrors] = useState<Map<string, { error: unknown; again: () => void }>>(new Map())
    const fault = (ids: string[], e?: { error: unknown; again: () => void }) => setErrors((m) => { const n = new Map(m); ids.forEach((id) => (e ? n.set(id, e) : n.delete(id))); return n })
    const seen = useRef(new Map<string, AskItem>())
    const keep = (id: string, d: Done | null) => setSettled((m) => { const n = new Map(m); if (d) n.set(id, d); else n.delete(id); return n })
    /** The questions in the order they first showed, with the ones answered here still among them. */
    const arrange = (list: AskItem[]) => {
        list.forEach((a) => seen.current.set(a.id, a))
        return [...seen.current.values()].filter((a) => settled.has(a.id) || list.some((x) => x.id === a.id))
    }
    /** Answered on another page before this one: it stands as decided, and another try cannot help. Anything else is said under the question. */
    const fell = (d: Done, error: unknown) => {
        if (decidedElsewhere(error)) { const was = doneElsewhere(d.ask); keep(d.ask.id, was); toast(ELSEWHERE, { label: '撤回那次', run: () => void undo([was]) }); return 'elsewhere' }
        const e = error as { code?: string; lost?: Lost } | null
        if (e?.code === 'not_found' && onLost) { keep(d.ask.id, null); onLost(d.ask, e.lost ?? { why: why(error) }, d.note ? undefined : d.said); return { error } }
        keep(d.ask.id, null); fault([d.ask.id], { error, again: () => void take([d]) }); return { error }
    }
    const post = async (d: Done) => {
        setFlying((n) => n + 1)
        try {
            const r = await untilDone(answer.mutateAsync([d.ask.id, answerNow(d)]))
            if (r?.asked) { wentAsAsk(d.ask, d.note!); return 'open' }
            if (r?.stillOpen) { toast('记下了你的话。这件还要你选一个'); return 'open' }
            keep(d.ask.id, d); return 'done'
        } catch (e) { return fell(d, e) } finally { setFlying((n) => n - 1) }
    }
    const undo = async (ds: Done[]) => {
        let left = 0
        for (const d of ds) {
            if (takeKept(d.ask.id)) { keep(d.ask.id, null); continue }
            if (!online()) { left++; continue }
            try { await reopen.mutateAsync([d.ask.id]); keep(d.ask.id, null) } catch (e) { toast(`没撤回：${why(e)}`, ...orAgain(e, '重试', () => void undo([d]))); return }
        }
        toast(left ? '没有网络，连上再撤回' : '撤回了')
    }
    /** done: what to say when it worked. */
    const take = async (ds: Done[], done?: string) => {
        fault(ds.map((d) => d.ask.id))
        const back = { label: '撤回', run: () => void undo(ds) }
        if (!online()) { ds.forEach((d) => { keep(d.ask.id, d); keepForLater(d.ask.id, { out: answerOut(d), failed: (e) => void fell(d, e) }) }); toast(KEPT, back); return true }
        const ok: Done[] = [], left: Done[] = [], no: { d: Done; error: unknown }[] = []
        for (const d of ds) { const r = await post(d); if (r === 'done') ok.push(d); else if (typeof r === 'object') { if (saysNo(r.error)) no.push({ d, error: r.error }); else left.push(d) } }
        // What the server will not take: the question may leave the page with it, so the reason stands here.
        if (no.length) toast(`${nameOfAsks(no.map((x) => x.d.ask))}没定成：${why(no[0]!.error)}`, ...(left.length ? [{ label: '重试', run: () => void take(left, done) }] : []))
        else if (left.length) toast(left.length > 1 ? `${left.length} 个没定成，原因写在题下面` : `「${plain(left[0]!.ask.question, 16)}」没定成`, { label: '重试', run: () => void take(left, done) })
        else if (ok.length) toast(done ?? (ok.length > 1 ? `${ok.length} 个都按推荐定了` : plain(ok[0]!.said, 24)), { label: '撤回', run: () => void undo(ok) })
        return !left.length && !no.length
    }
    return {
        settled, errors, asked, busy: flying > 0, arrange,
        /** Every question this page has shown. */
        shown: () => [...seen.current.values()],
        /** twins: the same question in other reports of the page. One answer settles them all. */
        pick: (a: AskItem, optionId: string, twins: AskItem[] = []) => {
            const said = a.options.find((o) => o.id === optionId)?.label ?? ''
            void take([a, ...twins].flatMap((x): Done[] => { const o = x === a ? optionId : x.options.find((o) => sameLabel(o.label, said))?.id; return o ? [{ ask: x, said, optionId: o }] : [] }), plain(said, 24))
        },
        /** None of the options. False = not taken: the words stay in their box. */
        say: (a: AskItem, note: string, twins: AskItem[] = [], decided?: true) => {
            if (decided || !asksAbout(a, note)) return take([a, ...twins].map((x) => ({ ask: x, said: youSaid(note), note, ...(decided ? { decided } : {}) })), plain(youSaid(note), 24))
            // A question is asked once, and it settles nothing: also not on this page while there is no network.
            const d: Done = { ask: a, said: youSaid(note), note }
            if (online()) return take([d])
            // Beside an answer to the same question, not in its place.
            keepForLater(`asked:${a.id}`, { out: answerOut(d, undefined, `own:${a.id}`), done: () => { wentAsAsk(a, note); return true }, failed: (e) => { setAsked((m) => { const n = new Map(m); n.delete(a.id); return n }); void fell(d, e) } })
            wentAsAsk(a, note, true)
            return Promise.resolve(true)
        },
        /** 不用定了: it folds like an answered one, but nothing was chosen and nobody is told now. */
        drop: (a: AskItem, twins: AskItem[] = []) => {
            const ds = [a, ...twins].map((x): Done => ({ ask: x, said: '不用定了' })), again = () => {
                if (!online()) return toast('没有网络，连上再点')
                mark.mutateAsync([ds.map((d) => d.ask.id), { op: 'close' }]).then((r) => {
                    const { text, changed } = markedWords(ds.map((d) => d.ask), r, () => `「${plain(a.question, 16)}」不用定了`), kept = ds.filter((d) => changed.includes(d.ask))
                    fault(ds.map((d) => d.ask.id)); kept.forEach((d) => keep(d.ask.id, d)); toast(text, ...(kept.length ? [{ label: '撤回', run: () => void undo(kept) }] : []))
                }, (e: unknown) => toast(`没关掉：${why(e)}`, ...orAgain(e, '再试', again)))
            }
            again()
        },
        advise: (asks: AskItem[]) => void take(byAdvice(asks).map(adviceOf)),
        undo: (a: AskItem, twins: AskItem[] = []) => { const ds = [a, ...twins].flatMap((x) => settled.get(x.id) ?? []); if (ds.length) void undo(ds) },
    }
}
