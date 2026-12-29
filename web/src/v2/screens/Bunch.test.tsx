import { describe, expect, it } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import type { Item } from '../api/model'
import { createMockSource } from '../api/mock'
import { renderAt } from '../testing/renderPage'
import { bunched, runsTogether } from './Bunch'

const T = new Date(2026, 11, 26, 9).getTime(), HOUR = 3_600_000
const run = (n: number, over: Partial<Item> = {}): Item => ({ id: `r${n}`, title: '巡检', status: '做完了', employeeId: 'ds', state: 'done', side: 'done', updatedAt: T - n * HOUR, last: `第 ${n} 次的结果`, schedule: { id: 's1', name: '巡检', reports: true, quiet: false, at: T - n * HOUR }, ...over })

describe('the runs of one schedule are one row', () => {
    it('newest first, all of them counted, and it stands where the one that needs the user stands', () => {
        const [row, ...rest] = runsTogether([run(2), run(1), run(3, { side: 'ask' })], new Map(), T)
        expect(rest).toEqual([])
        expect(row).toMatchObject({ side: 'ask', bunch: { schedule: 's1', lead: { id: 'r3' } } })
        expect(row!.bunch!.members.map((m) => m.id)).toEqual(['r1', 'r2', 'r3'])
    })
    it('one alone stays itself; one the user put with other things stays there', () => {
        const group = { id: 'g', title: '一件事', lineIds: ['r1', 'x'], summaryLineId: null, createdAt: 0, closedAt: null }
        expect(runsTogether([run(1)], new Map(), T)[0]!.bunch).toBeUndefined()
        const rows = bunched([run(1, { group }), run(2, { group: null }), run(3, { group: null }), { ...run(9), id: 'x', schedule: undefined, group }], new Map(), T)
        expect(rows.map((r) => [r.id, r.bunch?.members.length])).toEqual([['g:g', 2], ['s:s1', 2]])
    })
    it('on 事项: opened, each run says when and what came of it, and the rest are on the page of the schedule', async () => {
        const base = createMockSource({ latency: 0 }), items = Array.from({ length: 12 }, (_, n) => run(n, { side: 'given' }))
        renderAt('/items', { items: async () => ({ ...(await base.items()), items }) })
        const row = (await screen.findByText('巡检')).closest<HTMLElement>('.m-bunch')!
        expect(within(row).getByRole('link', { name: /巡检/ })).toHaveTextContent('12')
        fireEvent.click(within(row).getByRole('button', { name: '看里面几份：巡检' }))
        const inside = within(row).getByRole('list', { name: '巡检，里面几份' })
        expect(within(inside).getAllByRole('link')).toHaveLength(10)
        expect(within(inside).getByRole('button', { name: '全部 12 次和报告 ›' })).toBeInTheDocument()
    })
})
