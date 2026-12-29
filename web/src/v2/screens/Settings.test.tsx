import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ClaudeAccountPoolView } from '@matemind/protocol/schemas'
import { I18nProvider } from '@/lib/i18n-context'
import { renderPage } from '../testing/renderPage'
import { createMockSource } from '../api/mock'
import { forgetKept } from '../kit'
import { SettingsPage } from './Settings'

const app = vi.hoisted(() => ({ api: null as unknown }))
vi.mock('@/lib/app-context', () => ({ useAppContext: () => { if (!app.api) throw new Error('no app'); return { api: app.api } } }))

const machine = (over: object = {}, meta: object = {}) => ({ id: 'm1', active: true, metadata: { host: 'mini.local', platform: 'darwin', happyCliVersion: '1.0.0', displayName: '书房 mini', env: { TEST_KEY: 'top-secret' }, ...meta }, ...over })
const view = (): ClaudeAccountPoolView => ({
    revision: 'r1', machineLogin: { email: 'own@example.com' },
    pool: { initialAccount: 'a', autoSwitch: false, profiles: [{ id: 'a', email: 'a@example.com', enabled: true, trustGroup: 'personal' }, { id: 'b', email: 'b@example.com', enabled: true, trustGroup: 'personal' }] },
    usage: { a: { five_hour: { status: 'allowed', utilization: 0.4, observedAt: 1 } } },
})
const open = (group?: string, api: object | null = null) => { app.api = api; return renderPage(<I18nProvider><SettingsPage group={group} /></I18nProvider>, createMockSource({ latency: 0 })) }
beforeEach(() => { app.api = null; vi.unstubAllGlobals() })

describe('设置', () => {
    it('the groups are links to their own address; without one the first is open', async () => {
        open()
        const nav = await screen.findByRole('navigation', { name: '设置分组' })
        expect(within(nav).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['general', 'accounts', 'machines', 'work', 'data', 'backup', 'about'].map((g) => `/me/settings?g=${g}`))
        expect(within(nav).getByRole('link', { name: '通用' }).getAttribute('aria-current')).toBe('page')
    })
    it('on a phone the groups are a page, and a group is a page with a way back to them', async () => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('760px'), addEventListener() {}, removeEventListener() {} }))
        open()
        expect(within(await screen.findByRole('list', { name: '设置分组' })).getAllByRole('link')).toHaveLength(7)
        cleanup()
        open('about')
        await screen.findByRole('heading', { level: 1, name: '关于' })
        expect(screen.getByRole('button', { name: '回到收件箱' })).toBeTruthy() // opened by its link: no page before it
        expect(screen.queryByRole('navigation', { name: '设置分组' })).toBeNull()
    })
    it('the look changes at once, also with the arrow keys', async () => {
        open()
        fireEvent.click(await screen.findByRole('radio', { name: '深色' }))
        expect(document.documentElement.dataset.theme).toBe('dark')
        fireEvent.keyDown(screen.getByRole('radio', { name: '深色' }), { key: 'ArrowLeft' })
        expect(document.documentElement.dataset.theme).toBe('light')
    })
    it('what this device keeps: size, Enter, spoken language, pictures', async () => {
        open()
        const pick = async (name: string, option: string) => { fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}：`) })); fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${option}`) })) }
        await pick('字号', '110%')
        expect(document.documentElement.style.getPropertyValue('--app-font-scale')).toBe('1.1')
        await pick('说话用的语言', '日语')
        expect(localStorage.getItem('matemind-voice-lang')).toBe('ja-JP')
        await pick('上传图片时', '不压缩')
        expect(localStorage.getItem('matemind:imageUploadCompressionEnabled')).toBe('0')
        expect(screen.queryByText('每张图不超过')).toBeNull()
        fireEvent.click(screen.getByRole('radio', { name: '换行' }))
        expect(localStorage.getItem('matemind:enterBehavior')).toBe('newline')
    })
    it('sign out asks first, and staying changes nothing', async () => {
        open()
        fireEvent.click(await screen.findByRole('button', { name: /^退出登录/ }))
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '不退了' }))
        expect(screen.queryByRole('dialog')).toBeNull()
    })
    it('sign out takes the login and every word that is only here; how the device is set stays', async () => {
        for (const k of ['matemind_access_token::x', 'matemind_auth_cache::x', 'matemind.draft', 'matemind.draft.item:1', 'matemind.memory.m1', 'matemind.note']) localStorage.setItem(k, 'x')
        localStorage.setItem('matemind-theme', 'dark')
        open()
        fireEvent.click(await screen.findByRole('button', { name: /^退出登录/ }))
        const dialog = screen.getByRole('dialog')
        expect(dialog.textContent).toContain('还没发、还没存的字会清掉')
        fireEvent.click(within(dialog).getByRole('button', { name: '退出' }))
        await waitFor(() => expect(['matemind_access_token::x', 'matemind_auth_cache::x', 'matemind.draft', 'matemind.draft.item:1', 'matemind.memory.m1', 'matemind.note'].filter((k) => localStorage.getItem(k) !== null)).toEqual([]))
        expect(localStorage.getItem('matemind-theme')).toBe('dark')
    })
})

describe('账号', () => {
    const api = (over: object = {}) => ({
        getMachines: async () => ({ machines: [machine()] }), getClaudeAccounts: vi.fn(async () => view()), saveClaudeAccounts: vi.fn(async (_m: string, v: ClaudeAccountPoolView) => ({ ...v, revision: 'r2' })),
        checkClaudeAccount: vi.fn(async () => { throw new Error('尚未登录') }), getMachineCodexCredentials: async () => ({ current: { exists: false, activeProfileId: null, summary: null }, profiles: [] }), ...over,
    })
    it('the order is saved at once, with the revision it started from', async () => {
        const a = api(); open('accounts', a)
        fireEvent.click(await screen.findByRole('button', { name: 'b@example.com 往前排' }))
        await waitFor(() => expect(a.saveClaudeAccounts).toHaveBeenCalledTimes(1))
        expect(a.saveClaudeAccounts.mock.calls[0]![1]).toMatchObject({ revision: 'r1', pool: { initialAccount: 'a', profiles: [{ id: 'b' }, { id: 'a' }] } })
    })
    it('employees use the accounts of the list only: the login of the machine is not one of them, and an empty list says that nothing starts', async () => {
        open('accounts', api()); expect(await screen.findByText('机器自己的登录，员工不用它，只用上面的账号')).toBeTruthy(); expect(screen.queryByText(/开不了工/)).toBeNull(); cleanup()
        const v = view(); open('accounts', api({ getClaudeAccounts: async () => ({ ...v, pool: { ...v.pool, initialAccount: '', profiles: [] } }) })); expect(await screen.findByText(/用 Claude 的员工现在开不了工。加一个邮箱/)).toBeTruthy(); cleanup()
        open('accounts', api({ getClaudeAccounts: async () => ({ ...v, pool: { ...v.pool, profiles: v.pool.profiles.map((p) => ({ ...p, enabled: false })) } }) })); expect(await screen.findByText(/账号都关着/)).toBeTruthy()
    })
    it('a refused change goes back and says why', async () => {
        const a = api({ saveClaudeAccounts: vi.fn(async () => { throw new Error('配置已被别处改过') }) }); open('accounts', a)
        fireEvent.click(await screen.findByRole('switch', { name: '用 b@example.com' }))
        expect((await screen.findByRole('alert')).textContent).toContain('配置已被别处改过')
        expect(screen.getByRole('switch', { name: '用 b@example.com' }).getAttribute('aria-checked')).toBe('true')
    })
    it('a removed one can be taken back', async () => {
        const a = api(); open('accounts', a)
        fireEvent.click(await screen.findByRole('button', { name: 'a@example.com，额度和登录' }))
        fireEvent.click(screen.getByRole('button', { name: '移走' }))
        fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(() => expect(a.saveClaudeAccounts).toHaveBeenCalledTimes(2))
        expect(a.saveClaudeAccounts.mock.calls.map((c) => [c[1].revision, c[1].pool.initialAccount, c[1].pool.profiles.length])).toEqual([['r1', 'b', 1], ['r2', 'a', 2]])
    })
    it('it shows what is used, and a login that fails gives the command', async () => {
        open('accounts', api())
        const line = await screen.findByRole('button', { name: 'a@example.com，额度和登录' })
        expect(line.textContent).toContain('5 小时 40%')
        fireEvent.click(line)
        expect(screen.queryByText(/claude auth login/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: '检查一下' }))
        expect((await screen.findByText(/claude auth login/)).textContent).toContain('claude-accounts/a')
        expect(screen.getByText(/尚未登录/)).toBeTruthy()
    })
    it('a new one needs a right address, and opens on its login', async () => {
        const a = api(); open('accounts', a)
        fireEvent.click(await screen.findByRole('button', { name: '加账号' }))
        const box = within(screen.getByRole('dialog')), mail = box.getByRole('textbox')
        fireEvent.change(mail, { target: { value: 'nobody' } }); fireEvent.click(box.getByRole('button', { name: '加上' }))
        await box.findByText(/邮箱写得不对/)
        expect(a.saveClaudeAccounts).not.toHaveBeenCalled()
        fireEvent.change(mail, { target: { value: 'c@example.com' } }); fireEvent.click(box.getByRole('button', { name: '加上' }))
        await screen.findByText(/claude auth login/)
        expect(screen.queryByRole('dialog')).toBeNull()
    })
    it('with no machine connected it says so', async () => {
        open('accounts', api({ getMachines: async () => ({ machines: [machine({ active: false })] }) }))
        await screen.findByText('没有机器连着')
    })
    it('a Codex login that is pasted stays hidden', async () => {
        open('accounts', api())
        fireEvent.click(await screen.findByRole('button', { name: '加登录' }))
        expect(screen.getByLabelText<HTMLInputElement>('auth.json 的内容').type).toBe('password')
    })
})

describe('机器', () => {
    const api = () => ({ getMachines: async () => ({ machines: [machine()] }), updateMachine: vi.fn(async (_id: string, _p: object) => ({ machine: machine() })) })
    it('a variable is hidden until it is asked for', async () => {
        open('machines', api())
        await screen.findByText('TEST_KEY')
        expect(document.body.textContent).not.toContain('top-secret')
        fireEvent.click(screen.getByRole('button', { name: '显示 TEST_KEY' }))
        expect(document.body.textContent).toContain('top-secret')
    })
    it('name, kind and variables are each saved alone', async () => {
        const a = api(); open('machines', a)
        const name = await screen.findByLabelText('书房 mini 的名字')
        fireEvent.change(name, { target: { value: '客厅 mini' } }); fireEvent.blur(name)
        fireEvent.click(screen.getByRole('radio', { name: '会带走' }))
        await waitFor(() => expect(a.updateMachine).toHaveBeenCalledTimes(2))
        fireEvent.click(screen.getByRole('button', { name: '再加或改一个' }))
        const box = within(screen.getByRole('dialog'))
        fireEvent.change(box.getByRole('textbox'), { target: { value: 'lower=1' } }); await waitFor(() => expect(box.getByRole<HTMLButtonElement>('button', { name: '存下' }).disabled).toBe(false)); fireEvent.click(box.getByRole('button', { name: '存下' }))
        expect(box.getByRole('alert').textContent).toContain('「lower」这一行')
        fireEvent.change(box.getByRole('textbox'), { target: { value: 'MODE=fast' } }); fireEvent.click(box.getByRole('button', { name: '存下' }))
        await waitFor(() => expect(a.updateMachine.mock.calls.map((c) => c[1])).toEqual([{ displayName: '客厅 mini' }, { role: 'portable' }, { env: { TEST_KEY: 'top-secret', MODE: 'fast' } }]))
    })
})

describe('员工开工', () => {
    const flags = { claudeLoginShell: false, codexReportPromptEnabled: false, previewEnabled: true, alwaysYolo: true }
    const api = (over: object = {}) => ({
        getExperimentalSettings: async () => ({ settings: { ...flags, ...over } }), updateExperimentalSettings: vi.fn(async (p: object) => ({ settings: { ...flags, ...p }, switched: 2 })),
        getMemory: async () => ({ memory: { path: '/x', content: '旧的', updatedAt: 1, bytes: 1, version: 'v1', enabled: true, pureContextMode: false } }), updateMemory: vi.fn(async (p: object) => ({ memory: { path: '/x', content: '旧的', updatedAt: 2, bytes: 1, version: 'v2', enabled: true, pureContextMode: false, ...p } })),
    })
    it('waiting for approval can be ended but not started: no page can approve', async () => {
        open('work', api())
        const line = (await screen.findByText('用工具不用等你批准')).closest('li')!
        expect(within(line).queryAllByRole('button')).toHaveLength(0)
        expect(within(line).queryByRole('switch')).toBeNull()
    })
    it('off: one click ends the waiting', async () => {
        const a = api({ alwaysYolo: false }); open('work', a)
        fireEvent.click(await screen.findByRole('button', { name: '改成不用等' }))
        await waitFor(() => expect(a.updateExperimentalSettings).toHaveBeenCalledWith({ alwaysYolo: true }))
        await screen.findByText('打开了，正在做的 2 个也换过来了')
    })
    it('words that are not saved stay when the sheet closes', async () => {
        const a = api(); open('work', a)
        fireEvent.click(await screen.findByRole('button', { name: '看和改' }))
        fireEvent.change(screen.getByLabelText('每个员工开工时都会看到'), { target: { value: '新的' } })
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
        await screen.findByText('改了还没存')
        fireEvent.click(screen.getByRole('button', { name: '看和改' }))
        fireEvent.click(screen.getByRole('button', { name: '存下' }))
        await waitFor(() => expect(a.updateMemory).toHaveBeenCalledWith({ content: '新的', baseVersion: 'v1', updatedBy: 'user:web:settings' }))
    })
    it('words that are not saved are here after a reload; what was changed elsewhere is not written over unseen', async () => {
        open('work', api())
        fireEvent.click(await screen.findByRole('button', { name: '看和改' }))
        fireEvent.change(screen.getByLabelText('每个员工开工时都会看到'), { target: { value: '我写的' } })
        cleanup(); forgetKept() // a reload: only the device remembers
        const now = { path: '/x', content: '别处改的', updatedAt: 3, bytes: 1, version: 'v3', enabled: true, pureContextMode: false }, a = { ...api(), getMemory: async () => ({ memory: now }) }
        open('work', a)
        await screen.findByText('改了还没存')
        fireEvent.click(screen.getByRole('button', { name: '看和改' }))
        await screen.findByText(/备忘刚在别处改过/)
        fireEvent.click(screen.getByRole('button', { name: '看那边的' }))
        expect(screen.getByLabelText('现在的内容').textContent).toBe('别处改的')
        expect((screen.getByLabelText('每个员工开工时都会看到') as HTMLTextAreaElement).value).toBe('我写的')
        fireEvent.click(screen.getByRole('button', { name: '存我的，盖掉那边的' }))
        await waitFor(() => expect(a.updateMemory).toHaveBeenCalledWith({ content: '我写的', baseVersion: 'v3', updatedBy: 'user:web:settings' }))
        await screen.findByText('存好了，之后开工的看新的')
    })
})

describe('用量和报告', () => {
    const totals = (totalTokens: number) => ({ inputTokens: 0, cachedInputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens })
    const part = (provider: string, available: boolean) => ({ provider, available, roots: [], filesScanned: 3, parseErrors: 0, eventCount: 1, last30DaysEventCount: 1, allTime: totals(35_680_963_678), last30Days: totals(20_000), estimatedCost: { last30DaysUsd: 12.4, allTimeUsd: 1234 } })
    it('big numbers in words; a tool that was never used is left out; the address goes back to the old one', async () => {
        const updateReportDomainSettings = vi.fn(async (_p: object) => ({ settings: { value: 'https://b.example', source: 'default', envOverride: false } }))
        open('data', { getCleanup: () => new Promise(() => {}), getUsageOverview: async () => ({ success: true, overview: { generatedAt: 1, windowDays: 30, claude: part('claude', true), codex: part('codex', false) } }), getReportDomainSettings: async () => ({ settings: { value: 'https://a.example', source: 'file', envOverride: false } }), updateReportDomainSettings })
        const table = await screen.findByRole('table', { name: '用量' })
        expect(within(table).getAllByRole('cell').map((c) => c.textContent)).toEqual(['$12', '2 万', '$1,234', '356.8 亿'])
        const address = await screen.findByLabelText('分享报告的网址开头')
        fireEvent.change(address, { target: { value: 'reports' } }); fireEvent.blur(address)
        expect((await screen.findByRole('alert')).textContent).toContain('网址要写全')
        expect(updateReportDomainSettings).not.toHaveBeenCalled()
        fireEvent.click(await screen.findByRole('button', { name: '用回原来的' }))
        await waitFor(() => expect(updateReportDomainSettings).toHaveBeenCalledWith({ domain: null }))
    })
})
