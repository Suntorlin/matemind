import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanPart } from '../api/desk'
import { SourceError } from '../api/source'
import { renderAt } from '../testing/renderPage'

afterEach(() => { vi.unstubAllGlobals() })

const open = async () => { fireEvent.keyDown(window, { key: 'k', metaKey: true }); return (await screen.findByRole('combobox')) as HTMLInputElement }
const chosen = () => screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')?.textContent

describe('问小哈', () => {
    it('empty: three shortcuts; arrows move, Enter goes there', async () => {
        const { router } = renderAt('/handover')
        await screen.findByText('值得看的')
        const input = await open()
        expect(screen.getAllByRole('option')).toHaveLength(3)
        expect(chosen()).toContain('谁卡住了')
        fireEvent.keyDown(input, { key: 'ArrowUp' })
        expect(chosen()).toContain('昨晚的交班')
        fireEvent.keyDown(input, { key: 'ArrowUp' })
        fireEvent.keyDown(input, { key: 'Enter' })
        await waitFor(() => expect(router.state.location.pathname).toBe('/review'))
        expect(screen.queryByRole('combobox')).toBeNull()
    })

    it('finds items, employees and memories; the last row asks 小哈', async () => {
        renderAt('/')
        await screen.findByRole('list', { name: '在做的事' })
        const input = await open()
        fireEvent.change(input, { target: { value: '插画' } })
        await screen.findByText('事项', { selector: '.m-palette__g' })
        expect(screen.getByText('员工', { selector: '.m-palette__g' })).toBeTruthy()
        expect(screen.getAllByRole('option').at(-1)!.textContent).toBe('问小哈：插画')
        fireEvent.change(input, { target: { value: '二楼' } })
        expect(await screen.findByText('记忆', { selector: '.m-palette__g' })).toBeTruthy()
    })

    it('Esc and the clear button empty the box first; a second Esc closes it', async () => {
        renderAt('/')
        await screen.findByRole('list', { name: '在做的事' })
        const input = await open()
        fireEvent.change(input, { target: { value: '封面' } })
        fireEvent.click(screen.getByRole('button', { name: '清掉' }))
        expect(input.value).toBe('')
        expect(document.activeElement).toBe(input)
        expect(screen.queryByRole('button', { name: '清掉' })).toBeNull()
        fireEvent.change(input, { target: { value: '封面' } })
        fireEvent.keyDown(input, { key: 'Escape' })
        expect(input.value).toBe('')
        fireEvent.keyDown(input, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
    })

    it('memories are searched once, after a pause in typing, and do not count as used', async () => {
        const { source } = renderAt('/')
        const search = vi.spyOn(source, 'memorySearch')
        await screen.findByRole('list', { name: '在做的事' })
        const input = await open()
        for (const value of ['主', '二楼', '二楼 ', '二楼 更']) fireEvent.change(input, { target: { value } })
        await new Promise((r) => setTimeout(r, 200))
        expect(search).not.toHaveBeenCalled()
        await waitFor(() => expect(search).toHaveBeenCalledTimes(1))
        expect(search).toHaveBeenCalledWith('二楼 更', { track: false })
    })

    it('a question goes to 小哈 with Enter; when it fails the words stay', async () => {
        let ok = false
        const runPlan = vi.fn(async (_: PlanPart[]) => { if (!ok) throw new SourceError('员工都在忙'); return { started: [], failed: [] } })
        renderAt('/', { runPlan })
        await screen.findByRole('list', { name: '在做的事' })
        const input = await open()
        fireEvent.change(input, { target: { value: '封面做完了吗' } })
        fireEvent.keyDown(input, { key: 'Enter' })
        expect(await screen.findByText(/没问成：员工都在忙/)).toBeTruthy()
        expect(input.value).toBe('封面做完了吗')
        ok = true
        await waitFor(() => { fireEvent.keyDown(input, { key: 'Enter' }); expect(screen.queryByRole('combobox')).toBeNull() })
        expect(runPlan.mock.calls.at(-1)![0]).toMatchObject([{ kind: 'question', title: '封面做完了吗' }])
        expect(screen.getByText('问小哈了，答案会出现在事项里')).toBeTruthy()
    })

    it('without a network Enter says that it is kept, and it goes out when the network is back', async () => {
        const net = (on: boolean) => { vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on); act(() => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) }) }
        const runPlan = vi.fn(async (_: PlanPart[]) => ({ started: [], failed: [] }))
        renderAt('/', { runPlan })
        await screen.findByRole('list', { name: '在做的事' })
        const input = await open()
        fireEvent.change(input, { target: { value: '封面做完了吗' } })
        try {
            net(false)
            fireEvent.keyDown(input, { key: 'Enter' })
            expect(await screen.findByText('先存着，连上就发')).toBeTruthy()
            expect(runPlan).not.toHaveBeenCalled()
            net(true)
            expect(await screen.findByText('问小哈了，答案会出现在事项里')).toBeTruthy()
            expect(runPlan).toHaveBeenCalledTimes(1)
        } finally { net(true); vi.restoreAllMocks() }
    })
})
