/** One item is one card with everything it still needs, and the reports of one item stand on top of each of them. */
import { describe, expect, it, vi } from 'vitest'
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
    it('all open questions of one item on one card, the newest first, each with its report; a single one is a card too', async () => {
        open('/')
        const c = await card()
        await waitFor(() => expect(asked(c)).toEqual(['首图用哪张？', '报名表要收手机号吗？', '开场前几点发短信提醒？']))
        expect(screen.getByRole('heading', { name: '3 件要你定' })).toBeTruthy()
        expect(await within(c).findByRole('link', { name: /最新.*报名页做好了/ })).toHaveAttribute('href', '/r/rp-3')
        expect(within(c).getAllByRole('link', { name: /^看出处：《报名页方案》/ }).map((a) => a.getAttribute('href'))).toEqual(['/r/rp-2?q=q-phone', '/r/rp-2?q=q-sms'])
    })
    it('a question about a picture has its pictures beside it, and is picked on the card like the others', async () => {
        open('/')
        const c = await card(), pic = (await within(c).findByText('首图用哪张？')).closest<HTMLElement>('.m-cask')!
        expect(pic.querySelectorAll('.m-askpics .m-asset')).toHaveLength(2)
        expect(within(pic).getByTitle('用 A 书架（推荐）')).toHaveTextContent('推荐，字放在左边')
        expect(within(c).getByText('不收')).toBeTruthy(); expect(within(c).queryByRole('button', { name: '看报告' })).toBeNull()
    })
    it('what two questions are about is said once when it is the same', async () => {
        const s = createCardSource({ latency: 0 })
        open('/', { asks: async () => (await s.asks()).map((a) => ({ ...a, background: '报名页的草稿写好了。' })) })
        const c = await card()
        await waitFor(() => expect(asked(c).length).toBeGreaterThan(1))
        expect(within(c).getAllByText('报名页的草稿写好了。')).toHaveLength(1)
    })
    it('two sentences stand there; 详细 shows all of it in their place, and 收起 folds it', async () => {
        const s = createCardSource({ latency: 0 }), detail = '页面做好了。\n分支 #12 先不带。\n还差首图没定。'
        open('/', { asks: async () => (await s.asks()).filter((a) => a.id === 'q-phone').map((a) => ({ ...a, background: '页面做好了。还差首图没定。', detail })) })
        const c = (await screen.findByText('报名表要收手机号吗？')).closest<HTMLElement>('.m-icard')!
        expect(c).toHaveTextContent('页面做好了。还差首图没定。'); expect(c).not.toHaveTextContent('#12')
        fireEvent.click(within(c).getByRole('button', { name: '详细' })); expect(c).toHaveTextContent('分支 #12 先不带。')
        fireEvent.click(within(c).getByRole('button', { name: '收起' })); expect(c).not.toHaveTextContent('#12')
    })
    it('a recommended option without a reason has its star and no second 「推荐」, also beside options with a note', async () => {
        const s = createCardSource({ latency: 0 })
        open('/', { asks: async () => (await s.asks()).filter((a) => a.id === 'q-phone').map((a) => ({ ...a, options: a.options.map((o) => (o.recommended ? o : { ...o, name: o.label, note: '每条短信 5 分钱' })) })) })
        const pick = await screen.findByTitle('不收（推荐）')
        expect(pick.textContent).toBe('不收'); expect(within(pick).getByRole('img', { name: '推荐' })).toBeTruthy()
        expect(screen.getByTitle('收')).toHaveTextContent('每条短信 5 分钱')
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
    it('words that only ask go to the employee: the question stays, says so, and can be taken as an answer after all', async () => {
        const s = createCardSource({ latency: 0 }), answerAsk = vi.fn((...a: Parameters<typeof s.answerAsk>) => s.answerAsk(...a))
        open('/', { answerAsk })
        const c = await card(); await calm()
        const write = (words: string) => { fireEvent.click(within(c).getAllByRole('button', { name: /都不是，我说/ })[0]!); fireEvent.change(within(c).getByLabelText('都不是，我说'), { target: { value: words } }) }
        write('收了做什么用')
        fireEvent.click(within(c).getByRole('button', { name: '问一句' }))
        expect(await within(c).findByRole('status')).toHaveTextContent('问给活动策划了：「收了做什么用」。题还开着，等答复来了再选')
        expect(asked(c)).toContain('报名表要收手机号吗？'); expect(within(c).queryByRole('button', { name: '撤回' })).toBeNull(); expect(within(c).queryByLabelText('都不是，我说')).toBeNull()
        fireEvent.click(within(c).getByRole('button', { name: '不是在问，就按这句定' }))
        expect(await within(c).findByText('你说：收了做什么用')).toBeTruthy(); expect(within(c).queryByRole('status')).toBeNull()
        expect(answerAsk.mock.calls.map((x) => x[1])).toEqual([{ note: '收了做什么用' }, { note: '收了做什么用', decided: true }])
    })
    it('the button says beforehand whether the words decide or ask', async () => {
        open('/')
        const c = await card(); await calm()
        fireEvent.click(within(c).getAllByRole('button', { name: /都不是，我说/ })[0]!)
        for (const [words, name] of [['只收邮箱', '就这么定'], ['为什么要收', '问一句'], ['只收邮箱，多久能好？', '就这么定']] as const) { fireEvent.change(within(c).getByLabelText('都不是，我说'), { target: { value: words } }); expect(within(c).getByRole('button', { name })).toBeTruthy() }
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
