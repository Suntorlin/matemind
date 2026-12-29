import { inTwo } from '@/i18n/runtime'
import { useState } from 'react'
import { useEmployees, useOverview } from '../api/hooks'
import type { Overview } from '../api/desk'
import type { Employee } from '../api/model'
import { BarHead, Board, Body, CountLinks, Faces, IconAsk, IconClock, IconDone, IconFile, IconMemory, IconNote, IconPause, IconRun, IconStuck, Load, LoadTable, P, Page, PairColumns, keepLook, readLook, Row, Rows, Section, useEmployeeName, useGo, type LoadCol } from '../kit'

type Counts = Omit<Overview['employees'][number], 'employeeId'>
type Person = Counts & { id: string; name: string; load: number }
const NONE: Counts = { asks: 0, running: 0, held: 0, noted: 0, stuck: 0, given: 0, delivered: 0, memories: 0, lastAt: null }
const COLS: (LoadCol & { key: keyof Counts })[] = [
    { key: 'asks', label: '要你定', icon: IconAsk, tone: 'wait' }, { key: 'running', label: '在做', icon: IconRun }, { key: 'held', label: inTwo('暂停', 'Paused'), icon: IconPause }, { key: 'noted', label: '先记下', icon: IconNote },
    { key: 'stuck', label: '卡住', icon: IconStuck, tone: 'wait' }, { key: 'delivered', label: '7 天交付', icon: IconDone }, { key: 'memories', label: '记忆', icon: IconMemory },
]

/** 5 分钟, 2 小时, 3 天. */
function ago(ms: number): string {
    const m = Math.floor(Math.max(0, ms) / 60_000)
    return m < 1 ? '1 分钟' : m < 60 ? `${m} 分钟` : m < 1440 ? `${Math.floor(m / 60)} 小时` : `${Math.floor(m / 1440)} 天`
}

/** The team's totals. 我 shows the same ones. */
export function totals(o: Overview): Omit<Counts, 'lastAt' | 'memories'> {
    const sum = (k: 'asks' | 'running' | 'held' | 'noted' | 'stuck' | 'given' | 'delivered') => o.employees.reduce((n, e) => n + (e[k] ?? 0), 0)
    return { asks: sum('asks'), running: sum('running'), held: sum('held'), noted: sum('noted'), stuck: sum('stuck'), given: sum('given'), delivered: sum('delivered') }
}

/** 任务总览: the counts, the 7 days with the question that waits longest, and one line for every employee. */
export function OverviewPage() {
    const q = useOverview(), people = useEmployees({ states: true }), go = useGo()
    // As it was, after a look at one of them and back.
    const [sort, put] = useState(() => { const [key, way] = readLook('overview.sort')?.split(' ') ?? []; return key ? { key, down: way !== 'up' } : { key: 'asks', down: true } })
    const setSort = (s: { key: string; down: boolean }) => { keepLook('overview.sort', `${s.key} ${s.down ? 'down' : 'up'}`); put(s) }
    const o = q.data, t = o && totals(o)
    const by = (key: string) => setSort({ key, down: sort.key === key ? !sort.down : key !== 'name' })
    return (
        <Page nav="me" title="任务总览" detail>
            <Body>
                <BarHead back={{ label: '我' }} title="任务总览" counts={t ? <CountLinks label="现在" items={[
                        { icon: IconAsk, n: t.asks, label: '要你定', tone: 'wait', onClick: () => go(P.review()) },
                        { icon: IconRun, n: t.running, label: '在做', onClick: () => go(P.items) },
                        { icon: IconPause, n: t.held, label: inTwo('暂停', 'Paused'), onClick: () => go(P.items) },
                        { icon: IconNote, n: t.noted, label: '先记下', onClick: () => go(P.items) },
                        { icon: IconStuck, n: t.stuck, label: '卡住', tone: 'wait', onClick: () => go(P.runtime) },
                        { icon: IconFile, n: t.given ?? 0, label: '交给你看的', onClick: () => go(P.items) },
                        { icon: IconDone, n: t.delivered, label: '近 7 天交付', onClick: () => setSort({ key: 'delivered', down: true }) },
                    ]} /> : null} />
                <Load q={q} what="任务总览">{(d) => <Board side={<><Week o={d} /><Oldest o={d} /></>}><Team o={d} employees={people.data ?? []} sort={sort} onSort={by} /></Board>}</Load>
            </Body>
        </Page>
    )
}

function Week(props: { o: Overview }) {
    const { days, movedAt } = props.o, date = (t: number) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}` }
    // Up to the move the old system's items are here only when they were not finished, so 新派 is too low on those days.
    const moved = movedAt !== null && movedAt >= days[0].start ? date(movedAt) : null
    return <PairColumns title="近 7 天" names={['新派', '交付']} days={days.map((d, i) => ({ key: d.start, label: i === days.length - 1 ? '今天' : date(d.start), a: d.added, b: d.delivered }))}
        note={moved ? { text: `${moved} 以前的新派偏少`, more: `${moved} 从旧系统搬来时，只搬了没做完的事，做完的没有算进新派。交付都搬来了，按交付的时间算。` } : undefined} />
}

function Oldest(props: { o: Overview }) {
    const a = props.o.oldest, name = useEmployeeName(a?.employeeId)
    if (!a) return null
    return (
        <Section title="等最久的" note={`${ago(props.o.at - a.createdAt)}，${name}`}>
            <Rows label="等最久的"><Row who={a.employeeId} state="wait" title={a.question} end="›" to={P.review(a.id)} tall /></Rows>
        </Section>
    )
}

const when = (at: number | null, now: number) => (at === null ? '' : `${ago(now - at)}前`)

function Team(props: { o: Overview; employees: Employee[]; sort: { key: string; down: boolean }; onSort: (key: string) => void }) {
    const { o, employees, sort } = props, state = new Map(employees.map((e) => [e.id, e.state]))
    const of = new Map(o.employees.map((e) => [e.employeeId, e]))
    const all: Person[] = employees.map((e) => { const c = of.get(e.id) ?? NONE; return { ...c, id: e.id, name: e.name, load: c.asks + c.running + c.held + c.noted + c.stuck } })
    const idle = all.filter((p) => !p.load && !p.delivered && !p.memories), busy = all.filter((p) => !idle.includes(p))
    const value = (p: Person) => (sort.key === 'last' ? p.lastAt ?? 0 : p[sort.key as keyof Counts | 'load'] ?? 0)
    const rows = [...busy].sort((a, b) => (sort.key === 'name' ? b.name.localeCompare(a.name, 'zh') : value(b) - value(a)) * (sort.down ? 1 : -1) || b.load - a.load || b.delivered - a.delivered)
    // A count nobody has takes no column.
    const cols = COLS.filter((c) => rows.some((p) => p[c.key]))
    return (
        <>
            <LoadTable label="每位员工手上的事" first={`员工 ${all.length}`} cols={cols} last="最近" load="手上的事" sort={sort} onSort={props.onSort}
                rows={rows.map((p) => ({ id: p.id, name: p.name, to: P.person(p.id), state: state.get(p.id), cells: cols.map((c) => p[c.key] as number), last: when(p.lastAt, o.at), load: p.load }))} />
            {idle.length ? <Faces label="手上没事" people={idle.map((p) => ({ id: p.id, name: p.name, to: P.person(p.id) }))} /> : null}
        </>
    )
}
