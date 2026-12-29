import { inTwo } from '@/i18n/runtime'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useScheduleRuns } from '../api/hooks'
import { RUNS_MAX } from '../api/scheduleRuns'
import type { Schedule, ScheduleChange, ScheduleRun } from '../api/model'
import { SourceError, tooLong } from '../api/source'
import { readTiming, zoneChoices, zoneName } from '../api/scheduleTime'
import { Button, Cut, Fail, IconButton, IconDone, IconMore, IconPause, IconRun, IconStuck, Fold, InlineEdit, KV, Load, PlanText, Pick, PlanFiles, PlanHead, PlanTime, REPORT_CHOICES, RunRow, Section, Sheet, Switch, plain, saysNo, toast, useEmployeeMap, useStaffChoices, why } from '../kit'
import { HELD, canTurn, type ScheduleActions } from './scheduleActions'

/** The time, edited where it stands: write 「每周一早上 9 点」 or 「12-25 18:00」, Enter saves. What was read shows in the toast. */
export function When(props: { s: Schedule; act: ScheduleActions; zone?: boolean }) {
    const { s, act } = props, [bad, setBad] = useState('')
    const put = (c: ScheduleChange, done: string) => act.change(s, c, done).then(() => setBad(''), (e) => setBad(`时间没改成：${why(e)}`))
    const set = (text: string) => {
        const t = readTiming(text, s.timezone)
        if ('error' in t) return setBad(t.error)
        void put({ cron: t.cron }, `改成${/^\d/.test(t.words) ? ' ' : ''}${t.words} 了`)
    }
    const said = bad ? <p className="m-note" role="alert">{bad}</p> : null
    if (!props.zone) return <><InlineEdit value={s.when} label={`${s.what}，什么时候做`} onSave={set} />{said}</>
    return (
        <PlanTime>
            <InlineEdit value={s.when} label="什么时候做" onSave={set} />
            {s.timezone && s.kind !== 'manual' ? <Pick label="哪里的时间" value={s.timezone} options={zoneChoices(s.timezone).map((z) => ({ value: z, label: zoneName(z) }))} onPick={(timezone) => void put({ timezone }, `改成${zoneName(timezone)}了`)} /> : null}
            {said}
        </PlanTime>
    )
}

/** Why there is no next run, or when it is. */
function nextLine(s: Schedule): string {
    if (s.past) return '时间过了。换一个时间，再打开'
    if (s.kind === 'manual') return s.held ? '不会自己做，试用期也都先不做。写一个时间，放开后按时间做' : '不会自己做。写一个时间，或者点「现在做一次」'
    if (s.held) return s.paused ? '暂停着。试用期都先不做，打开了也要等放开后才开始' : HELD
    if (s.paused) return '暂停着，打开后才排'
    return `${s.next}${s.kind === 'once' ? '，只做这一次' : ''}`
}

const NAME_MAX = 120
/** Another page changed the same part since. */
const clash = (e: unknown) => (e as { code?: string } | null)?.code === 'conflict'

/** One schedule, opened: every value is changed where it stands. Below it, what the last runs came to. */
export function ScheduleDetail(props: { s: Schedule; act: ScheduleActions; onClose: () => void }) {
    const { s, act } = props, staff = useStaffChoices(), who = useEmployeeMap().get(s.employeeId), [error, setError] = useState<{ what: string; e: unknown; again?: () => void } | null>(null)
    // 「还是改成我写的」 starts from what is there by then, and a save can end after the window was shut.
    const now = useRef(s), here = useRef(false)
    now.current = s
    useEffect(() => { here.current = true; return () => { here.current = false } }, [])
    const put = (c: ScheduleChange, done: string) => { setError(null); void act.change(now.current, c, done).catch((e) => setError({ what: '没改成', e, again: saysNo(e) && !clash(e) ? undefined : () => put(c, done) })) }
    const rename = (name: string) => (name.length > NAME_MAX ? setError({ what: '名字没改成', e: new SourceError(tooLong(NAME_MAX, name.length), 'invalid_input') }) : put({ name }, '名字改好了'))
    const write = (prompt: string) => act.change(now.current, { prompt: prompt + (s.filesText ?? '') }, '内容改好了').catch((e) => { if (!here.current) toast(`「${plain(s.what, 16)}」没存：${why(e)}。你写的还留着`, { label: '去看', run: () => act.show(s) }); throw e })
    const start = () => { setError(null); act.runNow(s).then(props.onClose, (e) => setError({ what: '没开始', e, again: saysNo(e) ? undefined : start })) }
    return (
        <Sheet title={s.what} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>关上</Button>{s.held ? null : <Button kind="primary" busy={act.starting} onClick={start}>现在做一次</Button>}</>}
            head={<PlanHead end={<>{canTurn(s) ? <Switch on={!s.paused} label={s.paused ? inTwo('暂停', 'Paused') : '开着'} busy={act.turning} onChange={(on) => act.turn([s], on)} /> : null}<IconButton label="更多" onClick={(e) => act.open(s, e.currentTarget)}><IconMore /></IconButton></>}><InlineEdit wrap value={s.what} label="名字" onSave={rename} /></PlanHead>}>
            <KV items={[
                ['谁', <Pick key="who" label="谁来做" value={s.employeeId} show={who?.name ?? '没指定员工'} options={staff} onPick={(id) => put({ employeeId: id }, `交给${staff.find((x) => x.value === id)?.label ?? inTwo('员工', 'the employee')}了`)} />],
                ['什么时候', <When key="when" s={s} act={act} zone />],
                ['下一次', nextLine(s)],
                ...(s.reports === undefined ? [] : [['做完后', <Pick key="report" label="做完后" value={s.reports ? 'yes' : s.reportsChosen ? 'no' : ''} show={s.reports ? '要汇报' : s.reportsChosen ? '不用汇报' : '还没选，照旧'} options={REPORT_CHOICES} onPick={(v) => act.report([s], v === 'yes')} />] as [string, ReactNode]]),
                ...(s.targetLineId ? [['在哪做', '它的主对话里'] as [string, string]] : []),
            ]} />
            {error ? <Fail what={error.what} error={error.e} onRetry={error.again} again={clash(error.e) ? '还是改成我的' : undefined} /> : null}
            <Section title="要做什么">
                <PlanText label="要做什么" value={s.prompt ?? ''} placeholder="还没写。写清要做什么，可以写很多行" keep={`matemind.schedule.${s.id}`} onSave={write} />
                {s.files?.length ? <PlanFiles files={s.files} /> : null}
            </Section>
            <Runs id={s.id} />
        </Sheet>
    )
}

const ICON = { busy: <IconRun />, done: <IconDone />, stuck: <IconStuck />, skipped: <IconPause /> }

const Run = (props: { r: ScheduleRun }) => { const { r } = props; return <RunRow icon={ICON[r.state]} when={r.when} note={r.summary ? `${r.words}：${r.summary}` : r.words} end={r.byHand ? '你点的' : ''} to={r.to} /> }

/** Fewer than this in a row stand each on a line of their own. */
const FINE_FROM = 3
/** Newest first. The ones that went well, one after the other, are one part: nothing in them needs a look. */
export function runParts(list: ScheduleRun[]): ScheduleRun[][] {
    const out: ScheduleRun[][] = []
    for (const r of list) { const last = out.at(-1); if (r.fine && last?.[0]!.fine) last.push(r); else out.push([r]) }
    return out.flatMap((p) => (p.length < FINE_FROM ? p.map((r) => [r]) : [p]))
}

/** The newest runs: when, and what came of each. A click opens the item or the report. */
function Runs(props: { id: string }) {
    const q = useScheduleRuns(props.id)
    return (
        <Section title="做过的" note={q.data?.length === RUNS_MAX ? `最近 ${RUNS_MAX} 次` : q.data?.length || undefined}>
            <Load q={q} what="做过的" rows={2}>{(list) => (list.length
                ? <Cut items={runParts(list)} label="做过的" unit="行">{(p) => (p.length < FINE_FROM ? <Run key={p[0]!.id} r={p[0]!} />
                    : <li key={p.at(-1)!.id}><Fold lead={ICON.done} title={`连续 ${p.length} 次正常`} note={p[0]!.summary ? `最近一次：${p[0]!.summary}` : undefined} end={`${p.at(-1)!.when} 起`}><Cut items={p} label={`连续 ${p.length} 次正常`} unit="次">{(r) => <Run key={r.id} r={r} />}</Cut></Fold></li>)}</Cut>
                : <p className="m-note">还没做过。</p>)}</Load>
        </Section>
    )
}
