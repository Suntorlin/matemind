import { describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import type { Item } from '../api/model'
import { SourceError } from '../api/source'
import { renderAt, renderPage } from '../testing/renderPage'
import { PersonPage } from './Person'

describe('PersonPage', () => {
    it('one dark button goes straight to what waits for the user', async () => {
        const router = renderPage(<PersonPage id="cr" />)
        fireEvent.click(await screen.findByRole('button', { name: '要你定：冬季橱窗用哪张海报？' }))
        await waitFor(() => expect(router.state.location.href).toBe('/review?a=report%3Acover%3A0'))
    })

    it('跟他说 opens the main conversation', async () => {
        const src = createMockSource({ latency: 0 }), main = (await src.employee('ch')).mainConversationId
        const router = renderPage(<PersonPage id="ch" />, src)
        fireEvent.click(await screen.findByRole('button', { name: '跟他说' }))
        await waitFor(() => expect(router.state.location.pathname).toBe(`/items/${main}`))
    })

    it('changes the role in place and can take it back', async () => {
        const src = createMockSource({ latency: 0 }), before = (await src.employee('ch')).role
        renderPage(<PersonPage id="ch" />, src)
        fireEvent.click(await screen.findByRole('button', { name: /^职责：/ }))
        const box = await screen.findByRole('textbox', { name: '职责' })
        expect(document.activeElement).toBe(box)
        fireEvent.change(box, { target: { value: '只管云朵桌面版' } })
        fireEvent.keyDown(box, { key: 'Enter' })
        await screen.findByText('职责改好了')
        expect((await src.employee('ch')).role).toBe('只管云朵桌面版')
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(async () => expect((await src.employee('ch')).role).toBe(before))
    })

    it('keeps the words when the role was not saved', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<PersonPage id="qh" />, { ...src, setEmployeeRole: async () => { throw new Error('x') } })
        fireEvent.click(await screen.findByRole('button', { name: /^职责：/ }))
        const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: '职责' })
        box.focus()
        fireEvent.change(box, { target: { value: '管账号' } })
        fireEvent.keyDown(box, { key: 'Enter' })
        expect((await screen.findByRole('alert')).textContent).toContain('职责没存上')
        expect(screen.getByRole('button', { name: '职责：管账号' })).toBeTruthy()
    })

    it('a role somebody else changed on the way is not written over: both are shown', async () => {
        const src = createMockSource({ latency: 0 }), saved: string[] = []
        renderPage(<PersonPage id="ch" />, { ...src, setEmployeeRole: async (id, role, was) => { if ((await src.employee(id)).role !== was) throw new SourceError('这句刚被别处改过，没有盖掉它', 'conflict'); saved.push(role); await src.setEmployeeRole(id, role) } })
        fireEvent.click(await screen.findByRole('button', { name: /^职责：/ }))
        const box = await screen.findByRole('textbox', { name: '职责' })
        await src.setEmployeeRole('ch', '别处写的')
        fireEvent.change(box, { target: { value: '我写的' } }); fireEvent.keyDown(box, { key: 'Enter' })
        expect(await screen.findByText(/刚被别处改过，现在是「别处写的」/)).toBeTruthy()
        expect(saved).toEqual([])
        fireEvent.click(screen.getByText('存下'))
        await waitFor(() => expect(saved).toEqual(['我写的']))
    })

    it('shows the rule that never changes as text, not as a control', async () => {
        renderPage(<PersonPage id="ch" />)
        fireEvent.click(await screen.findByRole('radio', { name: '规矩' }))
        const list = await screen.findByRole('list', { name: '什么时候问你' })
        expect(list.textContent).toContain('永远先问你')
        expect(within(list).queryByRole('button')).toBeNull()
    })

    it('an employee with nothing yet says what comes here', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<PersonPage id="zg" />, { ...src, items: async () => ({ summary: '', items: [], doneCount: 0 }) })
        expect(await screen.findByText('还没交过东西')).toBeTruthy()
        expect(screen.queryByText('手上的事')).toBeNull()
    })

    it('all the work is here: what it sent out by itself stands apart, and says what it is for', async () => {
        const src = createMockSource({ latency: 0 }), one = (await src.items()).items.find((i) => i.side === 'team')!
        const it_ = (id: string, title: string, over: Partial<Item> = {}): Item => ({ ...one, id, title, employeeId: 'zg', status: '在做', last: undefined, paused: false, schedule: undefined, group: null, snoozedUntil: undefined, ...over })
        const items = [it_('x', '做一个发布片', { employeeId: 'ds' }), it_('y', '周报'), it_('a', '模板', { helper: { of: 'x' } }), it_('b', '顺手查一下', { helper: { of: null } }), it_('c', '查完了的', { side: 'done', helper: { of: null } }), it_('d', '卡着的', { side: 'stuck', state: 'stuck', status: '卡住 1 小时了', helper: { of: null } })]
        renderPage(<PersonPage id="zg" />, { ...src, items: async () => ({ summary: '', items, doneCount: 0 }) })
        const titles = async (name: string) => within(await screen.findByRole('list', { name })).getAllByRole('listitem').map((x) => x.textContent)
        expect(await titles('派给帮手的')).toEqual([expect.stringContaining('模板在做，为了「做一个发布片」'), expect.stringMatching(/^顺手查一下在做(?!，为了)/)])
        expect(await titles('手上的事')).toEqual([expect.stringContaining('周报'), expect.stringContaining('卡着的')])
        expect(screen.queryByText('查完了的')).toBeNull()
    })

    const settings = async () => fireEvent.click(await screen.findByRole('radio', { name: '设置' }))

    it('设置: one line a setting; what can change is its own control', async () => {
        renderPage(<PersonPage id="ds" />)
        await settings()
        const list = await screen.findByRole('list', { name: '设置' })
        expect([...list.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['近 30 天12 你纠正过 2 次', '机器Mac mini', '模型Opus 5.5', '思考默认', '工作目录', '时区北京'])
        const last = screen.getByRole('list', { name: '暂停和删除' })
        expect([...last.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['开关', '不再用他删除店面设计师'])
        expect(within(last).getAllByRole('switch').map((x) => x.getAttribute('aria-checked'))).toEqual(['true']) // the switch says it by its shape
        expect(within(list).getByRole<HTMLInputElement>('textbox', { name: '工作目录' }).value).toBe('~/work/店面设计师')
    })

    it('model and time zone are picked, the folder is typed; each has 撤回, and a refused folder goes back', async () => {
        const src = createMockSource({ latency: 0 }), now = async () => { const c = await src.employeeConfig('ds'); return [c.model, c.directory, c.timezone] }
        renderPage(<PersonPage id="ds" />, { ...src, setEmployeeSetup: (id, p) => (p.directory === '/etc' ? Promise.reject(new SourceError('只能用 ~/work 下面的目录', 'invalid_input')) : src.setEmployeeSetup(id, p)) })
        await settings()
        fireEvent.click(await screen.findByRole('button', { name: '模型：Opus 5.5' }))
        fireEvent.click(screen.getByRole('option', { name: '默认' }))
        await screen.findByText('模型改好了，下次开工用')
        expect((await now())[0]).toBeNull()
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByRole('button', { name: '模型：Opus 5.5' })
        fireEvent.click(screen.getByRole('button', { name: '思考：默认' }))
        fireEvent.click(screen.getByRole('option', { name: '很高' }))
        await screen.findByRole('button', { name: '思考：很高' })
        fireEvent.click(screen.getByRole('button', { name: '时区：北京' }))
        fireEvent.click(screen.getByRole('option', { name: '东京' }))
        await screen.findByRole('button', { name: '时区：东京' })
        const folder = (text: string) => { const x = screen.getByRole('textbox', { name: '工作目录' }); fireEvent.change(x, { target: { value: text } }); fireEvent.blur(x) }
        folder('/etc')
        await screen.findByText('没改成：只能用 ~/work 下面的目录')
        expect(screen.getByRole<HTMLInputElement>('textbox', { name: '工作目录' }).value).toBe('~/work/店面设计师')
        folder('~/work/新')
        await screen.findByText('工作目录改好了，下次开工用')
        expect(await now()).toEqual(['claude-opus-5-5', '~/work/新', 'Asia/Tokyo'])
    })

    it('an identity file is shut with its length, is edited in place, and keeps the text through a failed save and another tab', async () => {
        const src = createMockSource({ latency: 0 }), was = (await src.employeeConfig('ds')).files.soul
        let fail = true
        renderPage(<PersonPage id="ds" />, { ...src, saveIdentity: (...a) => (fail ? Promise.reject(new Error('x')) : src.saveIdentity(...a)) })
        await settings()
        const row = await screen.findByRole('button', { name: new RegExp(`^SOUL.md.*${was.length} 字`) })
        expect(screen.queryByRole('textbox', { name: 'SOUL.md' })).toBeNull()
        fireEvent.click(row)
        fireEvent.change(screen.getByRole('textbox', { name: 'SOUL.md' }), { target: { value: '# 新的' } })
        fireEvent.click(screen.getByRole('button', { name: '保存' }))
        expect((await screen.findByRole('alert')).textContent).toContain('没存上')
        fireEvent.click(screen.getByRole('radio', { name: '事情' }))
        await settings()
        fireEvent.click(await screen.findByRole('button', { name: /^SOUL.md.*有没存的改动/ }))
        expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'SOUL.md' }).value).toBe('# 新的')
        fail = false
        fireEvent.click(screen.getByRole('button', { name: '保存' }))
        await screen.findByText('SOUL.md 存好了')
        expect((await src.employeeConfig('ds')).files.soul).toBe('# 新的')
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(async () => expect((await src.employeeConfig('ds')).files.soul).toBe(was))
    })

    it('a machine that is away: the files can be read, not written', async () => {
        renderPage(<PersonPage id="sa" />)
        await settings()
        fireEvent.click(await screen.findByRole('button', { name: /^AGENTS.md/ }))
        expect(screen.getByText('机器没连上，现在只能看')).toBeTruthy()
        expect(screen.queryByRole('textbox', { name: 'AGENTS.md' })).toBeNull()
    })

    it('on trial the switch is words: the hub would refuse it', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<PersonPage id="ds" />, { ...src, employee: async (id) => ({ ...(await src.employee(id)), pauseReason: 'trial' }) })
        await settings()
        expect(await screen.findByText('暂停，等你放开试用')).toBeTruthy()
        expect(screen.queryByRole('switch')).toBeNull()
    })

    it('the switch holds the main line of the employee, with 撤回', async () => {
        const src = createMockSource({ latency: 0 }), main = (await src.employee('ch')).mainConversationId, calls: unknown[] = []
        renderPage(<PersonPage id="ch" />, { ...src, pauseItem: async (...a) => { calls.push(a) } })
        await settings()
        fireEvent.click(await screen.findByRole('switch', { name: 'Cloudy开着' }))
        await screen.findByText('Cloudy 暂停了，手上的事也暂停着')
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(calls).toEqual([[main, true], [main, false]]))
    })

    it('a role over the limit is not sent: the page says the limit and how long it is, and keeps the words', async () => {
        const src = createMockSource({ latency: 0 }), setEmployeeRole = vi.fn(src.setEmployeeRole)
        renderPage(<PersonPage id="ch" />, { ...src, setEmployeeRole })
        const write = async (text: string) => { fireEvent.click(await screen.findByRole('button', { name: /^职责：/ })); const b = await screen.findByRole('textbox', { name: '职责' }); b.focus(); fireEvent.change(b, { target: { value: text } }); fireEvent.keyDown(b, { key: 'Enter' }) }
        await write('管'.repeat(2001))
        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toBe('职责没存上：太长了，最多 2,000 个字，现在 2,001 个。')
        expect(within(alert).queryByRole('button')).toBeNull() // another try cannot help
        expect(setEmployeeRole).not.toHaveBeenCalled()
        await write('管'.repeat(1500))
        await screen.findByText('职责改好了')
        expect(screen.queryByRole('alert')).toBeNull()
        fireEvent.click(screen.getByText('撤回'))
        expect(await screen.findByText('撤回了')).toBeTruthy()
    })

    describe('an identity file that is not saved', () => {
        const KEY = 'matemind.file.ds.soul', open = async () => { await settings(); fireEvent.click(await screen.findByRole('button', { name: /^SOUL.md/ })) }
        const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'SOUL.md' })
        const type = (value: string) => fireEvent.change(box(), { target: { value } })

        it('is there again after the page was left, for this employee and this file only; saving clears it', async () => {
            const src = createMockSource({ latency: 0 })
            renderPage(<PersonPage id="ds" />, src)
            await open(); type('# 我改的'); cleanup()
            renderPage(<PersonPage id="ch" />, src)
            await settings()
            expect((await screen.findByRole('button', { name: /^SOUL.md/ })).textContent).not.toContain('没存')
            cleanup()
            renderPage(<PersonPage id="ds" />, src)
            await settings()
            expect((await screen.findByRole('button', { name: /^AGENTS.md/ })).textContent).not.toContain('没存')
            fireEvent.click(screen.getByRole('button', { name: /^SOUL.md.*有没存的改动/ }))
            expect(box().value).toBe('# 我改的')
            fireEvent.click(screen.getByRole('button', { name: '保存' }))
            await screen.findByText('SOUL.md 存好了')
            expect(localStorage.getItem(KEY)).toBeNull()
        })

        it('the file changed elsewhere meanwhile: it says so, shows both, and writes only what the user chose', async () => {
            const src = createMockSource({ latency: 0 }), saveIdentity = vi.fn(src.saveIdentity), was = (await src.employeeConfig('ds')).files.soul
            localStorage.setItem(KEY, JSON.stringify({ text: '# 我改的', was }))
            await src.saveIdentity('ds', 'soul', '# 别处改的', was)
            renderPage(<PersonPage id="ds" />, { ...src, saveIdentity })
            await open()
            expect(screen.getByRole('alert').textContent).toContain('在别处改过了')
            expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
            expect(box().value).toBe('# 我改的')
            fireEvent.click(screen.getByRole('button', { name: '看那边的' }))
            expect(screen.getByRole('group', { name: 'SOUL.md，现在的内容' }).textContent).toBe('# 别处改的')
            fireEvent.click(screen.getByRole('button', { name: '用那边的' }))
            expect(box().value).toBe('# 别处改的')
            fireEvent.click(screen.getByText('撤回'))
            expect(box().value).toBe('# 我改的')
            expect(saveIdentity).not.toHaveBeenCalled()
            fireEvent.click(screen.getByRole('button', { name: '存我的，盖掉那边的' }))
            await waitFor(() => expect(saveIdentity).toHaveBeenCalledWith('ds', 'soul', '# 我改的', '# 别处改的'))
        })

        it('without a network it says so at once and keeps the words', async () => {
            const src = createMockSource({ latency: 0 })
            renderPage(<PersonPage id="ds" />, { ...src, saveIdentity: async () => { throw new SourceError('服务器没响应') } })
            await open(); type('# 断网')
            vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
            fireEvent.click(screen.getByRole('button', { name: '保存' }))
            expect((await screen.findByRole('alert')).textContent).toContain('没存上：现在没有网络')
            vi.restoreAllMocks()
            expect(box().value).toBe('# 断网')
        })
    })

    it('the tab is in the address: a reload and 返回 from a rule find it again', async () => {
        const { router } = renderAt('/staff/ch')
        fireEvent.click(await screen.findByRole('radio', { name: '规矩' }))
        await waitFor(() => expect(router.state.location.href).toBe('/staff/ch?t=rules'))
        fireEvent.click(within(await screen.findByRole('list', { name: '怎么做' })).getAllByRole('link')[0]!)
        await waitFor(() => expect(router.state.location.pathname).toBe('/me/memory'))
        act(() => router.history.back())
        await waitFor(() => expect(router.state.location.href).toBe('/staff/ch?t=rules'))
        expect((await screen.findByRole('radio', { name: '规矩' })).getAttribute('aria-checked')).toBe('true')
        fireEvent.click(screen.getByRole('radio', { name: '事情' }))
        await waitFor(() => expect(router.state.location.href).toBe('/staff/ch'))
    })

    it('最近交的 says that it is only the newest part', async () => {
        const src = createMockSource({ latency: 0 }), all = await src.employee('ds'), one = { id: 'd', title: '一份', kind: 'report' as const, when: '今天' }
        renderPage(<PersonPage id="ds" />, { ...src, employee: async () => ({ ...all, deliveries: [one, { ...one, id: 'd2' }], moreDeliveries: true }) })
        expect(await screen.findByText('只列最近 2 份')).toBeTruthy()
    })

    it('a folder nobody could check is not called done; an empty one goes back with a word', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<PersonPage id="ds" />, { ...src, setEmployeeSetup: async (...a) => { await src.setEmployeeSetup(...a); return { unchecked: true } } })
        await settings()
        const folder = async (text: string) => { const x = await screen.findByRole<HTMLInputElement>('textbox', { name: '工作目录' }); fireEvent.change(x, { target: { value: text } }); fireEvent.blur(x); return x }
        await folder('/work/new')
        expect(await screen.findByText('工作目录存下了，但没核对那台机器上有没有它')).toBeTruthy()
        expect((await folder('')).value).toBe('/work/new')
        expect(await screen.findByText('工作目录不能空着，放回原来的了')).toBeTruthy()
    })

    it('跟他说 puts the cursor in the box of the dialogue', async () => {
        renderAt('/staff/ch')
        fireEvent.click(await screen.findByRole('button', { name: '跟他说' }))
        await waitFor(() => { expect(document.activeElement?.tagName).toBe('TEXTAREA'); expect(document.activeElement?.closest('.m-dock')).toBeTruthy() })
    })

    it('a plugin goes on and off, has a way of working, and can be taken back', async () => {
        const src = createMockSource({ latency: 0 }), put = vi.fn(src.setEmployeePlugin)
        renderPage(<PersonPage id="ds" />, { ...src, setEmployeePlugin: put })
        fireEvent.click(await screen.findByRole('radio', { name: '设置' }))
        const on = await screen.findByRole('switch', { name: '只对话、分发、合并' })
        expect(on.getAttribute('aria-checked')).toBe('true')
        fireEvent.click(screen.getByRole('button', { name: /^做法/ }))
        fireEvent.click(await screen.findByText('只派活'))
        await waitFor(() => expect(put).toHaveBeenLastCalledWith('ds', 'dispatch', { level: 'strict' }))
        const sw = () => screen.getByRole<HTMLButtonElement>('switch', { name: '只对话、分发、合并' })
        await waitFor(() => expect(sw().disabled).toBe(false))
        fireEvent.click(sw())
        await waitFor(() => expect(put).toHaveBeenLastCalledWith('ds', 'dispatch', { on: false }))
        await waitFor(() => expect(screen.queryByRole('button', { name: /^做法/ })).toBeNull())
        fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(() => expect(put).toHaveBeenLastCalledWith('ds', 'dispatch', { on: true }))
    })
})
