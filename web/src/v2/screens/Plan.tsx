import { inTwo } from '@/i18n/runtime'
import { isOwnWork as isOwn, linesOf } from '@matemind/protocol/v2'
import { useEffect, useRef, useState } from 'react'
import { useArchiveMemory, useCloseItem, useCreateGroup, useDiscardNote, useDispatch, useGroups, usePlan, useRunPlan, useSource, useTakeBackMessage, useUpdateGroup } from '../api/hooks'
import type { ItemGroup, Plan, PlanGroup, PlanPart, PlanRun, StartedPart } from '../api/desk'
import { nameFor } from '../api/together'
import type { Attachment } from '../api/model'
import { Avatar, Body, Button, Carries, Empty, Fail, FullScreen, HeardRow, IconClip, JoinLine, ListRow, InlineEdit, P, Pick, Row, Rows, Said, SearchBox, Sheet, Stat, TextButton, Whole, Xiaoha, clearToast, plain, putBack, toast, useEmployeeMap, useGo, useStaffChoices, orAgain, why, type ComposerInput } from '../kit'
import { isRead, useDisown } from './apart'
import { PlanOne } from './PlanOne'
import { RunPick, runWords } from './RunPick'

/** One part and what became of it. */
type Begun = { part: PlanPart; done: StartedPart }
type Sent = Pick<ComposerInput, 'text' | 'employeeId' | 'attachments' | 'asWork' | 'again' | 'with'>
/** The words were added to an item that was open before. */
const joined = (b: Begun) => b.part.kind === 'do' && !!b.part.lineId && b.done.lineId === b.part.lineId

/** It goes on with a finished thing, which opens again for it. */
const goesOn = (p: PlanPart) => !!p.lineId && p.lineId === p.past?.lineId

/**
 * 撤回: what this start opened goes away (closed when its employee began already), and takes the words back out of an item they were added to. The item itself, and an
 * older rule it went into, are left alone. A question to 小哈 is an item of its own, so that one is closed. from: the box gets the words back.
 */
function useUndo() {
    const close = useCloseItem(), discard = useDiscardNote(), archive = useArchiveMemory(), takeBack = useTakeBackMessage()
    return (begun: Begun[], from?: Sent): (() => Promise<void>) | null => {
        // Several parts can be one line: it goes away once.
        const gone = new Set<string>(), once = (id: string) => !gone.has(id) && !!gone.add(id)
        const steps = begun.flatMap((b) => {
            const { part, done } = b
            return [
                ...(part.kind === 'question' && done.lineId && !done.messageId ? [() => close.mutateAsync([done.lineId!])] : joined(b) || part.kind === 'question' ? (done.messageId ? [() => takeBack.mutateAsync([done.messageId!])] : []).concat(goesOn(part) ? [() => close.mutateAsync([part.lineId!])] : []) : done.lineId && part.kind === 'do' ? once(done.lineId) ? [() => discard.mutateAsync([done.lineId!]).catch((e) => { if (!isRead(e)) throw e; return close.mutateAsync([done.lineId!]) })] : [] : []),
                ...(done.memoryId && !done.merged ? [() => archive.mutateAsync([done.memoryId!])] : []),
            ]
        })
        let read = 0
        const all = steps.length
        const run = async () => {
            try {
                while (steps.length) { try { await steps[0]() } catch (e) { if (!isRead(e)) throw e; read++ } steps.shift() }
                begun.splice(0)
                if (read) return toast(read === all ? '没撤回：他已经看到了' : `撤回了，有 ${read} 件他已经看到，撤不回`)
                if (from) putBack(from)
                toast(from ? '撤回了，字放回框里了' : '撤回了')
            } catch (e) { toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', () => void run())) }
        }
        return steps.length ? run : null
    }
}

/**
 * The plan that is not finished, per source: a start that failed, or a plan the user changed and left. The same words sent
 * again go on with it: planning anew would lose the changes and give the parts new ids, and the hub could not tell a retry
 * from new work. edited: the user left it before any start, so it is shown again. begun: what earlier starts of it made.
 */
type Kept = { key: string; plan: Plan; at: number; edited: boolean; begun: Begun[]; made: Made }
/** What the hub made of the groups of this plan so far, by the ids of their parts. */
type Made = Map<string, ItemGroup>
const idOf = (g: PlanGroup) => g.partIds.join()
const kept = new WeakMap<object, Kept>()
const KEPT_MS = 30 * 60_000

type Swap = { lineId: string; title: string; employeeId: string | null }
type Open = { plan: Plan; from: Sent; begun: Begun[]; made: Made; keep: (parts: PlanPart[], groups: PlanGroup[]) => void; done: () => void; leave: () => void }

/**
 * Text in, work out. One thing starts at once, with 换人 and 撤回 in the toast. Several things (MATEMIND_V2_SPLIT_WORK=1) open the plan first.
 * send() settles when the work started; it rejects when the user leaves the plan, so the box keeps the words.
 */
export function useCompose() {
    const plan = usePlan(), run = useRunPlan(), create = useCreateGroup(), update = useUpdateGroup(), takeBack = useDisown(), names = useEmployeeMap(), go = useGo(), undoOf = useUndo()
    const source = useSource()
    const [open, setOpen] = useState<Open | null>(null)
    const [swap, setSwap] = useState<Swap | null>(null)
    const here = useRef(true), staff = useRef(names)
    staff.current = names // the list may arrive while the plan is on its way
    useEffect(() => { here.current = true; return () => { here.current = false } }, [])
    /** Only the box of 收件箱 takes its words back. */
    const box = (from: Sent) => (from.again ? from : undefined)

    /**
     * A part that did not start with the others comes to them now. One start of all of them needs nothing here: the hub ties
     * them. Returns the names of what could not be tied: the work itself runs.
     */
    const tie = async (o: Open, groups: PlanGroup[], r: PlanRun): Promise<string[]> => {
        const now = new Set(r.started.map((s) => s.partId)), left: string[] = []
        for (const g of groups) {
            const of = o.begun.filter((b) => g.partIds.includes(b.part.id) && b.done.lineId && isOwn(b.part)), lines = [...new Set(of.map((b) => b.done.lineId!))]
            const made = r.groups?.find((x) => x.lineIds.some((id) => lines.includes(id))) ?? o.made.get(idOf(g))
            if (made) o.made.set(idOf(g), made)
            const more = lines.filter((id) => !made?.lineIds.includes(id))
            if (!of.some((b) => now.has(b.part.id)) || lines.length < 2 || !more.length || of.every((b) => now.has(b.part.id))) continue
            try { const got = made ? await update.mutateAsync([made.id, { op: 'add', lineIds: more }]) : await create.mutateAsync([g.title, lines]); if (got) o.made.set(idOf(g), got) } catch { left.push(g.title) }
        }
        return left
    }

    /** What all starts of one plan made so far. 撤回 takes all of it back, also what an earlier start made. */
    const say = async (o: Open, parts: PlanPart[], r: PlanRun, finished: boolean, groups: PlanGroup[] = o.plan.groups ?? []) => {
        o.begun.push(...r.started.flatMap((done) => { const part = parts.find((p) => p.id === done.partId); return part ? [{ part, done }] : [] }))
        const loose = await tie(o, groups, r)
        const text = [saysStarted(o.begun.map((b) => b.part), { started: o.begun.map((b) => b.done), failed: r.failed }, linesOf(parts.filter((p) => r.failed.some((f) => f.partId === p.id)), groups, chief(staff.current)).length), ...loose.map((t) => `没能合进「${plain(t, 16)}」，去事项里再合`)].join('。')
        const undo = undoOf(o.begun, finished ? box(o.from) : undefined)
        toast(text, ...(undo ? [{ label: '撤回', run: () => void undo() }] : []))
    }

    /** One thing started. Added to older work: which one, and a way out of it. */
    const tell = (b: Begun, from: Sent) => {
        const { part, done } = b, line = done.lineId, undo = undoOf([b], box(from)), old = joined(b)
        const who = part.employeeId ? staff.current.get(part.employeeId)?.name ?? inTwo('员工', 'the employee') : '主管'
        // Why the 主管 has it is always said: nobody was sure, or the user refused someone.
        const unsure = /^(.+?)(?:，先给主管|, so the supervisor takes it first)$/.exec(part.reason)?.[1]
        const run = runWords(part.with), toOpen = line ? [{ label: inTwo('打开', 'Open'), run: () => go(P.item(line)) }] : []
        if (part.kind === 'question') return toast(`问小哈了。${done.note ?? '答案会出现在事项里'}`, ...toOpen, ...(undo ? [{ label: '撤回', run: () => void undo() }] : []))
        toast([`交给${who}了${run ? `，用 ${run}` : ''}${old ? `，并进「${part.lineTitle ?? '手上那件'}」` : unsure ? `：${unsure}` : ''}`, done.note ?? (old || unsure ? '' : part.reason)].filter(Boolean).join('。'),
            ...toOpen,
            // Away from this page there is no list to open, so 换人 goes to the item: its employee changes in place there.
            ...(line && !old ? [{ label: '换人', run: () => (here.current ? setSwap({ lineId: line, title: part.title, employeeId: part.employeeId }) : go(P.item(line))) }] : []),
            ...(undo ? [{ label: '撤回', run: () => void undo() }] : []),
            ...(old && done.messageId ? [{ label: '另开一件', run: () => void apart(b, from) }] : []))
    }
    const startOne = async (part: PlanPart, from: Sent): Promise<Begun> => {
        const r = await run.mutateAsync([[part], from.attachments]), done = r.started.find((s) => s.partId === part.id)
        if (r.failed.length || !done) throw new Error(r.failed[0]?.message ?? '没有回音')
        return { part, done }
    }
    /** 另开一件: out of the older work first, so nobody does it twice. */
    const apart = async (b: Begun, from: Sent) => {
        let how: 'back' | 'read'
        try { how = await takeBack.out(b.done.messageId!) } catch (e) { return toast(`没另开：${why(e)}`, ...orAgain(e, '再试', () => void apart(b, from))) }
        const { lineTitle: _, ...part } = b.part
        let now: Begun
        try { now = await startOne({ ...part, lineId: null, reason: '另开了一件' }, from) }
        catch (e) { if (how === 'back') putBack(from); return toast(`没另开：${why(e)}${how === 'back' ? '。话已经撤回，字放回框里了' : ''}`) }
        tell(now, from)
        // He has read it there: he stops, and hears that it is not for that item.
        if (how === 'read') await takeBack.told(b.part.lineId!, part.employeeId ?? '', from.text).catch((e) => toast(`另开了一件，但没能告诉他那句不算「${b.part.lineTitle ?? '那件'}」的：${why(e)}`))
    }

    const send = async (input: Sent) => {
        clearToast()
        const key = JSON.stringify([input.text, input.employeeId, input.attachments.map((a) => a.id), runWords(input.with)])
        let p: Plan, last = kept.get(source)
        if (last?.key !== key || Date.now() - last.at >= KEPT_MS) last = undefined
        const begun = last?.begun ?? [], made: Made = last?.made ?? new Map()
        const keep = (parts: PlanPart[], edited: boolean, groups = p.groups) => { if (parts.length) kept.set(source, { key, plan: { ...p, parts, ...(groups ? { groups } : {}) }, at: Date.now(), edited, begun, made }); else kept.delete(source) }
        try {
            p = last?.plan ?? await plan.mutateAsync({ text: input.text, employeeId: input.employeeId })
            // Who or what the user picked is to answer it, whatever the words sound like: 「你是什么模型？」 with Codex picked went to 小哈,
            // and Codex never heard it.
            if (!last && (input.employeeId || runWords(input.with))) p = { ...p, parts: p.parts.map((x) => (x.kind === 'question' ? { ...x, kind: 'do', employeeId: input.employeeId, reason: input.employeeId ? '你指定的' : '' } : x)) }
            // What was picked beside the box goes before what the words say.
            if (!last && runWords(input.with)) p = { ...p, parts: p.parts.map((x) => (x.kind === 'do' ? { ...x, with: { ...x.with, ...(input.with!.model ? { model: input.with!.model } : {}), ...(input.with!.effort ? { effort: input.with!.effort } : {}), ...(input.with!.account ? { account: input.with!.account } : {}) } } : x)) }
            let real = p.parts.filter((x) => x.kind !== 'ack')
            if (!real.length && input.asWork && p.parts.length) real = [{ ...p.parts[0], kind: 'do', title: plain(input.text, 40), points: [], employeeId: input.employeeId, reason: '', lineId: null, segments: p.segments.map((_, i) => i) }]
            if (real.length === 1 && real[0].kind !== 'rule' && !last?.edited && !real[0].past) {
                keep(real, false)
                const b = await startOne(real[0], input)
                kept.delete(source)
                // The last one of a plan of several: 撤回 covers the ones before it too.
                if (begun.length) void say({ plan: p, from: input, begun, made, keep: () => {}, done: () => {}, leave: () => {} }, [b.part], { started: [b.done], failed: [] }, true)
                else tell(b, input)
                return
            }
            if (!real.length) throw NOTHING
        } catch (e) {
            if (e === NOTHING) toast('这句没有要做的，没有交代出去。字还在框里', ...(input.again ? [{ label: '照样交代', run: input.again }] : []))
            else toast(`没交出去：${why(e)}。字还在框里`)
            throw e
        }
        await new Promise<void>((done, leave) => setOpen({ plan: p, from: input, begun, made, keep: (parts, groups) => keep(parts, !begun.length, groups), done: () => { kept.delete(source); done() }, leave: () => leave(new Error('left the plan')) }))
    }
    const left = (n: number) => {
        const o = open!
        setOpen(null)
        // It looked sent: the page had come and gone.
        if (n || !o.begun.length) { o.leave(); toast(o.begun.length ? `还有 ${n} 件没交代，字还在框里` : '还没交代出去，字还在框里') } else o.done()
    }
    const over = (parts: PlanPart[], r: PlanRun, groups: PlanGroup[]) => { const o = open!; setOpen(null); o.done(); void say(o, parts, r, true, groups); go(P.home) }
    const layer = (
        <>
            {open ? open.plan.whole ? <PlanOne plan={open.plan} attachments={open.from.attachments} onKeep={open.keep} onExit={left} onDone={over} />
                : <PlanScreen plan={open.plan} begun={() => open.begun.map((b) => b.part.id)} attachments={open.from.attachments} onKeep={open.keep} onSome={(parts, r, groups) => void say(open, parts, r, false, groups)} onExit={left} onDone={over} /> : null}
            {swap ? <SwapSheet swap={swap} onClose={() => setSwap(null)} /> : null}
        </>
    )
    return { send, busy: plan.isPending || run.isPending, layer }
}
/** Only praise or thanks: not a failure. */
const NOTHING = new Error('nothing to do')

/** The groups as they would start now: only new work that is still in the plan, and none of fewer than two. begun: parts that started before; they count, so what is left comes to them. of: as the user left it. */
function together(groups: PlanGroup[], parts: PlanPart[], begun: string[] = []): (PlanGroup & { of: PlanGroup })[] {
    const here = (id: string) => parts.some((p) => p.id === id && isOwn(p))
    return groups.map((of) => ({ of, title: of.title, partIds: of.partIds.filter((id) => here(id) || begun.includes(id)) })).filter((g) => g.partIds.length > 1 && g.partIds.some(here))
}

/** Work nobody is named for is the supervisor's. */
const chief = (people: Map<string, { id: string; position?: string | null }>) => [...people.values()].find((e) => e.position === 'supervisor')?.id ?? null

const count = (parts: PlanPart[], kind: PlanPart['kind']) => parts.filter((p) => p.kind === kind).length

/** What happened, never more: work that waits for a paused employee did not 开工, and what failed is said. */
function saysStarted(parts: PlanPart[], r: PlanRun, failed: number): string {
    // Several parts that are one new line are one 件.
    const of = (kind: PlanPart['kind']) => r.started.filter((s) => parts.some((p) => p.id === s.partId && p.kind === kind)).filter((s, i, l) => !s.lineId || parts.some((p) => p.id === s.partId && !isOwn(p)) || l.findIndex((x) => x.lineId === s.lineId) === i)
    const notes = (list: StartedPart[]) => [...new Set(list.flatMap((s) => (s.note ? [s.note] : [])))]
    const plainOnes = (list: StartedPart[]) => list.filter((s) => !s.note).length
    const work = of('do'), rules = of('rule'), questions = of('question')
    return [
        plainOnes(work) ? `${plainOnes(work)} 件开工了` : '', ...notes(work).map((n) => `${work.filter((s) => s.note === n).length} 件${/^(?:已经|Created)/.test(n) ? '' : '：'}${n}`),
        plainOnes(rules) ? `记下 ${plainOnes(rules)} 条规矩` : '', ...notes(rules),
        plainOnes(questions) ? '小哈来答，答案会出现在事项里' : '', ...notes(questions),
        failed ? `${failed} 件没成` : '',
    ].filter(Boolean).join('。')
}

/** 换人: pick, and the item goes to the new employee. 撤回 gives it back to the one who had it. */
function SwapSheet(props: { swap: Swap; onClose: () => void }) {
    const staff = useStaffChoices(), dispatch = useDispatch(), people = useEmployeeMap()
    const [q, setQ] = useState('')
    // Work nobody was named for is with the 主管.
    const s = props.swap, had = s.employeeId ?? [...people.values()].find((e) => e.position === 'supervisor')?.id ?? null
    const list = staff.filter((c) => c.value !== had && `${c.label}${c.sub ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
    const give = (id: string, text: string) => dispatch.mutateAsync([{ itemId: s.lineId, employeeId: id, text, attachments: [] }])
    const back = async () => {
        if (!had) return
        try { await give(had, `还是你来做：${s.title}`); toast(`还给${people.get(had)?.name ?? '原来那位'}了`) }
        catch (e) { toast(`没撤回：${why(e)}`, ...orAgain(e, '再试', () => void back())) }
    }
    const pick = async (id: string, name: string) => {
        props.onClose()
        try { await give(id, `这件事换你来做：${s.title}`); toast(`换成${name}了`, ...(had ? [{ label: '撤回', run: () => void back() }] : [])) }
        catch (e) { toast(`没换成：${why(e)}`, ...orAgain(e, '再试', () => void pick(id, name))) }
    }
    return (
        <Sheet title="换成谁" onClose={props.onClose}>
            <div className="m-swap">
                {staff.length > 8 ? <SearchBox value={q} onChange={setQ} placeholder="输入名字找" autoFocus /> : null}
                <Rows label="员工">{list.map((c) => <Row key={c.value} small lead={c.lead} title={c.label} note={c.sub} onClick={() => void pick(c.value, c.label)} />)}</Rows>
                {list.length ? null : <p className="m-note">没有找到「{q}」</p>}
            </div>
        </Sheet>
    )
}

const NUMBERS: [PlanPart['kind'], string][] = [['do', '件事'], ['rule', '条规矩'], ['question', '个问题']]

/** What the main button says: work starts; rules alone are kept; a question alone is asked. */
function startLabel(parts: PlanPart[], lines: PlanPart[][]): string {
    const n = lines.filter((l) => l[0]!.kind === 'do').length
    if (n) return `开工 ${n} 件`
    return count(parts, 'question') ? (count(parts, 'rule') ? '记下，再问小哈' : '问小哈') : '记下'
}

/**
 * 听到了: the user's own words on the left, what they become on the right. Nothing starts before the button.
 * What did not start stays here with its reason; the rest leaves the list.
 */
export function PlanScreen(props: { plan: Plan; /** Parts of it that an earlier start opened. */ begun: () => string[]; attachments: Attachment[]; onExit: (left: number) => void; /** Called with the parts as they are now, after every change: leaving loses nothing. */ onKeep: (parts: PlanPart[], groups: PlanGroup[]) => void; onSome: (parts: PlanPart[], r: PlanRun, groups: PlanGroup[]) => void; onDone: (parts: PlanPart[], r: PlanRun, groups: PlanGroup[]) => void }) {
    const [parts, setParts] = useState(() => props.plan.parts.filter((p) => p.kind !== 'ack'))
    const [on, setOn] = useState<string[]>([]), [problems, setProblems] = useState<Record<string, string>>({}), [error, setError] = useState<unknown>(null)
    // As the user left them. A part that was taken out stays named here, so 撤回 brings it back to its place.
    const [groups, setGroups] = useState<PlanGroup[]>(() => props.plan.groups ?? []), [picking, setPicking] = useState(false), can = !!useGroups().data
    const run = useRunPlan(), keep = useRef(props.onKeep), shown = useRef({ parts, groups })
    keep.current = props.onKeep
    useEffect(() => { if (shown.current.parts !== parts || shown.current.groups !== groups) { shown.current = { parts, groups }; keep.current(parts, groups) } }, [parts, groups])
    const whole = together(groups, parts), free = parts.filter((p) => isOwn(p) && !whole.some((g) => g.partIds.includes(p.id))), people = useEmployeeMap()
    // What opens: the parts of one thing that one employee has are one line.
    const lines = linesOf(parts, whole, chief(people)), lineOf = (p: PlanPart) => lines.find((l) => l.includes(p)) ?? [p]
    // A part can be in one only: what is left of an older one, because the others went, gives it up.
    const join = (l: PlanPart[]) => { const ids = l.map((p) => p.id); setPicking(false); setGroups((all) => [...all.map((g) => ({ ...g, partIds: g.partIds.filter((id) => !ids.includes(id)) })).filter((g) => g.partIds.length > 1), { title: nameFor(l.map((p) => p.title)), partIds: ids }]) }
    const apart = (g: PlanGroup) => { const was = groups; setGroups((l) => l.filter((x) => x !== g)); toast('拆开了，各是各的事', { label: '撤回', run: () => setGroups(was) }) }
    const change = (id: string, patch: Partial<PlanPart>) => setParts((l) => l.map((p) => (p.id === id ? { ...p, ...patch } : p)))
    const remove = (p: PlanPart) => {
        const at = parts.indexOf(p)
        setParts((l) => l.filter((x) => x.id !== p.id))
        toast('去掉了一条', { label: '撤回', run: () => setParts((l) => (l.some((x) => x.id === p.id) ? l : [...l.slice(0, at), p, ...l.slice(at)])) })
    }
    const start = async (some: PlanPart[]) => {
        if (run.isPending) return
        clearToast(); setError(null); props.onKeep(parts, groups)
        const going = together(groups, some, props.begun()).map(({ title, partIds }) => ({ title, partIds }))
        try {
            const r = await run.mutateAsync(going.length ? [some, props.attachments, going] : [some, props.attachments]), bad = new Set(r.failed.map((f) => f.partId))
            const left = parts.filter((p) => !some.includes(p) || bad.has(p.id))
            if (!left.length) return props.onDone(some, r, groups)
            setParts(left)
            setProblems((old) => ({ ...old, ...Object.fromEntries(r.failed.map((f) => [f.partId, f.message])) }))
            props.onSome(some, r, groups); props.onKeep(left, groups); shown.current = { parts: left, groups }
        } catch (e) { if (some.length < parts.length && problems[some[0].id]) setProblems((old) => ({ ...old, ...Object.fromEntries(some.map((p) => [p.id, why(e)])) })); else setError(e) }
    }
    const failed = lines.filter((l) => l.some((p) => problems[p.id])).length
    const heard = NUMBERS.flatMap(([k, w]) => (count(parts, k) ? [`${count(parts, k)} ${w}`] : [])).join('、')
    const segments = props.plan.segments.map((text, i) => {
        const ids = parts.filter((p) => p.segments.includes(i)).map((p) => p.id), lit = ids.some((id) => on.includes(id))
        return { text, on: lit, onPick: ids.length ? () => setOn(lit ? [] : ids) : undefined }
    })
    const one = (p: PlanPart) => <Part key={p.id} part={p} beside={whole.find((g) => g.partIds.includes(p.id))?.partIds.flatMap((id) => (lineOf(p).some((x) => x.id === id) ? [] : parts.find((x) => x.id === id) ?? []))} problem={problems[p.id]} onRetry={lines.length > 1 && !run.isPending ? () => void start(lineOf(p)) : undefined} on={on.includes(p.id)} onTouch={() => setOn([p.id])} onChange={(patch) => change(p.id, patch)} onRemove={() => remove(p)} />
    return (
        <FullScreen title="听到的事" onExit={() => props.onExit(parts.length)}
            center={<span className="m-plan__h"><span className="m-title" role="heading" aria-level={1}>{failed ? `还有 ${failed} 件没成` : heard ? `听到 ${heard}` : '都去掉了'}</span><Stat icon={IconClip} n={props.attachments.length} label="附件" /></span>}
            end={<Button small kind="primary" onClick={() => void start(parts)} busy={run.isPending} disabled={!parts.length}>{failed ? `再试 ${lines.length} 件` : startLabel(parts, lines)}</Button>}>
            <div className="m-plan"><Body>
                {error ? <Fail what="没开工" error={error} onRetry={parts.length ? () => void start(parts) : undefined} /> : null}
                <div className="m-plan__c">
                    <Said segments={segments} />
                    {parts.length ? <div><Rows label="听到的事">{parts.map((p) => {
                        const g = whole.find((x) => x.partIds.includes(p.id))
                        if (!g) return one(p)
                        // Where its first part stands.
                        const its = parts.filter((x) => g.partIds.includes(x.id))
                        return its[0] === p ? <Whole key={g.partIds.join()} title={g.title} onTitle={(title) => setGroups((l) => l.map((x) => (x === g.of ? { ...x, title } : x)))} onApart={() => apart(g.of)}>{its.map(one)}</Whole> : null
                    })}</Rows>
                        {can && free.length > 1 ? <JoinLine onClick={() => { clearToast(); if (free.length === 2) join(free); else setPicking(true) }} /> : null}</div>
                        : <Empty title="没有要开工的">点「退出」回去改，你的原话还在框里。</Empty>}
                </div>
            </Body></div>
            {picking ? <Joining parts={free} onClose={() => setPicking(false)} onJoin={join} /> : null}
        </FullScreen>
    )
}

/** Which of them are one thing. All are ticked at first. */
function Joining(props: { parts: PlanPart[]; onClose: () => void; onJoin: (l: PlanPart[]) => void }) {
    const [off, setOff] = useState<string[]>([]), l = props.parts.filter((p) => !off.includes(p.id)), fits = l.length > 1, people = useEmployeeMap()
    return (
        <Sheet title="哪几件是一件事" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不合了</Button><Button kind="primary" disabled={!fits} onClick={() => props.onJoin(l)}>合成一件事</Button></>}>
            <div className="m-swap"><Rows label="哪几件是一件事">{props.parts.map((p) => <ListRow key={p.id} title={p.title} end={people.get(p.employeeId ?? '')?.name ?? '主管'} to="" picked={!off.includes(p.id)} onPick={() => setOff((x) => (x.includes(p.id) ? x.filter((id) => id !== p.id) : [...x, p.id]))} />)}</Rows></div>
        </Sheet>
    )
}

/** beside: the other parts of the same thing. */
function Part(props: { part: PlanPart; beside?: PlanPart[]; problem?: string; onRetry?: () => void; on: boolean; onTouch: () => void; onChange: (patch: Partial<PlanPart>) => void; onRemove: () => void }) {
    const p = props.part, staff = useStaffChoices(), people = useEmployeeMap()
    const row = { on: props.on, onTouch: props.onTouch, onRemove: props.onRemove, label: p.title, points: p.points,
        problem: props.problem ? <><span>没成：{props.problem.replace(/。$/, '')}。</span>{props.onRetry ? <TextButton onClick={props.onRetry}>只试这件</TextButton> : null}</> : undefined,
        title: <InlineEdit wrap value={p.title} label="标题" onSave={(title) => props.onChange({ title })} /> }
    if (p.kind === 'rule') return <HeardRow {...row} lead={<Avatar id={null} size={24} />} note={p.reason || '记成规矩'} />
    if (p.kind === 'question') return <HeardRow {...row} lead={<Xiaoha size={24} />} note="小哈来答，答案会出现在事项里" />
    const other = props.beside?.map((x) => `${people.get(x.employeeId ?? '')?.name ?? '主管'}在做「${plain(x.title, 24)}」`).join('、'), carry = p.carry ?? []
    const along = <Carries says={other ? `另一半是${other}` : undefined} past={p.past && !p.lineId ? { title: p.past.title, onGoOn: () => props.onChange({ lineId: p.past!.lineId, lineTitle: p.past!.title, employeeId: p.past!.employeeId, reason: '接着做完的那件' }) } : undefined} options={(p.related ?? []).filter((r) => r.lineId !== p.lineId).map((r) => ({ id: r.lineId, title: r.title, on: carry.includes(r.lineId) }))} onFlip={(id) => props.onChange({ carry: carry.includes(id) ? carry.filter((x) => x !== id) : [...carry, id] })} />
    // A new employee starts it fresh: the older work stays with the one who has it.
    const give = (employeeId: string) => props.onChange({ employeeId, reason: '你指定的', lineId: null })
    return <HeardRow {...row} whole={!!p.lineId} lead={<Avatar id={p.employeeId} state="busy" size={24} />} note={goesOn(p) ? `重启「${p.lineTitle ?? '那件'}」，在原来的对话里接着做` : p.lineId ? `并进「${p.lineTitle ?? '手上那件'}」，不另开` : p.reason}
        end={<>{p.lineId ? <TextButton label={`「${p.title}」另开一件`} onClick={() => props.onChange({ lineId: null, reason: '另开一件' })}>另开</TextButton> : null}<RunPick accounts value={p.with} onPick={(w) => props.onChange({ with: w })} /><Pick label="交给谁" value={p.employeeId ?? ''} show={p.employeeId ? undefined : '主管'} options={staff} onPick={give} /></>} along={along} />
}
