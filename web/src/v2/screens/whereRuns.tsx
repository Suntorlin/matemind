import type { ReactNode } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { AGENT_LABEL, type AgentName } from '@matemind/protocol/v2'
import { hubSays, quotaLines } from '@/lib/claudeAccounts'
import { loadWords, machineName } from '@/lib/machines'
import { Pick, spaced, toast, useOptionalApi, why, type Choice } from '../kit'
import { useSetRun } from '../api/hooks'
import { useAllMachines } from './SettingsMachines'

/** 「5 小时 40%，一周 12%」: what is used of an account, the two that stop work first. */
const used = (u: Parameters<typeof quotaLines>[0]) => quotaLines(u).filter((l) => l.limited || l.used !== undefined).slice(0, 2).map((l) => (l.limited ? `${l.short}用完了` : `${l.short} ${l.used}%`)).join('，')

/**
 * 机器 and 账号 of a piece of work: where its session runs, how busy that machine is, on whose account and how much of it is used.
 * The account can be changed by hand between two answers (the old app had it; a quarter of the sessions there were set by hand).
 */
export function useWhereRuns(sessionId: string | null | undefined, itemId?: string): [string, ReactNode][] {
    const setRun = useSetRun(), api = useOptionalApi(), qc = useQueryClient(), machines = useAllMachines(api).data ?? []
    const s = useQuery({ queryKey: ['v2', 'whereRuns', sessionId], enabled: !!api && !!sessionId, queryFn: () => api!.getSession(sessionId!), staleTime: 15_000, retry: false,
        // A session that just began has not said its account yet.
        refetchInterval: (q) => { const m = q.state.data?.session.metadata; return m && (m.flavor ?? 'claude') === 'claude' && !m.claudeAccount && q.state.dataUpdateCount < 10 ? 2_000 : false } }).data?.session
    const meta = s?.metadata, m = machines.find((x) => x.id === meta?.machineId), claude = (meta?.flavor ?? 'claude') === 'claude'
    const pool = useQuery({ queryKey: ['claude-accounts', m?.id], enabled: !!api && !!m?.active && claude, queryFn: () => api!.getClaudeAccounts(m!.id), staleTime: 60_000, retry: false }).data
    const change = useMutation({ networkMode: 'always',
        mutationFn: (id: string) => api!.switchClaudeAccount(sessionId!, id, pool?.pool.autoSwitch ?? false).catch((e) => { throw hubSays(e) }),
        onSuccess: async (_r, id) => {
            const email = pool?.pool.profiles.find((p) => p.id === id)?.email
            toast(`换好了，下一句用 ${email ?? '新账号'}`)
            // The item remembers it too: a session that is quiet for long is ended, and the next one would start on the usual account.
            if (itemId && email) await setRun.mutateAsync([itemId, { account: email }]).catch(() => toast('换好了，但没记住：对话停久了再开，会回到默认账号'))
        },
        onError: (e) => toast(`没换成：${why(e)}`),
        // The session goes on as another process, so all that is known of it is read again.
        onSettled: () => { void qc.invalidateQueries({ queryKey: ['v2'] }) },
    })
    if (!meta) return []
    const picked = change.isSuccess ? pool?.pool.profiles.find((p) => p.id === change.variables) : undefined
    const mine = meta.claudeAccount ?? picked, list = pool?.pool.profiles.filter((p) => p.enabled || p.id === mine?.id) ?? []
    const account = !claude ? <span>{spaced(`这台机器上的${AGENT_LABEL[meta.flavor as AgentName] ?? meta.flavor}登录`)}</span>
        : !mine ? <span>机器自己的登录</span>
        : list.length > 1 ? <Pick label="账号" value={mine.id} show={change.isPending ? '在换' : undefined} options={list.map((p) => ({ value: p.id, label: p.email, end: used(pool?.usage?.[p.id]) || undefined }))} onPick={(id) => { if (!change.isPending) change.mutate(id) }} />
        : <span>{mine.email}</span>
    const quota = claude && mine ? used(pool?.usage?.[mine.id]) : ''
    return [
        ['机器', <span key="m">{m ? machineName(m) : meta.host}{m ? <span className="m-note">　{m.active ? loadWords(m) : '不在线'}</span> : null}</span>],
        ['账号', <span key="a">{account}{quota ? <span className="m-note">　用了 {quota}</span> : null}</span>],
    ]
}

/** The Claude accounts of the machines, by mail address: the same account has another id on each machine. The first one = the usual one. */
export function useAccounts(on: boolean): Choice[] {
    const api = useOptionalApi(), machines = (useAllMachines(api, { watch: false, enabled: on }).data ?? []).filter((m) => m.active)
    const pools = useQueries({ queries: machines.map((m) => ({ queryKey: ['claude-accounts', m.id], enabled: on && !!api, queryFn: () => api!.getClaudeAccounts(m.id), staleTime: 60_000, retry: false })) }).flatMap((q) => q.data ?? [])
    const by = new Map<string, Choice>()
    for (const { pool, usage } of pools) for (const p of pool.profiles) if (p.enabled) { const key = p.email.toLowerCase(), end = used(usage?.[p.id]); if (!by.get(key)?.end) by.set(key, { value: p.email, label: p.email, end: end || undefined }) }
    return [{ value: '', label: '默认' }, ...by.values()]
}
