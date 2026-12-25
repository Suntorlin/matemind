import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppContextProvider } from '@/lib/app-context'
import { loadWords } from '@/lib/machines'
import { Toaster } from '../kit/Overlays'
import { SourceContext } from '../api/hooks'
import { createMockSource } from '../api/mock'
import { RunPick } from './RunPick'
import { useWhereRuns } from './whereRuns'

const setRun = vi.fn(async () => {})
const Around = (props: { api: object; children: ReactNode }) => <QueryClientProvider client={new QueryClient()}><AppContextProvider value={{ api: props.api, token: 't', baseUrl: '' } as never}><SourceContext.Provider value={Object.assign(createMockSource({ latency: 0 }), { setRun })}>{props.children}<Toaster /></SourceContext.Provider></AppContextProvider></QueryClientProvider>

const machine = { id: 'm1', active: true, metadata: { host: 'h', displayName: 'Mac mini' }, load: { cores: 10, memGb: 64, load1: 4.2, memFreePct: 35 } }
const usage = (p: number) => ({ usageLimits: [{ kind: 'session', percent: p, observedAt: 1 }, { kind: 'weekly_all', percent: 12, observedAt: 1 }] })
const pool = { revision: 'r', pool: { version: 1, initialAccount: 'a', autoSwitch: true, profiles: [{ id: 'a', email: 'a@example.com', enabled: true, trustGroup: 'x' }, { id: 'b', email: 'b@example.com', enabled: true, trustGroup: 'x' }, { id: 'c', email: 'off@example.com', enabled: false, trustGroup: 'x' }] }, usage: { a: usage(40), b: usage(100) } }
function show(metadata: object, more: object = {}) {
    const api = { getMachines: async () => ({ machines: [machine] }), getSession: async () => ({ session: { id: 's', metadata: { machineId: 'm1', host: 'h', ...metadata } } }), getClaudeAccounts: vi.fn(async () => pool), switchClaudeAccount: vi.fn(async () => ({ type: 'success', sessionId: 's2' })), ...more }
    const Rows = () => <dl>{useWhereRuns('s', 'item-1').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    render(<Around api={api}><Rows /></Around>)
    return api
}
afterEach(cleanup)

describe('where a piece of work runs', () => {
    it('the machine and how busy it is, the account and what is used of it; another one is a pick away', async () => {
        const api = show({ flavor: 'claude', claudeAccount: { id: 'a', email: 'a@example.com' } })
        expect(await screen.findByText(/负载 42%，内存剩 35%/)).toBeTruthy(); expect(await screen.findByText(/用了 5 小时 40%/)).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: '账号：a@example.com' }))
        expect(screen.queryByText('off@example.com')).toBeNull()
        fireEvent.click(screen.getByRole('option', { name: /b@example\.com.*用完了/ }))
        await waitFor(() => expect(api.switchClaudeAccount).toHaveBeenCalledWith('s', 'b', true))
        expect(await screen.findByText('换好了，下一句用 b@example.com')).toBeTruthy()
        // The item keeps it for the sessions after this one.
        await waitFor(() => expect(setRun).toHaveBeenCalledWith('item-1', { account: 'b@example.com' }))
    })
    it('right after the change the new session has not said its account: the one that was picked stands there (机器自己的登录)', async () => {
        let changed = false
        show({ flavor: 'claude' }, { getSession: async () => ({ session: { id: 's', metadata: { machineId: 'm1', host: 'h', flavor: 'claude', ...(changed ? {} : { claudeAccount: { id: 'a', email: 'a@example.com' } }) } } }), switchClaudeAccount: async () => { changed = true; return { type: 'success', sessionId: 's2' } } })
        fireEvent.click(await screen.findByRole('button', { name: '账号：a@example.com' })); fireEvent.click(screen.getByRole('option', { name: /b@example/ }))
        expect(await screen.findByRole('button', { name: '账号：b@example.com' })).toBeTruthy(); expect(screen.queryByText('机器自己的登录')).toBeNull()
    })
    it('refused while it works: says why, in the words of the hub', async () => {
        show({ flavor: 'claude', claudeAccount: { id: 'a', email: 'a@example.com' } }, { switchClaudeAccount: async () => { throw new Error('会话仍在执行，请等待当前回合完成后再切换账号') } })
        fireEvent.click(await screen.findByRole('button', { name: '账号：a@example.com' })); fireEvent.click(screen.getByRole('option', { name: /b@example/ }))
        expect(await screen.findByText(/没换成：会话仍在执行/)).toBeTruthy()
    })
    it('Codex has no pool: whose login it is, and no Claude account is asked for', async () => {
        const api = show({ flavor: 'codex' })
        expect(await screen.findByText('这台机器上的 Codex 登录')).toBeTruthy(); expect(api.getClaudeAccounts).not.toHaveBeenCalled()
    })
    it('picked before the start: the accounts of all machines once each, only with a model of Claude', async () => {
        const vm = { ...machine, id: 'm2' }, onPick = vi.fn()
        const api = { getMachines: async () => ({ machines: [machine, vm] }), getClaudeAccounts: async (id: string) => (id === 'm1' ? pool : { ...pool, pool: { ...pool.pool, profiles: [{ id: 'z', email: 'B@example.com', enabled: true, trustGroup: 'x' }] }, usage: {} }) }
        render(<Around api={api}><RunPick accounts onPick={onPick} /></Around>)
        const open = async () => { fireEvent.click(await screen.findByRole('button', { name: '模型和思考' })) }, shut = () => fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
        await open(); fireEvent.click(await screen.findByRole('button', { name: '账号 默认' }))
        expect(within(screen.getByRole('listbox', { name: '账号' })).getAllByRole('option').map((o) => o.textContent)).toEqual(['默认', 'a@example.com5 小时 40%，一周 12%', 'b@example.com5 小时用完了，一周 12%'])
        fireEvent.click(screen.getByRole('option', { name: /^b@example/ })); shut()
        expect(onPick).toHaveBeenLastCalledWith({ model: null, effort: null, account: 'b@example.com' })
        await open(); fireEvent.click(screen.getByRole('button', { name: '账号 默认' })); fireEvent.click(screen.getByRole('option', { name: /^b@example/ })); fireEvent.click(await screen.findByRole('radio', { name: 'Codex' }))
        expect(screen.queryByRole('button', { name: /^账号/ })).toBeNull(); shut()
        expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'gpt-6.3-astra', account: null }))
    })
    it('loadWords', () => {
        const w = (load: object | null, active = true) => loadWords({ ...machine, active, load } as never)
        expect([w({ cores: 4, memGb: 8, load1: 5 }), w({ cores: 4, memGb: 8, load1: 1, memFreePct: 50, battery: { pct: 80, onBattery: true } }), w(null), w({ cores: 4, memGb: 8, load1: 1 }, false)]).toEqual(['负载 125%，很忙', '负载 25%，内存剩 50%，用着电池，剩 80%', '', ''])
    })
})
