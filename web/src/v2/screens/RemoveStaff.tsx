import { useState, type ReactNode } from 'react'
import { useEmployees, useLeaving, useRemoveEmployee } from '../api/hooks'
import type { Employee, Leaving } from '../api/model'
import { Button, Fail, Field, Form, KV, Load, Options, P, Pick, Sheet, plain, spaced, toast, useGo, useStaffChoices } from '../kit'

type How = 'hand' | 'close'
const HOW = [{ id: 'hand', label: '交给别人' }, { id: 'close', label: '一起关掉' }]

/** 删除员工: what happens to everything he has, the choice about his open work, and his name typed once. */
export function RemoveStaff(props: { e: Employee; onClose: () => void }) {
    const { e } = props, q = useLeaving(e.id), remove = useRemoveEmployee(), go = useGo()
    const people = useEmployees().data ?? [], staff = useStaffChoices().filter((s) => s.value !== e.id)
    const [how, setHow] = useState<How | null>(null), [picked, setPicked] = useState<string | null>(null), [typed, setTyped] = useState('')
    // Nobody picked: 主管 takes what belongs to nobody.
    const to = staff.find((s) => s.value === picked) ?? staff.find((s) => people.find((p) => p.id === s.value)?.position === 'supervisor') ?? staff[0]
    const busy = !!q.data && (q.data.items.length > 0 || q.data.schedules > 0)
    const ready = !!q.data && typed.trim() === e.name && (!busy || how === 'close' || (how === 'hand' && !!to))
    const yes = async () => {
        if (!ready || remove.isPending) return
        try {
            const r = await remove.mutateAsync([e.id, e.name, !busy ? null : how === 'hand' ? { to: 'hand', employeeId: to!.value } : { to: 'close' }])
            go(P.staff, true)
            toast(`${e.name}删除了${r.handed ? `，${r.handed} 件事交给了${to!.label}` : r.closed ? `，${r.closed} 件事关掉了` : ''}`)
        } catch { /* said in the window, which stays */ }
    }
    return (
        <Sheet title={spaced(`删除${e.name}？`)} onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>不删</Button><Button kind="primary" busy={remove.isPending} disabled={!ready} onClick={() => void yes()}>删除</Button></>}>
            <Load q={q} what="他手上的事" rows={4}>{(d) => (
                <Form>
                    <p>删了不能撤回。只是先不用他，暂停就行。</p>
                    {busy ? <>
                        <p>{spaced(`${open(d)}还在他手上，先定怎么办：`)}</p>
                        <Options options={HOW} chosen={how ?? undefined} onPick={(id) => setHow(id as How)} />
                        {how === 'hand' ? <p>交给 <Pick label="交给谁" value={to?.value ?? ''} options={staff} onPick={setPicked} /></p> : null}
                    </> : null}
                    {!busy || how ? <KV items={after(d, how, to?.label ?? '')} /> : null}
                    <Field label={`输入「${e.name}」确认`} value={typed} onChange={setTyped} onEnter={() => void yes()} />
                    {remove.isError ? <Fail what="没删成" error={remove.error} onRetry={() => void yes()} /> : null}
                </Form>
            )}</Load>
        </Sheet>
    )
}

/** 「写周报」等 3 件事和 2 个定时 */
function open(d: Leaving): string {
    const n = d.items.length, title = plain(d.items[0]?.title, 20), things = n > 1 ? `「${title}」等 ${n} 件事` : n ? `「${title}」这件事` : '', times = d.schedules ? `${d.schedules} 个定时` : ''
    return things && times ? `${things}和${times}` : things || times
}

/** What becomes of each kind of thing. A kind he has none of is not listed. */
function after(d: Leaving, how: How | null, to: string): [string, ReactNode][] {
    const hand = how === 'hand', { withItems, other } = d.asks, moved = hand ? withItems : 0, over = other + (hand ? 0 : withItems)
    const asks = [moved ? `${moved} 个跟着事情走` : '', over ? `${over} 个不再问你` : ''].filter(Boolean).join('，')
    return [
        ...(d.items.length ? [['手上的事', hand ? spaced(`${d.items.length} 件交给${to}，没开工的还是没开工`) : `${d.items.length} 件关掉，在「做完的」里能看`] as [string, ReactNode]] : []),
        ...(d.schedules ? [['定时', hand ? spaced(`${d.schedules} 个交给${to}，时间不变`) : `${d.schedules} 个停掉，记到主管名下，随时能再开`] as [string, ReactNode]] : []),
        ...(asks ? [['要你定的', asks] as [string, ReactNode]] : []),
        ['报告', d.reports ? `${d.reports} 份都留着，照样能看` : '没有'],
        ['记忆', d.memories ? `${d.memories} 条都留着，不再带进工作` : '没有'],
        ['文件', '留在机器上，不删'],
    ]
}
