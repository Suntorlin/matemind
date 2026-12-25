import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ClaudeAccountPool, ClaudeAccountPoolView } from '@matemind/protocol/schemas'
import type { ApiClient } from '@/api/client'
import { addAccount, changeAccount, checkedPool, hubSays, loginCommand, MAX_ACCOUNTS, moveAccount, quotaLines, removeAccount } from '@/lib/claudeAccounts'
import { machineName } from '@/lib/machines'
import type { CodexCredentialProfile, CodexCredentialStateResponse, Machine } from '@/types/api'
import { useRuntime } from '../api/hooks'
import { Button, Command, Empty, Pairs, Fail, Field, FileButton, IconButton, IconDown, IconUp, InlineEdit, Links, Load, Pick, Rows, SecretField, Section, SetLine, Sheet, Switch, TextButton, toast, useOptionalApi, usePhone, why } from '../kit'
import { useAllMachines } from './SettingsMachines'

const clock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

/** 账号: the Claude accounts of one machine in the order they are used, then its Codex logins, then whether Gemini works. Each machine has its own. */
export function AccountSettings() {
    const api = useOptionalApi(), q = useAllMachines(api), [picked, setPicked] = useState('')
    if (!api) return <Empty title="登录后才能看账号" />
    return (
        <Load q={q} what="机器">{(all) => {
            const on = all.filter((m) => m.active), m = on.find((x) => x.id === picked) ?? on[0]
            if (!m) return <Known />
            return (
                <>
                    {on.length > 1 ? <Rows label="哪台机器"><SetLine title="机器" note="每台机器有自己的账号"><Pick label="机器" value={m.id} options={on.map((x) => ({ value: x.id, label: machineName(x) }))} onPick={setPicked} /></SetLine></Rows> : null}
                    <Claude key={`c-${m.id}`} api={api} machine={m} />
                    <Codex key={`x-${m.id}`} api={api} machine={m} />
                    <Gemini machine={m} />
                </>
            )
        }}</Load>
    )
}

const STATE = { ok: '能用', quota: '额度用完了', auth_failed: '登录失效，要重新登录', unknown: '还不知道能不能用' }

/** No machine is connected: the accounts live on the machines, so only what was last seen of them can show. */
function Known() {
    const list = useRuntime().data?.accounts ?? []
    return (
        <>
            <Empty title="没有机器连着">账号存在机器上。机器连上以后，才能在这里加账号和重新登录。</Empty>
            {list.length ? <Section title="上次看到的账号" note={list.length}><Rows label="上次看到的账号">{list.map((a) => <SetLine key={a.id} title={a.label} note={a.state === 'quota' && a.resetsAt ? `${STATE.quota}，${clock(a.resetsAt)} 恢复` : STATE[a.state]} warn={a.state === 'auth_failed'} />)}</Rows></Section> : null}
        </>
    )
}

/* ---------------------------------------------------------------- Claude */
type Change = { pool: ClaudeAccountPool; said?: string }

function Claude(props: { api: ApiClient; machine: Machine }) {
    const { api, machine } = props, qc = useQueryClient(), key = ['claude-accounts', machine.id]
    const q = useQuery({ queryKey: key, queryFn: () => api.getClaudeAccounts(machine.id).catch((e) => { throw hubSays(e) }), retry: false })
    const [adding, setAdding] = useState(false), [open, setOpen] = useState<string | null>(null)
    // Every change is saved at once. The list shows it before the answer, and goes back when it is refused.
    const save = useMutation({ networkMode: 'always',
        mutationFn: async (c: Change) => api.saveClaudeAccounts(machine.id, { pool: checkedPool(c.pool), revision: qc.getQueryData<ClaudeAccountPoolView>(key)!.revision }).catch((e) => { throw hubSays(e) }),
        onMutate: ({ pool }) => { const was = qc.getQueryData<ClaudeAccountPoolView>(key); if (was) qc.setQueryData(key, { ...was, pool }); return was },
        onError: (_e, _c, was) => { if (was) qc.setQueryData(key, was) },
        onSuccess: (next, c, was) => {
            qc.setQueryData<ClaudeAccountPoolView>(key, (now) => ({ ...next, usage: next.usage ?? now?.usage }))
            if (c.said) toast(c.said, ...(was ? [{ label: '撤回', run: () => save.mutate({ pool: was.pool }) }] : []))
        },
    })
    return (
        <Section title="Claude" note={q.data?.pool.profiles.length || undefined} end={q.data && q.data.pool.profiles.length < MAX_ACCOUNTS ? <TextButton onClick={() => setAdding(true)}>加账号</TextButton> : null}>
            <Load q={q} what="账号" rows={3}>{({ pool, usage, machineLogin }) => (
                <>
                    <Rows label="Claude 账号">
                        {pool.profiles.map((p, i) => (
                            <Account key={p.id} api={api} machineId={machine.id} p={p} usage={usage?.[p.id]} first={p.id === pool.initialAccount} open={open === p.id} onOpen={() => setOpen(open === p.id ? null : p.id)} busy={save.isPending}
                                up={i > 0 ? () => save.mutate({ pool: moveAccount(pool, p.id, -1) }) : undefined} down={i < pool.profiles.length - 1 ? () => save.mutate({ pool: moveAccount(pool, p.id, 1) }) : undefined}
                                onTurn={(enabled) => save.mutate({ pool: changeAccount(pool, p.id, { enabled }) })} onEmail={(email) => save.mutate({ pool: changeAccount(pool, p.id, { email }) })}
                                onFirst={() => save.mutate({ pool: { ...pool, initialAccount: p.id } })} onRemove={() => { setOpen(null); save.mutate({ pool: removeAccount(pool, p.id), said: `移走了 ${p.email}` }) }} />
                        ))}
                        {machineLogin ? <SetLine title={machineLogin.email ?? '机器自己的登录'} note={machineLogin.failedAt ? `登录失效了，${clock(machineLogin.failedAt)}` : '机器自己的登录，员工不用它，只用上面的账号'} warn={!!machineLogin.failedAt} /> : null}
                        {pool.profiles.length > 1 ? <SetLine title="额度用完就换下一个" note="按上面的顺序换"><Switch on={pool.autoSwitch} label="额度用完就换下一个" busy={save.isPending} onChange={(autoSwitch) => save.mutate({ pool: { ...pool, autoSwitch } })} /></SetLine> : null}
                    </Rows>
                    {!pool.profiles.length ? <Empty title="还没有账号">用 Claude 的员工现在开不了工。加一个邮箱，再到那台机器上登录。</Empty>
                        : !pool.profiles.some((p) => p.enabled) ? <p className="m-note" role="status">账号都关着，用 Claude 的员工现在开不了工。打开一个就行。</p> : null}
                    {save.isError && !adding ? <Fail what="没改成" error={save.error} onRetry={() => void q.refetch().then(() => save.reset())} /> : null}
                    {adding ? <Add busy={save.isPending} error={save.error} onClose={() => { setAdding(false); save.reset() }} onAdd={(email) => { const next = addAccount(pool, email), id = next.profiles.at(-1)!.id; save.mutate({ pool: next }, { onSuccess: () => { setAdding(false); setOpen(id) } }) }} /> : null}
                </>
            )}</Load>
        </Section>
    )
}

/** One account on one line: who, how much is used, its place, on or off. It opens on the limits and the login. */
function Account(props: {
    api: ApiClient; machineId: string; p: ClaudeAccountPool['profiles'][number]; usage?: Parameters<typeof quotaLines>[0]; first: boolean; open: boolean; busy: boolean
    onOpen: () => void; up?: () => void; down?: () => void; onTurn: (on: boolean) => void; onEmail: (email: string) => void; onFirst: () => void; onRemove: () => void
}) {
    const { p, busy } = props, phone = usePhone(), quota = quotaLines(props.usage), check = useMutation({ networkMode: 'always', mutationFn: () => props.api.checkClaudeAccount(props.machineId, p.id).catch((e) => { throw hubSays(e) }) })
    const known = (useRuntime().data?.accounts ?? []).find((a) => a.id === p.id), lost = known?.state === 'auth_failed' && !check.isSuccess
    const [login, setLogin] = useState(false), needs = login || lost || check.isError || (!quota.length && !known && !check.isSuccess)
    const note = [props.first ? '先用它' : '', lost ? STATE.auth_failed : quota.filter((l) => l.limited || l.used !== undefined).slice(0, 2).map((l) => (l.limited ? `${l.short}用完了` : `${l.short} ${l.used}%`)).join('，')].filter(Boolean).join('，')
    return (
        <SetLine title={p.email} note={note} warn={lost} open={props.open} onOpen={props.onOpen} label={`${p.email}，额度和登录`} panel={
            <>
                <Pairs items={[
                    ['邮箱', <InlineEdit key="e" value={p.email} label={`${p.email} 的邮箱`} onSave={props.onEmail} />],
                    ...quota.map((l): [string, string] => [l.label, `${l.limited ? '用完了' : l.used === undefined ? '用了多少还不知道' : `用了 ${l.used}%`}${l.resetsAt ? `，${clock(l.resetsAt * 1000)} 恢复` : ''}`]),
                    quota[0] ? ['看到的时间', clock(Math.max(...quota.map((l) => l.observedAt)))] : ['额度', '还不知道，员工用过它才有'],
                    ['登录', <>{check.isPending ? '在检查' : check.isSuccess ? '能用' : check.isError ? why(check.error) : lost ? '失效了' : null}<TextButton onClick={() => check.mutate()} disabled={check.isPending}>检查一下</TextButton>{needs ? null : <TextButton onClick={() => setLogin(true)}>重新登录</TextButton>}</>],
                ]} />
                {needs ? <><p className="m-note">在那台机器的终端里运行，选 {p.email} 登录，回来再点「检查一下」。</p><Command text={loginCommand(p.id)} label={`登录 ${p.email} 的命令`} /></> : null}
                <Links>{props.first || !p.enabled ? null : <TextButton onClick={props.onFirst} disabled={busy}>先用它</TextButton>}{phone && props.up ? <TextButton onClick={props.up} disabled={busy}>往前排</TextButton> : null}{phone && props.down ? <TextButton onClick={props.down} disabled={busy}>往后排</TextButton> : null}<TextButton onClick={props.onRemove} disabled={busy}>移走</TextButton></Links>
            </>
        }>
            {!phone && (props.up || props.down) ? <><IconButton label={`${p.email} 往前排`} onClick={() => props.up?.()} disabled={!props.up || busy}><IconUp /></IconButton><IconButton label={`${p.email} 往后排`} onClick={() => props.down?.()} disabled={!props.down || busy}><IconDown /></IconButton></> : null}
            <Switch on={p.enabled} label={`用 ${p.email}`} busy={busy} onChange={props.onTurn} />
        </SetLine>
    )
}

function Add(props: { busy: boolean; error: unknown; onAdd: (email: string) => void; onClose: () => void }) {
    const [email, setEmail] = useState('')
    return (
        <Sheet title="加一个 Claude 账号" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>取消</Button><Button kind="primary" busy={props.busy} disabled={!email.trim()} onClick={() => props.onAdd(email)}>加上</Button></>}>
            <Field label="登录用的邮箱" value={email} onChange={setEmail} placeholder="name@example.com" />
            {props.error ? <Fail what="没加上" error={props.error} /> : null}
        </Sheet>
    )
}

/* ---------------------------------------------------------------- Gemini */
/** Its login lives in the program itself (agy), so there is nothing to change here: only whether it can be used. */
function Gemini(props: { machine: Machine }) {
    const has = props.machine.metadata?.agents?.split(',').includes('gemini')
    return (
        <Section title="Gemini">
            <Rows label="Gemini 登录"><SetLine title={has ? '能用' : '这台机器上用不了'} note={has ? '用的是这台机器上 agy 的登录' : '在这台机器上装好 agy 并登录，再重启机器上的 runner'} /></Rows>
        </Section>
    )
}

/* ----------------------------------------------------------------- Codex */
const about = (s: CodexCredentialProfile['summary'] | null) => [s?.email, s?.organizationTitle, s?.planType, s?.hasOpenAiApiKey ? '用密钥' : ''].filter(Boolean).join('，')

function Codex(props: { api: ApiClient; machine: Machine }) {
    const { api, machine } = props, qc = useQueryClient(), key = ['codex-credentials', machine.id]
    const q = useQuery({ queryKey: key, queryFn: () => api.getMachineCodexCredentials(machine.id).catch((e) => { throw hubSays(e) }), retry: false })
    const [sheet, setSheet] = useState<'save' | 'import' | CodexCredentialProfile | null>(null)
    const act = useMutation({ networkMode: 'always',
        mutationFn: (a: { run: () => Promise<CodexCredentialStateResponse>; said: string }) => a.run().catch((e) => { throw hubSays(e) }),
        onSuccess: (state, a) => { qc.setQueryData(key, state); setSheet(null); toast(a.said) },
    })
    const close = () => { setSheet(null); act.reset() }
    const download = async () => {
        try {
            const { content } = await api.exportMachineCodexCredentials(machine.id), url = URL.createObjectURL(new Blob([content], { type: 'application/json' })), a = document.createElement('a')
            a.href = url; a.download = `codex-auth-${machine.id}.json`; a.click(); URL.revokeObjectURL(url)
            toast('下载了。文件里是登录密钥，别发给别人')
        } catch (e) { toast(`没下载成：${why(hubSays(e))}`) }
    }
    const list = q.data?.profiles ?? [], now = q.data?.current, loose = now?.exists && !now.activeProfileId
    return (
        <Section title="Codex" note={list.length || undefined} end={q.data ? <TextButton onClick={() => setSheet('import')}>加登录</TextButton> : null}>
            <Load q={q} what="Codex 登录" rows={2}>{() => (
                <>
                    <Rows label="Codex 登录">
                        {loose ? <SetLine title={now.summary?.email ?? '现在用的登录'} note="正在用，还没存下"><TextButton onClick={() => setSheet('save')}>存下来</TextButton><TextButton onClick={() => void download()}>下载</TextButton></SetLine> : null}
                        {list.map((p) => (
                            <SetLine key={p.id} title={p.name} note={[p.isActive ? '正在用' : '', about(p.summary)].filter(Boolean).join('，')}>
                                {p.isActive ? <TextButton onClick={() => void download()}>下载</TextButton> : <><TextButton disabled={act.isPending} onClick={() => act.mutate({ run: () => api.activateMachineCodexCredential(machine.id, p.id), said: '换好了，之后开工的用它' })}>换成它</TextButton><TextButton onClick={() => setSheet(p)}>删除</TextButton></>}
                            </SetLine>
                        ))}
                    </Rows>
                    {!list.length && !now?.exists ? <Empty title="这台机器还没登录 Codex" /> : null}
                    {act.isError && !sheet ? <Fail what="没改成" error={act.error} /> : null}
                </>
            )}</Load>
            {sheet === 'import' ? <Import busy={act.isPending} error={act.error} onClose={close} onAdd={(content, name) => act.mutate({ run: () => api.importMachineCodexCredentials(machine.id, { content, name }), said: '加上了' })} /> : null}
            {sheet === 'save' ? <Keep busy={act.isPending} error={act.error} onClose={close} onKeep={(name) => act.mutate({ run: () => api.saveCurrentMachineCodexCredentials(machine.id, { name }), said: '存下了' })} /> : null}
            {sheet && typeof sheet === 'object' ? (
                <Sheet title={`删除「${sheet.name}」？`} onClose={close} foot={<><Button kind="ghost" onClick={close}>不删</Button><Button kind="primary" busy={act.isPending} onClick={() => act.mutate({ run: () => api.deleteMachineCodexCredential(machine.id, sheet.id), said: '删掉了' })}>删除</Button></>}>
                    <p>删了不能找回。以后要用，得重新加一次。</p>{act.isError ? <Fail what="没删掉" error={act.error} /> : null}
                </Sheet>
            ) : null}
        </Section>
    )
}

function Keep(props: { busy: boolean; error: unknown; onKeep: (name?: string) => void; onClose: () => void }) {
    const [name, setName] = useState('')
    return (
        <Sheet title="存下现在的 Codex 登录" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>取消</Button><Button kind="primary" busy={props.busy} onClick={() => props.onKeep(name.trim() || undefined)}>存下</Button></>}>
            <Field label="名字，可以不写" value={name} onChange={setName} />{props.error ? <Fail what="没存上" error={props.error} /> : null}
        </Sheet>
    )
}

function Import(props: { busy: boolean; error: unknown; onAdd: (content: string, name?: string) => void; onClose: () => void }) {
    const [name, setName] = useState(''), [content, setContent] = useState(''), [file, setFile] = useState('')
    return (
        <Sheet title="加一个 Codex 登录" onClose={props.onClose} foot={<><Button kind="ghost" onClick={props.onClose}>取消</Button><Button kind="primary" busy={props.busy} disabled={!content.trim()} onClick={() => props.onAdd(content, name.trim() || undefined)}>加上</Button></>}>
            <Field label="名字，可以不写" value={name} onChange={setName} />
            <SecretField label="auth.json 的内容" value={content} onChange={(v) => { setContent(v); setFile('') }} placeholder="粘贴到这里，或者选文件" />
            <Links><FileButton label="选文件" accept="application/json,.json" onText={(t, n) => { setContent(t); setFile(n) }} onFail={() => toast('这个文件读不了')} />{file ? <span className="m-note">读好了 {file}</span> : null}</Links>
            {props.error ? <Fail what="没加上" error={props.error} /> : null}
        </Sheet>
    )
}
