import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import { SourceError } from '../api/source'
import { calm } from '../testing/calm'
import { renderPage } from '../testing/renderPage'
import { PersonPage } from './Person'
import { StaffPage } from './Staff'

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByRole('textbox', { name: label }), { target: { value } })
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

describe('新建员工', () => {
    async function openIt(src = createMockSource({ latency: 0 })) {
        const router = renderPage(<StaffPage />, src)
        fireEvent.click(await screen.findByRole('button', { name: '新建员工' }))
        await screen.findByText('Mac mini')
        return { router, src }
    }

    it('name and one sentence are enough; it opens his page and offers the first word', async () => {
        const { router, src } = await openIt(), make = vi.spyOn(src, 'createEmployee')
        expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '名字' }))
        expect(button('建好').disabled).toBe(true)
        type('名字', ' 价格观察员 '); type('一句职责', '每周查对手的价格')
        fireEvent.keyDown(screen.getByRole('textbox', { name: '一句职责' }), { key: 'Enter' })
        await screen.findByText('价格观察员建好了，跟他说第一件事')
        expect(make.mock.calls[0]![0]).toEqual({ name: '价格观察员', role: '每周查对手的价格', machineId: 'mini', model: null, effort: null })
        const { id } = (await src.employees()).at(-1)!
        expect(router.state.location.pathname).toBe(`/staff/${id}`)
        fireEvent.click(button('跟他说'))
        await waitFor(() => expect(router.state.location.pathname).toBe(`/items/c-${id}`))
    })

    it('model, thinking and the folder open on demand', async () => {
        const { src } = await openIt(), make = vi.spyOn(src, 'createEmployee')
        type('名字', '小测'); type('一句职责', '测')
        expect(screen.queryByText('/Users/me/work/小测')).toBeNull()
        fireEvent.click(button(/^选模型和思考/))
        expect(screen.getByText('/Users/me/work/小测')).toBeTruthy()
        fireEvent.click(button(/^思考：/)); fireEvent.click(await screen.findByRole('option', { name: '高' }))
        fireEvent.click(button('建好'))
        await waitFor(() => expect(make.mock.calls[0]![0]).toMatchObject({ effort: 'high', model: null }))
    })

    it('a machine that is away says why and what to do', async () => {
        await openIt()
        type('名字', '小测'); type('一句职责', '测')
        fireEvent.click(button(/^机器：/)); fireEvent.click(await screen.findByRole('option', { name: /MacBook Pro/ }))
        expect((await screen.findByRole('alert')).textContent).toContain('「MacBook Pro」没连上。员工的文件要放在那台机器上，等它连上，或者换一台')
        expect(button('建好').disabled).toBe(true)
    })

    it('keeps the words after a refusal and after the window was closed', async () => {
        const src = createMockSource({ latency: 0 })
        src.createEmployee = async () => { throw new SourceError('没能在「Mac mini」上放好他的文件，什么都没有建', 'unavailable') }
        await openIt(src)
        type('名字', '小测'); type('一句职责', '测')
        fireEvent.click(button('建好'))
        expect((await screen.findByRole('alert')).textContent).toContain('没建成：没能在「Mac mini」上放好他的文件')
        fireEvent.click(button('先不建'))
        fireEvent.click(button('新建员工'))
        expect((await screen.findByRole<HTMLInputElement>('textbox', { name: '名字' })).value).toBe('小测')
    })
})

describe('删除员工', () => {
    async function openIt(id: string, src = createMockSource({ latency: 0 })) {
        const router = renderPage(<PersonPage id={id} view="set" />, src)
        fireEvent.click(await screen.findByRole('button', { name: /^删除/ }))
        return { router, src, box: await screen.findByRole('dialog') }
    }

    it('says what becomes of everything, asks who takes the open work, and wants the name', async () => {
        const { router, src, box } = await openIt('qh'), remove = vi.spyOn(src, 'removeEmployee'), before = await src.leaving('qh')
        expect(before.items.length).toBeGreaterThan(0)
        const go = () => within(box).getByRole<HTMLButtonElement>('button', { name: '删除' })
        await within(box).findByText(/还在他手上，先定怎么办/)
        type('输入「橱窗编辑」确认', '橱窗编辑')
        expect(go().disabled).toBe(true) // no choice yet
        calm(); fireEvent.click(within(box).getByRole('button', { name: '一起关掉' }))
        expect(box.textContent).toContain('件关掉')
        calm(); fireEvent.click(within(box).getByRole('button', { name: '交给别人' }))
        fireEvent.click(within(box).getByRole('button', { name: /^交给谁：/ }))
        fireEvent.click(await screen.findByRole('option', { name: /Cloudy/ }))
        expect(box.textContent).toContain(`${before.items.length} 件交给 Cloudy`)
        expect(box.textContent).toContain('都留着，不再带进工作')
        type('输入「橱窗编辑」确认', '橱窗')
        expect(go().disabled).toBe(true)
        type('输入「橱窗编辑」确认', '橱窗编辑')
        fireEvent.click(go())
        await waitFor(() => expect(router.state.location.pathname).toBe('/staff'))
        expect(remove.mock.calls[0]!.slice(0, 3)).toEqual(['qh', '橱窗编辑', { to: 'hand', employeeId: 'ch' }])
        expect((await src.employees()).map((e) => e.id)).not.toContain('qh')
        expect((await src.items()).items.find((i) => i.id === 'i-x')?.employeeId).toBe('ch')
    })

    it('with nothing on hand only the name is asked; a refusal stays in the window', async () => {
        const src = createMockSource({ latency: 0 })
        src.leaving = async () => ({ items: [], schedules: 0, asks: { withItems: 0, other: 0 }, reports: 0, memories: 3 })
        src.removeEmployee = async () => { throw new SourceError('名字对不上，要输入「橱窗编辑」', 'invalid_input') }
        const { box } = await openIt('qh', src)
        await within(box).findByText('3 条都留着，不再带进工作')
        expect(within(box).queryByText('一起关掉')).toBeNull()
        type('输入「橱窗编辑」确认', '橱窗编辑')
        fireEvent.click(within(box).getByRole('button', { name: '删除' }))
        expect((await within(box).findByRole('alert')).textContent).toContain('没删成：名字对不上')
    })

    it('小哈 and 主管 can be paused, not removed', async () => {
        const src = createMockSource({ latency: 0 }), list = await src.employees()
        for (const position of ['supervisor', 'overseer']) {
            const e = list.find((x) => x.position === position)
            if (!e) continue
            renderPage(<PersonPage id={e.id} view="set" />, src)
            await screen.findByText('开关')
            expect(screen.queryByRole('button', { name: /^删除/ })).toBeNull()
            cleanup()
        }
    })

    it('the page of a removed one shows only what he left', async () => {
        const src = createMockSource({ latency: 0 }), was = await src.employee('ds')
        src.employee = async () => ({ ...was, name: '店面设计师（已删除）', gone: true, mainConversationId: null })
        renderPage(<PersonPage id="ds" view="set" />, src)
        await screen.findByRole('radio', { name: '规矩' })
        for (const name of ['跟他说', '设置', /^职责：/, /^删除/]) expect(screen.queryByRole(name === '设置' ? 'radio' : 'button', { name })).toBeNull()
    })
})
