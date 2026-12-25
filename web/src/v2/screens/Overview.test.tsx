import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderAt } from '../testing/renderPage'
import { SourceError } from '../api/source'
import type { Overview } from '../api/desk'

const DAY = 86_400_000, now = Date.now()
const none = { asks: 0, running: 0, held: 0, noted: 0, stuck: 0, delivered: 0, memories: 0, lastAt: null }
const data = (over: Partial<Overview> = {}): Overview => ({
    at: now, movedAt: null, oldest: { id: 'inbox:9', question: '先做哪个？', employeeId: 'ds', createdAt: now - 15 * 3_600_000 },
    days: Array.from({ length: 7 }, (_, i) => ({ start: new Date().setHours(0, 0, 0, 0) - (6 - i) * DAY, added: i, delivered: i * 2 })),
    employees: [{ ...none, employeeId: 'ds', asks: 2, held: 1, noted: 6, delivered: 5, lastAt: now - 3 * 3_600_000 }, { ...none, employeeId: 'qh', running: 4, delivered: 9, memories: 20 }, { ...none, employeeId: null, asks: 1 }], ...over,
})
const table = () => screen.findByRole('table', { name: '每位员工手上的事' })
const names = async () => within(await table()).getAllByRole('rowheader').map((x) => x.textContent)

describe('任务总览', () => {
    it('the counts are the sum of the team and what nobody was named for; 0 is not shown', async () => {
        renderAt('/me/overview', { overview: async () => data() })
        await table()
        expect(within(screen.getByRole('group', { name: '现在' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['要你定 3', '在做 4', '暂停 1', '先记下 6', '近 7 天交付 14'])
    })
    it('one line for each employee, who must be answered first; a head sorts, twice turns it round', async () => {
        renderAt('/me/overview', { overview: async () => data() })
        await waitFor(async () => expect(await names()).toEqual(['店面设计师', '橱窗编辑']))
        const head = within(await table()).getByRole('button', { name: '7 天交付' })
        fireEvent.click(head)
        expect(await names()).toEqual(['橱窗编辑', '店面设计师'])
        expect(head.closest('th')!.getAttribute('aria-sort')).toBe('descending')
        fireEvent.click(head)
        expect(await names()).toEqual(['店面设计师', '橱窗编辑'])
    })
    it('the order is kept after a look at one of them, and a count nobody has takes no column', async () => {
        const { router } = renderAt('/me/overview', { overview: async () => data() })
        await waitFor(async () => expect(await names()).toEqual(['店面设计师', '橱窗编辑']))
        expect(within(await table()).queryByRole('button', { name: '卡住' })).toBeNull()
        fireEvent.click(within(await table()).getByRole('button', { name: '记忆' }))
        fireEvent.click(within(await table()).getByRole('link', { name: /橱窗编辑/ }))
        await waitFor(() => expect(router.state.location.pathname).toBe('/staff/qh'))
        router.history.back()
        await waitFor(async () => expect(await names()).toEqual(['橱窗编辑', '店面设计师']))
        expect(within(await table()).getByRole('button', { name: '记忆' }).closest('th')!.getAttribute('aria-sort')).toBe('descending')
    })
    it('a line opens the employee; people with nothing are on one line and open too', async () => {
        const { router } = renderAt('/me/overview', { overview: async () => data() })
        const idle = await screen.findByRole('group', { name: '手上没事' })
        expect(within(idle).queryByRole('link', { name: /橱窗编辑/ })).toBeNull()
        expect(within(idle).getAllByRole('link').length).toBeGreaterThan(0)
        fireEvent.click(within(await table()).getByRole('link', { name: /橱窗编辑/ }))
        await waitFor(() => expect(router.state.location.pathname).toBe('/staff/qh'))
    })
    it('the question that waits longest opens to be answered', async () => {
        renderAt('/me/overview', { overview: async () => data() })
        const link = await screen.findByRole('link', { name: /先做哪个？/ })
        expect(link.getAttribute('href')).toBe('/review?a=inbox%3A9')
        await screen.findByText('15 小时，店面设计师')
    })
    it('the 7 days read as a table; days before the move say that 新派 is too low', async () => {
        renderAt('/me/overview', { overview: async () => data() })
        const days = await screen.findByRole('table', { name: '近 7 天' })
        expect(within(days).getAllByRole('row').at(-1)!.textContent).toBe('今天612')
        expect(screen.queryByText(/新派偏少/)).toBeNull()
        renderAt('/me/overview', { overview: async () => data({ movedAt: now - 2 * DAY }) })
        // A phone has no tooltips: a tap says why.
        const why = await screen.findByText(/以前的新派偏少/)
        expect(why.closest('details')!.textContent).toContain('只搬了没做完的事')
    })
    it('a failed read says so and offers a retry', async () => {
        renderAt('/me/overview', { overview: async () => { throw new SourceError('服务器没响应') } })
        await screen.findByText(/任务总览没取到/)
        expect(screen.getByRole('button', { name: '重试' })).toBeTruthy()
    })
})
