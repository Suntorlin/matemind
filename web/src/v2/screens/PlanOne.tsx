import { useState } from 'react'
import { useRunPlan } from '../api/hooks'
import type { Plan, PlanGroup, PlanPart, PlanRun } from '../api/desk'
import type { Attachment } from '../api/model'
import { Avatar, Body, Button, Carries, Fail, FullScreen, IconClip, Pick, Said, Stat, TextButton, Xiaoha, clearToast, useStaffChoices } from '../kit'

/**
 * A message that is one thing (plan.whole): the words as they were written, who gets them, and the start. It opens only when something is
 * asked first: a rule, or a finished thing it may go on with. Nothing starts before the button.
 */
export function PlanOne(props: { plan: Plan; attachments: Attachment[]; onExit: (left: number) => void; onKeep: (parts: PlanPart[], groups: PlanGroup[]) => void; onDone: (parts: PlanPart[], r: PlanRun, groups: PlanGroup[]) => void }) {
    const [p, setPart] = useState(() => props.plan.parts.find((x) => x.kind !== 'ack')!), [error, setError] = useState<unknown>(null)
    const run = useRunPlan(), staff = useStaffChoices(), carry = p.carry ?? []
    // Leaving loses nothing: the same words sent again open it as it was left.
    const change = (patch: Partial<PlanPart>) => { const now = { ...p, ...patch }; setPart(now); props.onKeep([now], []) }
    const start = async () => {
        if (run.isPending) return
        clearToast(); setError(null); props.onKeep([p], [])
        try {
            const r = await run.mutateAsync([[p], props.attachments])
            if (r.failed[0]) throw new Error(r.failed[0].message)
            props.onDone([p], r, [])
        } catch (e) { setError(e) }
    }
    const old = p.lineId ? (p.lineId === p.past?.lineId ? `重启「${p.lineTitle ?? '那件'}」，在原来的对话里接着做` : `并进「${p.lineTitle ?? '手上那件'}」，不另开`) : null
    const to = p.kind === 'rule' ? <><Avatar id={null} size={24} /><span>{p.reason || '记成规矩'}</span></>
        : p.kind === 'question' ? <><Xiaoha size={24} /><span>小哈来答，答案会出现在事项里</span></>
        // Somebody else starts it fresh: the older work stays with the one who has it.
        : <><Avatar id={p.employeeId} state="busy" size={24} /><Pick label="交给谁" value={p.employeeId ?? ''} show={p.employeeId ? undefined : '主管'} options={staff} onPick={(employeeId) => change({ employeeId, reason: '你指定的', lineId: null })} />
            <span className="m-note">{old ?? p.reason}</span>{old ? <TextButton onClick={() => change({ lineId: null, reason: '另开一件' })}>另开</TextButton> : null}</>
    return (
        <FullScreen title="交代这件事" onExit={() => props.onExit(1)} center={<Stat icon={IconClip} n={props.attachments.length} label="附件" />}
            end={<Button small kind="primary" onClick={() => void start()} busy={run.isPending}>{p.kind === 'rule' ? '记下' : p.kind === 'question' ? '问小哈' : '开始'}</Button>}>
            <div className="m-plan"><Body>
                {error ? <Fail what={p.kind === 'rule' ? '没记下' : '没开始'} error={error} onRetry={() => void start()} /> : null}
                <div className="m-plan1">
                    <Said segments={props.plan.segments.map((text) => ({ text }))} />
                    <div className="m-plan1__to">{to}</div>
                    {p.kind === 'do' ? <Carries past={p.past && !p.lineId ? { title: p.past.title, onGoOn: () => change({ lineId: p.past!.lineId, lineTitle: p.past!.title, employeeId: p.past!.employeeId, reason: '接着做完的那件' }) } : undefined}
                        options={(p.related ?? []).filter((r) => r.lineId !== p.lineId).map((r) => ({ id: r.lineId, title: r.title, on: carry.includes(r.lineId) }))} onFlip={(id) => change({ carry: carry.includes(id) ? carry.filter((x) => x !== id) : [...carry, id] })} /> : null}
                </div>
            </Body></div>
        </FullScreen>
    )
}
