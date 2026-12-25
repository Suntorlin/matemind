import { ROLE_MAX } from '@matemind/protocol/v2'
import { useState } from 'react'
import { useCreateEmployee, useStaffMachines } from '../api/hooks'
import type { StaffMachine } from '../api/model'
import { Button, Fail, Field, Form, Load, Online, P, Pick, Rows, SetRow, Sheet, TextButton, toast, useGo, useTalk } from '../kit'
import { EFFORTS, useModels } from './employeeSetup'

export type NewStaffDraft = { name: string; role: string; machineId?: string; model: string; effort: string }
export const NO_DRAFT: NewStaffDraft = { name: '', role: '', model: '', effort: '' }
const NAME_MAX = 40

/** Why nobody can be created on this machine now, in one sentence. Null = it can. */
const whyNot = (m: StaffMachine | undefined) => (!m ? '还没有机器连过，先在一台电脑上装好并启动' : !m.online ? `「${m.name}」没连上。员工的文件要放在那台机器上，等它连上，或者换一台` : !m.folder ? `「${m.name}」上还没有给员工用的文件夹，换一台` : null)

/** 新建员工: who, what for, on which machine. The page keeps the draft, so a click beside the window loses nothing. */
export function NewStaff(props: { draft: NewStaffDraft; onDraft: (d: NewStaffDraft) => void; onClose: () => void }) {
    const { draft: d } = props, q = useStaffMachines(), create = useCreateEmployee(), go = useGo(), talk = useTalk(), models = useModels(), [more, setMore] = useState(!!d.model || !!d.effort)
    const put = (next: Partial<NewStaffDraft>) => props.onDraft({ ...d, ...next })
    const list = q.data ?? [], machine = list.find((m) => m.id === d.machineId) ?? list.find((m) => m.isDefault) ?? list[0]
    const name = d.name.trim(), role = d.role.trim(), stop = q.data ? whyNot(machine) : null
    const ready = !!name && !!role && name.length <= NAME_MAX && role.length <= ROLE_MAX && !!machine && !stop
    const save = async () => {
        if (!ready || create.isPending) return
        try {
            const made = await create.mutateAsync([{ name, role, machineId: machine.id, model: d.model || null, effort: d.effort || null }])
            props.onDraft(NO_DRAFT)
            props.onClose()
            go(P.person(made.id))
            toast(`${name}建好了，跟他说第一件事`, ...(made.mainConversationId ? [{ label: '跟他说', run: () => talk(made.mainConversationId!) }] : []))
        } catch { /* said under the fields, which stay as they are */ }
    }
    return (
        <Sheet title="新建员工" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>先不建</Button><Button kind="primary" busy={create.isPending} disabled={!ready} onClick={() => void save()}>建好</Button></>}>
            <Form>
                <Field label={name.length > NAME_MAX ? `名字，最多 ${NAME_MAX} 个字` : '名字'} value={d.name} onChange={(v) => put({ name: v })} placeholder="比如：价格观察员" onEnter={() => void save()} />
                <Field label={role.length > ROLE_MAX ? `一句职责，最多 ${ROLE_MAX} 个字` : '一句职责'} value={d.role} onChange={(v) => put({ role: v })} placeholder="比如：每周查对手的价格，有变化就告诉我" onEnter={() => void save()} />
                <Load q={q} what="机器" rows={1}>{() => (machine ? (
                    <Rows label="在哪做">
                        <SetRow title="机器">{list.length > 1 ? <Pick label="机器" value={machine.id} options={list.map((m) => ({ value: m.id, label: m.name, end: m.online ? '在线' : '不在线' }))} onPick={(machineId) => put({ machineId })} /> : machine.name}<Online on={machine.online} /></SetRow>
                        {more ? <>
                            <SetRow title="模型"><Pick label="模型" value={d.model} options={models} onPick={(model) => put({ model })} /></SetRow>
                            <SetRow title="思考"><Pick label="思考" value={d.effort} options={EFFORTS} onPick={(effort) => put({ effort })} /></SetRow>
                            {machine.folder ? <SetRow title="工作目录"><span className="m-note">{machine.folder}/{name || '名字'}</span></SetRow> : null}
                        </> : null}
                    </Rows>
                ) : null)}</Load>
                {more ? null : <TextButton onClick={() => setMore(true)}>选模型和思考 ›</TextButton>}
                {stop ? <Fail what="现在建不了" error={new Error(stop)} /> : create.isError ? <Fail what="没建成" error={create.error} onRetry={() => void save()} /> : null}
            </Form>
        </Sheet>
    )
}
