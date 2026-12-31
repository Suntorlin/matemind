import type { EmployeePlugin } from '@matemind/protocol/v2'
import { inTwo } from '@/i18n/runtime'
import { modelName, resolveModel } from '@matemind/protocol/v2'
import { ROLE_MAX } from '@matemind/protocol/v2'
import { useEffect, useState } from 'react'
import { useHandbook } from '@/hooks/queries/useGallery'
import { useEmployee, useEmployeeConfig, useEmployeePlugins, useSetEmployeePlugin, useItems, usePauseItem, useSaveIdentity, useSetEmployeeSetup, useSetRole } from '../api/hooks'
import { matterLine, useMatters } from '../api/matters'
import { isYours, type DeliveryRef, type EmployeeConfig, type EmployeeDetail, type EmployeeSetup, type IdentityFile, type Item } from '../api/model'
import { SourceError, tooLong } from '../api/source'
import { Avatar, BarHead, Body, Button, Empty, Fail, Few, FileEdit, IconFile, IconRepeat, InlineEdit, Last, LineEdit, Load, OpenRow, P, Page, Pick, PlainText, Row, Rows, RuleRow, Segments, SetRow, Shelf, spaced, Stat, Stats, Switch, TextButton, Xiaoha, addsTo, plain, toast, useEmployeeMap, useEmployeeName, useGo, useKept, useOptionalApi, useTalk, why, type Choice, type StatOf } from '../kit'
import { online } from './answering'
import { EFFORTS, useModels } from './employeeSetup'
import { useFileDraft } from './fileDraft'
import { runsTogether } from './Bunch'
import { isSnoozed } from './itemActions'
import { useNumbers } from './numbers'
import { RemoveStaff } from './RemoveStaff'

const TABS = [{ value: 'work', label: '事情' }, { value: 'rules', label: '规矩' }, { value: 'set', label: '设置' }] as const
type Tab = (typeof TABS)[number]['value']
const tabOf = (view: string | undefined, gone?: boolean): Tab => TABS.find((t) => t.value === view && !(gone && t.value === 'set'))?.value ?? 'work'
const BACK = { label: '员工' }

/** One employee on one line, then one of three views: its work, its rules, its settings. */
export function PersonPage(props: { id: string; view?: string }) {
    const q = useEmployee(props.id), name = useEmployeeName(props.id)
    return (
        <Page nav="staff" title={name} detail>
            <Body>
                {q.data ? <Person e={q.data} view={props.view} /> : <><BarHead back={BACK} title={name} /><Load q={q} what="这位员工">{() => null}</Load></>}
            </Body>
        </Page>
    )
}

function Person(props: { e: EmployeeDetail; view?: string }) {
    const { e } = props, go = useGo(), talk = useTalk(), numbers = useNumbers(), at = tabOf(props.view, e.gone)
    // The address holds the tab, so a reload and a way back find it. It takes the place of the page before: 返回 still leaves the employee.
    const [tab, setTab] = useState(at)
    useEffect(() => setTab(at), [at])
    const open = (t: Tab) => { setTab(t); go(P.person(e.id, t === 'work' ? undefined : t), true) }
    const asks = (useMatters().data ?? []).filter((a) => a.employeeId === e.id), ask = asks[0]
    const overseer = e.position === 'overseer', state = ask ? (e.state === 'stuck' ? 'stuck' : 'wait') : e.state
    return (
        <>
            <BarHead back={BACK} title={e.name} lead={overseer ? <Xiaoha size={28} /> : <Avatar id={e.id} state={state} size={28} />} stats={numbers(e.id)}
                end={ask || e.mainConversationId ? <div className="m-barhead__two">
                    {e.mainConversationId ? <Button small onClick={() => talk(e.mainConversationId!)}>跟他说</Button> : null}
                    {ask ? <Button small kind="primary" label={`要你定：${matterLine(ask)}`} onClick={() => go(P.review(ask.asks[0]!.id))}><span className="m-clamp1">{ask.asks.length > 1 ? `定 ${ask.asks.length} 个问题` : short(ask.asks[0]!.question)}</span></Button> : null}
                </div> : null} />
            {e.gone ? <p className="m-note">{e.role}</p> : overseer && !e.role ? <p className="m-note">只和你说话，替你盯着所有员工</p> : <Role e={e} />}
            <HandbookLine id={e.id} />
            <div className="m-tabline"><Segments label="看什么" value={tab} options={TABS.filter((t) => !e.gone || t.value !== 'set')} onPick={open} /></div>
            {tab === 'work' ? <Work e={e} /> : tab === 'rules' ? <Rules e={e} /> : <Settings e={e} />}
        </>
    )
}

/** His handbook, above the views: what there is to know of his field. */
function HandbookLine(props: { id: string }) {
    const book = useHandbook(useOptionalApi(), props.id)
    if (!book) return null
    return <Rows label="手册"><Row title={book.title} note={book.lead} lead={<IconFile />} to={P.report(book.reportId)} /></Rows>
}

/** A question short enough for a button; the button still says all of it to a screen reader. */
const short = (q: string) => (q.length > 18 ? `${q.slice(0, 17)}…` : q)

function Role(props: { e: EmployeeDetail }) {
    const { e } = props, set = useSetRole(), [kept, setKept] = useKept(`matemind.role.${e.id}`), [error, setError] = useState<unknown>(null)
    const undo = (was: string) => set.mutateAsync([e.id, was]).then(() => toast('撤回了'), (x: unknown) => toast(`没撤回：${why(x)}`, { label: '再试', run: () => void undo(was) }))
    /** seen: what stood there when the user began. Something else there now = somebody changed it: both are shown, nothing is written over. */
    const save = async (text: string, seen = e.role ?? '') => {
        const was = seen
        // On this device first: words that cannot be saved now are still here after a reload.
        setKept(() => ({ text, was }))
        if (text.length > ROLE_MAX) return setError(new SourceError(tooLong(ROLE_MAX, text.length), 'invalid_input'))
        try {
            await set.mutateAsync([e.id, text, was])
            setKept((k) => (k && k.text !== text ? k : undefined)); setError(null)
            toast('职责改好了', ...(was ? [{ label: '撤回', run: () => void undo(was) }] : []))
        } catch (x) { setError(x) }
    }
    return (
        <>
            <LineEdit value={kept?.text ?? e.role ?? ''} label="职责" placeholder="还没写职责，写一句他管什么" onSave={(t) => void save(t)} />
            {kept && !set.isPending && kept.text !== (e.role ?? '') ? error && (error as { code?: string }).code !== 'conflict' ? <Fail what="职责没存上" error={error} onRetry={kept.text.length > ROLE_MAX ? undefined : () => void save(kept.text)} /> : <p className="m-note" role="status">这句还没存上{kept.was === (e.role ?? '') ? '' : `，刚被别处改过，现在是「${e.role}」`} <TextButton onClick={() => void save(kept.text)}>存下</TextButton> <TextButton onClick={() => setKept(() => undefined)}>不改了</TextButton></p> : null}
        </>
    )
}

/* ------------------------------------------------------------------ 事情 */
function Work(props: { e: EmployeeDetail }) {
    const { e } = props, go = useGo()
    const every = useItems().data?.items ?? [], people = useEmployeeMap(), own = every.filter((i) => i.employeeId === e.id && !isSnoozed(i))
    /** Work the employee sent out by itself is told apart, or the number at the top would not be the one of the list. Without an item of its own it is up there as well while it needs the user. */
    const isUp = (i: Item) => !i.helper || (!i.helper.of && (i.side === 'stuck' || i.side === 'given')), items = own.filter(isUp), sent = own.filter((i) => !isUp(i) && i.side !== 'done'), nameOf = new Map(every.map((i) => [i.id, i.title]))
    // The runs of a schedule are one line here too, and so is what they handed in: the newest, with how many.
    const runs = new Map(every.flatMap((i) => (i.schedule ? [[i.id, i.schedule.id] as const] : []))), given = new Map<string, DeliveryRef & { runs?: { id: string; n: number } }>()
    for (const d of e.deliveries) { const id = d.itemId ? runs.get(d.itemId) : undefined, was = id ? given.get(id) : undefined; if (was) was.runs = { id: id!, n: (was.runs?.n ?? 1) + 1 }; else given.set(id ?? d.id, { ...d }) }
    const deliveries = [...given.values()]
    const now = runsTogether(items, people).filter((i) => (isYours(i) || i.side === 'team' || i.side === 'seen') && !i.paused), held = items.filter((i) => i.side === 'note' || (i.paused && i.side !== 'done'))
    if (!now.length && !held.length && !sent.length && !e.deliveries.length) return <Empty title="还没交过东西">{e.gone ? null : e.position === 'overseer' ? '他只汇总，不交活。' : e.mainConversationId ? '跟他说一件事，做完会交在这里。' : '他做完的事会交在这里。'}</Empty>
    return (
        <>
            {now.length ? <Shelf title="手上的事" n={now.length}><Few items={now} rowsLabel="手上的事">{(i) => <Row key={i.id} title={i.title} note={i.last && addsTo(i.title, i.last) ? `${i.status}：${i.last}` : addsTo(i.title, i.status)} end={<>{i.bunch ? <Stat icon={IconRepeat} n={i.bunch.members.length} label="做了几次" /> : null}{i.when}</>} to={i.bunch && !isYours(i) && i.side !== 'team' ? P.schedule(i.bunch.schedule!) : P.item(i.bunch?.lead.id ?? i.id)} />}</Few></Shelf> : null}
            {held.length ? <Shelf title="还没开工的" n={held.length} end={<TextButton onClick={() => go(P.items)}>去事项里交代 ›</TextButton>}><Few items={held} rowsLabel="还没开工的">{(i) => <Held key={i.id} item={i} />}</Few></Shelf> : null}
            {sent.length ? <Shelf title="派给帮手的" n={sent.length}><Few items={sent} rowsLabel="派给帮手的">{(i) => <Row key={i.id} title={i.title} note={sentNote(i, nameOf.get(i.helper!.of ?? ''))} end={i.when} to={P.item(i.id)} />}</Few></Shelf> : null}
            {deliveries.length ? <Shelf title="最近交的" n={e.moreDeliveries ? undefined : e.deliveries.length} note={e.moreDeliveries ? `只列最近 ${e.deliveries.length} 份` : undefined}><Few items={deliveries} rowsLabel="最近交的" unit="份">{(d) => <Delivered key={d.id} d={d} />}</Few></Shelf> : null}
        </>
    )
}

/** Where it stands, and which item it is for: there its work counts. */
const sentNote = (i: Item, of?: string) => (of ? `${i.status}，为了「${plain(of, 24)}」` : i.status)

function Held(props: { item: Item }) {
    const i = props.item
    return <Row title={i.title} note={i.last && addsTo(i.title, i.last) ? <Last>{i.last}</Last> : null} end={i.notedAt ?? i.when} to={P.item(i.id)} />
}

function Delivered(props: { d: DeliveryRef & { runs?: { id: string; n: number } } }) {
    const { d } = props
    const to = d.itemId ? P.item(d.itemId, d.reportId ?? undefined) : d.reportId ? P.report(d.reportId) : d.url ?? undefined
    return <Row title={d.title} note={d.sub} end={<>{d.runs ? <Stat icon={IconRepeat} n={d.runs.n} label="这个定时最近交了几份" /> : null}{d.when}</>} to={d.runs ? P.schedule(d.runs.id) : to} />
}

/* ------------------------------------------------------------------ 规矩 */
function Rules(props: { e: EmployeeDetail }) {
    const go = useGo(), list = props.e.recentMemories
    return (
        <>
            {/* The hub has no field yet for what an employee may do alone, so only the rule that always holds is here. */}
            {props.e.gone ? null : <Shelf title="什么时候问你"><Rows label="什么时候问你"><RuleRow what="花钱、对外发布、删东西、给权限" answer="永远先问你" /></Rows></Shelf>}
            {list.length ? <Shelf title="怎么做" note="右边是带进工作的次数" end={<TextButton onClick={() => go(P.memory)}>看全部记忆 ›</TextButton>}><Rows label="怎么做">{list.map((m) => <Row key={m.id} small title={m.text} end={m.uses} to={P.memoryEntry(m.id)} />)}</Rows></Shelf> : null}
        </>
    )
}

/* ------------------------------------------------------------------ 设置 */
const FILES: [IdentityFile, string][] = [['soul', 'SOUL.md'], ['agents', 'AGENTS.md']]

function Settings(props: { e: EmployeeDetail }) {
    const { e } = props, q = useEmployeeConfig(e.id)
    return <Load q={q} what="设置">{(c) => {
        const month: StatOf[] = [{ icon: IconFile, n: c.month.more ? `${c.month.delivered}+` : c.month.delivered, label: '近 30 天交付' }]
        return (
            <>
                <ul className="m-rows" aria-label="设置">
                    {c.month.delivered || c.month.corrected ? <SetRow title="近 30 天"><Stats list={month} />{c.month.corrected ? <span className="m-note"> 你纠正过 {c.month.corrected} 次</span> : null}</SetRow> : null}
                    <SetRow title="机器">{c.machine ?? <span className="m-soft">没连上</span>}</SetRow>
                    <Setup e={e} c={c} />
                </ul>
                <Plugins e={e} />
                <Shelf title="身份文件" note={c.filesOpen ? undefined : '机器没连上，现在只能看'}>
                    <Rows label="身份文件">{FILES.map(([file, label]) => <FileRow key={file} id={e.id} file={file} label={label} c={c} />)}</Rows>
                </Shelf>
                {c.issues.length ? <Shelf title="遗留问题" n={c.issues.length}><Few items={c.issues} rowsLabel="遗留问题" unit="条">{(i) => <OpenRow key={i.id} title={i.text} end={<>{i.count > 1 ? <span>{i.count} 次</span> : null}{i.when}</>}><PlainText>{i.text}</PlainText></OpenRow>}</Few></Shelf> : null}
                <Leave e={e} />
            </>
        )
    }}</Load>
}

const ZONES: Choice[] = [['Asia/Tokyo', '东京'], ['Asia/Shanghai', '北京'], ['Asia/Singapore', '新加坡'], ['Europe/London', '伦敦'], ['America/New_York', '纽约'], ['America/Los_Angeles', '洛杉矶']].map(([value, label]) => ({ value, label }))
/** The value now is always in the list, also when nobody offers it any more. */
const having = (list: Choice[], now: string) => (list.some((x) => x.value === now) ? list : [{ value: now, label: modelName(now) }, ...list])

/** What its next session starts with; a session that runs keeps what it has. A refused folder goes back to the old one. */
function Setup(props: { e: EmployeeDetail; c: EmployeeConfig }) {
    const models = useModels()
    const { e, c } = props, set = useSetEmployeeSetup(), [refused, setRefused] = useState(0)
    const put = (done: string, next: EmployeeSetup, was?: EmployeeSetup) => void set.mutateAsync(was ? [e.id, next] : [e.id, next, true]).then(
        (r) => toast(r?.unchecked ? '工作目录存下了，但没核对那台机器上有没有它' : done, ...(was ? [{ label: '撤回', run: () => put('撤回了', was) }] : [])),
        (x) => { setRefused((n) => n + 1); toast(`没改成：${why(x)}`) })
    return (
        <>
            <SetRow title="模型"><Pick label="模型" value={resolveModel(c.model) ?? c.model ?? ''} options={having(models, resolveModel(c.model) ?? c.model ?? '')} onPick={(v) => put('模型改好了，下次开工用', { model: v || null }, { model: c.model })} /></SetRow>
            <SetRow title="思考"><Pick label="思考" value={c.effort ?? ''} options={EFFORTS} onPick={(v) => put('思考改好了，下次开工用', { effort: v || null }, { effort: c.effort })} /></SetRow>
            <SetRow title="工作目录"><InlineEdit key={refused} label="工作目录" placeholder="还没写目录" value={c.directory} onEmpty={() => toast('工作目录不能空着，放回原来的了')} onSave={(directory) => put('工作目录改好了，下次开工用', { directory }, { directory: c.directory })} /></SetRow>
            <SetRow title="时区"><Pick label="时区" value={c.timezone} options={having(ZONES, c.timezone)} onPick={(timezone) => put('时区改好了，新的定时按它算', { timezone }, { timezone: c.timezone })} /></SetRow>
        </>
    )
}

/** Ways of working the user can give him. The rules go with every round, so a change counts from the next words. */
function Plugins(props: { e: EmployeeDetail }) {
    const { e } = props, q = useEmployeePlugins(e.id), set = useSetEmployeePlugin()
    const put = (p: EmployeePlugin, done: string, next: { on?: boolean; level?: string }, was?: { on?: boolean; level?: string }) => !online() ? void toast('没改成：现在没有网络') : void set.mutateAsync([e.id, p.id, next]).then(
        () => toast(done, ...(was ? [{ label: '撤回', run: () => put(p, '撤回了', was) }] : [])), (x) => toast(`没改成：${why(x)}`))
    return (
        <Shelf title="插件" note="改了以后，下一句话就生效">
            <Load q={q} what="插件">{(list) => <>{list.map((p) => (
                <div key={p.id}><Rows label={p.name}>
                    <Row title={p.name} more={<Switch label={p.name} off="关着" on={p.on} busy={set.isPending} onChange={(on) => put(p, on ? `${p.name}开着了` : `${p.name}关了，活都在对话里直接做`, { on }, { on: !on })} />} />
                    {p.on && p.levels.length > 1 ? <SetRow title="做法"><Pick label="做法" value={p.level ?? ''} options={p.levels.map((l) => ({ value: l.value, label: l.label, end: l.what }))} onPick={(v) => put(p, '改好了，下一句话就按它来', { level: v }, p.level ? { level: p.level } : undefined)} /></SetRow> : null}
                </Rows><p className="m-note">{p.what}</p></div>
            ))}</>}</Load>
        </Shelf>
    )
}

/** Last on the page: stop giving him work, or remove him. 主管 and 小哈 cannot be removed. */
function Leave(props: { e: EmployeeDetail }) {
    const { e } = props, [removing, setRemoving] = useState(false), staff = (e.position ?? 'staff') === 'staff'
    return (
        <Shelf title={staff ? '暂停和删除' : '暂停'}>
            <Rows label={staff ? '暂停和删除' : '暂停'}>
                <SetRow title="开关"><OnOff e={e} /></SetRow>
                {staff ? <SetRow title="不再用他"><TextButton onClick={() => setRemoving(true)}>{spaced(`删除${e.name}`)}</TextButton></SetRow> : null}
            </Rows>
            {removing ? <RemoveStaff e={e} onClose={() => setRemoving(false)} /> : null}
        </Shelf>
    )
}

/**
 * On or off is the hold on the employee's main line: that is what stops v2 from giving it work. On trial the hub refuses
 * to let go of a hold, so there it is only said. The status field of v1 stops nothing here.
 */
function OnOff(props: { e: EmployeeDetail }) {
    const { e } = props, pause = usePauseItem()
    if (e.pauseReason === 'trial') return <>暂停，等你放开试用</>
    if (!e.mainConversationId) return <>{e.pauseReason ? inTwo('暂停', 'Paused') : '开着'}</>
    const set = (off: boolean) => !online() ? toast('没改成：现在没有网络') : pause.mutateAsync([e.mainConversationId!, off]).then(() => toast(off ? `${e.name}暂停了，手上的事也暂停着` : `${e.name}开着了`, { label: '撤回', run: () => void set(!off) }), (x) => toast(`没改成：${why(x)}`))
    return <Switch label={`${e.name}开着`} on={!e.pauseReason} busy={pause.isPending} onChange={(on) => void set(!on)} />
}

/** The words stay on this device until they are saved. was: what they began from, so a file that changed since is never written over unseen. */
function FileRow(props: { id: string; file: IdentityFile; label: string; c: EmployeeConfig }) {
    const { c, file, label } = props, save = useSaveIdentity(), text = c.files[file], [draft, setDraft] = useFileDraft(props.id, file)
    const changed = !!draft && draft.text !== text, moved = changed && draft.was !== text
    const onDraft = (t: string | undefined) => setDraft((d) => (t === undefined || t === text ? undefined : { text: t, was: d?.was ?? text }))
    const drop = () => { const d = draft; setDraft(() => undefined); save.reset(); if (d && changed) toast(`${label} 没存的改动丢掉了`, { label: '撤回', run: () => setDraft(() => d) }) }
    const put = (next: string, was: string, undo: boolean) => save.mutateAsync([props.id, file, next, was]).then(
        // What was typed while it went out is a new draft on top of the saved text.
        () => { setDraft((d) => (undo ? d : !d || d.text === next ? undefined : { text: d.text, was: next })); toast(undo ? '撤回了' : `${label} 存好了`, ...(undo ? [] : [{ label: '撤回', run: () => void put(was, next, true) }])) },
        () => { /* said under the text, which stays */ })
    return (
        <OpenRow title={label} note={!changed ? undefined : !c.filesOpen ? '有没存的改动，机器连上再存' : moved ? '有没存的改动，这份文件在别处也改过' : '有没存的改动'} end={text ? `${text.length.toLocaleString()} 字` : '空的'}>
            {c.filesOpen ? <FileEdit label={label} value={text} draft={draft?.text} moved={moved} onDraft={(t) => (t === undefined ? drop() : onDraft(t))} busy={save.isPending} error={save.isError ? save.error : undefined} onSave={(t) => void put(t, text, false)} /> : <PlainText>{text || '还没有内容'}</PlainText>}
        </OpenRow>
    )
}
