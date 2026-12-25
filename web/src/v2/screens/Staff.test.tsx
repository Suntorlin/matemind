import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import { arrangeStaff, type Employee, type StaffChange } from '../api/model'
import type { DataSource } from '../api/source'
import { renderAt, renderPage } from '../testing/renderPage'
import { StaffPage } from './Staff'

const quiet: Partial<DataSource> = { asks: async () => [], items: async () => ({ summary: '', items: [], doneCount: 0 }) }

describe('StaffPage', () => {
    it('counts only what there is; who waits comes first and says what for', async () => {
        renderPage(<StaffPage />)
        expect(await screen.findByRole('heading', { name: '6 位在等你，1 位在忙，1 位空着' })).toBeTruthy()
        const desks = within(screen.getByRole('list', { name: '员工' })).getAllByRole('listitem')
        expect(desks[0].dataset.wait).toBe('true')
        expect(desks.find((d) => d.textContent?.includes('冬季橱窗用哪张海报？'))?.dataset.wait).toBe('true')
        expect(within(desks[0]).getByRole('link').getAttribute('href')).toMatch(/^\/staff\//)
    })

    it('puts 主管 and then 小哈 at the end', async () => {
        renderPage(<StaffPage />)
        const desks = within(await screen.findByRole('list', { name: '员工' })).getAllByRole('listitem')
        expect(desks.at(-2)!.textContent).toContain('主管')
        expect(desks.at(-1)!.textContent).toContain('只和你说话')
    })

    it('says the trial hold once, not on every desk', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<StaffPage />, { ...src, ...quiet, employees: async () => (await src.employees()).map((e) => ({ ...e, state: 'done' as const, now: '暂停', pauseReason: 'trial' })) })
        expect(await screen.findByText('v2 还在试用，员工都暂停着，等你放开')).toBeTruthy()
        expect(screen.getByRole('heading', { name: '8 位员工' })).toBeTruthy()
        expect(screen.queryAllByText(/暂停/)).toHaveLength(1)
        expect(screen.getByText('还没写职责')).toBeTruthy()
    })

    it('counts stand as pictures with their words for a screen reader, the same numbers as 任务总览', async () => {
        const src = createMockSource({ latency: 0 }), one = (await src.overview()).employees[0]!
        renderPage(<StaffPage />, src)
        const desk = (await screen.findByRole('list', { name: '员工' })).querySelector(`a[href="/staff/${one.employeeId}"]`) as HTMLElement
        expect(await within(desk).findByRole('img', { name: `记忆 ${one.memories}` })).toBeTruthy()
        expect(within(desk).getByRole('img', { name: `要你定 ${one.asks}` })).toBeTruthy()
        expect(within(desk).queryByRole('img', { name: / 0$/ })).toBeNull()
    })
})

/** The order the user gave: nobody waits here, so the automatic order alone never explains a place. */
describe('the user arranges the wall', () => {
    const person = (id: string, over: Partial<Employee> = {}): Employee => ({ id, name: id.toUpperCase(), role: null, domains: '', texture: 'fern', state: 'done', now: '空闲', lastDelivery: null, position: 'staff', pinned: false, order: null, mainConversationId: `c-${id}`, createdAt: id.charCodeAt(0), ...over })
    const setup = (list: Employee[], fail = false) => {
        const seen: StaffChange[] = [], state = { list, fail }
        const { router } = renderAt('/staff', { ...quiet, employees: async () => state.list, arrangeStaff: async (c) => { seen.push(c); if (state.fail) throw new Error('服务器没响应'); state.list = arrangeStaff(state.list, c) } })
        return { seen, state, router }
    }
    const wall = () => [...document.querySelectorAll('.m-wall > li')].map((d) => d.querySelector('.m-desk__name')!.textContent).join('')
    const settle = (order: string) => waitFor(() => expect(wall()).toBe(order))
    const open = async (name: string) => fireEvent.contextMenu(await waitFor(() => { const a = document.querySelector(`[data-desk="${name.toLowerCase()}"] a`); expect(a).toBeTruthy(); return a! }), { clientX: 20, clientY: 20 })
    const pick = async (name: string) => fireEvent.click(await screen.findByRole('menuitem', { name }))
    const undo = async () => fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
    const team = [person('a'), person('b'), person('c', { state: 'wait' }), person('z', { position: 'supervisor' }), person('x', { position: 'overseer' })]

    it('until it is arranged, who waits is first, and pinned desks stand before all of them', async () => {
        setup([...team, person('p', { pinned: true })])
        await settle('PCABZX')
        expect(within(screen.getByRole('link', { name: /^P/ })).getByRole('img', { name: '置顶' })).toBeTruthy()
    })

    it('after that the order is the user\'s: who waits keeps its ground and stays in its place, a new one comes last', async () => {
        setup([person('a', { order: 1 }), person('new'), person('c', { state: 'wait', order: 3 }), person('z', { position: 'supervisor', order: 0 }), person('b', { order: 2 }), person('x', { position: 'overseer', order: 4 })])
        await settle('ZABCNEWX')
        expect(document.querySelector<HTMLElement>('[data-desk="c"]')!.dataset.wait).toBe('true')
    })

    it('往前移 is saved at once, and 撤回 of the first move gives the automatic order back', async () => {
        const { seen } = setup(team)
        await open('B'); await pick('往前移'); await settle('CBAZX')
        expect(seen).toEqual([{ ids: ['c', 'b', 'a', 'z', 'x'] }])
        await undo(); await settle('CABZX')
        expect(seen[1]).toEqual({ ids: [] })
    })

    it('撤回 of a later move gives the order before it back', async () => {
        const { seen } = setup(team.map((e, i) => ({ ...e, order: i })))
        await settle('ABCZX')
        await open('A'); await pick('往后移'); await settle('BACZX')
        await undo(); await settle('ABCZX')
        expect(seen[1]).toEqual({ ids: ['a', 'b', 'c', 'z', 'x'] })
    })

    it('置顶 and 取消置顶, each with 撤回', async () => {
        const { seen } = setup(team)
        await open('B'); await pick('置顶'); await settle('BCAZX')
        await undo(); await settle('CABZX')
        expect(seen).toEqual([{ id: 'b', pinned: true }, { id: 'b', pinned: false }])
        await open('B'); await pick('置顶'); await settle('BCAZX')
        await open('B'); await pick('取消置顶'); await settle('CABZX')
    })

    it('what was not saved goes back to its place and says so; 重试 does it again', async () => {
        const { state } = setup(team, true)
        await open('B'); await pick('往前移')
        expect(await screen.findByText(/没存上，放回原处了/)).toBeTruthy()
        await settle('CABZX')
        state.fail = false
        fireEvent.click(screen.getByRole('button', { name: '重试' })); await settle('CBAZX')
    })

    it('offers only what can be done: no move past the edge of its zone, and 小哈 stays where it is', async () => {
        setup([...team, person('p', { pinned: true })])
        const items = async (name: string) => { await open(name); const l = (await screen.findAllByRole('menuitem')).map((m) => m.textContent); fireEvent.keyDown(document.activeElement!, { key: 'Escape' }); return l }
        expect(await items('P')).toEqual(['取消置顶', '跟他说', '看他的设置'])
        expect(await items('C')).toEqual(['置顶', '往后移', '跟他说', '看他的设置'])
        expect(await items('X')).toEqual(['跟他说', '看他的设置'])
    })

    it('the keyboard gets the same menu from 更多, and the focus stays with the desk that moved', async () => {
        setup(team)
        const more = await screen.findByRole('button', { name: 'B，更多' })
        more.focus(); fireEvent.click(more)
        expect(document.activeElement?.textContent).toBe('置顶')
        await pick('往前移'); await settle('CBAZX')
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'B，更多' }))
    })

    it('看他的设置 opens the settings of that employee, 跟他说 its dialogue', async () => {
        const { router } = setup(team)
        await open('A'); await pick('看他的设置')
        await waitFor(() => expect(router.state.location.href).toBe('/staff/a?t=set'))
        await act(async () => router.history.back())
        await open('A'); await pick('跟他说')
        await waitFor(() => expect(router.state.location.href).toBe('/items/c-a'))
    })

    it('a mouse drags a desk to another place without opening it; past its zone it stops at the edge; a small shake is a click', async () => {
        // jsdom has no layout: every desk is 100 wide, in one line.
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            const i = this.matches('.m-wall > li') ? [...this.parentElement!.children].indexOf(this) : 0
            return new DOMRect(i * 100, 0, 100, 80)
        })
        try {
            const { seen, router } = setup([...team, person('p', { pinned: true })])
            await settle('PCABZX')
            const drag = async (name: string, by: number) => {
                const link = screen.getByRole('link', { name: new RegExp(`^${name}`) }), i = wall().indexOf(name)
                const to = (type: 'mouseDown' | 'mouseMove', x: number) => act(async () => { fireEvent[type](type === 'mouseDown' ? link : document, { button: 0, clientX: i * 100 + 50 + x, clientY: 40 }); await new Promise((r) => setTimeout(r, 20)) })
                await to('mouseDown', 0); if (Math.abs(by) > 4) await to('mouseMove', Math.sign(by) * 6); await to('mouseMove', by)
                // As a browser does it: the click comes with the mouse up. The drag swallows it for 50 ms only, and a busy machine waits longer.
                let click = true
                await act(async () => { fireEvent.mouseUp(document, { button: 0, clientX: i * 100 + 50 + by, clientY: 40 }); click = fireEvent.click(link) })
                await act(async () => { await new Promise((r) => setTimeout(r, 80)) })
                return click
            }
            expect(await drag('B', -200)).toBe(false)
            await settle('PBCAZX')
            expect(router.state.location.href).toBe('/staff')
            expect(seen).toEqual([{ ids: ['p', 'b', 'c', 'a', 'z', 'x'] }])
            await drag('A', -400); await settle('PABCZX')
            await drag('Z', 1); await waitFor(() => expect(router.state.location.href).toBe('/staff/z'))
            expect(seen).toHaveLength(2)
        } finally { rect.mockRestore() }
    })
})
