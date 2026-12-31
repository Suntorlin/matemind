import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { I18nProvider } from '@/lib/i18n-context'
import { SourceContext } from '../api/hooks'
import { accountName, createHubSource, plainEvent, scheduleCount, scheduleTask } from '../api/hub'
import { createMockSource } from '../api/mock'
import type { InboxEntry, Runtime, Schedule, ScheduleChange } from '../api/model'
import type { DataSource } from '../api/source'
import { clearToast } from '../kit'
import { v2Routes } from '../routes'

const wall = vi.hoisted(() => ({ api: null as unknown }))
vi.mock('@/lib/app-context', () => ({ useAppContext: () => { if (!wall.api) throw new Error('no app'); return { api: wall.api } } }))

function open(path: string, over: Partial<DataSource> = {}) {
    const source = Object.assign(createMockSource({ latency: 0 }), over)
    const root = createRootRoute({ component: () => <SourceContext.Provider value={source}><Outlet /></SourceContext.Provider> })
    const router = createRouter({ routeTree: root.addChildren([...v2Routes(root)]), history: createMemoryHistory({ initialEntries: [path] }) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    render(<I18nProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 0 } } })}><RouterProvider router={router as any} /></QueryClientProvider></I18nProvider>)
    return { source, router }
}
beforeEach(() => { wall.api = null; Element.prototype.scrollTo = () => {}; vi.stubGlobal('scrollTo', () => {}) })
afterEach(() => { cleanup(); clearToast(); vi.unstubAllGlobals() })

const plan = (id: string, over: Partial<Schedule> = {}): Schedule => ({ id, employeeId: 'qh', state: 'done', when: '每天 09:00', what: `任务 ${id}`, last: '还没做过', next: '打开后才排', paused: true, section: 'off', kind: 'repeat', cron: '0 9 * * *', prompt: `完整内容 ${id}`, ...over })
const plans = (list: Schedule[]) => ({ schedules: async () => ({ summary: scheduleCount(list), failed: null, schedules: list }) })

describe('我', () => {
    it('任务总览 is first, one line per place with its counts; a count that was not read is left out', async () => {
        const { router } = open('/me', { ...plans([plan('a'), plan('b', { paused: false, section: 'later' }), plan('c', { kind: 'once', past: true })]), handover: async () => null })
        const list = await screen.findByRole('list', { name: '我的' })
        expect(within(list).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/me/overview', '/me/memory', '/handover', '/me/schedules', '/me/runtime', '/me/gallery', '/me/settings'])
        const at = (name: RegExp) => within(list).getByRole('link', { name })
        await waitFor(() => expect(within(at(/^定时/)).getAllByRole('img').map((x) => x.getAttribute('aria-label'))).toEqual(['开着 1', '暂停 1', '过期了 1']))
        expect(within(at(/^交班/)).queryByRole('img')).toBeNull()
        fireEvent.click(at(/^定时/))
        await waitFor(() => expect(router.state.location.pathname).toBe('/me/schedules'))
        // The page says the same numbers.
        const head = (await screen.findByRole('heading', { level: 1, name: '定时' })).parentElement!
        expect(['开着 1', '暂停 1', '过期了 1'].map((n) => within(head).getByRole('img', { name: n })).length).toBe(3)
    })
    it('when nothing can be read it still has its title and the way to every place, and a retry', async () => {
        const fail = async () => { throw new Error('服务器没响应') }
        open('/me', { me: fail, overview: fail, schedules: fail, runtime: fail, home: fail, memoryStages: fail, handover: fail })
        await screen.findByText(/名字和数没取到/)
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('我')
        expect(within(screen.getByRole('list', { name: '我的' })).getAllByRole('link')).toHaveLength(7)
        expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    })
})

describe('定时', () => {
    it('groups say what they hold; expired ones are folded away', async () => {
        open('/me/schedules', plans([plan('a'), plan('b', { kind: 'once', past: true, when: '12-19 18:00' })]))
        const fold = (await screen.findByText('过期的')).closest('details')!
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['每天每周的'])
        expect(fold.open).toBe(false)
        expect(fold.textContent).toContain('任务 b')
        expect(fold.textContent).not.toContain('任务 a')
    })
    it('20 or fewer show all; of more, 15 and then the rest', async () => {
        open('/me/schedules', plans(Array.from({ length: 21 }, (_, i) => plan(`n${i}`))))
        const list = await screen.findByRole('list', { name: '每天每周的' })
        expect(within(list).getAllByRole('switch')).toHaveLength(15)
        fireEvent.click(screen.getByRole('button', { name: '还有 6 个 ›' }))
        expect(within(list).getAllByRole('switch')).toHaveLength(21)
    })
    it('the switch turns one on, and 撤回 stops it again', async () => {
        const editSchedule = vi.fn(async (_: string, c: ScheduleChange) => plan('a', { paused: !!c.paused, next: '明天 09:00' }))
        open('/me/schedules', { ...plans([plan('a')]), editSchedule })
        fireEvent.click(await screen.findByRole('switch', { name: '任务 a，暂停' }))
        await waitFor(() => expect(editSchedule).toHaveBeenCalledWith('a', { paused: false }, expect.anything()))
        await screen.findByText('打开了，下次 明天 09:00')
        fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(() => expect(editSchedule).toHaveBeenLastCalledWith('a', { paused: true }, expect.anything()))
    })
    it('the time is edited in place; a sentence it cannot read is refused and stays', async () => {
        const editSchedule = vi.fn(async () => plan('a'))
        open('/me/schedules', { ...plans([plan('a')]), editSchedule })
        const box = await screen.findByLabelText<HTMLInputElement>('任务 a，什么时候做')
        fireEvent.change(box, { target: { value: '每两周 9 点' } }); fireEvent.blur(box)
        expect((await screen.findByRole('alert')).textContent).toContain('现在只认')
        expect(box.value).toBe('每两周 9 点')
        expect(editSchedule).not.toHaveBeenCalled()
        fireEvent.change(box, { target: { value: '每周一早上十点半' } }); fireEvent.blur(box)
        await waitFor(() => expect(editSchedule).toHaveBeenCalledWith('a', { cron: '30 10 * * 1' }, expect.anything()))
    })
    it('a row opens on the whole text and runs once', async () => {
        const rerunSchedule = vi.fn(async () => {})
        open('/me/schedules', { ...plans([plan('a')]), rerunSchedule })
        fireEvent.click(await screen.findByText('任务 a'))
        const box = await screen.findByRole('dialog', { name: '任务 a' })
        expect(within(box).getByLabelText<HTMLTextAreaElement>('要做什么').value).toBe('完整内容 a')
        fireEvent.click(within(box).getByRole('button', { name: '现在做一次' }))
        await waitFor(() => expect(rerunSchedule).toHaveBeenCalledWith('a', expect.any(String)))
    })
    it('a new one: one sentence, what was understood, then 建好', async () => {
        const createSchedule = vi.fn(async () => plan('new'))
        open('/me/schedules', { createSchedule })
        fireEvent.click(await screen.findByRole('button', { name: '新建' }))
        const box = screen.getByRole('dialog', { name: '新建定时' })
        expect(within(box).getByRole<HTMLButtonElement>('button', { name: '建好' }).disabled).toBe(true)
        fireEvent.change(within(box).getByRole('textbox'), { target: { value: '每天早上 9 点让橱窗编辑看昨天的数据' } })
        await within(box).findByText(/^每天 09:00，.+时间$/)
        await within(box).findByText('看昨天的数据')
        await waitFor(() => expect(within(box).getByRole<HTMLButtonElement>('button', { name: '建好' }).disabled).toBe(false))
        fireEvent.click(within(box).getByRole('button', { name: '建好' }))
        await waitFor(() => expect(createSchedule).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'qh', cron: '0 9 * * *', whoLine: '橱窗编辑：看昨天的数据' }), expect.any(String)))
    })
    it('a new one shows first, and the toast turns it on', async () => {
        const list = [plan('a')], editSchedule = vi.fn(async () => plan('z'))
        open('/me/schedules', {
            schedules: async () => ({ summary: scheduleCount(list), failed: null, schedules: [...list] }), editSchedule,
            createSchedule: async (d) => { list.push(plan('z', { what: '看昨天的数据', prompt: d.prompt })); return list.at(-1)! },
        })
        fireEvent.click(await screen.findByRole('button', { name: '新建' }))
        const box = screen.getByRole('dialog')
        fireEvent.change(within(box).getByRole('textbox'), { target: { value: '每天早上 9 点让橱窗编辑看昨天的数据' } })
        await waitFor(() => expect(within(box).getByRole<HTMLButtonElement>('button', { name: '建好' }).disabled).toBe(false))
        fireEvent.click(within(box).getByRole('button', { name: '建好' }))
        const made = await screen.findByRole('list', { name: '刚建的' })
        expect(made.textContent).toContain('看昨天的数据')
        expect(screen.getAllByText('看昨天的数据')).toHaveLength(1)
        expect(screen.getAllByRole('heading', { level: 2 })[0].textContent).toBe('刚建的')
        fireEvent.click(screen.getByRole('button', { name: '现在打开' }))
        await waitFor(() => expect(editSchedule).toHaveBeenCalledWith('z', { paused: false }, expect.anything()))
    })
    it('定时 and 我 say the same number', async () => {
        const row = (id: string, cron: string, enabled = false) => ({ id, name: id, cron, timezone: 'Asia/Shanghai', enabled, mode: 'isolated', ownerLineId: null, targetLineId: null, employeeId: null, prompt: 'x', nextRunAt: null, lastRun: null })
        const items = [row('a', '0 9 * * *'), row('b', '0 9 * * 1', true), row('c', '@once 2020-01-01T00:00:00.000Z'), row('d', '@manual')]
        vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(url.includes('/schedules') ? { items } : url.endsWith('/me') ? { name: 'n' } : {}), { status: /schedules|\/me$/.test(url) ? 200 : 503 }))
        const hub = createHubSource({ url: (p) => `http://hub${p}`, token: () => null })
        const page = (await hub.schedules()).summary
        expect(page).toBe('开着 1 个，暂停 2 个，另有 1 个过期了')
        expect((await hub.me()).schedules.value).toBe(page)
    })
    it('over 12 there is a search, and it also finds expired ones', async () => {
        open('/me/schedules', plans([...Array.from({ length: 13 }, (_, i) => plan(`n${i}`)), plan('old', { kind: 'once', past: true, what: '旧的复查' })]))
        fireEvent.change(await screen.findByLabelText('找一个定时'), { target: { value: '复查' } })
        await waitFor(() => expect(screen.queryByText('任务 n0')).toBeNull())
        expect(screen.getByText('旧的复查').closest('details')!.open).toBe(true)
    })
    it('names lose what the row already shows', () => {
        expect(scheduleTask('只做一次 · 12-19 18:00 · 12-18 上线影响复查 · 24h')).toBe('上线影响复查，24h')
        expect(scheduleTask('12-22 简报补"品牌卡"一节（一次）')).toBe('简报补"品牌卡"一节')
        expect(scheduleTask('13:52 跟进分身 0000aa03 的重启核对')).toBe('跟进分身的重启核对')
        expect(scheduleTask('12-18')).toBe('12-18')
    })
})

const tree = (over: Partial<Runtime> = {}): Partial<DataSource> => ({ runtime: async () => ({ summary: '', stuck: null, tree: [], last24h: '', ...over }), recentEvents: async () => [], items: async () => ({ summary: '', items: [], doneCount: 0 }), home: async () => ({ decided: [], now: null, inbox: [], items: [], notes: [], itemCount: 0 }) })
const held = (id: string, pauseReason: string, now: string) => ({ itemId: id, title: `事 ${id}`, employeeId: 'qh', state: 'done' as const, now, paused: true, pauseReason, kids: [] })

describe('运行情况', () => {
    it('says when nothing needs the user; the reason most items stopped for shows once', async () => {
        open('/me/runtime', tree({ tree: [held('a', 'trial', '暂停：实例还在试用期'), held('b', 'trial', '暂停：实例还在试用期'), held('c', 'draft', '暂停：先记下了，还没交给员工开工')] }))
        await screen.findByText('没有卡住的，不用你管')
        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('运行情况')
        expect(screen.getByRole('heading', { name: '单独暂停的' }).parentElement!.textContent).toContain('3，试用期，等你放开')
        expect([...document.querySelectorAll('summary')].some((x) => x.textContent!.includes('试用期'))).toBe(false)
        expect(screen.getByText('先记下了，还没交给员工开工')).toBeTruthy()
    })
    it('暂停 and 先记下 are the numbers of 任务总览, counted in things; people who stand still are named as people', async () => {
        const o = await createMockSource({ latency: 0 }).overview()
        const employees = [{ ...o.employees[0]!, employeeId: 'ds', running: 0, held: 1, noted: 3 }, { ...o.employees[0]!, employeeId: 'qh', running: 0, held: 0, noted: 2 }]
        const at = { ...tree({ tree: [{ ...held('m1', 'trial', '暂停'), employeeId: 'ds', resident: true, title: '店面设计师的主线' }, held('x', 'draft', '暂停')] }), overview: async () => ({ ...o, employees }) }
        open('/me/runtime', at)
        await screen.findByRole('heading', { name: /^暂停的员工/ })
        const head = (await screen.findByRole('heading', { level: 1, name: '运行情况' })).parentElement!
        await waitFor(() => expect(within(head).getByRole('img', { name: '先记下 5' })).toBeTruthy())
        expect(within(head).getByRole('img', { name: '暂停 1' })).toBeTruthy()
        const row = screen.getByText('店面设计师').closest('details')!
        expect([within(row).getByRole('img', { name: '暂停 1' }), within(row).getByRole('img', { name: '先记下 3' })]).toHaveLength(2)
        expect(screen.queryByRole('heading', { name: /^(暂停(?!的员工)|先记下)/ })).toBeNull()
    })
    it('on trial 接着做 is not offered; when only the hub knows, its no has no 重试', async () => {
        const pauseItem = vi.fn(async () => { throw Object.assign(new Error('试用冻结期，确认前不起会话'), { code: 'paused' }) })
        open('/me/runtime', { ...tree({ tree: [{ ...held('a', 'trial', '暂停'), employeeId: 'ds' }, held('b', 'user', '暂停')] }), pauseItem })
        const list = await screen.findByRole('list', { name: '单独暂停的' })
        expect(within(list).getAllByRole('button', { name: '继续', hidden: true })).toHaveLength(1)
        fireEvent.click(within(list).getByRole('button', { name: '继续', hidden: true }))
        await waitFor(() => expect(within(list).getAllByText('试用期暂停，放开后再继续')).toHaveLength(2))
        expect(within(list).queryByRole('button', { name: '重试', hidden: true })).toBeNull()
        expect(document.body.textContent).not.toMatch(/会话，|冻结/)
    })
    it('what hangs stands there with the way out, as on 收件箱; an account that must sign in is one click away', async () => {
        open('/me/runtime', { recentEvents: async () => [] })
        const must = await screen.findByRole('list', { name: '要你管的' })
        const row = within(must).getByText('云朵桌面版上线').closest('li')!
        expect(within(row).getByRole('button', { name: '放开它' })).toBeTruthy()
        cleanup()
        open('/me/runtime', tree({ accounts: [{ id: 'x', label: '尾号 9f3a 的 Claude 账号', state: 'auth_failed', resetsAt: null }], machines: [{ id: 'm', name: 'Mac mini', online: true, sessions: 2 }, { id: 'n', name: 'vm', online: false, sessions: 0 }] }))
        expect((await screen.findByRole('link', { name: /尾号 9f3a 的 Claude 账号要重新登录/ })).getAttribute('href')).toBe('/me/settings?g=accounts')
        expect(screen.getByRole('img', { name: '在线的机器 1/2' })).toBeTruthy()
    })
    it('the number is the one of 卡住了 on 收件箱: a part that failed long ago or an alert of a closed thing is not one; what is over is counted, not laid out', async () => {
        const kid = (id: string, more: object = {}) => ({ id, kind: '分身' as const, employeeId: 'qh', text: `分身 ${id}`, last: '最近：昨天', time: '结束了', ...more })
        const card = (id: string, item: string, more: object = {}) => ({ id, group: 'stuck' as const, employeeId: 'qh', state: 'stuck' as const, say: `告警 ${id}`, ctx: '', when: '', to: { kind: 'item' as const, id: item }, item, createdAt: 1, ...more })
        const item = (id: string, side: string, state: string) => ({ id, title: `事 ${id}`, status: '', employeeId: 'qh', state, side, updatedAt: 1 })
        const base = await createMockSource({ latency: 0 }).home()
        open('/me/runtime', { ...tree({ tree: [{ ...held('m', '', ''), paused: false, resident: true, state: 'busy', kids: [kid('open', { time: '昨天' }), kid('failed', { error: '没做成', over: true }), ...Array.from({ length: 30 }, (_, i) => kid(`c${i}`, { over: true }))] }] }),
            items: async () => ({ summary: '', doneCount: 0, items: [item('gone', 'done', 'done'), item('dead', 'done', 'stuck'), item('runs', 'team', 'busy')] as never }),
            home: async () => ({ ...base, inbox: [card('a', 'gone'), card('b', 'dead', { hang: true }), card('c', 'runs', { hang: true })] }) })
        const must = await screen.findByRole('list', { name: '要你管的' })
        expect(within(must).getAllByRole('listitem').map((x) => /告警 \w/.exec(x.textContent!)?.[0])).toEqual(['告警 b'])
        expect(screen.getByText('分身 open')).toBeTruthy()
        expect(screen.queryByText('分身 failed')).toBeNull(); expect(screen.queryByText('分身 c0')).toBeNull()
        expect(screen.getByText('另有 31 条结束了，在事项的「做完的」里。')).toBeTruthy()
    })
    it('危险命令 stand in a part of their own: not under 要你管, nothing to press; a push without a reason says so', async () => {
        const base = createMockSource({ latency: 0 })
        open('/me/runtime', { dangers: async () => [{ id: 'd1', what: '推送代码（git push）', employeeId: 'ds', item: 'i-home', when: '21:03', times: 4, unsaid: 3 }, { id: 'd2', what: '部署', employeeId: 'ds', item: 'c-ds', when: '20:10' }], home: base.home })
        const list = await screen.findByRole('list', { name: '危险命令' }), row = within(list).getByText('推送代码（git push）').closest('a')!
        expect(row.getAttribute('href')).toBe('/items/i-home')
        expect(within(row).getByText('3 次没写依据')).toBeTruthy()
        expect(within(list).getAllByText(/没写依据/).length).toBe(1)
        expect(await within(list).findByText('Matemind 新首页')).toBeTruthy()
        expect(within(list).getByText(/的对话$/)).toBeTruthy()
        expect(within(list).queryByRole('button')).toBeNull()
        expect(screen.queryByRole('list', { name: '要你管的' })?.textContent ?? '').not.toContain('推送代码')
    })

    it('what was done on the word of the user is told apart from a 危险命令, and opens in place on the reason and the way back', async () => {
        const base = createMockSource({ latency: 0 })
        open('/me/runtime', { dangers: async () => [{ id: 'r1', what: '换了首页横幅', employeeId: 'ds', item: 'i-home', when: '21:03', record: { why: '你说过「横幅可以换」', back: '换回旧图' } }], home: base.home })
        const list = await screen.findByRole('list', { name: '没再问你、直接做的' }), line = within(list).getByRole('group')
        expect(screen.queryByRole('list', { name: '危险命令' })).toBeNull(); expect(line.hasAttribute('open')).toBe(false)
        fireEvent.click(line.querySelector('summary')!)
        expect(within(line).getByText('换回旧图')).toBeTruthy()
        expect(within(line).getByText('你说过「横幅可以换」')).toBeTruthy()
        expect(await within(line).findByRole('button', { name: '打开「Matemind 新首页」 ›' })).toBeTruthy()
    })

    it('a system issue is known by its fixed start even with an employee; it opens on its whole text; 知道了 takes it away and 撤回 puts it back', async () => {
        const base = createMockSource({ latency: 0 })
        const issue: InboxEntry = { id: 'f1', group: 'stuck', employeeId: 'qh', state: 'stuck', say: '遗留问题 3 天没人再提：血压没存上', ctx: '', when: '昨天', to: null, createdAt: 0 }
        let there = true
        const dismissInbox = vi.fn(async (_id: string) => { there = false }), undoDecision = vi.fn(async (_id: string) => { there = true })
        open('/me/runtime', { ...tree(), home: async () => ({ ...(await base.home()), inbox: there ? [issue] : [] }), dismissInbox, undoDecision })
        fireEvent.click(await screen.findByText('血压没存上'))
        const sheet = screen.getByRole('dialog', { name: '遗留问题' })
        expect(sheet.textContent).toContain('3 天没人再提')
        fireEvent.keyDown(sheet, { key: 'Escape' })
        fireEvent.click(screen.getByRole('button', { name: '知道了：血压没存上' }))
        await waitFor(() => expect(screen.queryByText('血压没存上')).toBeNull())
        expect(dismissInbox.mock.calls[0]![0]).toBe('f1')
        fireEvent.click(screen.getByRole('button', { name: '撤回' }))
        await screen.findByText('血压没存上')
        expect(undoDecision.mock.calls[0]![0]).toBe('f1')
    })
    it('the same event again and again is one line with how many times', async () => {
        const e = (id: number, text: string) => ({ id, at: 0, when: `${id} 分钟前`, kind: '机器', text, lineId: null })
        open('/me/runtime', { ...tree(), recentEvents: async () => [e(1, 'vm 断开了'), e(2, '记下了一条记忆'), e(3, 'vm 断开了')] })
        const list = await screen.findByRole('list', { name: '最近动静' })
        expect(within(list).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['vm 断开了2 次，1 分钟前', '记下了一条记忆2 分钟前'])
    })
    it('a failed read says so and can be tried again', async () => {
        const runtime = vi.fn(async () => { throw new Error('服务器没响应') })
        open('/me/runtime', { ...tree(), runtime })
        await screen.findByText(/运行情况没取到/)
        fireEvent.click(screen.getByRole('button', { name: '重试' }))
        await waitFor(() => expect(runtime).toHaveBeenCalledTimes(2))
    })
})

describe('最近动静 in words', () => {
    const names = { line: (id: string | null) => (id === 'L' ? '价格页' : id ? `线 ${id}` : '系统'), rule: (k: string) => (k === 'r' ? '方案第 18 行：遗留问题 3 天没解决，提醒你一次' : k) }
    const say = (type: string, data: Record<string, unknown> = {}, lineId: string | null = null) => plainEvent({ id: 1, type, at: 0, actor: 'x', lineId, data }, names, () => 'Mac mini')
    it('has words for every action a memory write can carry', () => {
        const said = ['created', 'candidate', 'merged', 'superseded', 'conflict', 'dropped:not_worth', 'dropped:secret', 'dropped:progress'].map((action) => say('memory_written', { action }))
        expect(said.slice(0, 5)).toEqual(['记下了一条记忆', '记下了一条候选记忆', '把一条记忆并进了已有的', '用新的说法换掉了一条记忆', '发现两条记忆说法不一样'])
        expect(new Set(said.slice(5))).toEqual(new Set(['有一条没有记下来']))
    })
    it('never shows a raw word or an id, also for one it does not know', () => {
        const raw: [string, string, string[]][] = [
            ['memory_written', 'action', ['brand_new']], ['round_end', 'outcome', ['success', 'failed', 'aborted', 'zzz']], ['rebound', 'reason', ['open', 'account', 'compact', 'resume', 'wake', 'retry', 'zzz']],
            ['spawn', 'status', ['requested', 'bound', 'failed', 'stopped', 'zzz']], ['line_paused', 'reason', ['trial', 'draft', 'user', 'spawn_failed', 'paused', 'manual', 'zzz']], ['line_status', 'to', ['opening', 'running', 'blocked', 'delivered', 'closed', 'failed', 'zzz']],
            ['inbox_item', 'kind', ['decision', 'delivery', 'violation', 'fault', 'digest', 'zzz']], ['job_run', 'job', ['memory.nightly', 'monitor.health', 'events.archive', 'zzz']], ['user_decision', 'choice', ['a', 'yes']],
            ['heal', 'ruleKey', ['r', 'guard.x']], ['rule_hit', 'ruleKey', ['r', 'guard.x']], ['memory_recalled', 'mode', ['inject']], ['line_opened', 'kind', ['main']], ['line_resumed', 'holdId', ['h']], ['enqueued', 'kind', ['ask']], ['round_claimed', 'roundId', ['x']],
            ['round_uncertain', 'roundId', ['x']], ['delivered', 'kind', ['x']], ['user_message', 'messageId', ['x']], ['tool_call', 'tool', ['Bash']], ['approval_wait', 'tool', ['Bash']], ['account_state', 'state', ['ok', 'zzz']], ['machine_state', 'online', ['']], ['something_new', 'x', ['y']],
        ]
        for (const [type, key, values] of raw) for (const v of values) for (const line of ['L', 'deadbeef']) expect(say(type, { [key]: v }, line).replace(/Claude|Mac mini/g, ''), `${type} ${v}`).not.toMatch(/[A-Za-z_]|deadbeef/)
        expect(say('rule_hit', { ruleKey: 'r', target: 'issue:0000abcd' })).toBe('遗留问题 3 天没解决，提醒你一次')
    })
    it('an account is told apart by what the hub gives', () => {
        expect(['unknown', '', 'test@example.com', '0000abcd', '00000000-0000-4000-8000-00000000ef01', '主号'].map(accountName)).toEqual(['一个 Claude 账号', '一个 Claude 账号', 'Claude 账号 test', '尾号 abcd 的 Claude 账号', '尾号 ef01 的 Claude 账号', 'Claude 账号 主号'])
    })
})

describe('展厅', () => {
    const DAY = 86_400_000, now = Date.now()
    const work = (id: string, over: object = {}) => ({ reportId: id, title: `报告 ${id}`, lead: null, stats: [], keyStat: null, coverPath: null, sharePath: `/share/r/${id}`, shareUrl: `https://x/${id}`, sessionId: null, status: null, hasPage: false, assetCount: 0, createdAt: now - DAY, updatedAt: now - DAY, addedAt: now - DAY, starredAt: null, expiresAt: null, ...over })
    const api = () => ({
        getGallery: async () => ({ items: [work('a'), work('b', { expiresAt: now - 1 })] }), getSessions: async () => ({ sessions: [] }), hubUrl: (p: string) => p,
        getGalleryCandidates: async () => ({ candidates: [] }), getGalleryCandidateBuckets: async () => ({ buckets: [] }),
        putGalleryEntry: vi.fn(async () => ({ item: work('a', { starredAt: now }) })), removeGalleryEntry: vi.fn(async () => {}),
    })
    it('expired ones have their own view, an empty view is not offered, and a star is kept', async () => {
        const a = api(); wall.api = a
        open('/me/gallery')
        await screen.findAllByText('报告 a')
        expect(screen.queryAllByText('报告 b')).toHaveLength(0)
        fireEvent.click(screen.getByRole('button', { name: /^(收藏|Star)：/ }))
        await waitFor(() => expect(a.putGalleryEntry).toHaveBeenCalledWith('a', { starred: true }))
        fireEvent.click(screen.getByRole('button', { name: /^看哪些/ }))
        expect(screen.queryByRole('option', { name: /快到期/ })).toBeNull()
        fireEvent.click(screen.getByRole('option', { name: /已过期/ }))
        await screen.findAllByText('报告 b')
    })
    it('员工手册 is a category of its own, and a handbook opened by its link comes back to it', async () => {
        const a = api(); a.getGallery = async () => ({ items: [work('a'), work('h', { handbook: 'qh' })] }); wall.api = { ...a, openHandbook: async () => ({ item: null }) }
        const { router } = open('/me/gallery')
        await screen.findAllByText('报告 a')
        expect(screen.queryAllByText('报告 h')).toHaveLength(0)
        fireEvent.click(screen.getByRole('radio', { name: '员工手册' }))
        await screen.findAllByText('报告 h')
        expect(screen.queryAllByText('报告 a')).toHaveLength(0)
        cleanup()
        const second = open('/me/gallery?r=h')
        await screen.findAllByText('报告 h')
        await second.router.navigate({ to: '/me/gallery' as never })
        expect((await screen.findByRole('radio', { name: '员工手册' })).getAttribute('aria-checked')).toBe('true')
        expect(router).toBeTruthy()
    })
    it('opening a handbook starts its time again before it shows, also one that ran out; another work is left alone', async () => {
        const a = api(), openHandbook = vi.fn(async () => ({ item: work('h', { handbook: 'qh', expiresAt: now + 3 * DAY }) }))
        a.getGallery = async () => ({ items: [work('a'), work('h', { handbook: 'qh', expiresAt: now - 1 })] }); wall.api = { ...a, openHandbook }
        open('/me/gallery')
        fireEvent.click(await screen.findByRole('radio', { name: '员工手册' }))
        await screen.findAllByText('报告 h')
        expect(openHandbook).not.toHaveBeenCalled()
        cleanup(); open('/me/gallery?r=h')
        await screen.findByText('分享链接还剩 3 天，你每次点开会重新算 3 天')
        expect(openHandbook.mock.calls).toEqual([['h']])
        cleanup(); open('/me/gallery?r=a')
        await screen.findAllByText('报告 a')
        expect(openHandbook).toHaveBeenCalledTimes(1)
    })
    it('the page of an employee leads to his handbook', async () => {
        wall.api = { ...api(), getHandbooks: async () => ({ handbooks: [{ employeeId: 'qh', reportId: 'h', title: '《橱窗手册》', lead: '先定主题。', updatedAt: now }] }) }
        open('/staff/qh')
        expect((await screen.findByRole('link', { name: /《橱窗手册》/ })).getAttribute('href')).toBe('/r/h')
        cleanup()
        open('/staff/ch')
        await screen.findByRole('radio', { name: '事情' })
        expect(screen.queryByRole('list', { name: '手册' })).toBeNull()
    })
    it('a picture that cannot be read gives way to the drawn print', async () => {
        const a = api(); a.getGallery = async () => ({ items: [work('a', { coverPath: '/cover/a.png' as never })] }); wall.api = a
        open('/me/gallery')
        await screen.findAllByText('报告 a')
        const img = document.querySelector('img.gallery-cover-img')!
        expect(document.querySelector('.gallery-cover-art')).toBeNull()
        fireEvent.error(img)
        await waitFor(() => expect(document.querySelector('.gallery-cover-art')).toBeTruthy())
        expect(document.querySelector('img.gallery-cover-img')).toBeNull()
    })
    it('without a login it says so', async () => {
        open('/me/gallery')
        await screen.findByText('登录后才能看展厅')
    })
})

describe('memories that did not fit at a start', () => {
    it('says whose and how many, and that is no failed job', () => {
        const names = { line: () => '系统', rule: (k: string) => k }
        expect(plainEvent({ id: 1, type: 'job_run', at: 0, actor: 'system:memory', lineId: null, data: { job: 'memory.left_out:3:店面设计师', ok: false, ms: 0 } }, names, () => 'Mac mini')).toBe('店面设计师开工时有 3 条记忆没带上')
    })
})
