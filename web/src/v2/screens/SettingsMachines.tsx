import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { hubSays } from '@/lib/claudeAccounts'
import { loadWords, machineName, parseEnv } from '@/lib/machines'
import { queryKeys } from '@/lib/query-keys'
import type { Machine, MachineRole } from '@/types/api'
import { Button, Empty, Pairs, Fail, Field, IconButton, IconX, InlineEdit, Load, Masked, Online, Rows, Segments, SetLine, Sheet, TextButton, toast, useOptionalApi } from '../kit'

/** Every machine that ever connected, the ones that are online first. watch: how they are now is on screen; without it one look is enough. */
export function useAllMachines(api: ApiClient | null, o: { watch?: boolean; enabled?: boolean } = {}) {
    const watch = o.watch ?? true
    return useQuery({
        queryKey: queryKeys.machinesAll, enabled: !!api && (o.enabled ?? true), refetchInterval: watch ? 30_000 : false, meta: { watch },
        queryFn: async () => (await api!.getMachines({ includeOffline: true })).machines,
        select: (list) => [...list].sort((a, b) => Number(b.active) - Number(a.active) || machineName(a).localeCompare(machineName(b), 'zh')),
    })
}

/** 机器: its name, whether it stays on, and the variables an employee starts with there. A click opens one line. */
export function MachineSettings() {
    const api = useOptionalApi(), q = useAllMachines(api), [open, setOpen] = useState<string | null>(null)
    if (!api) return <Empty title="登录后才能看机器" />
    return (
        <Load q={q} what="机器">{(list) => (list.length
            ? <Rows label="机器">{list.map((m) => <One key={m.id} api={api} m={m} open={open ? open === m.id : list.length === 1} onOpen={() => setOpen(open === m.id ? '-' : m.id)} />)}</Rows>
            : <Empty title="还没有机器连过">在一台电脑上装好并启动以后，它会出现在这里。</Empty>)}</Load>
    )
}

const ROLES: { value: MachineRole; label: string }[] = [{ value: 'always-on', label: '一直开着' }, { value: 'portable', label: '会带走' }]
type Patch = Parameters<ApiClient['updateMachine']>[1]

function One(props: { api: ApiClient; m: Machine; open: boolean; onOpen: () => void }) {
    const { api, m } = props, qc = useQueryClient(), env = m.metadata?.env ?? {}, role = m.metadata?.role ?? 'always-on', [adding, setAdding] = useState(false)
    const save = useMutation({ networkMode: 'always',
        mutationFn: (p: Patch) => api.updateMachine(m.id, p).catch((e) => { throw hubSays(e) }),
        onSuccess: () => { void qc.invalidateQueries({ queryKey: queryKeys.machinesAll }); void qc.invalidateQueries({ queryKey: queryKeys.machines }); void qc.invalidateQueries({ queryKey: ['v2', 'runtime'] }) },
    })
    const drop = (name: string) => save.mutate({ env: Object.fromEntries(Object.entries(env).filter(([k]) => k !== name)) }, { onSuccess: () => toast(`去掉了 ${name}`, { label: '撤回', run: () => save.mutate({ env }) }) })
    const n = Object.keys(env).length
    return (
        <SetLine title={machineName(m)} note={[role === 'portable' ? '会带走' : '一直开着', n ? `${n} 个变量` : '', loadWords(m)].filter(Boolean).join('，')} open={props.open} onOpen={props.onOpen} label={`${machineName(m)} 的设置`} panel={
            <>
                <Pairs items={[
                    ['名字', <InlineEdit key="n" value={machineName(m)} label={`${machineName(m)} 的名字`} onSave={(displayName) => save.mutate({ displayName })} />],
                    ['平时', <><Segments label="平时" value={role} options={ROLES} onPick={(v) => save.mutate({ role: v })} /><span className="m-note">{role === 'portable' ? '断开不提醒，新的事不会先放这里' : '断开 5 分钟会提醒你，新的事先放这里'}</span></>],
                    m.metadata ? ['电脑', `${m.metadata.host}，版本 ${m.metadata.happyCliVersion}`] : null,
                    ...Object.entries(env).map(([k, v]): [string, ReactNode] => [k, <><Masked value={v} name={k} /><IconButton label={`去掉 ${k}`} onClick={() => drop(k)} disabled={save.isPending}><IconX /></IconButton></>]),
                    ['环境变量', <TextButton key="a" onClick={() => setAdding(true)}>{n ? '再加或改一个' : '加一个'}</TextButton>],
                ]} />
                {save.isError && !adding ? <Fail what="没存上" error={save.error} onRetry={() => save.mutate(save.variables!)} /> : null}
                {adding ? <AddEnv busy={save.isPending} error={save.error} onClose={() => { setAdding(false); save.reset() }} onAdd={(more) => save.mutate({ env: { ...env, ...more } }, { onSuccess: () => { setAdding(false); toast('存好了，之后开工的用新的') } })} /> : null}
            </>
        }><Online on={m.active} /></SetLine>
    )
}

/** Paste one line or many. A name that is there already gets the new value. */
function AddEnv(props: { busy: boolean; error: unknown; onAdd: (env: Record<string, string>) => void; onClose: () => void }) {
    const [text, setText] = useState(''), [bad, setBad] = useState('')
    const add = () => { const r = parseEnv(text); if ('badLine' in r) setBad(r.badLine.split('=')[0]!.slice(0, 40)); else props.onAdd(r.env) }
    return (
        <Sheet title="加环境变量" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>取消</Button><Button kind="primary" busy={props.busy} disabled={!text.trim()} onClick={add}>存下</Button></>}>
            <Field long label="一行一个，名字用大写。同名的会换成新的。不要放密钥，网页上能看到" value={text} onChange={(v) => { setText(v); setBad('') }} placeholder="TEST_DB_URL=mongodb://localhost:27017" />
            {bad ? <Fail what="没存" error={new Error(`「${bad}」这一行要写成 名字=值，名字只用大写字母、数字和下划线`)} /> : props.error ? <Fail what="没存上" error={props.error} /> : null}
        </Sheet>
    )
}
