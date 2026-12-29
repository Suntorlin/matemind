import { inTwo } from '@/i18n/runtime'
import { useEffect, useRef, useState } from 'react'
import { nextTiming } from '@matemind/protocol/schedules'
import { useCreateSchedule, useEmployeeTimezone, useEmployees, useSchedules } from '../api/hooks'
import type { Schedule, ScheduleDraft } from '../api/model'
import { localZone, nextWords, otherClock, readRequest, zoneName } from '../api/scheduleTime'
import { Avatar, BarHead, Body, Button, ControlRow, Cut, Empty, Fail, Fold, IconClock, IconPause, IconRepeat, KV, ListRow, Load, PlanEnd, PlanWrite, P, Page, Pick, REPORT_CHOICES, ReportMark, Rows, SearchBox, Section, Sheet, Switch, TextButton, toast, useAttachments, useEmployeeMap, useGo, useStaffChoices, type StatOf } from '../kit'
import { usePicked } from './ItemList'
import { ScheduleDetail, When } from './ScheduleDetail'
import { useRowMenu } from './itemActions'
import { HELD, ScheduleBatch, canTurn, isBlank, useScheduleActions, type ScheduleActions } from './scheduleActions'

const SEARCH_FROM = 12, NOBODY = '-', NONE: Schedule[] = []

/** On, off and expired. 定时 and 我 both show these, so the numbers cannot differ. */
export function scheduleStats(all: Schedule[]): StatOf[] {
    const live = all.filter((s) => !s.past), on = live.filter((s) => !s.paused).length
    return [{ icon: IconRepeat, n: on, label: live.some((s) => s.held) ? '打开了，放开后才做' : '开着' }, { icon: IconPause, n: live.length - on, label: inTwo('暂停', 'Paused') }, { icon: IconClock, n: all.length - live.length, label: '过期了' }]
}

/** Said once for the whole page. A few people may be left out of the trial. */
const standstill = (all: Schedule[]) => { const held = all.filter((s) => s.held).length; return !held ? undefined : held === all.length ? '试用期，全部先暂停' : `试用期，${held} 个先暂停` }

/** 定时: what was just made, what failed, what runs today, then the rest by kind. Expired ones stay folded at the end. open: the one the address names. */
export function SchedulesPage(props: { open?: string }) {
    const q = useSchedules(), go = useGo(), all = q.data?.schedules ?? NONE
    const [adding, setAdding] = useState(false), [made, setMade] = useState<string | null>(null)
    // The open one stands in the address: back from one of its runs comes back to it.
    const show = (id: string | null) => go(id ? P.schedule(id) : P.schedules, true)
    const deleted = useRef<string[]>([]), picked = usePicked(), act = useScheduleActions({ open: props.open, onOpen: (s) => show(s.id), onSelect: picked.start, onDelete: (ids) => { deleted.current = ids }, onLeave: (ids) => { picked.stop(); if (props.open && ids.includes(props.open)) show(null) } })
    const menu = useRowMenu(all, act.open), shown = all.find((s) => s.id === props.open), fresh = all.find((s) => s.id === made)
    // An old link. Read after the page opened, so one that was just made elsewhere is not called gone.
    const gone = !!props.open && !shown && q.isFetchedAfterMount && !q.isError && !deleted.current.includes(props.open)
    const created = (s: Schedule) => { setMade(s.id); setAdding(false); if (s.paused) toast('建好了，先暂停着', { label: '现在打开', run: () => act.turn([s], true) }); else toast('建好了') }
    return (
        <Page nav="me" title="定时" detail>
            <Body>
                {all.length ? <div {...menu}><Lists all={all} fresh={fresh} act={act} picked={picked} onOpen={show} onNew={() => setAdding(true)} /></div> : (
                    <>
                        <BarHead back={{ label: '我' }} title="定时" end={<Button onClick={() => setAdding(true)}>新建</Button>} />
                        <Load q={q} what="定时">{() => <Empty title="还没有定时">点新建，用一句话说清谁在什么时候做什么。</Empty>}</Load>
                    </>
                )}
                <ScheduleBatch picked={picked} all={all} act={act} />
            </Body>
            {shown ? <ScheduleDetail key={shown.id} s={shown} act={act} onClose={() => show(null)} /> : null}
            {gone ? <Sheet title="这个定时不在了" onClose={() => show(null)} foot={<Button kind="primary" onClick={() => show(null)}>知道了</Button>}><p>这个定时已经删掉了，或者网址不对。以前做过的事和报告都留着。</p></Sheet> : null}
            {adding ? <NewSheet held={!!q.data?.held} onMade={created} onClose={() => setAdding(false)} /> : null}
            {act.node}
        </Page>
    )
}

type Picked = ReturnType<typeof usePicked>

function Lists(props: { all: Schedule[]; fresh?: Schedule; act: ScheduleActions; picked: Picked; onOpen: (id: string) => void; onNew: () => void }) {
    const { all, fresh, act, picked, onOpen } = props, names = useEmployeeMap(), still = standstill(all)
    const [who, setWho] = useState(''), [text, setText] = useState('')
    const nameOf = (s: Schedule) => names.get(s.employeeId)?.name ?? ''
    const word = text.trim().toLowerCase()
    const list = all.filter((s) => s.id !== fresh?.id && (!who || (names.has(s.employeeId) ? s.employeeId === who : who === NOBODY)) && (!word || `${s.what}${nameOf(s)}${s.when}${s.prompt ?? ''}`.toLowerCase().includes(word)))
    // One that runs only once is over when it failed: it still needs the user, so it is not folded away.
    const failed = list.filter((s) => s.state === 'stuck' && (!s.paused || s.kind === 'once'))
    const past = list.filter((s) => s.past && !failed.includes(s)), live = list.filter((s) => !s.past && !failed.includes(s)), today = live.filter((s) => !s.paused && s.section === 'today')
    // The rest by what they are; the switch says whether one is on. The ones that are on come first.
    const rest = live.filter((s) => !today.includes(s)).sort((a, b) => Number(a.paused) - Number(b.paused))
    const groups: [title: string, rows: Schedule[]][] = [
        ['上次没做成', failed], ['今天', today], ['每天每周的', rest.filter((s) => (s.kind ?? 'repeat') === 'repeat')], ['只做一次的', rest.filter((s) => s.kind === 'once')], ['不定时的', rest.filter((s) => s.kind === 'manual')],
    ]
    const unset = all.filter((s) => !s.past && s.reports === false && !s.reportsChosen).length
    const people = [...new Set(all.map((s) => s.employeeId))].filter((id) => names.has(id)), orphans = names.size ? all.filter((s) => !names.has(s.employeeId)).length : 0
    const row = (s: Schedule) => (picked.on ? <ListRow key={s.id} title={s.what} end={s.when.split('，')[0]} to={P.schedule(s.id)} picked={picked.ids.has(s.id)} onPick={() => picked.flip(s.id)} /> : <Line key={s.id} s={s} act={act} fresh={s.id === fresh?.id} onOpen={() => onOpen(s.id)} />)
    const lines = (rows: Schedule[], label: string) => <Cut two items={rows} all={!!word || picked.on} label={label} unit="个">{row}</Cut>
    const tick = (rows: Schedule[]) => (picked.on ? <TextButton onClick={() => picked.all(rows)}>{rows.every((s) => picked.ids.has(s.id)) ? '都不选' : '全选'}</TextButton> : undefined)
    return (
        <>
            <BarHead back={{ label: '我' }} title="定时" stats={scheduleStats(all)} note={still ? <span className="m-still">{still}</span> : undefined} end={<Button onClick={props.onNew}>新建</Button>}>
                {all.length > SEARCH_FROM ? <SearchBox value={text} onChange={setText} placeholder="找一个定时" /> : null}
                {people.length > 1 ? <Pick look="pill" label="员工" value={who} onPick={setWho} options={[{ value: '', label: '所有员工' }, ...people.map((id) => ({ value: id, label: names.get(id)!.name, sub: `${all.filter((s) => s.employeeId === id).length} 个`, lead: <Avatar id={id} state="done" size={28} /> })), ...(orphans ? [{ value: NOBODY, label: '没指定员工', sub: `${orphans} 个` }] : [])]} /> : null}
            </BarHead>
            {unset ? <p className="m-note">{unset} 个还没选要不要汇报，先照旧：结果在「昨晚」和运行记录里，出问题或要你处理才进收件箱。</p> : null}
            {fresh ? <Section title="刚建的"><Rows label="刚建的">{row(fresh)}</Rows></Section> : null}
            {list.length || !(word || who) ? null : <Empty title={word ? `没有找到「${text.trim()}」` : '这位员工没有定时'} />}
            {groups.map(([title, rows]) => (rows.length ? <Section key={title} title={title} note={rows.length} end={tick(rows)}>{lines(rows, title)}</Section> : null))}
            {past.length ? <Fold key={word ? 'found' : 'rest'} title="过期的" note={past.length} open={!!word}>{picked.on ? tick(past) : null}{lines(past, '过期的')}</Fold> : null}
        </>
    )
}

function Line(props: { s: Schedule; act: ScheduleActions; fresh?: boolean; onOpen: () => void }) {
    const { s, act } = props, known = useEmployeeMap().has(s.employeeId)
    return (
        <ControlRow id={s.id} who={known ? s.employeeId : null} state={s.state} quiet={s.past} fresh={props.fresh} title={s.what} flag={isBlank(s) && !s.past ? ['还没写要做什么', '没内容'] : undefined} note={[otherClock(s.timezone) && s.kind !== 'manual' ? zoneName(s.timezone!) : '', s.last === '还没做过' ? '' : s.last].filter(Boolean).join('，')} onOpen={props.onOpen} onMore={(from) => act.open(s, from)}
            value={<When s={s} act={act} />}
            end={<PlanEnd>{s.reports === undefined || s.past ? null : <ReportMark on={s.reports} unset={!s.reportsChosen} label={s.what} busy={act.turning} onFlip={() => act.report([s], !s.reports)} />}{canTurn(s) ? <Switch on={!s.paused} label={`${s.what}，${s.paused ? inTwo('暂停', 'Paused') : '开着'}`} busy={act.turning} onChange={(on) => act.turn([s], on)} /> : <span className="m-noswitch" />}</PlanEnd>} />
    )
}

/** What was written and not made yet. It is still there when the window opens again. */
let unmade = ''

/** The first line says when, who and what; more lines are more of what. Nothing is kept until the user says 建好. */
function NewSheet(props: { held: boolean; onMade: (s: Schedule) => void; onClose: () => void }) {
    const employees = useEmployees().data ?? [], staff = useStaffChoices(), create = useCreateSchedule(), files = useAttachments()
    const [reports, setReports] = useState(true), [text, setText] = useState(unmade), [picked, setPicked] = useState<string | null>(null)
    useEffect(() => { unmade = text }, [text])
    // Whose clock: the one of the employee who does it, as the hub decides it. Until somebody is picked, the one here.
    const id = picked ?? (text.trim() ? readRequest(text, employees).employeeId : null), name = employees.find((e) => e.id === id)?.name
    const tz = useEmployeeTimezone(name ? id : null), zone = tz.data ?? localZone()
    const got = text.trim() ? readRequest(text, employees, zone) : null, timing = got && !('error' in got.timing) ? got.timing : null
    const at = timing ? nextTiming(timing.cron, zone, Date.now()) : null
    const ready = !!(timing && got?.task && id && name && !tz.isLoading && files.ready.length === files.files.length)
    const save = () => {
        if (!ready) return
        // A try after a failure is the same request, so it cannot make two.
        const draft: ScheduleDraft = { text, employeeId: id, whoLine: `${name}：${got!.task.split('\n')[0]}`, whoSub: '', whenLine: timing!.words, whenSub: '', whereLine: '', whereSub: '', cron: timing!.cron, timezone: zone, prompt: got!.task, attachments: files.ready, reports }
        create.mutate([draft], { onSuccess: (s) => { unmade = ''; files.clear(); props.onMade(s) } })
    }
    const give = () => { unmade = ''; setText(''); props.onClose() }
    return (
        <Sheet title="新建定时" onClose={props.onClose} foot={<><Button kind="ghost" onClick={give}>不建了</Button><Button kind="primary" disabled={!ready} busy={create.isPending} onClick={save}>建好</Button></>}>
            <PlanWrite label="第一行说清：什么时候，谁，做什么。细节可以接着写" value={text} onChange={setText} placeholder="每天早上 9 点让橱窗编辑看昨天的数据" files={files} />
            {got ? (
                <KV items={[
                    ['什么时候', timing ? `${timing.words}，${zoneName(zone)}` : 'error' in got.timing ? got.timing.error : ''],
                    ...(at ? [['第一次', props.held ? HELD : `${nextWords(at, zone)}，打开后才做`] as [string, string]] : []),
                    ['谁', <Pick key="who" label="谁来做" value={id ?? ''} show={name ?? '选一位员工'} onPick={setPicked} options={staff} />],
                    ['做完后', <Pick key="report" label="做完后" value={reports ? 'yes' : 'no'} options={REPORT_CHOICES} onPick={(v) => setReports(v === 'yes')} />],
                    ['做什么', got.task ? `${got.task.split('\n')[0]}${got.task.includes('\n') ? `，还有 ${got.task.split('\n').filter((l) => l.trim()).length - 1} 行` : ''}` : '还没写'],
                ]} />
            ) : null}
            {create.isError ? <Fail what="没建上" error={create.error} onRetry={save} /> : null}
        </Sheet>
    )
}
