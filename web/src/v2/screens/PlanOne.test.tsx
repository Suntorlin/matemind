import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Plan, PlanPart } from '../api/desk'
import { renderAt } from '../testing/renderPage'

const WORDS = '封面再亮一点。云朵的分享图改成竖版。以后都先给我看。'
const part = (over: Partial<PlanPart> = {}): PlanPart => ({ id: 'p1', kind: 'do', title: '封面再亮一点', points: [], employeeId: 'ds', reason: '页面归它', lineId: null, segments: [0], ...over })
const PAST = { lineId: 'i-old', title: '封面换一版', employeeId: 'cr', closedAt: 1 }
const started = () => vi.fn(async (parts: PlanPart[]) => ({ failed: [], started: parts.map((p) => ({ partId: p.id, lineId: p.kind === 'rule' ? null : 'n1', memoryId: p.kind === 'rule' ? 'mem' : null })) }))
const send = async (p: PlanPart, over: Parameters<typeof renderAt>[1] = {}) => {
    const plan = vi.fn(async (text: string): Promise<Plan> => ({ segments: [text], parts: [p], whole: true }))
    renderAt('/', { plan, ...over })
    const box = await screen.findByLabelText('交代事情')
    fireEvent.change(box, { target: { value: WORDS } })
    fireEvent.keyDown(box, { key: 'Enter' })
    return plan
}
const page = async () => within(await screen.findByRole('dialog', { name: '交代这件事' }))
const box = () => screen.getByLabelText('交代事情') as HTMLTextAreaElement

describe('a message is one thing', () => {
    it('starts at once, without the page', async () => {
        const runPlan = started()
        await send(part(), { runPlan })
        await waitFor(() => expect(runPlan).toHaveBeenCalledTimes(1))
        expect(runPlan.mock.calls[0]![0]).toHaveLength(1)
        expect(await screen.findByText(/^交给.+了。页面归它$/)).toBeTruthy()
        expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('the page has the words, who gets them and the start, and nothing that is there for several', async () => {
        const runPlan = started()
        await send(part({ past: PAST }), { runPlan })
        const d = await page()
        expect(d.getByRole('group', { name: '你说的' }).textContent).toBe(WORDS)
        expect(d.queryByRole('listitem')).toBeNull()
        for (const gone of [/合成一件事/, /拆开/, /去掉/, /里面有/]) expect(d.queryByRole('button', { name: gone })).toBeNull()
        expect(d.queryByLabelText('标题')).toBeNull()
        expect(runPlan).not.toHaveBeenCalled()
        fireEvent.click(d.getByRole('button', { name: '交给谁：店面设计师' }))
        fireEvent.click(await screen.findByRole('option', { name: /插画师/ }))
        fireEvent.click(d.getByRole('button', { name: '开始' }))
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![0]).toMatchObject([{ employeeId: 'cr', reason: '你指定的', lineId: null }])
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(box().value).toBe('')
    })

    it('goes on with the finished thing when the user says so, and 另开 takes that back', async () => {
        const runPlan = started()
        await send(part({ past: PAST }), { runPlan })
        const d = await page()
        fireEvent.click(d.getByText('接着那件做'))
        expect(d.getByText('重启「封面换一版」，在原来的对话里接着做')).toBeTruthy()
        fireEvent.click(d.getByText('另开'))
        expect(d.getByText('接着那件做')).toBeTruthy()
        fireEvent.click(d.getByText('接着那件做'))
        fireEvent.click(d.getByRole('button', { name: '开始' }))
        await waitFor(() => expect(runPlan.mock.calls[0]![0]).toMatchObject([{ lineId: 'i-old', employeeId: 'cr' }]))
    })

    it('a rule alone is read first, and kept with 记下', async () => {
        const runPlan = started()
        await send(part({ kind: 'rule', employeeId: null, reason: '记成规矩，大家都照做' }), { runPlan })
        const d = await page()
        expect(d.getByText('记成规矩，大家都照做')).toBeTruthy()
        expect(d.queryByRole('button', { name: /^交给谁/ })).toBeNull()
        fireEvent.click(d.getByRole('button', { name: '记下' }))
        expect(await screen.findByText('记下 1 条规矩')).toBeTruthy()
    })

    it('a failed start stays with its reason; leaving keeps the words, and the same words open it as it was left', async () => {
        const runPlan = vi.fn(async (parts: PlanPart[]) => ({ started: [], failed: parts.map((p) => ({ partId: p.id, message: '找不到这位员工' })) }))
        const plan = await send(part({ past: PAST }), { runPlan })
        const d = await page()
        fireEvent.click(d.getByText('接着那件做'))
        fireEvent.click(d.getByRole('button', { name: '开始' }))
        expect(await d.findByText('没开始：找不到这位员工。')).toBeTruthy()
        fireEvent.click(d.getByText('退出'))
        expect(await screen.findByText('还没交代出去，字还在框里')).toBeTruthy()
        expect(box().value).toBe(WORDS)
        fireEvent.keyDown(box(), { key: 'Enter' })
        expect((await page()).getByText('重启「封面换一版」，在原来的对话里接着做')).toBeTruthy()
        expect(plan).toHaveBeenCalledTimes(1)
    })
})
