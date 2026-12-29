import { fromHub, tell } from '@/i18n/runtime'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { hubSays } from '@/lib/claudeAccounts'
import type { BackupPatch, BackupStorage, BackupView, DailyJobView } from '@/types/api'
import { Button, Command, Empty, Fail, InlineEdit, Load, P, Pick, Row, Rows, SecretEdit, Section, Segments, SetLine, Sheet, Switch, TextButton, toast, useOptionalApi } from '../kit'

const KEY = ['backup']
/** The reason in the words of the server, in the language of the page. */
const refused = (e: unknown) => { throw new Error(tell(fromHub(hubSays(e).message))) }

/** 备份: a copy of what cannot be made again, encrypted, in a storage of the user, once a day. */
export function BackupSettings() {
    const api = useOptionalApi()
    if (!api) return <Empty title="登录后才能看备份" />
    return <Backup api={api} />
}

const clock = (at: number) => new Date(at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`)
const STEPS: Record<string, string> = { check: '在连存储', database: '在复制数据库', files: '在传图片和附件', memory: '在传记忆和员工档案', finish: '在收尾' }
const PUSH_STEPS: Record<string, string> = { check: '在看仓库是不是私有的', files: '在挑新的正文', push: '在推送' }
const TIMES = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
/** The value of now is always one of the choices. */
const withNow = <T extends string | number>(all: T[], now: T) => [...new Set([...all, now])].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b))))
const STORAGES = [{ value: 'r2', label: 'Cloudflare R2' }, { value: 's3', label: '别的 S3 存储' }]
const WHICH = [{ value: 'useful', label: '只备有用的' }, { value: 'all', label: '全部' }] as const

function Backup(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient()
    const q = useQuery({ queryKey: KEY, queryFn: () => api.getBackup().catch(refused), retry: false, refetchInterval: (x) => (x.state.data?.backup.running || x.state.data?.backup.github.running ? 2_000 : 60_000) })
    const save = useMutation({ networkMode: 'always', mutationFn: (p: BackupPatch) => api.updateBackup(p).catch(refused), onSuccess: (r) => { qc.setQueryData(KEY, r); test.reset() } })
    const test = useMutation({ networkMode: 'always', mutationFn: () => api.testBackup().catch(refused) })
    const set = (p: BackupPatch) => save.mutate(p)
    return (
        <Load q={q} what="备份" rows={8}>{({ backup: b }) => {
            const s = b.storage, place = (p: Partial<BackupStorage>) => set({ storage: p }), gaps = b.missing.filter((m) => m !== '加密密钥')
            return (
                <>
                    <State api={api} b={b} onSet={set} busy={save.isPending} />
                    {save.isError ? <Fail what="没改成" error={save.error} /> : null}
                    <Section title="存到哪里" end={<TextButton disabled={test.isPending || save.isPending || !!gaps.length} onClick={() => test.mutate()}>{test.isPending ? '在测' : '测试连接'}</TextButton>}>
                        <Rows label="存到哪里">
                            <SetLine title="存储"><Pick label="存储" value={s.kind} options={STORAGES} onPick={(v) => place({ kind: v as BackupStorage['kind'] })} /></SetLine>
                            {s.kind === 'r2' ? <SetLine title="账号 ID"><InlineEdit value={s.accountId} label="Cloudflare 的账号 ID" placeholder="32 位，在 R2 页面右侧" onSave={(accountId) => place({ accountId })} /></SetLine>
                                : <>
                                    <SetLine title="网址"><InlineEdit value={s.endpoint} label="存储的网址" placeholder="https://s3.example.com" onSave={(endpoint) => place({ endpoint })} /></SetLine>
                                    <SetLine title="区域"><InlineEdit value={s.region} label="区域" placeholder="us-east-1" onSave={(region) => place({ region })} /></SetLine>
                                </>}
                            <SetLine title="桶名"><InlineEdit value={s.bucket} label="桶名" placeholder="先建一个私有的桶" onSave={(bucket) => place({ bucket })} /></SetLine>
                            <SetLine title="文件夹"><InlineEdit value={s.folder} label="桶里的文件夹" onSave={(folder) => place({ folder })} /></SetLine>
                            <SetLine title="访问密钥 ID" note={!b.accessKeyId && s.kind === 'r2' ? '建 R2 API 令牌时给的，权限选「对象读和写」' : undefined}><SecretEdit label="访问密钥 ID" tail={b.accessKeyId} onSave={(accessKeyId) => set({ accessKeyId })} /></SetLine>
                            <SetLine title="访问密钥"><SecretEdit label="访问密钥" tail={b.secretAccessKey} onSave={(secretAccessKey) => set({ secretAccessKey })} /></SetLine>
                        </Rows>
                        {test.isSuccess ? <p className="m-note" role="status">通了，能写、能读、能删</p> : test.isError ? <Fail what="没通" error={test.error} onRetry={() => test.mutate()} /> : null}
                    </Section>
                    <Section title="备什么">
                        <Rows label="备什么">
                            <SetLine title="报告附件" note={b.attachments === 'useful' ? '交接的、加星或进过画廊的、你答过题的' : undefined}><Segments label="报告附件" value={b.attachments} options={[...WHICH]} onPick={(attachments) => set({ attachments })} /></SetLine>
                            <SetLine title="数据库" note="报告正文、对话和图片都在里面"><Switch on={b.database} off="不备" label="备份数据库" busy={save.isPending} onChange={(database) => set({ database })} /></SetLine>
                            {b.database ? <SetLine title="数据库留几天"><Pick label="数据库留几天" value={String(b.keepDatabaseDays)} options={withNow([3, 7, 14, 30], b.keepDatabaseDays).map((d) => ({ value: String(d), label: `${d} 天` }))} onPick={(v) => set({ keepDatabaseDays: Number(v) })} /></SetLine> : null}
                            <SetLine title="记忆和员工档案"><Switch on={b.memory} off="不备" label="备份记忆和员工档案" busy={save.isPending} onChange={(memory) => set({ memory })} /></SetLine>
                            {b.memory ? <SetLine title="记忆留几天" note="每月第一份留 1 年"><Pick label="记忆留几天" value={String(b.keepMemoryDays)} options={withNow([7, 30, 90], b.keepMemoryDays).map((d) => ({ value: String(d), label: `${d} 天` }))} onPick={(v) => set({ keepMemoryDays: Number(v) })} /></SetLine> : null}
                        </Rows>
                    </Section>
                    <EncryptionKey api={api} b={b} />
                    <Github api={api} b={b} onSet={set} busy={save.isPending} />
                </>
            )
        }}</Load>
    )
}

/** What a job does now, or why its last run failed. */
function Now(props: { job: DailyJobView<unknown>; steps: Record<string, string> }) {
    const { running: r, fail } = props.job
    if (r) return <SetLine title={props.steps[r.step] ?? '在备份'} note={`${clock(r.startedAt)} 开始`}>{r.total ? `${(r.done ?? 0).toLocaleString()} / ${r.total.toLocaleString()}` : null}</SetLine>
    return fail ? <SetLine title="最近一次没做成" note={`${clock(fail.at)}，${fromHub(fail.message)}`} warn /> : null
}

/** How it stands: the last good one, the next one, what went wrong. */
function State(props: { api: ApiClient; b: BackupView; busy: boolean; onSet: (p: BackupPatch) => void }) {
    const { b, onSet } = props, qc = useQueryClient(), r = b.running, elsewhere = b.timeZone !== Intl.DateTimeFormat().resolvedOptions().timeZone
    const run = useMutation({ networkMode: 'always', mutationFn: () => props.api.runBackup().catch(refused), onSuccess: (x) => qc.setQueryData(KEY, x) })
    const ready = !b.missing.length
    return (
        <Section title="每天备份" end={<TextButton disabled={!ready || !!r || run.isPending} onClick={() => run.mutate()}>{r ? '在备份' : '现在备份一次'}</TextButton>}>
            <Rows label="每天备份">
                <SetLine title="自动备份" note={ready ? undefined : `先填好：${b.missing.map(fromHub).join('，')}`}><Switch on={b.enabled} off="关着" label="每天自动备份" busy={props.busy || (!ready && !b.enabled)} onChange={(enabled) => onSet({ enabled })} /></SetLine>
                <SetLine title="几点" note={elsewhere ? `${b.timeZone} 的时间` : undefined}><Pick label="几点" find="比如 04:30" value={b.at} options={withNow(TIMES, b.at).map((t) => ({ value: t, label: t }))} onPick={(at) => onSet({ at })} /></SetLine>
                <Now job={b} steps={STEPS} />
                <SetLine title="上次成功" note={b.last ? `传了 ${size(b.last.sent)}，存储里一共 ${size(b.last.stored)}` : undefined}>{b.last ? clock(b.last.endedAt) : '还没有'}</SetLine>
                {b.last?.unread ? <SetLine title="没读到的文件" note="本机已经没有，或者打不开，所以没备份" warn>{b.last.unread.toLocaleString()}</SetLine> : null}
                {b.next && !r ? <SetLine title="下次">{b.next <= Date.now() ? '马上' : clock(b.next)}</SetLine> : null}
            </Rows>
            {run.isError ? <Fail what="没开始" error={run.error} onRetry={() => run.mutate()} /> : null}
        </Section>
    )
}

const LOGINS = [{ value: 'token', label: '令牌' }, { value: 'git', label: '这台机器的 git 登录' }] as const

/** One more copy of the text of the reports, in the clear, in a private repository. Off until the user turns it on. */
function Github(props: { api: ApiClient; b: BackupView; busy: boolean; onSet: (p: BackupPatch) => void }) {
    const { onSet, busy } = props, g = props.b.github, qc = useQueryClient(), [open, setOpen] = useState(false), held = g.last?.held ?? [], ready = !g.missing.length
    const run = useMutation({ networkMode: 'always', mutationFn: () => props.api.pushReportTexts().catch(refused), onSuccess: (x) => qc.setQueryData(KEY, x) })
    return (
        <Section title="GitHub 再存一份正文" end={<TextButton disabled={!ready || !g.enabled || !!g.running || run.isPending} onClick={() => run.mutate()}>{g.running ? '在推送' : '现在推送一次'}</TextButton>}>
            <Rows label="GitHub 再存一份正文">
                <SetLine title="每天推送" note={ready ? '只推报告正文，没有加密，所以只收私有仓库' : `先填好：${g.missing.map(fromHub).join('，')}`}><Switch on={g.enabled} off="关着" label="每天推送报告正文" busy={busy || (!ready && !g.enabled)} onChange={(enabled) => onSet({ github: { enabled } })} /></SetLine>
                <SetLine title="仓库"><InlineEdit value={g.repo} label="GitHub 仓库" placeholder="你的名字/仓库名" onSave={(repo) => onSet({ github: { repo } })} /></SetLine>
                <SetLine title="怎么登录"><Pick label="怎么登录 GitHub" value={g.login} options={[...LOGINS]} onPick={(v) => onSet({ github: { login: v as 'token' | 'git' } })} /></SetLine>
                {g.login === 'token' ? <SetLine title="GitHub 令牌" note={g.token ? undefined : '只给这个仓库，权限选 Contents 读和写'}><SecretEdit label="GitHub 令牌" tail={g.token} onSave={(githubToken) => onSet({ githubToken })} /></SetLine> : null}
                <Now job={g} steps={PUSH_STEPS} />
                {g.last ? <SetLine title="上次推送" note={g.last.commit ? `新增 ${g.last.added.toLocaleString()} 份，更新 ${g.last.changed.toLocaleString()} 份，仓库里一共 ${g.last.total.toLocaleString()} 份` : `没有变化，仓库里一共 ${g.last.total.toLocaleString()} 份`}>{clock(g.last.endedAt)}</SetLine> : null}
                {held.length ? <SetLine title="没推的报告" note="正文里像有密钥" warn label={`没推的报告，${held.length} 份`} open={open} onOpen={() => setOpen(!open)} panel={
                    <Rows label="没推的报告">{held.map((h) => <Row key={h.id} title={h.title || '没有标题'} note={`第 ${h.line} 行，${fromHub(h.why)}`} to={P.report(h.id)} end="›" />)}</Rows>
                }>{held.length.toLocaleString()}</SetLine> : null}
            </Rows>
            {run.isError ? <Fail what="没开始" error={run.error} onRetry={() => run.mutate()} /> : null}
        </Section>
    )
}

/** The key that opens the backups. It is shown when it is made, and later only after a question. It is not kept on the page. */
function EncryptionKey(props: { api: ApiClient; b: BackupView }) {
    const { api, b } = props, qc = useQueryClient(), [seen, setSeen] = useState<string | null>(null), [asking, setAsking] = useState(false)
    const get = useMutation({ networkMode: 'always', gcTime: 0, mutationFn: async (confirmed: boolean) => { const { key, backup } = await api.getBackupKey(confirmed).catch(refused); setSeen(key); setAsking(false); qc.setQueryData(KEY, { backup }) } })
    const saved = useMutation({ networkMode: 'always', mutationFn: () => api.updateBackup({ keySaved: true }).catch(refused), onSuccess: (r) => { qc.setQueryData(KEY, r); setSeen(null); toast('好了，备份都用它加密') } })
    const k = b.key
    return (
        <Section title="加密密钥">
            <Rows label="加密密钥">
                <SetLine title={!k.made ? '还没有' : k.savedAt ? '用着' : '你还没存好它'} note={k.made ? k.savedAt ? '丢了它，备份谁也打不开' : '存好以后才能开始备份' : '备份先加密再上传，只有它能打开'} warn={k.made && !k.savedAt}>
                    <TextButton disabled={get.isPending} onClick={() => (k.made ? setAsking(true) : get.mutate(false))}>{k.made ? '再看一次' : '生成密钥'}</TextButton>
                </SetLine>
            </Rows>
            {get.isError && !asking ? <Fail what="没生成" error={get.error} onRetry={() => get.mutate(false)} /> : null}
            {asking ? (
                <Sheet title="显示加密密钥？" onClose={() => setAsking(false)} foot={<><Button kind="ghost" onClick={() => setAsking(false)}>不看了</Button><Button kind="primary" busy={get.isPending} onClick={() => get.mutate(true)}>显示</Button></>}>
                    <p>拿到它和存储密钥的人，能看你的全部备份。确认旁边没有别人。</p>
                    {get.isError ? <Fail what="没取到" error={get.error} /> : null}
                </Sheet>
            ) : null}
            {seen ? (
                <Sheet title="把它存进密码管理器" onClose={() => setSeen(null)} foot={k.savedAt ? <Button kind="primary" onClick={() => setSeen(null)}>看好了</Button> : <Button kind="primary" busy={saved.isPending} onClick={() => saved.mutate()}>我存好了</Button>}>
                    <p>这台机器坏了，要靠它恢复。只存在这台机器上，等于没有。</p>
                    <Command text={seen} label="加密密钥" copied="复制了，去密码管理器里粘贴" />
                    {saved.isError ? <Fail what="没记下" error={saved.error} onRetry={() => saved.mutate()} /> : null}
                </Sheet>
            ) : null}
        </Section>
    )
}
