import { inTwo } from '@/i18n/runtime'
import { useState } from 'react'
import { useDangers, useDismissInbox, useHome, useItems, useOpsEvents, useOverview, usePauseItem, useRuntime, useUndoDecision } from '../api/hooks'
import { isSystemIssue, OPEN_ISSUE, type InboxEntry, type Item, type RunTreeItem, type Runtime } from '../api/model'
import { BarHead, Body, Button, Cols, ControlRow, Cut, Empty, Fail, Fold, Gear, IconButton, IconCheck, IconLeft, IconMachine, IconMe, IconNote, IconPause, IconRepeat, IconRun, IconStaff, IconStuck, Links, Load, Loading, P, Page, Row, Rows, Section, Sheet, TextButton, addsTo, spaced, toast, useEmployeeMap, useGo } from '../kit'
import { useNumbers } from './numbers'
import { Stuck, homeOf } from './Home'
import { useItemActions } from './itemActions'
import { Release } from './release'
import { totals } from './Overview'

/** 运行情况, one line a thing: what the user must do, what is stuck, 遗留问题, what runs, what is off, the machines; what happened stands next to it. */
export function RuntimePage() {
    // Counted in things, as on 我, 任务总览 and 事项. The lists below are by who works, so they never carry these words with another number.
    const q = useRuntime(), home = useHome(), items = useItems(), board = useOverview().data, t = board && totals(board)
    const ready = q.data && !home.isPending && !items.isPending ? sort(q.data, home.data?.inbox ?? [], items.data?.items ?? []) : null
    return (
        <Page nav="me" title="运行情况" detail>
            <Body>
                <BarHead back={{ label: '我' }} title="运行情况" stats={ready ? [
                    { icon: IconStuck, n: ready.stuck.length + ready.other.length + ready.bad.length, label: '要你管', tone: 'wait' }, { icon: IconLeft, n: ready.own.length, label: '遗留问题' },
                    ...(t ? [{ icon: IconRun, n: t.running, label: '在做' }, { icon: IconPause, n: t.held, label: inTwo('暂停', 'Paused') }, { icon: IconNote, n: t.noted, label: '先记下' }] : []),
                ] : undefined}
                    note={ready ? (ready.stuck.length + ready.other.length + ready.bad.length ? '' : '没有卡住的，不用你管') : undefined} />
                <Cols side={<Recent />}>
                    <Load q={q} what="运行情况">{() => (ready ? <Now s={ready} unread={home.isError} /> : <Loading label="正在取运行情况" />)}</Load>
                </Cols>
            </Body>
        </Page>
    )
}

type Sorted = ReturnType<typeof sort>
/**
 * What hangs is what stands under 卡住了 on 收件箱 (homeOf), nothing else. This page had a rule of its own: an employee counted as broken for
 * any part that ever failed, for good, and once more for its alert.
 */
function sort(r: Runtime, inbox: InboxEntry[], items: Item[]) {
    const { stuck } = homeOf(inbox, items, true), byId = new Map(items.map((i) => [i.id, i])), faults = inbox.filter((e) => e.group === 'stuck')
    const on = r.tree.filter((t) => !t.paused), off = r.tree.filter((t) => t.paused)
    return {
        stuck, running: on.filter((t) => !t.resident), awake: on.filter((t) => t.resident), asleep: off.filter((t) => t.resident), held: off.filter((t) => !t.resident),
        // On trial the hub starts nothing again, so 继续 is not offered for these people and their work.
        trial: new Set(off.filter((t) => t.pauseReason === 'trial').map((t) => t.employeeId)), own: faults.filter(isSystemIssue),
        // Another alert (an account, a machine). Not one about a thing that is over: there is nothing left to see to.
        other: faults.filter((e) => !e.hang && !isSystemIssue(e) && byId.get(e.item ?? '')?.side !== 'done'),
        accounts: r.accounts ?? [], machines: r.machines ?? [], bad: (r.accounts ?? []).filter((a) => a.state === 'auth_failed'),
    }
}

function Now(props: { s: Sorted; unread: boolean }) {
    const act = useItemActions(), { stuck, other, own, running, held, awake, asleep, trial, accounts, machines, bad } = props.s, n = stuck.length + other.length + bad.length
    return (
        <>
            {n ? (
                <Section title="要你管" note={n}>
                    <ul className="m-rows" aria-label="要你管的">
                        {bad.map((a) => <Row key={a.id} lead={<IconStuck />} title={`${a.label}要重新登录`} to={P.settingsOf('accounts')} end="去登录 ›" />)}
                        {stuck.map((x) => <Stuck key={x.id} row={x} act={act} />)}{other.map((e) => <Issue key={e.id} e={e} />)}
                    </ul>
                </Section>
            ) : null}
            {props.unread ? <p className="m-note">遗留问题没取到。</p> : null}
            {own.length ? <Section title="遗留问题" note={own.length}><Cut items={own} label="遗留问题" unit="条">{(e) => <Issue key={e.id} e={e} />}</Cut></Section> : null}
            <Things title="单独在做的" list={running} trial={trial} />
            <Things title="开着的员工" unit="位" list={awake} trial={trial} />
            <Things title="暂停的员工" unit="位" list={asleep} trial={trial} />
            <Things title="单独暂停的" list={held} trial={trial} />
            <Dangers />
            {machines.length || accounts.length ? (
                <Section title="机器和账号">
                    <Gear icon={IconMachine} label="在线的机器" items={machines.map((m) => ({ id: m.id, name: m.name, ok: m.online, title: `${m.online ? '在线' : '不在线'}${m.sessions ? `，开着 ${m.sessions} 个会话` : ''}` }))} />
                    <Gear icon={IconMe} label="能用的账号" items={accounts.map((a) => ({ id: a.id, name: a.label, ok: a.state === 'ok', title: a.state === 'quota' && a.resetsAt ? `${ACCOUNT.quota}，${clock(a.resetsAt)} 恢复` : ACCOUNT[a.state] }))} />
                </Section>
            ) : null}
            {act.node}
        </>
    )
}

function commonReason(held: RunTreeItem[]): string | undefined {
    const n = new Map<string, number>()
    for (const t of held) if (t.pauseReason) n.set(t.pauseReason, (n.get(t.pauseReason) ?? 0) + 1)
    const top = [...n].sort((a, b) => b[1] - a[1])[0]
    return top && top[1] > held.length / 2 ? top[0] : undefined
}

const SHORT: Record<string, string> = { trial: '试用期，等你放开', draft: '先记下的', migrated: '从旧系统搬来的', user: '你让它们停的' }

/** One reason for most of the stopped ones is said once, in the heading; a line then says only a different one. */
function Things(props: { title: string; unit?: string; list: RunTreeItem[]; trial: Set<string> }) {
    const main = commonReason(props.list), why = main ? SHORT[main] : ''
    if (!props.list.length) return null
    return <Section title={props.title} note={why ? `${props.list.length}，${why}` : props.list.length}><Cut two items={props.list} label={props.title} unit={props.unit ?? '件'}>{(t) => <li key={t.itemId}><Thing t={t} main={main} trial={props.trial} /></li>}</Cut></Section>
}

/** One item. It opens in place on its conversations and helpers. */
function Thing(props: { t: RunTreeItem; main?: string; trial: Set<string> }) {
    const { t } = props, pause = usePauseItem(), go = useGo(), numbers = useNumbers(), name = useEmployeeMap().get(t.employeeId)?.name
    const turn = (paused: boolean) => pause.mutate([t.itemId, paused], { onSuccess: () => toast(paused ? '暂停了' : '接着做了', { label: '撤回', run: () => pause.mutate([t.itemId, !paused]) }) })
    // What is over stays out: an employee has hundreds of them, and they are on 事项 under 做完的.
    const open = t.kids.filter((k) => !k.over), rows = open.filter((k, n) => k.kind !== '定时' || open.findIndex((x) => x.kind === k.kind && x.text === k.text) === n), over = t.kids.length - open.length, helpers = open.filter((k) => k.kind !== '对话').length
    // An unknown reason comes as a raw code in 「」: it says nothing to a person.
    const now = !t.paused ? t.now : t.pauseReason === props.main ? '' : /[「“][a-z_]+[」”]/.test(t.now) ? '单独暂停的' : t.now.replace(/^(?:暂停|Paused)[：:]?\s*/, '')
    // On trial the hub says no to 继续 every time, so there is nothing to try again.
    const shut = (t.paused && (t.pauseReason === 'trial' || props.trial.has(t.employeeId))) || (pause.error as { code?: string } | null)?.code === 'paused'
    const title = t.resident && name ? name : t.title, own = t.resident ? numbers(t.employeeId).filter((x) => ['在做', inTwo('暂停', 'Paused'), '先记下'].includes(x.label)) : []
    const session = t.kids.find((k) => k.sessionId)?.sessionId
    const last = t.kids[0]?.last.replace(/^(?:最近：|Last: )/, '') ?? ''
    return (
        <Fold who={t.employeeId || null} state={t.paused ? 'off' : t.state} title={title} note={now} stats={t.resident ? own : helpers ? [{ icon: IconStaff, n: helpers, label: '帮手' }] : undefined} end={t.paused ? last : ''}>
            <Rows label={`${t.title}下面的对话和分身`}>
                {/* The runs of one schedule are one line, the newest. */}
                {rows.map((k) => <Row key={k.id} small title={k.text.trim()} stats={k.kind === '定时' && open.filter((x) => x.kind === k.kind && x.text === k.text).length > 1 ? [{ icon: IconRepeat, n: open.filter((x) => x.kind === k.kind && x.text === k.text).length, label: '开着几次' }] : undefined} note={k.error ?? `${k.kind}，${k.last.replace(/^(?:最近：|Last: )/, '最近一次 ')}`} end={k.paused ? inTwo('暂停', 'Paused') : k.time} />)}
            </Rows>
            {over ? <p className="m-note">{`另有 ${over} 条结束了，在事项的「做完的」里。`}</p> : null}
            <Links>
                <TextButton onClick={() => go(P.item(t.itemId))}>{t.resident ? '打开对话 ›' : '打开这件事 ›'}</TextButton>
                {session ? <TextButton onClick={() => go(P.tools(session))}>终端和文件 ›</TextButton> : null}
                {shut ? <span className="m-note m-links__say" role="status">试用期暂停，放开后再继续</span> : <TextButton onClick={() => turn(!t.paused)} disabled={pause.isPending}>{t.paused ? '继续' : '暂停'}</TextButton>}
            </Links>
            {pause.isError && !shut ? <Fail what="没改成" error={pause.error} onRetry={() => turn(!t.paused)} /> : null}
        </Fold>
    )
}

/** A problem on one line. It opens on its whole text; 知道了 takes it away. */
function Issue(props: { e: InboxEntry }) {
    const { e } = props, dismiss = useDismissInbox(), undo = useUndoDecision(), go = useGo(), [open, setOpen] = useState(false)
    const old = OPEN_ISSUE.exec(e.say), days = old?.[1] ?? old?.[2], title = old ? e.say.slice(old[0].length) : e.say
    const detail = (e.detail ?? []).join('，').replace(OPEN_ISSUE, '') || e.ctx, who = useEmployeeMap().get(e.employeeId ?? '')?.name
    const done = () => dismiss.mutate([e.id], { onSuccess: () => { setOpen(false); toast('知道了，不再提', { label: '撤回', run: () => undo.mutate([e.id]) }) } })
    const failed = dismiss.isError ? <Fail what="没标上" error={dismiss.error} onRetry={done} /> : null
    return (
        <>
            <ControlRow title={title} note={addsTo(title, detail)} onOpen={() => setOpen(true)} end={<><span className="m-note">{old ? `${days} 天` : e.when}</span>{e.release ? <span className="m-release"><Release line={e.release} who={e.employeeId} /></span> : null}<IconButton label={`知道了：${title}`} onClick={done} disabled={dismiss.isPending}><IconCheck /></IconButton></>}>{open ? null : failed}</ControlRow>
            {open ? (
                <Sheet title={old ? '遗留问题' : '出了问题'} onClose={() => setOpen(false)} foot={<>{e.release ? <Release line={e.release} who={e.employeeId} /> : null}{e.to ? <Button onClick={() => go(e.to!)}>打开这件事</Button> : null}<Button kind="primary" onClick={done} busy={dismiss.isPending}>知道了</Button></>}>
                    <p>{title}</p>{addsTo(title, detail) ? <p className="m-soft">{detail}</p> : null}{who || old ? <p className="m-note">{[who, old ? `${days} 天没人再提` : ''].filter(Boolean).join('，')}</p> : null}{failed}
                </Sheet>
            ) : null}
        </>
    )
}

/** 危险命令 that were run. It is a record: nothing to press, a row opens where it was run. */
function Dangers() {
    const q = useDangers(), items = useItems().data?.items ?? [], people = useEmployeeMap()
    if (q.isError) return <p className="m-note">危险命令的记录没取到。</p>
    if (!q.data?.length) return null
    return (
        <Section title="危险命令" note={`最近 ${q.data.length} 条，只作记录`}>
            <Cut items={q.data} label="危险命令" unit="条">{(d) => { const name = people.get(d.employeeId ?? '')?.name; return <Row key={d.id} small who={d.employeeId} title={d.what} note={items.find((i) => i.id === d.item)?.title ?? (name ? `${name}的对话` : undefined)} end={d.times ? `${d.times} 次，${d.when}` : d.when} to={d.item ? P.item(d.item) : undefined} /> }}</Cut>
        </Section>
    )
}

const clock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const ACCOUNT = { ok: '能用', quota: '额度用完了', auth_failed: '登录失效，要重新登录', unknown: '还不知道能不能用' }

/** What happened last. The same line shows once, at its newest time, with how many times: a machine that comes and goes does not fill the list. */
function Recent() {
    const q = useOpsEvents(30)
    return (
        <Section title="最近动静">
            <Load q={q} what="最近动静" rows={3}>{(d) => {
                const rows: { id: number; text: string; when: string; n: number }[] = []
                for (const e of d.items) { const same = rows.find((x) => x.text === e.text); if (same) same.n++; else rows.push({ id: e.id, text: e.text, when: e.when, n: 1 }) }
                return rows.length ? <Cut items={rows} label="最近动静" unit="条">{(e) => <Row key={e.id} small title={spaced(e.text)} end={`${e.n > 1 ? `${e.n} 次，` : ''}${e.when}`} />}</Cut> : <Empty title="还没有动静" />
            }}</Load>
        </Section>
    )
}
