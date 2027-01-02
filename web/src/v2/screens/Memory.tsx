import { inTwo } from '@/i18n/runtime'
import { useEffect, useMemo, useState } from 'react'
import { useArchiveMemory, useEditMemory, useMemory, useMemoryEntry, useMemorySearch, useMemoryStages, useRevertMemory, useSource } from '../api/hooks'
import type { MemoryStages } from '../api/desk'
import { staffOrder, type MemoryEntry, type MemoryPatch } from '../api/model'
import { Avatar, BarHead, Body, Branch, Button, Change, Cols, Empty, Facts, Fail, IconAsk, IconBlocked, IconClock, IconExpired, IconMerged, IconPin, IconPlus, IconPromoted, IconReplaced, IconSaid, IconUsed, IconButton, Load, LongEdit, OldText, P, Page, Pick, Rule, RuleHead, Rows, SearchBox, Section, Stages, Stat, Stats, TextButton, Twig, Unsaved, keepLook, readLook, toast, useEmployeeMap, useGo, useOneColumn, why, type Cell, type Choice, type Fact, type Stage, plain } from '../kit'
import { carryOver, draftOf, isOnWay, setDraft, useFollow, useMemoryDrafts, useSendMemory } from './memoryDraft'

type StageKey = NonNullable<MemoryEntry['stage']>
/** What the hub adds to an entry when it has it. */
type Entry = MemoryEntry & { lastUsedAt?: number; replaced?: boolean }
type View = 'employee' | 'domain'
type Group = { name: string | null; entries: Entry[] }
type BranchData = { key: string; title: string; who?: string | null; groups: Group[]; count: number }

const STAGES: Stage[] = [
    { key: 'candidate', name: '候选', says: '员工自己总结的先放这里', next: '满 3 次或你点头' },
    { key: 'active', name: '生效', says: '员工照着做，记下用了几次', next: '被取代或你不要' },
    { key: 'stopped', name: '停用', says: '不再照做，留着备查' },
]
const EMPTY: Record<StageKey, [string, string]> = {
    candidate: ['没有候选的', '员工总结出新的做法，会先放在这里。'],
    active: ['还没有生效的', '对员工说「以后都这样」，它就会记下来。'],
    stopped: ['没有停用的', '被取代的和你不要的会留在这里。'],
}
/** Up to WHOLE entries a branch lists them all, else the first FIRST (UI.md §6.6). When the whole tree is SMALL, every branch is open. */
const FIRST = 15, WHOLE = 20, SMALL = 24
/** A candidate becomes active at the third mention. An older one that already has more still waits for the next mention. */
export const missing = (mentioned: number) => Math.max(1, 3 - mentioned)

const domainOf = (m: Entry) => m.address.kind === 'domain' ? m.address.name : m.addressLabel.split(' › ').map((x) => /^(?:领域|Field) (.+)$/.exec(x)?.[1]).find(Boolean) ?? null
const ownerOf = (m: Entry) => m.coordinates?.employee ?? (m.address.kind === 'employee' ? m.address.id : null)
const day = (at: number) => { const n = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000); return n <= 0 ? '今天' : n === 1 ? '昨天' : n < 30 ? `${n} 天前` : `${Math.floor(n / 30)} 个月前` }

/** Every word must be in the text, the topic, the place it belongs to, or where it came from. */
export function matches(m: Entry, q: string): boolean {
    const hay = `${m.text} ${m.topic ?? ''} ${m.facet} ${m.addressLabel} ${m.src}`.toLowerCase()
    return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))
}

/** The numbers of an entry. 拦下 and 最近用 have no column until the hub has them; 用上 keeps its column and says why it is empty. */
export function cellsFor(list: Entry[], stage: StageKey): (m: Entry) => Cell[] {
    const has = (f: (m: Entry) => unknown) => list.some(f), n = (x: number | undefined) => (x ? String(x) : '')
    const said = (m: Entry, wide = false): Cell => ({ key: 'said', name: '提到', icon: IconSaid, value: String(m.counts?.mentioned ?? 1), wide, says: '你和员工提到过几次' })
    if (stage === 'candidate') return (m) => [said(m), { key: 'left', name: '还差', icon: IconPromoted, value: String(missing(m.counts?.mentioned ?? 1)), says: '再提到几次就生效' }]
    const used = has((m) => m.counts?.used), blocked = has((m) => m.counts?.blocked), last = has((m) => m.lastUsedAt)
    return (m) => [
        said(m, used),
        { key: 'used', name: '用上', icon: IconUsed, value: n(m.counts?.used), wide: !used, says: used ? '员工交活时真用上几次' : '还没开始记，员工带着这些开工后才有数' },
        ...(blocked ? [{ key: 'blocked', name: '拦下', icon: IconBlocked, value: n(m.counts?.blocked), says: '拦下不合规矩的做法几次' }] : []),
        ...(last ? [{ key: 'last', name: '最近用', icon: IconClock, value: m.lastUsedAt ? day(m.lastUsedAt) : '', wide: true }] : []),
    ]
}

const rank = (a: Entry, b: Entry) => Number(!!b.pinned) - Number(!!a.pinned) || (b.counts?.used ?? 0) - (a.counts?.used ?? 0) || (b.counts?.mentioned ?? 0) - (a.counts?.mentioned ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
const by = <T,>(list: T[], f: (x: T) => string) => { const m = new Map<string, T[]>(); for (const x of list) m.set(f(x), [...(m.get(f(x)) ?? []), x]); return [...m].sort((a, b) => Number(!!a[0]) - Number(!!b[0]) || b[1].length - a[1].length) }

/** The tree: what everyone keeps, then per employee (in the user's order, else who has most first; in it per domain), then what goes with a domain. Or per domain first. */
export function branches(all: Entry[], view: View, nameOf: (id: string) => string, order: (a: string, b: string) => number = () => 0): BranchData[] {
    const list = [...all].sort(rank)
    const team = list.filter((m) => !ownerOf(m) && !domainOf(m)), rest = list.filter((m) => ownerOf(m) || domainOf(m))
    const make = (key: string, title: string, entries: Entry[], inner: (m: Entry) => string, label: (k: string) => string | null, who?: string | null): BranchData =>
        ({ key, title, who, count: entries.length, groups: by(entries, inner).map(([k, es]) => ({ name: label(k), entries: es })) })
    const out = team.length ? [make('team', '全队都守的', team, () => '', () => null, null)] : []
    if (view === 'employee') {
        for (const [id, es] of by(rest.filter((m) => ownerOf(m)), (m) => ownerOf(m)!).sort((a, b) => order(a[0], b[0]))) out.push(make(`e:${id}`, nameOf(id), es, (m) => domainOf(m) ?? '', (d) => d || null, id))
        for (const [d, es] of by(rest.filter((m) => !ownerOf(m)), (m) => domainOf(m)!)) out.push(make(`d:${d}`, `做 ${d} 的都守`, es, () => '', () => null))
    } else {
        const named = by(rest, (m) => domainOf(m) ?? '')
        for (const [d, es] of [...named.filter(([d]) => d), ...named.filter(([d]) => !d)]) out.push(make(`d:${d}`, d || '没分领域的', es, (m) => ownerOf(m) ?? '', (id) => (id ? `${nameOf(id)}守` : d ? '谁做都守' : null)))
    }
    return out
}

/** Goes to an entry in the stage it is in now, and opens it there. */
type Show = (id: string, stage: StageKey) => void
/** Where the page was sent: an entry in the address, the last one changed. Its branch stays open and shows it. */
type Spot = { id: string; open: boolean; reveal?: boolean }

/** How the page is looked at, as it was before a reload. */
function useLook<T extends string>(key: string, usual: T, all: T[]): [T, (v: T) => void] {
    const [v, set] = useState<T>(() => all.find((x) => x === readLook(key)) ?? usual)
    return [v, (x) => { keepLook(key, x); set(x) }]
}

export function MemoryPage(props: { entry?: string }) {
    const [stage, setStage] = useLook<StageKey>('memory.stage', 'active', ['candidate', 'active', 'stopped']), [view, setView] = useLook<View>('memory.view', 'employee', ['employee', 'domain']), [spot, setSpot] = useState<Spot | null>(null), [q, setQ] = useState('')
    const stages = useMemoryStages(), list = useMemorySearch('', { stage })
    // Until the hub has the counts of the stages, count the lists.
    const count = !stages.data && (stages.isError || stages.failureCount > 0)
    const lists = { candidate: useMemorySearch('', count ? { stage: 'candidate' } : {}), active: useMemorySearch('', count ? { stage: 'active' } : {}), stopped: useMemorySearch('', count ? { stage: 'stopped' } : {}) }
    const numbered = STAGES.map((s) => ({ ...s, count: stages.data?.[s.key as StageKey] ?? lists[s.key as StageKey].data?.total }))
    // Sent to one entry (the address, or last night's list): find its stage, go there, open it. Then forget it, so a later change does not pull the page back.
    const [target, setTarget] = useState(props.entry ?? null)
    useEffect(() => { if (props.entry) setTarget(props.entry) }, [props.entry])
    const asked = useMemoryEntry(target), found = asked.isFetching ? undefined : asked.data // an old copy may name the stage it was in before
    const show: Show = (id, to) => { setStage(to); setQ(''); setSpot({ id, open: true, reveal: true }) }
    useEffect(() => { if (target && found) { show(found.id, found.stage ?? 'active'); setTarget(null) } }, [target, found])
    const name = STAGES.find((s) => s.key === stage)!.name, nightly = stages.data?.nightly ?? [], one = useOneColumn()
    // A saved text has a new id, and so has an entry that was changed elsewhere: what is open stays open.
    useFollow((from, to) => setSpot((s) => (s?.id === from ? { id: to.id, open: s.open } : s)))
    const drafts = useMemoryDrafts(), source = useSource(), ids = useMemo(() => new Set(list.data?.groups.flatMap((g) => g.entries.map((e) => e.id))), [list.data])
    // Words about an entry that is not here any more: it was changed elsewhere, and they go on with the version of now.
    useEffect(() => { if (list.data) for (const [id] of drafts) if (!ids.has(id) && !isOnWay(id)) carryOver(source, id).catch(() => null) }, [list.data, ids, drafts, source])
    const apart = drafts.filter(([id]) => !(spot?.open && spot.id === id && ids.has(id))).map(([id, d]) => ({ id, text: d.text, note: d.send ? '连上自动存' : '还没存' }))
    const discard = (id: string) => { const d = draftOf(id); setDraft(id, undefined); toast('没存的改动丢掉了', { label: '撤回', run: () => setDraft(id, d) }) }
    const tree = (
        <>
            <Unsaved list={apart} onOpen={setTarget} onDrop={discard} />
            {target && asked.isError ? <Fail what="你要看的那条没取到" error={asked.error} onRetry={() => void asked.refetch()} /> : null}
            <Load q={list} what="记忆" rows={15}>{(r) => <Tree key={`${stage}-${view}`} all={r.groups.flatMap((g) => g.entries)} q={q.trim()} name={name} stage={stage} view={view} spot={spot} setSpot={setSpot} show={show} />}</Load>
        </>
    )
    return (
        <Page nav="me" title="记忆" detail>
            <Body>
                <BarHead back={{ label: '我' }} title="记忆" end={<><SearchBox value={q} onChange={setQ} placeholder="搜规矩和事实" /><Pick label="怎么看" value={view} options={[{ value: 'employee', label: '按员工看' }, { value: 'domain', label: '按领域看' }]} onPick={(v) => setView(v as View)} /></>}>
                    <Stages stages={numbered} now={stage} onPick={(k) => { setStage(k as StageKey); setSpot(null) }} />
                    <Waiting />
                </BarHead>
                {nightly.length && one ? <LastNight folded list={nightly} onOpen={setTarget} /> : null}
                {nightly.length && !one ? <Cols side={<LastNight folded={false} list={nightly} onOpen={setTarget} />}>{tree}</Cols> : tree}
            </Body>
        </Page>
    )
}

/** Conflicts and the like are decided in 过一遍. Here is only the way there, and only when there are some. */
function Waiting() {
    const go = useGo(), open = (useMemory().data?.asks ?? []).filter((a) => !a.answer)
    return open.length ? <TextButton label={`${open.length} 条要你定，过一遍`} onClick={() => go(P.review(`inbox:${open[0].id}`))}><Stat icon={IconAsk} n={open.length} label="要你定" tone="wait" /></TextButton> : null
}

const KIND = { new: ['新增', IconPlus], merged: ['合并', IconMerged], promoted: ['转正', IconPromoted], replaced: ['取代', IconReplaced], expired: ['作废', IconExpired] } as const
/** Beside the tree; where there is one column, one folded line above it. The line with the counts gives the pictures their words. */
function LastNight(props: { list: MemoryStages['nightly']; folded: boolean; onOpen: (id: string) => void }) {
    const revert = useRevertMemory(), [undone, setUndone] = useState<string[]>([]), [all, setAll] = useState(false), [open, setOpen] = useState(false)
    const { list } = props, whole = all || list.length <= WHOLE
    const undo = (id: string, memoryId: string) => void revert.mutateAsync([memoryId]).then(() => { setUndone((u) => [...u, id]); toast('撤回了') }, (e) => toast(`没撤回：${why(e)}`))
    const kinds = <Stats list={(Object.keys(KIND) as (keyof typeof KIND)[]).flatMap((k) => { const n = list.filter((x) => x.kind === k).length; return n ? [{ icon: KIND[k][1], n: `${KIND[k][0]} ${n}`, label: '昨晚' }] : [] })} />
    const rows = (
        <>
            <Rows label="昨晚整理的">{list.slice(0, whole ? undefined : FIRST).map((n) => (
                <Change key={n.id} kind={KIND[n.kind][0]} icon={KIND[n.kind][1]} text={n.text} note={n.note} onOpen={n.memoryId ? () => props.onOpen(n.memoryId!) : undefined}
                    undone={undone.includes(n.id)} undo={n.undoable && n.memoryId ? { run: () => undo(n.id, n.memoryId!), busy: revert.isPending } : undefined} />
            ))}</Rows>
            {whole ? null : <TextButton onClick={() => setAll(true)}>还有 {list.length - FIRST} 条 ›</TextButton>}
        </>
    )
    if (props.folded) return <Branch title="昨晚整理的" count={list.length} peek={kinds} open={open} onToggle={() => setOpen(!open)}>{rows}</Branch>
    return <Section title="昨晚整理的" end={kinds}>{rows}</Section>
}

function Tree(props: { all: Entry[]; q: string; name: string; stage: StageKey; view: View; spot: Spot | null; setSpot: (s: Spot | null) => void; show: Show }) {
    const { all, q, stage, view, spot, setSpot } = props
    // The whole stage is already here, so typing filters it at once, the same in all three stages.
    const hits = useMemo(() => (q ? all.filter((m) => matches(m, q)) : all), [all, q])
    const staff = useEmployeeMap()
    const [folded, setFolded] = useState<Record<string, boolean>>({}), [full, setFull] = useState<Record<string, boolean>>({})
    const tree = useMemo(() => branches(hits, view, (id) => staff.get(id)?.name ?? inTwo('员工', 'the employee'), (a, b) => staffOrder(staff.get(a), staff.get(b))), [hits, view, staff])
    const cells = useMemo(() => cellsFor(all, stage), [all, stage])
    const domains = useMemo(() => new Map(all.flatMap((m) => { const d = domainOf(m); return d ? [[m.coordinates?.domain ?? d, d] as const] : [] })), [all])
    if (!all.length) return <Empty title={EMPTY[stage][0]}>{EMPTY[stage][1]}</Empty>
    if (!hits.length) return <Empty title={`${props.name}的里面没有「${q}」`}>换个词，或者换到另外两个阶段找。</Empty>
    const small = hits.length <= SMALL
    return (
        <div>
            <RuleHead cells={cells(all[0])} note={q ? `找到 ${hits.length} 条` : null} />
            {tree.map((b, i) => {
                const flat = b.groups.flatMap((g) => g.entries), at = flat.findIndex((m) => m.id === spot?.id)
                const shown = at >= 0 || !(folded[b.key] ?? !(small || q || i === 0)), whole = small || b.count <= WHOLE || full[b.key] || at >= FIRST
                let left = whole ? Infinity : FIRST
                const toggle = () => { if (at >= 0) setSpot(null); setFolded({ ...folded, [b.key]: shown }) }
                return (
                    <Branch key={b.key} title={b.title} count={b.count} lead={b.who === undefined ? undefined : <Avatar id={b.who} size={24} />} peek={[...flat].sort(rank)[0].text} open={shown} onToggle={toggle}>
                        {b.groups.map((g) => {
                            const es = g.entries.slice(0, left)
                            left -= es.length
                            return es.length ? <div key={g.name ?? ''}>{g.name ? <Twig>{g.name}</Twig> : null}{es.map((m) => (
                                <OneRule key={m.id} m={m} cells={cells(m)} domains={domains} show={props.show} spot={spot?.id === m.id ? spot : null} setSpot={(s) => {
                                    // The branch this one sits in stays as it is on screen when the spot moves on.
                                    setFolded((f) => ({ ...f, [b.key]: false })); if (whole) setFull((f) => ({ ...f, [b.key]: true })); setSpot(s)
                                }} />
                            ))}</div> : null
                        })}
                        {!whole ? <TextButton onClick={() => setFull({ ...full, [b.key]: true })}>还有 {b.count - FIRST} 条 ›</TextButton> : null}
                    </Branch>
                )
            })}
        </div>
    )
}

function OneRule(props: { m: Entry; cells: Cell[]; domains: Map<string, string>; show: Show; spot: Spot | null; setSpot: (s: Spot | null) => void }) {
    const { m, spot, setSpot, show } = props, open = !!spot?.open
    const revert = useRevertMemory(), send = useSendMemory(), draft = draftOf(m.id)
    // Promises, not mutate callbacks: a change can take this row off the screen, and callbacks of a gone row never run.
    const undo = (id: string) => ({ label: '撤回', run: () => void revert.mutateAsync([id]).then((r) => { show(r.id, r.stage ?? 'active'); toast('撤回了') }, (e) => toast(`没撤回：${why(e)}`)) })
    // A new text is a new version with its own id.
    const save = async (text: string) => { setDraft(m.id, { text, was: m.text }); const r = await send(m.id); if ('saved' in r) toast('改好了，员工照新的做', undo(r.saved.id)) }
    return (
        <Rule text={m.text} tag={[m.pinned ? '置顶' : '', m.facet === '事实' ? '事实' : ''].filter(Boolean).join('，') || undefined} cells={props.cells} open={open} reveal={spot?.reveal} onToggle={() => setSpot({ id: m.id, open: !open })}
            edit={m.replaced ? <p className="m-long">{m.text}</p> : <LongEdit value={m.text} label="这条的文字" max={600} draft={draft?.text} moved={!!draft && draft.was !== m.text} onDraft={(text) => setDraft(m.id, text === undefined || text === m.text ? undefined : { text, was: draftOf(m.id)?.was ?? m.text })} onSave={save} />}>
            <Detail m={m} domains={props.domains} undo={undo} setSpot={setSpot} show={show} />
        </Rule>
    )
}

type Undo = (id: string) => { label: string; run: () => void }
function Detail(props: { m: Entry; domains: Map<string, string>; undo: Undo; show: Show; setSpot: (s: Spot | null) => void }) {
    const { m, undo } = props, stage = m.stage ?? 'active', fact = m.facet === '事实'
    const go = useGo(), entry = useMemoryEntry(m.id), stop = useArchiveMemory(), edit = useEditMemory()
    const vs = entry.data?.versions ?? [], at = Math.max(0, vs.findIndex((v) => v.current)), old = vs[at + 1], back = vs[at - 1]
    // Why it stopped or changed, when that was last night: the entry itself does not say.
    const night = useMemoryStages().data?.nightly.find((x) => x.memoryId === m.id)
    const refs = (entry.data?.srcRefs ?? m.srcRefs).filter((r) => r.to), moved = m.srcRefs.some((r) => r.label === '从旧版迁来')
    const n = m.counts?.mentioned ?? 1, last = night && night.kind !== 'expired' ? night : null
    const facts: Fact[] = [
        { name: '类型', value: [m.facet, m.topic].filter(Boolean).join('，') },
        { name: '来源', value: <>{m.src}{moved ? '，从旧版迁来' : ''}{refs.map((r, i) => <span key={i}>{' '}<TextButton onClick={() => go(r.to!)}>{r.label}</TextButton></span>)}</> },
        { name: '提到过几次', icon: IconSaid, value: stage === 'candidate' ? `${n}，再提 ${missing(n)} 次就生效，30 天没人提就停用` : n },
        ...(m.counts?.used ? [{ name: '用上几次', icon: IconUsed, value: m.counts.used }] : []),
        ...(m.counts?.blocked ? [{ name: '拦下几次', icon: IconBlocked, value: m.counts.blocked }] : []),
        ...(m.lastUsedAt ? [{ name: '最近用', icon: IconClock, value: day(m.lastUsedAt) }] : []),
        { name: '版本', value: entry.data ? `第 ${vs[at]?.version ?? 1} 版` : entry.isError ? '没取到' : '正在取' },
        ...(stage === 'stopped' ? [{ name: '为什么停', value: !m.replaced && night?.note && !last ? `昨晚整理时停的，${night.note}` : m.uses }] : stage === 'active' ? [{ name: '怎么用', value: m.uses }] : []),
        ...(last ? [{ name: '昨晚', value: [KIND[last.kind][0], last.note].filter(Boolean).join('，') }] : []),
    ]
    const see = (to: StageKey) => ({ label: '去看', run: () => props.show(m.id, to) })
    const start = () => {
        // `status` is in the contract of memoryEdit, not yet in MemoryPatch.
        const patch: MemoryPatch & { status: 'active' } = { status: 'active' }
        edit.mutateAsync([m.id, patch]).then(() => toast('生效了，员工会照着做', see('active'), undo(m.id)), () => undefined) // the row shows the reason
    }
    const pin = () => edit.mutateAsync([m.id, { pinned: !m.pinned }]).then(() => toast(m.pinned ? '不置顶了' : '置顶了，每次开工都带上', undo(m.id)), () => undefined)
    const drop = () => stop.mutateAsync([m.id]).then(() => toast('停用了，员工不再照做', see('stopped'), undo(m.id)), () => undefined)
    const failed = edit.error ?? stop.error, busy = edit.isPending || stop.isPending
    return (
        <>
            <Facts list={facts} actions={<>
                {stage === 'active' ? <Keeper {...props} fact={fact} /> : m.replaced ? null : <Button disabled={busy} onClick={start}>{stage === 'candidate' ? '现在就生效' : '重新启用'}</Button>}
                {stage === 'stopped' ? null : <TextButton disabled={busy} onClick={drop}>不要这条了</TextButton>}
                {stage === 'active' ? <IconButton label={m.pinned ? '取消置顶' : '置顶，每次开工都带上'} pressed={!!m.pinned} disabled={busy} onClick={pin}><IconPin /></IconButton> : null}
            </>} />
            {old ? <OldText name="上一版" text={old.text} /> : null}
            {back ? <OldText name="你撤回过的改法" text={plain(back.text, 40)} /> : null}
            {failed ? <Fail what="没改成" error={failed} /> : null}
        </>
    )
}

/** Who keeps it. The value itself opens the list; picking moves the entry to that branch. */
function Keeper(props: { m: Entry; fact: boolean; domains: Map<string, string>; undo: Undo; setSpot: (s: Spot | null) => void }) {
    const { m, fact } = props, staff = useEmployeeMap(), edit = useEditMemory()
    const verb = fact ? '用' : '守', who = ownerOf(m), domain = m.coordinates?.domain
    const rest = Object.keys(m.coordinates ?? {}).filter((k) => !['user', 'employee', 'domain'].includes(k))
    const only = who ? staff.get(who)?.name ?? inTwo('员工', 'the employee') : '你'
    const mixed = rest.length ? `只有${only}做这件事时${verb}` : who && domain ? `只有${only}做 ${domainOf(m)} 时${verb}` : null
    const now = mixed ? 'now' : who ? `e:${who}` : domain ? `d:${domain}` : 'team'
    const options: Choice[] = [
        ...(mixed ? [{ value: 'now', label: mixed }] : []),
        { value: 'team', label: `全队都${verb}` },
        ...[...staff.values()].map((e) => ({ value: `e:${e.id}`, label: `只有${e.name}${verb}`, group: '一位员工', lead: <Avatar id={e.id} size={28} /> })),
        ...[...props.domains].map(([key, label]) => ({ value: `d:${key}`, label: `做 ${label} 的都${verb}`, group: '一个领域' })),
    ]
    const pick = (v: string) => {
        const user = m.coordinates?.user ?? 'default', id = v.slice(2)
        const coordinates: Record<string, string> = v === 'team' ? { user } : v.startsWith('e:') ? { user, employee: id } : { user, domain: id }
        edit.mutateAsync([m.id, { coordinates }]).then((r) => { props.setSpot({ id: r.id, open: true, reveal: true }); toast(`改成${options.find((o) => o.value === v)?.label}了`, props.undo(r.id)) }, (e) => toast(`没改成：${why(e)}`))
    }
    return <Pick label={fact ? '谁用' : '谁要守'} value={now} options={options} onPick={pick} />
}
