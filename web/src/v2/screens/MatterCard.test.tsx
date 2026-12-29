/** One item is one card with everything it still needs, and the reports of one item stand on top of each of them. */
import { describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createCardSource } from '../api/cardMock'
import type { DataSource } from '../api/source'
import { writeDraft } from '../kit/draft'
import { readAgain, renderAt } from '../testing/renderPage'

const METHODS = ['employees', 'home', 'openItems', 'items', 'item', 'handover', 'groups', 'report', 'asks', 'asksLater', 'asksOfItem', 'askStates', 'answerAsk', 'reopenAsk', 'markAsks', 'reportAsset', 'reportsHere'] as const
const open = (path: string, over: Partial<DataSource> = {}) => { const s = createCardSource({ latency: 0 }); return renderAt(path, { ...Object.fromEntries(METHODS.map((k) => [k, (...a: unknown[]) => (s[k] as (...x: unknown[]) => unknown)(...a)])), ...over } as Partial<DataSource>) }
const calm = () => new Promise((r) => setTimeout(r, 420))
const card = async () => screen.findByRole('listitem', { name: '读书会报名页' })
const asked = (c: HTMLElement) => within(c).queryAllByRole('heading').map((h) => h.textContent)

describe('一件事一张卡', () => {
    it('all open questions of one item on one card, the newest first, each with its report; single ones stay a line', async () => {
        open('/')
        const c = await card()
        await waitFor(() => expect(asked(c)).toEqual(['首图用哪张？', '报名表要收手机号吗？', '开场前几点发短信提醒？']))
        expect(screen.getByRole('heading', { name: '3 件要你定' })).toBeTruthy()
        expect(await within(c).findByRole('link', { name: /最新.*报名页做好了/ })).toHaveAttribute('href', '/r/rp-3')
        expect(within(c).getAllByRole('link', { name: /^看出处：《报名页方案》/ }).map((a) => a.getAttribute('href'))).toEqual(['/r/rp-2?q=q-phone', '/r/rp-2?q=q-sms'])
    })
    it('a question about a picture opens its report; the others are picked on the card', async () => {
        const { router } = open('/'), c = await card(), look = await within(c).findByRole('button', { name: '看报告' })
        expect(within(c).queryByText('用 A 书架')).toBeNull(); expect(within(c).getByText('不收')).toBeTruthy()
        fireEvent.click(look)
        await waitFor(() => expect(router.state.location.href).toBe('/r/rp-3?q=q-pic'))
    })
    it('an answer keeps its line; the one it made needless is gone without a word', async () => {
        open('/')
        const c = await card(); await calm()
        fireEvent.click(within(c).getByTitle('不收（推荐）'))
        await waitFor(() => expect(asked(c)).toEqual(['首图用哪张？']))
        expect(within(c).getByText('不收')).toBeTruthy(); expect(within(c).getByRole('button', { name: '撤回' })).toBeTruthy()
        expect(c).not.toHaveTextContent(/几点发短信提醒|不用答了|找回/)
    })
    it('what the user said or Matemind guessed about a question is no mark, no hint and no choice made beforehand on it', async () => {
        const s = createCardSource({ latency: 0 }), at = Date.now()
        open('/', { asks: async () => (await s.asks()).map((a) => ({ ...a, replied: { at, words: '那就不收' } as { at: number }, guess: { optionId: 'o1', quote: '那就不收', at } })) })
        const c = await card()
        expect(c).not.toHaveTextContent(/说过|点一下|可能/); expect(c.querySelector('.m-opt[aria-pressed="true"]')).toBeNull()
    })
    it('words begun in a question that goes stay in its place', async () => {
        writeDraft('own:q-sms', '提前两小时')
        open('/')
        const c = await card(); await calm()
        fireEvent.click(within(c).getByTitle('不收（推荐）'))
        await within(c).findByText(/因为你选了「不收」/)
        expect(within(c).getByDisplayValue('提前两小时')).toBeTruthy()
    })
    it('more than three: the newest three, the rest opens in place', async () => {
        const s = createCardSource({ latency: 0 }), base = await s.asks(), one = base.find((a) => a.id === 'q-phone')!
        const asks = async () => [...base, ...[1, 2].map((n) => ({ ...one, id: `x${n}`, question: `更早的第 ${n} 题？`, createdAt: one.createdAt - n * 1000 }))]
        open('/', { asks })
        const c = await card()
        await waitFor(() => expect(asked(c)).toHaveLength(3))
        fireEvent.click(within(c).getByRole('button', { name: '还有 2 道 ›' }))
        expect(asked(c)).toHaveLength(5)
        fireEvent.click(within(c).getByRole('button', { name: '收起' })); expect(asked(c)).toHaveLength(3)
    })
    it('a question that comes while the page is open moves none of the others', async () => {
        const s = createCardSource({ latency: 0 }), base = await s.asks(), late = { ...base[1]!, id: 'late', question: '刚问的？', createdAt: Date.now() + 1000 }
        let more = false
        open('/', { asks: async () => (more ? [late, ...base.filter((a) => a.id !== 'q-sms')] : base.filter((a) => a.id !== 'q-sms')) })
        const c = await card(); await waitFor(() => expect(asked(c)).toEqual(['首图用哪张？', '报名表要收手机号吗？']))
        more = true; readAgain()
        await waitFor(() => expect(asked(c)).toEqual(['首图用哪张？', '报名表要收手机号吗？', '刚问的？']))
    })
})

describe('这件事的报告', () => {
    it('stands on a report with the newest marked; an older one says so and leads there', async () => {
        const { router } = open('/r/rp-2'), bar = await screen.findByRole('navigation', { name: '这件事的报告' })
        expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('报名页初稿'), expect.stringMatching(/报名页做好了.*最新/)]))
        fireEvent.click(within(bar).getByRole('button', { name: /这份不是最新的/ }))
        await waitFor(() => expect(router.state.location.pathname).toBe('/r/rp-3'))
        expect(screen.queryByText(/这份不是最新的/)).toBeNull()
    })
    it('a report of an employee\'s own dialogue is no item: nothing stands on it', async () => {
        const s = createCardSource({ latency: 0 })
        open('/r/rp-3', { report: async (id) => ({ ...(await s.report(id)), item: undefined }) })
        await screen.findByText(/从打开到报上名/)
        expect(screen.queryByRole('navigation', { name: '这件事的报告' })).toBeNull()
    })
    it('not with one report', async () => {
        const s = createCardSource({ latency: 0 })
        open('/r/rp-3', { item: async (id) => { const i = await s.item(id); return { ...i, deliveries: i.deliveries.slice(-1) } } })
        await screen.findByText(/从打开到报上名/)
        expect(screen.queryByRole('navigation', { name: '这件事的报告' })).toBeNull()
    })
    it('opened for one question: a line stands beside that one, and not beside the first', async () => {
        open('/r/rp-2?q=q-sms')
        const q = await screen.findByRole('region', { name: '开场前几点发短信提醒？' })
        expect(q.closest('.m-slot')).toHaveAttribute('data-at'); expect(screen.getByRole('region', { name: '报名表要收手机号吗？' }).closest('.m-slot')).not.toHaveAttribute('data-at')
    })
})

describe('过一遍', () => {
    it('one item a screen: turning to another report stays on the item and keeps what was written', async () => {
        open('/review')
        await screen.findByText('第 1 件，共 3 件')
        const box = await screen.findByLabelText('说说「首图用哪张？」'); fireEvent.change(box, { target: { value: '先别定' } })
        fireEvent.click(within(await screen.findByRole('navigation', { name: '这件事的报告' })).getByRole('button', { name: /^报名页方案/ }))
        await screen.findByText(/整张表 40 秒/)
        expect(screen.getByText('第 1 件，共 3 件')).toBeTruthy(); expect(screen.getByLabelText('说说「首图用哪张？」')).toHaveValue('先别定')
    })
    it('a needless one that is not in front of the user is gone without a word, and the report follows the question', async () => {
        // The needless one stands before the one that is answered, so the screen does not come to it.
        const s = createCardSource({ latency: 0 }), later = async () => (await s.asks()).map((a) => (a.id === 'q-sms' ? { ...a, createdAt: a.createdAt + 1 } : a))
        const METHOD = { asks: later, answerAsk: s.answerAsk, askStates: s.askStates } as Partial<DataSource>
        open('/review?a=q-phone', METHOD)
        await screen.findByText(/整张表 40 秒/); await calm()
        fireEvent.click(screen.getByTitle('不收（推荐）'))
        await screen.findByText(/从打开到报上名/)
        await waitFor(() => expect(screen.queryByText('开场前几点发短信提醒？')).toBeNull())
        expect(screen.queryByText(/不用答了/)).toBeNull(); expect(screen.getByText('第 1 件，共 3 件')).toBeTruthy()
    })
    it('one the user is looking at is not pulled away: it says why in its place', async () => {
        open('/review?a=q-phone')
        await screen.findByText(/整张表 40 秒/); await calm()
        fireEvent.click(screen.getByTitle('不收（推荐）'))
        await screen.findByText('因为你选了「不收」，这题不用答了')
        fireEvent.click(screen.getByRole('button', { name: '下一题' }))
        await screen.findByText(/从打开到报上名/)
    })
})
