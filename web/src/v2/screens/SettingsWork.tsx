import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { hubSays } from '@/lib/claudeAccounts'
import { queryKeys } from '@/lib/query-keys'
import { Button, Empty, Fail, Load, Moved, Rows, Section, SetLine, Sheet, Switch, TextButton, TextPage, toast, useKept, useOptionalApi } from '../kit'

/** 员工开工: what every employee gets when it starts to work, on every item. */
export function WorkSettings() {
    const api = useOptionalApi()
    if (!api) return <Empty title="登录后才能改" />
    return <><Start api={api} /><Told api={api} /></>
}

type Flags = Parameters<ApiClient['updateExperimentalSettings']>[0]

function Start(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient()
    const q = useQuery({ queryKey: queryKeys.experimentalSettings, queryFn: () => api.getExperimentalSettings() })
    const save = useMutation({
        networkMode: 'always',
        mutationFn: (p: Flags) => api.updateExperimentalSettings(p).catch((e) => { throw hubSays(e) }),
        onSuccess: (r, p) => { qc.setQueryData(queryKeys.experimentalSettings, r); if (p.alwaysYolo) toast(r.switched ? `打开了，正在做的 ${r.switched} 个也换过来了` : '打开了') },
    })
    return (
        <Section title="启动">
            <Load q={q} what="开工设置" rows={3}>{({ settings: s }) => (
                <>
                    <Rows label="启动">
                        {/* Off would leave an employee waiting for a yes that no page can give, so it can only be turned on. */}
                        {s.alwaysYolo ? <SetLine title="用工具不用等你批准">开着</SetLine>
                            : <SetLine title="用工具要等你批准" note="这里还不能批准，员工会停住" warn><TextButton disabled={save.isPending} onClick={() => save.mutate({ alwaysYolo: true })}>改成不用等</TextButton></SetLine>}
                        <SetLine title="带上你终端里的配置" note="从登录终端启动 Claude"><Switch on={s.claudeLoginShell} label="带上你终端里的配置" busy={save.isPending} onChange={(claudeLoginShell) => save.mutate({ claudeLoginShell })} /></SetLine>
                        <SetLine title="教 Codex 怎么交报告"><Switch on={s.codexReportPromptEnabled} label="教 Codex 怎么交报告" busy={save.isPending} onChange={(codexReportPromptEnabled) => save.mutate({ codexReportPromptEnabled })} /></SetLine>
                    </Rows>
                    {save.isError ? <Fail what="没改成" error={save.error} onRetry={() => save.mutate(save.variables!)} /> : null}
                </>
            )}</Load>
        </Section>
    )
}

/**
 * The shared note (MEMORY.md) every employee can read at the start, and the switch that leaves everything out. What the
 * user types stays on this device until it is saved. A note that was changed elsewhere since is never written over unseen.
 */
function Told(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient(), [open, setOpen] = useState(false), [draft, setDraft] = useKept('matemind.note')
    const q = useQuery({ queryKey: queryKeys.memory, queryFn: () => api.getMemory() })
    const save = useMutation({
        networkMode: 'always',
        mutationFn: (p: { content?: string; baseVersion?: string; enabled?: boolean; pureContextMode?: boolean }) => api.updateMemory({ ...p, updatedBy: 'user:web:settings' }).catch((e) => { throw hubSays(e) }),
        onSuccess: (r, p) => {
            qc.setQueryData(queryKeys.memory, r)
            if (p.content === undefined) return
            // What was typed while it went out is a new draft on top of the saved text.
            setDraft((d) => (!d || d.text === p.content ? undefined : { text: d.text, was: p.content! }))
            setOpen(false); toast('存好了，之后开工的看新的')
        },
        // Refused because it changed elsewhere: read it again, and the window shows both.
        onError: (_e, p) => { if (p.content !== undefined) void qc.invalidateQueries({ queryKey: queryKeys.memory }) },
    })
    const drop = () => { const d = draft; setDraft(() => undefined); setOpen(false); save.reset(); if (d) toast('没存的改动丢掉了', { label: '撤回', run: () => setDraft(() => d) }) }
    return (
        <Section title="开工时告诉他们什么">
            <Load q={q} what="共用备忘" rows={2}>{({ memory: m }) => {
                const changed = !!draft && draft.text !== m.content, moved = changed && draft.was !== m.content
                const type = (text: string) => setDraft((d) => (text === m.content ? undefined : { text, was: d?.was ?? m.content }))
                const put = () => save.mutate({ content: draft!.text, baseVersion: m.version })
                return (
                    <>
                        <Rows label="开工时告诉他们什么">
                            <SetLine title="共用备忘" note={changed ? '改了还没存' : m.pureContextMode ? '下面开着，所以不带' : undefined} warn={changed}><TextButton onClick={() => setOpen(true)}>看和改</TextButton><Switch on={m.enabled && !m.pureContextMode} label="带上共用备忘" busy={save.isPending || m.pureContextMode} onChange={(enabled) => save.mutate({ enabled })} /></SetLine>
                            <SetLine title="什么都不附加" note="员工只收到你写的话"><Switch on={m.pureContextMode} label="什么都不附加" busy={save.isPending} onChange={(pureContextMode) => save.mutate({ pureContextMode })} /></SetLine>
                        </Rows>
                        {save.isError && !open ? <Fail what="没改成" error={save.error} onRetry={() => save.mutate(save.variables!)} /> : null}
                        {open ? (
                            <Sheet title="共用备忘" onClose={() => setOpen(false)} foot={moved ? <><Button kind="ghost" onClick={drop}>留那边的</Button><Button kind="primary" busy={save.isPending} onClick={put}>存我的，盖掉那边的</Button></> : <><Button kind="ghost" onClick={changed ? drop : () => setOpen(false)}>不改了</Button><Button kind="primary" busy={save.isPending} disabled={!changed} onClick={put}>存下</Button></>}>
                                {moved ? <Moved now={m.content}>备忘刚在别处改过。下面是你写的，还没存。</Moved> : null}
                                <TextPage label="每个员工开工时都会看到" value={changed ? draft.text : m.content} onChange={type} />
                                {save.isError && !moved ? <Fail what="没存上，字还在" error={save.error} /> : null}
                            </Sheet>
                        ) : null}
                    </>
                )
            }}</Load>
        </Section>
    )
}
