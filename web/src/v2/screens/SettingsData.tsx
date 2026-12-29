import { inEnglish } from '@/i18n/runtime'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import { hubSays } from '@/lib/claudeAccounts'
import type { UsageProviderOverview } from '@/types/api'
import { Empty, Fail, Figures, InlineEdit, Load, Rows, Section, SetLine, TextButton, toast, useOptionalApi } from '../kit'
import { Cleanup } from './SettingsCleanup'

/** 用量和报告: what the work costs, and the address of a shared report. */
export function DataSettings() {
    const api = useOptionalApi()
    if (!api) return <Empty title="登录后才能看用量" />
    return <><Usage api={api} /><Domain api={api} /><Cleanup api={api} /></>
}

const amount = (n: number) => (inEnglish() ? n.toLocaleString('en', { notation: 'compact', maximumFractionDigits: 1 }) : n >= 1e8 ? `${Number((n / 1e8).toFixed(1)).toLocaleString()} 亿` : n >= 1e4 ? `${Math.round(n / 1e4).toLocaleString()} 万` : n.toLocaleString())
const money = (n: number | undefined) => (n === undefined ? '–' : `$${Math.round(n).toLocaleString()}`)
const NAME = { claude: 'Claude', codex: 'Codex' }

function Usage(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient(), key = ['usage-overview']
    const read = async (refresh: boolean) => { const r = await api.getUsageOverview({ refresh }).catch((e) => { throw hubSays(e) }); if (!r.success || !r.overview) throw new Error(r.error ?? '没数出来'); return { ...r.overview, counting: !!r.counting } }
    const q = useQuery({ queryKey: key, queryFn: () => read(false), staleTime: 5 * 60_000, retry: false, refetchInterval: (x) => (x.state.data?.counting ? 3_000 : false) })
    const again = useMutation({ networkMode: 'always', mutationFn: () => read(true), onSuccess: (o) => qc.setQueryData(key, o) })
    const row = (p: UsageProviderOverview) => ({ name: NAME[p.provider], cells: [money(p.estimatedCost?.last30DaysUsd), amount(p.last30Days.totalTokens), money(p.estimatedCost?.allTimeUsd), amount(p.allTime.totalTokens)] })
    return (
        <Section title="用量" note="按公开价估的，不是账单" end={<TextButton disabled={again.isPending || q.isPending || q.data?.counting} onClick={() => again.mutate()}>{again.isPending || q.data?.counting ? '在数' : '重新数'}</TextButton>}>
            {q.isPending ? <p className="m-note" role="status">第一次要把所有记录数一遍，可能要半分钟</p> : null}
            <Load q={q} what="用量" rows={3}>{(o) => {
                const list = [o.claude, o.codex].filter((p) => p.available), files = list.reduce((n, p) => n + p.filesScanned, 0), bad = list.reduce((n, p) => n + p.parseErrors, 0)
                if (!list.length) return <Empty title="还没有用量记录" />
                return (
                    <>
                        <Figures label="用量" cols={['30 天花费', '30 天用量', '一共花费', '一共用量']} rows={list.map(row)} />
                        <p className="m-note">{new Date(o.generatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 数的，看了 {files.toLocaleString()} 份记录{bad ? `，${bad.toLocaleString()} 处读不了` : ''}</p>
                    </>
                )
            }}</Load>
            {again.isError ? <Fail what="没数成" error={again.error} onRetry={() => again.mutate()} /> : null}
        </Section>
    )
}

const isAddress = (s: string) => { try { return /^https?:$/.test(new URL(s).protocol) } catch { return false } }

function Domain(props: { api: ApiClient }) {
    const { api } = props, qc = useQueryClient(), key = ['report-domain']
    const q = useQuery({ queryKey: key, queryFn: () => api.getReportDomainSettings() })
    const save = useMutation({ networkMode: 'always', mutationFn: async (domain: string | null) => { if (domain && !isAddress(domain)) throw new Error('网址要写全，比如 https://reports.example.com'); return api.updateReportDomainSettings({ domain }).catch((e) => { throw hubSays(e) }) }, onSuccess: (r) => { qc.setQueryData(key, r); toast('改好了，新的分享链接用它') } })
    return (
        <Section title="分享报告">
            <Load q={q} what="分享网址" rows={1}>{({ settings: s }) => (
                <>
                    <Rows label="分享报告">
                        <SetLine title="网址开头" note={s.envOverride ? '启动时定死了，这里改不了' : undefined}>
                            {s.envOverride ? s.value : <><InlineEdit value={s.value} label="分享报告的网址开头" placeholder="https://reports.example.com" onSave={(v) => save.mutate(v)} />{s.source === 'file' ? <TextButton disabled={save.isPending} onClick={() => save.mutate(null)}>用回原来的</TextButton> : null}</>}
                        </SetLine>
                    </Rows>
                    {save.isError ? <Fail what="没改成" error={save.error} onRetry={() => save.mutate(save.variables!)} /> : null}
                </>
            )}</Load>
        </Section>
    )
}
