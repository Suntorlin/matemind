import { fromHub, tell } from '@/i18n/runtime'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { hubSays } from '@/lib/claudeAccounts'
import type { CleanupView } from '@/types/api'
import { Button, Fail, Load, P, Pick, Row, Rows, Section, SetLine, Sheet, Switch, TextButton, toast } from '../kit'

const KEY = ['cleanup'], DAYS = [14, 30, 60, 90, 180]
const refused = (e: unknown) => { throw new Error(tell(fromHub(hubSays(e).message))) }
const day = (at: number) => new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
/** With the year when it is not this one. */
const dayOnce = (at: number) => new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', ...(new Date(at).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)

/** 临时报告的附件: what is due, what waits in the trash, and the switch. Off, a list is made each day and nothing moves. */
export function Cleanup(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient(), [open, setOpen] = useState<'due' | 'aside' | null>(null), [asking, setAsking] = useState(false)
    const q = useQuery({ queryKey: KEY, queryFn: () => api.getCleanup().catch(refused), retry: false, refetchInterval: (x) => (x.state.data?.cleanup.running ? 2_000 : false) })
    const put = (r: { cleanup: CleanupView }) => { qc.setQueryData(KEY, r) }
    const save = useMutation({ networkMode: 'always', mutationFn: (p: { on?: boolean; days?: number }) => api.updateCleanup(p).catch(refused), onSuccess: (r) => { put(r); setAsking(false) } })
    const again = useMutation({ networkMode: 'always', mutationFn: () => api.listCleanup().catch(refused), onSuccess: put })
    const back = useMutation({ networkMode: 'always', mutationFn: (which: { all: true } | { reports: string[] }) => api.restoreCleaned(which).catch(refused), onSuccess: (r) => { put(r); toast(`放回了 ${r.files} 个文件，以后不再清理`) } })
    const turn = (x: 'due' | 'aside') => setOpen(open === x ? null : x)
    return (
        <Section title="临时报告的附件" end={<TextButton disabled={!q.data || q.data.cleanup.running || again.isPending} onClick={() => again.mutate()}>{q.data?.cleanup.running ? '在找' : '重新找一遍'}</TextButton>}>
            <Load q={q} what="清理" rows={4}>{({ cleanup: c }) => (
                <>
                    <Rows label="临时报告的附件">
                        <SetLine title="自动清理" note={c.on ? '先进回收区，7 天后删掉，正文不动' : '关着，每天只列出来，不动文件'}><Switch on={c.on} off="关着" label="自动清理临时报告的附件" busy={save.isPending || (!c.on && (c.last?.days !== c.days || c.last.moved || (c.last.since ?? null) !== c.since))} onChange={(on) => (on ? setAsking(true) : save.mutate({ on }))} /></SetLine>
                        <SetLine title="多久没动就清理" note="没标交接、没进过画廊、你没答过题的报告"><Pick label="多久没动就清理" value={String(c.days)} options={[...new Set([...DAYS, c.days])].sort((a, b) => a - b).map((d) => ({ value: String(d), label: `${d} 天` }))} onPick={(d) => save.mutate({ days: Number(d) })} /></SetLine>
                        {c.fail && !c.running ? <SetLine title="最近一次没做成" note={fromHub(c.fail.message)} warn /> : null}
                        {c.last?.files && !c.last.moved ? <SetLine title="到期的" note={`${c.last.reports.toLocaleString()} 份报告，${c.last.files.toLocaleString()} 个文件`} label="到期的报告" open={open === 'due'} onOpen={c.due.length ? () => turn('due') : undefined} panel={
                            <>
                                <Rows label="到期的报告">{c.due.map((r) => <Row key={r.report} title={r.title || '没有标题'} note={`${r.files.toLocaleString()} 个，${day(r.updatedAt)} 改的`} to={P.report(r.report)} end={size(r.bytes)} />)}</Rows>
                                {c.last.reports > c.due.length ? <p className="m-note">{`只列最大的 ${c.due.length} 份`}</p> : null}
                            </>
                        }>{size(c.last.bytes)}</SetLine> : null}
                        {c.aside.files ? <SetLine title="回收区" note={`${c.aside.files.toLocaleString()} 个文件`} label="回收区里的报告" open={open === 'aside'} onOpen={() => turn('aside')} panel={
                            <>
                                <Rows label="回收区里的报告">{c.aside.reports.map((r) => <SetLine key={r.report} title={r.title || '没有标题'} note={`${r.files.toLocaleString()} 个，${size(r.bytes)}，${day(r.goesAt)} 删掉`}><TextButton label={`恢复：${r.title}`} disabled={back.isPending} onClick={() => back.mutate({ reports: [r.report] })}>恢复</TextButton></SetLine>)}</Rows>
                                <TextButton disabled={back.isPending} onClick={() => back.mutate({ all: true })}>全部恢复</TextButton>
                            </>
                        }>{size(c.aside.bytes)}</SetLine> : null}
                    </Rows>
                    {c.since !== null ? <p className="m-note">{`${dayOnce(c.since)} 以前的报告不清理`}</p> : null}
                    {save.isError && !asking ? <Fail what="没改成" error={save.error} /> : again.isError ? <Fail what="没开始" error={again.error} /> : back.isError ? <Fail what="没恢复" error={back.error} /> : null}
                    {asking && c.last ? (
                        <Sheet title="打开自动清理？" onClose={() => { setAsking(false); save.reset() }} foot={<><Button kind="ghost" onClick={() => { setAsking(false); save.reset() }}>先不开</Button><Button kind="primary" busy={save.isPending} onClick={() => save.mutate({ on: true })}>打开</Button></>}>
                            <p>{`下次清理会把 ${c.last.files.toLocaleString()} 个文件（${size(c.last.bytes)}）移进回收区。7 天里能恢复，之后就删掉了，找不回来。报告的正文和网页都留着。`}</p>
                            {save.isError ? <Fail what="没打开" error={save.error} /> : null}
                        </Sheet>
                    ) : null}
                </>
            )}</Load>
        </Section>
    )
}
