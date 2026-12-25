import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { SourceContext } from '../api/hooks'
import type { Ask as AskOf, AskFate, Marked } from '../api/desk'
import { createMockSource } from '../api/mock'
import { SourceError, type DataSource } from '../api/source'
import { Ask, Contents, Markdown, ReportBody, ReportView, clearToast } from '../kit'
import { v2Routes } from '../routes'
import { calm } from '../testing/calm'
import { isQuestion } from './reading'

function open(path: string, change: Partial<DataSource> = {}) {
    const source = Object.assign(createMockSource({ latency: 0 }), change)
    const root = createRootRoute({ component: () => <SourceContext.Provider value={source}><Outlet /></SourceContext.Provider> })
    const router = createRouter({ routeTree: root.addChildren([...v2Routes(root)]), history: createMemoryHistory({ initialEntries: [path] }) })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const qc = new QueryClient({ defaultOptions: { queries: { retry: 0 } } })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    render(<QueryClientProvider client={qc}><RouterProvider router={router as any} /></QueryClientProvider>)
    return { source, router, qc }
}
const say = (label: string, text: string) => { const box = screen.getByLabelText(label); fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key: 'Enter' }) }
/** A user who looks before the next click. The tests of a double click use fireEvent itself. */
const click = (el: HTMLElement) => { calm(); fireEvent.click(el) }
const press = (init: { key: string }) => { calm(); fireEvent.keyDown(document.body, init) }
/** The heading is there, and so are the keys: React adds the listeners a moment after the text. */
const head = async (name: string) => { const h = await screen.findByRole('heading', { name }); await act(async () => {}); return h }

/** The hub did it for every question. */
const ALL: Marked = { gone: [], decided: [] }

beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
    URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn()
})
afterEach(() => { act(() => clearToast()); cleanup(); localStorage.clear() })

describe('过一遍', () => {
    it('shows the whole report beside the question, and jumps to the evidence', async () => {
        open('/review')
        await head('冬季橱窗用哪张海报？')
        await head('为什么推荐画人的')
        expect(screen.getByText('第 1 件，共 5 件')).toBeInTheDocument()
        // The question stands on the right only.
        expect(screen.queryByRole('heading', { name: '要你定的' })).toBeNull()
        click(screen.getByRole('button', { name: '看依据：为什么推荐画人的' }))
        expect(document.querySelector('.m-hit')?.textContent).toContain('48 张橱窗海报')
    })
    it('a number key picks and moves on; the toast takes it back', async () => {
        const answerAsk = vi.fn(async () => {}), reopenAsk = vi.fn(async () => {})
        open('/review', { answerAsk, reopenAsk })
        await head('冬季橱窗用哪张海报？')
        press({ key: '2' })
        await screen.findByText('第 2 件，共 5 件')
        expect(answerAsk).toHaveBeenCalledWith('report:cover:0', { optionId: 'o1' }, expect.any(String))
        click(within(screen.getByRole('status', { name: '' })).getByRole('button', { name: '撤回' }))
        await screen.findByText('第 1 件，共 5 件')
        expect(reopenAsk).toHaveBeenCalledWith('report:cover:0')
    })
    it('the item it goes to stands still: says that nobody sees the decision yet, and lets it go from here', async () => {
        const base = createMockSource({ latency: 0 }), line = (await base.asks())[0]!.lineId!
        let paused = true
        const pauseItem = vi.fn(async () => { paused = false })
        open('/review', { pauseItem, items: async () => { const r = await base.items(); return { ...r, items: r.items.map((i) => (i.id === line ? { ...i, side: 'note' as const, paused, pauseReason: 'manual' } : i)) } } })
        await head('冬季橱窗用哪张海报？')
        expect(await screen.findByText(/暂停着，你定的.*还看不到/)).toBeInTheDocument()
        click(screen.getByRole('button', { name: '放开' }))
        await screen.findByText(/放开了/)
        expect(pauseItem).toHaveBeenCalledWith(line, false)
        await waitFor(() => expect(screen.queryByText(/还看不到/)).toBeNull())
    })
    it('none of the options: the last one opens a box in its place, the words decide, and the card says them', async () => {
        const answerAsk = vi.fn(async (..._: unknown[]) => {})
        open('/review', { answerAsk })
        await head('冬季橱窗用哪张海报？')
        const card = within(screen.getByRole('region', { name: '冬季橱窗用哪张海报？' }))
        expect(card.getAllByRole('button').filter((b) => b.classList.contains('m-opt')).at(-1)!.textContent).toMatch(/^都不是，我说……/)
        click(card.getByRole('button', { name: /都不是，我说/ }))
        const box = card.getByLabelText('都不是，我说')
        expect(document.activeElement).toBe(box)
        fireEvent.change(box, { target: { value: '两张都不用，拍一张新的' } }); fireEvent.keyDown(box, { key: 'Enter' })
        await screen.findByText('第 2 件，共 5 件')
        expect(answerAsk).toHaveBeenCalledWith('report:cover:0', { note: '两张都不用，拍一张新的' }, expect.any(String))
    })
    it('the same on the page of the report and of its item: the card then says 你说, with 撤回', async () => {
        const ask = (await createMockSource({ latency: 0 }).asks())[0]!
        for (const path of [`/r/${ask.reportId}`, `/items/${ask.lineId}`]) {
            const answerAsk = vi.fn(async (..._: unknown[]) => {}), reopenAsk = vi.fn(async () => {})
            open(path, { answerAsk, reopenAsk })
            const card = async () => within(await screen.findByRole('region', { name: ask.question }))
            click((await card()).getByRole('button', { name: /都不是，我说/ }))
            const box = (await card()).getByLabelText('都不是，我说')
            fireEvent.change(box, { target: { value: '先看一周' } }); fireEvent.keyDown(box, { key: 'Enter' })
            expect((await (await card()).findAllByText(/你说：先看一周/)).length).toBeGreaterThan(0)
            expect(answerAsk).toHaveBeenCalledWith(ask.id, { note: '先看一周' }, expect.any(String))
            click((await card()).getByRole('button', { name: '撤回' }))
            await waitFor(() => expect(reopenAsk).toHaveBeenCalledWith(ask.id))
            act(() => clearToast()); cleanup(); localStorage.clear()
        }
    })
    it('near the limit it counts, over it nothing is cut off and nothing goes out', async () => {
        const answerAsk = vi.fn(async (..._: unknown[]) => {})
        open('/review', { answerAsk })
        await head('冬季橱窗用哪张海报？')
        const card = within(screen.getByRole('region', { name: '冬季橱窗用哪张海报？' }))
        click(card.getByRole('button', { name: /都不是，我说/ }))
        const box = card.getByLabelText<HTMLTextAreaElement>('都不是，我说'), put = (n: number) => fireEvent.change(box, { target: { value: '长'.repeat(n) } })
        put(3799); expect(card.queryByText(/还能写/)).toBeNull()
        put(3990); expect(card.getByText('还能写 10 字')).toBeInTheDocument()
        put(4012); expect(card.getByText('多了 12 字，最多 4000 字')).toBeInTheDocument(); expect(box.value).toHaveLength(4012)
        expect(card.getByRole('button', { name: '就这么定' })).toBeDisabled(); fireEvent.keyDown(box, { key: 'Enter' }); expect(answerAsk).not.toHaveBeenCalled()
        put(4000); fireEvent.keyDown(box, { key: 'Enter' })
        await waitFor(() => expect(answerAsk).toHaveBeenCalledTimes(1))
    })
    it('Esc closes the box and keeps the words; a refused decision keeps them too', async () => {
        open('/review', { answerAsk: async () => { throw new SourceError('没连上', 'offline') } })
        await head('冬季橱窗用哪张海报？')
        const card = () => within(screen.getByRole('region', { name: '冬季橱窗用哪张海报？' }))
        click(card().getByRole('button', { name: /都不是，我说/ }))
        fireEvent.change(card().getByLabelText('都不是，我说'), { target: { value: '再想想' } }); fireEvent.keyDown(card().getByLabelText('都不是，我说'), { key: 'Escape' })
        expect(screen.getByRole('dialog', { name: '过一遍' })).toBeInTheDocument()
        click(card().getByRole('button', { name: /都不是，我说/ }))
        expect(card().getByLabelText<HTMLTextAreaElement>('都不是，我说').value).toBe('再想想')
        fireEvent.keyDown(card().getByLabelText('都不是，我说'), { key: 'Enter' })
        await screen.findByText(/没连上/)
        expect(card().getByLabelText<HTMLTextAreaElement>('都不是，我说').value).toBe('再想想')
    })
    it('words that do not settle it leave the question open, and say so', async () => {
        const answerAsk = vi.fn(async () => ({ stillOpen: true as const }))
        open('/review', { answerAsk })
        await head('冬季橱窗用哪张海报？')
        const box = screen.getByRole('textbox')
        fireEvent.change(box, { target: { value: '先按亮一点的来' } })
        fireEvent.keyDown(box, { key: 'Enter' })
        await screen.findByText('记下了你的话。这件还要你选一个')
        expect(screen.getByText('第 1 件，共 5 件')).toBeInTheDocument()
    })
    it('decided on another page before: it goes on, says so, and 撤回那次 opens the question again', async () => {
        const reopenAsk = vi.fn(async () => {})
        open('/review', { reopenAsk, answerAsk: async () => { throw new SourceError('这件你已经定过了（想改就先撤回，再重新选）', 'invalid_transition') } })
        click(await screen.findByRole('button', { name: /用 B/ }))
        await screen.findByText('这件在别处定过了，你刚才选的没算')
        expect(screen.getByText('第 2 件，共 5 件')).toBeInTheDocument()
        expect(screen.queryByRole('alert')).toBeNull()
        click(screen.getByRole('button', { name: '撤回那次' }))
        await screen.findByText('第 1 件，共 5 件')
        expect(reopenAsk).toHaveBeenCalledWith('report:cover:0')
    })
    it('a failed answer comes back with its reason and a retry', async () => {
        const answerAsk = vi.fn().mockRejectedValueOnce(new SourceError('服务器没响应')).mockResolvedValue(undefined)
        open('/review', { answerAsk })
        click(await screen.findByRole('button', { name: /用 B/ }))
        expect(await screen.findByRole('alert')).toHaveTextContent('没定成：连不上服务器')
        click(screen.getByRole('button', { name: '重试' }))
        await screen.findByText('第 2 件，共 5 件')
        expect(answerAsk).toHaveBeenCalledTimes(2)
    })
    it('a question goes to the dialogue and stays here; an order answers', async () => {
        const reply = vi.fn(async () => {}), answerAsk = vi.fn(async () => {})
        open('/review', { reply, answerAsk })
        await head('冬季橱窗用哪张海报？')
        say('问一句，或者说怎么改', 'B 的字能换吗')
        await screen.findByText(/问了，答复会出现在这里/)
        expect(reply).toHaveBeenCalledWith('i-x', 'B 的字能换吗', [], expect.any(String))
        expect(answerAsk).not.toHaveBeenCalled()
        say('问一句，或者说怎么改', '用 B，字再大一点')
        await screen.findByText('第 2 件，共 5 件')
        expect(answerAsk).toHaveBeenCalledWith('report:cover:0', { note: '用 B，字再大一点' }, expect.any(String))
    })
    it('the words stay in the box when sending fails', async () => {
        open('/review', { answerAsk: async () => { throw new SourceError('服务器没响应') } })
        await head('冬季橱窗用哪张海报？')
        say('问一句，或者说怎么改', '用 B')
        await screen.findByRole('alert')
        expect(screen.getByLabelText('问一句，或者说怎么改')).toHaveValue('用 B')
    })
    it('以后别问我 is not offered for access and money', async () => {
        open('/review?a=inbox%3Aperm')
        await head('给 Cloudy 上线权限吗？')
        expect(screen.queryByText(/以后别问我/)).toBeNull()
    })
    it('S puts one aside; the end lists what was decided by report, each with 撤回', async () => {
        open('/review?a=inbox%3Aads')
        await head('给云朵再投 200 美元吗？')
        press({ key: 's' })
        await screen.findByText(/第 1 件/)
        for (const key of ['2', '1', '1', '1', '1', '1']) press({ key })
        await head('过完了')
        const home = screen.getByRole('list', { name: '云朵首页新版：看懂的人变多，城市列表变难找' })
        expect(within(home).getAllByRole('button', { name: /撤回/ })).toHaveLength(3)
        expect(within(screen.getByRole('list', { name: '你定的' })).getAllByRole('button', { name: /撤回/ })).toHaveLength(3)
        click(within(screen.getByRole('list', { name: '先放着的' })).getByRole('button'))
        await head('给云朵再投 200 美元吗？')
    })

    it('不用定了: no answer goes out, it moves on, and 撤回 brings the question back', async () => {
        const answerAsk = vi.fn(async () => {}), markAsks = vi.fn(async () => ALL)
        open('/review', { answerAsk, markAsks })
        await head('冬季橱窗用哪张海报？')
        click(screen.getByRole('button', { name: '不用定了' }))
        await screen.findByText('第 2 件，共 5 件')
        expect(markAsks).toHaveBeenLastCalledWith(['report:cover:0'], { op: 'close' })
        click(within(screen.getByRole('status', { name: '' })).getByRole('button', { name: '撤回' }))
        await screen.findByText('第 1 件，共 5 件')
        expect(markAsks).toHaveBeenLastCalledWith(['report:cover:0'], { op: 'open' })
        expect(answerAsk).not.toHaveBeenCalled()
    })
    it('a whole report goes in one tap, what is decided already stays decided; a failure closes nothing', async () => {
        const markAsks = vi.fn(async (): Promise<Marked> => ALL).mockRejectedValueOnce(new SourceError('服务器没响应'))
        open('/review?a=report%3Ahome%3A0', { markAsks })
        await head('云朵首页换成新版吗？')
        press({ key: '1' })
        click(await screen.findByRole('button', { name: '2 题都不用定了' }))
        expect(await screen.findByText(/^没关掉：/)).toBeInTheDocument()
        expect(screen.getByText('第 2 件，共 5 件')).toBeInTheDocument()
        click(screen.getByRole('button', { name: '2 题都不用定了' }))
        await screen.findByText('第 3 件，共 5 件')
        expect(markAsks).toHaveBeenLastCalledWith(['report:home:1', 'report:home:2'], { op: 'close' })
    })
    it('先放着 is kept on the hub until tomorrow morning', async () => {
        const markAsks = vi.fn(async (_: string[], _m: unknown) => ALL)
        open('/review?a=report%3Ahome%3A0', { markAsks })
        await head('云朵首页换成新版吗？')
        press({ key: 's' })
        await screen.findByText('第 3 件，共 5 件')
        await waitFor(() => expect(markAsks).toHaveBeenCalled())
        const [ids, mark] = markAsks.mock.calls[0]! as [string[], { op: string; until: number }]
        expect(ids).toEqual(['report:home:0', 'report:home:1', 'report:home:2'])
        expect(mark.op).toBe('later'); expect(mark.until).toBeGreaterThan(Date.now()); expect(new Date(mark.until).getHours()).toBe(8)
        expect(await screen.findByText(/^先放着，明天 08:00 回来/)).toBeInTheDocument()
    })

    describe('its employee took the question out of the report meanwhile', () => {
        const WHY = '小设 18:57 更新了报告，里面没有这道题了'
        const without = (...ids: string[]) => vi.fn(async (l: string[], _m: unknown): Promise<Marked> => ({ gone: l.filter((x) => ids.includes(x)).map((id) => ({ id, why: WHY })), decided: [] }))
        const status = () => screen.getByRole('status', { name: '' })
        it('不用定了 puts it away and goes on: no failure, no 再试, and no 撤回 of what is not there', async () => {
            open('/review', { markAsks: without('report:cover:0') })
            await head('冬季橱窗用哪张海报？')
            click(screen.getByRole('button', { name: '不用定了' }))
            await screen.findByText('第 2 件，共 5 件')
            expect(status()).toHaveTextContent(`「冬季橱窗用哪张海报？」收起了：${WHY}`)
            expect(within(status()).queryByRole('button', { name: /撤回|再试|重试/ })).toBeNull()
            expect(screen.queryByText(/没关掉/)).toBeNull()
        })
        it('several at once: the one that is gone stops nothing, and 撤回 is for the others only', async () => {
            const markAsks = without('report:home:1')
            open('/review?a=report%3Ahome%3A0', { markAsks })
            await head('云朵首页换成新版吗？')
            click(screen.getByRole('button', { name: '3 题都不用定了' }))
            await screen.findByText('第 3 件，共 5 件')
            expect(status()).toHaveTextContent(`2 题不用定了。另外 1 题收起了：${WHY}`)
            click(within(status()).getByRole('button', { name: '撤回' }))
            await screen.findByText('第 2 件，共 5 件')
            expect(markAsks).toHaveBeenLastCalledWith(['report:home:0', 'report:home:2'], { op: 'open' })
            // What is gone stays put away: one line that says why, with nothing to press.
            const line = screen.getByRole('group', { name: `老用户也一起换吗？你定了：${WHY}` })
            expect(within(line).queryByRole('button')).toBeNull()
        })
        it('先放着 goes on as well, says what happened, and the end does not list it as put off', async () => {
            const box = { now: (await createMockSource({ latency: 0 }).asks()).slice(0, 1) }, mark = without('report:cover:0')
            open('/review?a=report%3Acover%3A0', { markAsks: async (l, m) => { box.now = []; return mark(l, m) }, asks: async () => box.now })
            await head('冬季橱窗用哪张海报？')
            press({ key: 's' })
            await head('过完了')
            await waitFor(() => expect(status()).toHaveTextContent(`收起了：${WHY}`))
            expect(within(status()).queryByRole('button', { name: /撤回|再试/ })).toBeNull()
            expect(screen.queryByRole('list', { name: '先放着的' })).toBeNull()
            expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull()
        })
        const SAID = '你 18:56 在《毛绒风格》里选了「奶油米」', GONE = new SourceError(`${WHY}，你的选择没记下`, 'not_found', { why: WHY, said: SAID })
        const Q1 = '冬季橱窗用哪张海报？', region = (q = Q1) => within(screen.getByRole('region', { name: q }))
        it('an answer to it says who changed what and what the user said elsewhere; no 重试; the choice goes out with one press', async () => {
            const reply = vi.fn(async () => {}), answerAsk = vi.fn(async () => { throw GONE })
            open('/review', { answerAsk, reply })
            click(await screen.findByRole('button', { name: /用 B/ }))
            await waitFor(() => expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent(`${WHY}。${SAID}。你刚选的「用 B」没记下`))
            expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
            expect(region().queryByRole('group', { name: '选一个' })).toBeNull()
            expect(reply).not.toHaveBeenCalled() // never by itself
            click(region().getByRole('button', { name: /^告诉.+我选这个$/ }))
            await screen.findByText('第 2 件，共 5 件')
            expect(reply).toHaveBeenCalledExactlyOnceWith('i-x', '《冬季橱窗的 3 张海报，推荐 B》「冬季橱窗用哪张海报？」我选「用 B」', [], expect.any(String))
            expect(answerAsk).toHaveBeenCalledTimes(1)
        })
        it('下一件 goes on and sends nothing; 我要改 opens the options again, and the own words', async () => {
            const reply = vi.fn(async () => {})
            open('/review', { answerAsk: async () => { throw GONE }, reply })
            click(await screen.findByRole('button', { name: /用 B/ }))
            await waitFor(() => region().getByRole('button', { name: '我要改' }))
            click(region().getByRole('button', { name: '我要改' }))
            click(region().getByRole('button', { name: '用 C' }))
            expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent('你刚选的「用 C」没记下')
            click(region().getByRole('button', { name: '下一件' }))
            await screen.findByText('第 2 件，共 5 件')
            expect(reply).not.toHaveBeenCalled()
        })
        /** The hub changes while the page is open: `now` is the list from then on. */
        const changing = async (state: Partial<AskFate> = {}) => {
            const base = await createMockSource({ latency: 0 }).asks(), box = { now: base }
            const askStates = vi.fn(async (ids: string[]): Promise<AskFate[]> => ids.map((id) => ({ id, state: 'gone', lost: { why: WHY, said: SAID }, ...state })))
            const run = open('/review', { asks: async () => box.now, askStates })
            await head(Q1)
            return { ...run, base, askStates, change: async (l: AskOf[]) => { box.now = l; await act(async () => { await run.qc.invalidateQueries({ queryKey: ['v2'] }) }) } }
        }
        it('the page follows by itself: the question the user looks at says why, others fold with the reason, new ones come in', async () => {
            const t = await changing()
            t.source.answerAsk = async () => {}
            const [cover, h0, , h2] = t.base as [AskOf, AskOf, AskOf, AskOf]
            await t.change([{ ...cover, id: 'report:cover:9', question: '封面上写几个字？' }, h0, ...t.base.slice(3)])
            await waitFor(() => expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent(`${WHY}。${SAID}`))
            expect(region().queryByRole('button', { name: /用 B/ })).toBeNull()
            expect(screen.getByRole('heading', { name: '封面上写几个字？' })).toBeInTheDocument()
            click(region().getByRole('button', { name: '下一题' }))
            await waitFor(() => expect(screen.getByRole('group', { name: `${Q1}你定了：${WHY}` })).toBeInTheDocument())
            press({ key: '1' })
            await head(h0.question)
            expect(screen.getByRole('group', { name: `老用户也一起换吗？你定了：${WHY}` })).toBeInTheDocument()
            expect(screen.getByRole('heading', { name: h2.question })).toBeInTheDocument()
        })
        it('asked again a moment later: it is open again, with its options', async () => {
            const t = await changing()
            await t.change(t.base.slice(1))
            await waitFor(() => expect(region().queryByRole('button', { name: /用 B/ })).toBeNull())
            await t.change(t.base)
            await waitFor(() => expect(region().getByRole('button', { name: /用 B/ })).toBeInTheDocument())
        })
        it('words begun in its box are still there, still under the cursor, and go to the employee', async () => {
            const reply = vi.fn(async () => {}), t = await changing()
            t.source.reply = reply
            click(region().getByRole('button', { name: /^都不是，我说/ }))
            fireEvent.change(region().getByLabelText('都不是，我说'), { target: { value: '背景调深一点' } })
            expect(region().getByLabelText('都不是，我说')).toHaveFocus()
            await t.change(t.base.slice(1))
            await waitFor(() => expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent(WHY))
            const box = region().getByLabelText('都不是，我说')
            expect(box).toHaveValue('背景调深一点'); expect(box).toHaveFocus()
            fireEvent.click(region().getByRole('button', { name: '发过去' }))
            await screen.findByText('第 2 件，共 5 件')
            expect(reply).toHaveBeenCalledExactlyOnceWith('i-x', '《冬季橱窗的 3 张海报，推荐 B》「冬季橱窗用哪张海报？」：背景调深一点', [], expect.any(String))
        })
        it('words in the box of the page go to the employee too, not as an answer', async () => {
            const reply = vi.fn(async () => {}), answerAsk = vi.fn(async () => {}), t = await changing()
            Object.assign(t.source, { reply, answerAsk })
            await t.change(t.base.slice(1))
            await waitFor(() => expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent(WHY))
            say('问一句，或者说怎么改', '用 B，字大一点')
            await screen.findByText('第 2 件，共 5 件')
            expect(reply).toHaveBeenCalledWith('i-x', expect.stringMatching(/：用 B，字大一点$/), [], expect.any(String)); expect(answerAsk).not.toHaveBeenCalled()
        })
        it('a send that fails says so, and the choice stays', async () => {
            open('/review', { answerAsk: async () => { throw GONE }, reply: async () => { throw new SourceError('服务器没响应') } })
            click(await screen.findByRole('button', { name: /用 B/ }))
            await waitFor(() => region().getByRole('button', { name: /^告诉/ }))
            click(region().getByRole('button', { name: /^告诉/ }))
            await waitFor(() => expect(status()).toHaveTextContent('没发出去：连不上服务器。你选的还在这里'))
            expect(screen.getByRole('region', { name: Q1 })).toHaveTextContent('你刚选的「用 B」没记下')
        })
        it('answered in another tab meanwhile: it folds with that answer, and nothing says it is gone', async () => {
            const t = await changing({ state: 'answered', answer: '用 C', lost: undefined })
            await t.change(t.base.slice(1))
            await screen.findByRole('button', { name: '在别处定过了，撤回那次' })
            expect(screen.queryByText(new RegExp(WHY))).toBeNull()
        })
        it('put off, or gone into a newer report: it stays as it is', async () => {
            const t = await changing({ state: 'open', lost: undefined })
            await t.change(t.base.slice(1))
            await waitFor(() => expect(t.askStates).toHaveBeenCalled())
            expect(region().getByRole('button', { name: /用 B/ })).toBeInTheDocument()
        })
        it('the same question answered in another report: it says so beside the question, which can still be answered', async () => {
            const at = new Date(); at.setHours(0, 5, 0, 0)
            const [one, ...rest] = await createMockSource({ latency: 0 }).asks(), said = { reportId: 'r', title: '毛绒风格', answer: '奶油米', picked: true, at: at.getTime() }
            open('/review', { asks: async () => [{ ...one!, said }, ...rest] })
            await head(Q1)
            expect(region().getByText('你 00:05 在《毛绒风格》里选了「奶油米」')).toBeInTheDocument()
            expect(region().getByRole('button', { name: /用 B/ })).toBeEnabled()
        })
        it('answered in another tab: 不用定了 goes on too, and the way back to that answer stays', async () => {
            open('/review', { markAsks: async (l) => ({ gone: [], decided: l }) })
            await head('冬季橱窗用哪张海报？')
            click(screen.getByRole('button', { name: '不用定了' }))
            await screen.findByText('第 2 件，共 5 件')
            expect(status()).toHaveTextContent('「冬季橱窗用哪张海报？」你已经定过了')
        })
        it('a real failure is still said, for 先放着 too, and can be tried again', async () => {
            const markAsks = vi.fn(async (): Promise<Marked> => ALL).mockRejectedValueOnce(new SourceError('服务器没响应'))
            open('/review', { markAsks })
            await head('冬季橱窗用哪张海报？')
            press({ key: 's' })
            await waitFor(() => expect(status()).toHaveTextContent('没存住：连不上服务器。「冬季橱窗用哪张海报？」还在「要你定的」里'))
            click(within(status()).getByRole('button', { name: '再试' }))
            await waitFor(() => expect(status()).toHaveTextContent('先放着，明天 08:00 回来'))
            expect(markAsks).toHaveBeenCalledTimes(2)
        })
        it('on the page of a report: 不用定了 does not fail, and an answer says why in the toast', async () => {
            const base = await createMockSource({ latency: 0 }).asks(), two = base.filter((a) => a.reportId === 'r-home').slice(0, 2)
            open('/r/r-home', { asks: async () => two, asksOfItem: async () => [], markAsks: without(two[0]!.id), answerAsk: async () => { throw new SourceError(`${WHY}，你的选择没记下`, 'not_found') } })
            const region = await screen.findByRole('region', { name: two[0]!.question })
            click(within(region).getByRole('button', { name: '不用定了' }))
            await waitFor(() => expect(status()).toHaveTextContent(`收起了：${WHY}`))
            expect(within(status()).queryByRole('button', { name: /撤回|再试/ })).toBeNull()
            click(within(screen.getByRole('region', { name: two[1]!.question })).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
            await waitFor(() => expect(status()).toHaveTextContent(`没定成：${WHY}，你的选择没记下`))
            expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
        })
        it('on the page of a report it stays in sight when it goes, with what was picked, until 收起', async () => {
            const all = (await createMockSource({ latency: 0 }).asks()).filter((a) => a.reportId === 'r-home').slice(0, 2), box = { now: all }, reply = vi.fn(async () => {})
            open('/r/r-home', { asks: async () => box.now, asksOfItem: async () => [], reply, answerAsk: async () => { box.now = all.slice(1); throw GONE } })
            const q = all[0]!.question
            await screen.findByRole('region', { name: q })
            click(region(q).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
            await waitFor(() => expect(screen.getByRole('region', { name: q })).toHaveTextContent(`${WHY}。${SAID}。你刚选的「换成新版」没记下`))
            click(region(q).getByRole('button', { name: '收起' }))
            await waitFor(() => expect(screen.queryByRole('region', { name: q })).toBeNull())
            expect(screen.getByRole('region', { name: all[1]!.question })).toBeInTheDocument()
        })
    })

    describe('one report, several questions', () => {
        const Q = ['云朵首页换成新版吗？', '老用户也一起换吗？', '1 月 2 日对所有人上线吗？']
        const side = () => screen.getByRole('complementary')
        const group = (q: string) => within(screen.getByRole('region', { name: q }))
        it('shows them together; an answer folds to one line and the next takes the keys; the last one moves on', async () => {
            const answerAsk = vi.fn(async () => {})
            open('/review?a=report%3Ahome%3A0', { answerAsk })
            await head(Q[0]!)
            expect(screen.getByText('第 2 件，共 5 件')).toBeInTheDocument()
            for (const q of Q) expect(within(side()).getByRole('heading', { name: q })).toBeInTheDocument()
            press({ key: '1' })
            expect(await screen.findByRole('button', { name: `改：${Q[0]}你选了换成新版` })).toBeInTheDocument()
            press({ key: '2' })
            await waitFor(() => expect(answerAsk).toHaveBeenLastCalledWith('report:home:1', { optionId: 'o1' }, expect.any(String)))
            expect(screen.getByText('第 2 件，共 5 件')).toBeInTheDocument()
            press({ key: '1' })
            await screen.findByText('第 3 件，共 5 件')
        })
        it('全部按推荐 leaves the locked one, which the user then picks alone; one dark option at a time', async () => {
            const answerAsk = vi.fn(async () => {})
            open('/review?a=report%3Ahome%3A0', { answerAsk })
            await head(Q[0]!)
            // Only the recommendation of the question at hand is dark; the others say it in a word.
            expect([...side().querySelectorAll('.m-opt--main')].map((b) => b.textContent)).toEqual(['换成新版1'])
            expect(within(group(Q[1]!).getByRole('button', { name: /先只给新来的人/ })).getByRole('img', { name: '推荐' })).toBeInTheDocument()
            expect(screen.getByRole('button', { name: '全部按推荐' })).toHaveClass('s-btn--secondary')
            expect(screen.getByRole('img', { name: '对外发布，不算在内，要你单独点 1' })).toHaveTextContent('1')
            expect(group(Q[2]!).getByRole('img', { name: '对外发布，要你单独点' })).toBeInTheDocument()
            click(screen.getByRole('button', { name: '全部按推荐' }))
            await waitFor(() => expect(answerAsk.mock.calls).toEqual([['report:home:0', { optionId: 'o0' }, expect.any(String)], ['report:home:1', { optionId: 'o1' }, expect.any(String)]]))
            expect(screen.queryByRole('button', { name: '全部按推荐' })).toBeNull()
            expect(group(Q[2]!).getByRole('button', { name: /^推荐 上 ?1$/ })).toHaveClass('m-opt--main')
            expect(screen.queryByRole('heading', { name: Q[0]! })).toBeNull()
        })
        it('a folded answer opens and changes: the old one goes back first', async () => {
            const calls: string[] = [], answerAsk = vi.fn(async (id: string, a: { optionId?: string }) => { calls.push(`${id} ${a.optionId}`) }), reopenAsk = vi.fn(async (id: string) => { calls.push(`back ${id}`) })
            open('/review?a=report%3Ahome%3A0', { answerAsk, reopenAsk })
            await head(Q[0]!)
            click(group(Q[0]!).getByRole('button', { name: /换成新版/ }))
            click(await screen.findByRole('button', { name: /^改：/ }))
            expect(group(Q[0]!).getByRole('button', { name: /换成新版/ })).toHaveAttribute('aria-pressed', 'true')
            click(group(Q[0]!).getByRole('button', { name: /先不换/ }))
            await waitFor(() => expect(calls).toEqual(['report:home:0 o0', 'back report:home:0', 'report:home:0 o1']))
            expect(screen.getByRole('button', { name: `改：${Q[0]}你选了先不换` })).toBeInTheDocument()
        })
        it('a double click answers one question: not the next, not the next report', async () => {
            const answerAsk = vi.fn(async () => {})
            open('/review?a=report%3Ahome%3A0', { answerAsk })
            await head(Q[0]!)
            // Two number keys at once, then two clicks where the options now stand.
            calm()
            fireEvent.keyDown(document.body, { key: '1' }); fireEvent.keyDown(document.body, { key: '1' })
            await screen.findByRole('button', { name: /^改：/ })
            fireEvent.click(group(Q[1]!).getAllByRole('button').at(-1)!)
            fireEvent.click(group(Q[2]!).getAllByRole('button').at(-1)!)
            await waitFor(() => expect(answerAsk).toHaveBeenCalledTimes(1))
            expect(answerAsk).toHaveBeenCalledWith('report:home:0', { optionId: 'o0' }, expect.any(String))
            // The rest, looking first; the last answer opens the next report, where the second key does nothing.
            press({ key: '2' })
            calm()
            fireEvent.keyDown(document.body, { key: '1' })
            await head('给 Cloudy 上线权限吗？')
            fireEvent.keyDown(document.body, { key: '1' })
            fireEvent.click(screen.getByRole('button', { name: /只给云朵桌面版/ }))
            await waitFor(() => expect(answerAsk).toHaveBeenCalledTimes(3))
            expect(screen.getByRole('heading', { name: '给 Cloudy 上线权限吗？' })).toBeInTheDocument()
            press({ key: '1' })
            await waitFor(() => expect(answerAsk).toHaveBeenLastCalledWith('inbox:perm', { optionId: 'o0' }, expect.any(String)))
        })
        it('a double click on 全部按推荐 answers no locked question', async () => {
            const answerAsk = vi.fn(async () => {})
            open('/review?a=report%3Ahome%3A0', { answerAsk })
            await head(Q[0]!)
            click(screen.getByRole('button', { name: '全部按推荐' }))
            fireEvent.click(side().querySelector<HTMLElement>('.m-opt')!)
            await waitFor(() => expect(answerAsk).toHaveBeenCalledTimes(2))
            expect(answerAsk).not.toHaveBeenCalledWith('report:home:2', expect.anything())
        })
        it('a question whose answer is on its way takes no second one', async () => {
            const answerAsk = vi.fn(() => new Promise<void>(() => {}))
            open('/review?a=report%3Ahome%3A0', { answerAsk })
            await head(Q[0]!)
            press({ key: '1' })
            click(await screen.findByRole('button', { name: /^改：/ }))
            expect(group(Q[0]!).getByRole('button', { name: /先不换/ })).toBeDisabled()
            press({ key: '2' })
            expect(answerAsk).toHaveBeenCalledTimes(1)
        })
        it('an old link lands on its question', async () => {
            const answerAsk = vi.fn(async () => {})
            open('/review?a=report%3Ahome%3A1', { answerAsk })
            await head(Q[1]!)
            expect(Element.prototype.scrollIntoView).toHaveBeenCalled()
            press({ key: '2' })
            await waitFor(() => expect(answerAsk).toHaveBeenCalledWith('report:home:1', { optionId: 'o1' }, expect.any(String)))
        })
        it('a failed one of many comes back alone', async () => {
            open('/review?a=report%3Ahome%3A0', { answerAsk: async (id) => { if (id === 'report:home:1') throw new SourceError('服务器没响应') } })
            await head(Q[0]!)
            click(screen.getByRole('button', { name: '全部按推荐' }))
            expect(await screen.findByRole('alert')).toHaveTextContent('没定成：连不上服务器')
            expect(within(side()).getByRole('heading', { name: Q[1]! })).toBeInTheDocument()
            expect(screen.getByRole('button', { name: `改：${Q[0]}你选了换成新版` })).toBeInTheDocument()
        })
    })

    it('nothing to decide, and nothing loaded', async () => {
        open('/review', { asks: async () => [] })
        await head('没有要你定的了')
        cleanup()
        open('/review', { asks: async () => { throw new SourceError('服务器没响应') } })
        expect(await screen.findByRole('alert')).toHaveTextContent('要你定的没取到')
    })
})

describe('事项对话', () => {
    it('opens on the newest question with its report; arrows turn the pages, not while typing', async () => {
        open('/items/i-x')
        await head('读书会第一期：二楼更稳')
        expect(screen.getByText('2 / 2')).toBeInTheDocument()
        fireEvent.keyDown(screen.getByLabelText('接着说'), { key: 'ArrowLeft' })
        expect(screen.getByText('2 / 2')).toBeInTheDocument()
        press({ key: 'ArrowLeft' })
        await screen.findByText('帮我准备读书会第一期，下周一办。')
        expect(screen.queryByRole('complementary')).toBeNull()
    })
    it('an answer on the right stays as 你定了, with 撤回', async () => {
        open('/items/i-x', { asks: async () => [] })
        click(await screen.findByRole('button', { name: '推荐 用二楼' }))
        await screen.findByRole('group', { name: /你定了：用二楼$/ })
        click(within(screen.getByRole('complementary')).getByRole('button', { name: '撤回' }))
        await screen.findByRole('button', { name: '推荐 用二楼' })
    })
    it('what you say shows at once with 在做了', async () => {
        open('/items/i-x', { reply: () => new Promise(() => {}) })
        await head('读书会第一期：二楼更稳')
        say('接着说', '头图也换')
        expect(await screen.findByText('头图也换')).toBeInTheDocument()
        expect(screen.getByText(/在做/)).toBeInTheDocument()
        expect(screen.getByText('3 / 3')).toBeInTheDocument()
    })
    it('?r= opens the page of that report; a report in no page gets its own', async () => {
        open('/items/i-chip?r=r-walk')
        await head('看天气流程走查：全部走通')
        expect(screen.getByText('2 / 2')).toBeInTheDocument()
    })
    it('an old item without words shows its reports, one a page', async () => {
        const base = createMockSource({ latency: 0 })
        open('/items/i-x', { conversation: async (id) => ({ ...(await base.conversation(id)), turns: [] }) })
        await head('读书会第一期：二楼更稳')
    })
    it('words that wait stay in the dialogue, say so, and go back into the box with 撤回', async () => {
        const base = createMockSource({ latency: 0 }), takeBackMessage = vi.fn(async () => {})
        open('/items/i-x', { takeBackMessage, item: async (id) => ({ ...(await base.item(id)), paused: true }), conversation: async (id) => { const c = await base.conversation(id); return { ...c, turns: [...c.turns, { id: 'q9', role: 'me', text: '按钮只留一个', files: [{ name: '图.png', size: '3 KB' }], waiting: true }] } } })
        expect(await screen.findByText(/先存着，放开后他会看到/)).toBeInTheDocument()
        click(screen.getByRole('button', { name: '撤回' }))
        await waitFor(() => expect(takeBackMessage).toHaveBeenCalledWith('q9'))
        await waitFor(() => expect((screen.getByRole('textbox', { name: /接着说/ }) as HTMLTextAreaElement).value).toBe('按钮只留一个'))
    })
    it('a thing only written down says that its employee sees the words after the hand-over', async () => {
        const base = createMockSource({ latency: 0 }), note = { side: 'note' as const, paused: true, pauseReason: 'draft', migrated: true as const }
        open('/items/i-x', { items: async () => { const l = await base.items(); return { ...l, items: l.items.map((i) => (i.id === 'i-x' ? { ...i, ...note } : i)) } }, item: async (id) => ({ ...(await base.item(id)), ...note }), conversation: async (id) => { const c = await base.conversation(id); return { ...c, turns: [...c.turns, { id: 'q9', role: 'me', text: '按钮只留一个', waiting: true }] } } })
        expect(await screen.findByText(/先存着，交出去后他会看到/)).toBeInTheDocument()
        expect(await screen.findByLabelText('接着说，交出去后它会看到')).toBeInTheDocument()
    })
    it('停下 breaks off what he does, without a pause; then the page says it was not finished', async () => {
        const base = createMockSource({ latency: 0 }), pauseItem = vi.fn(async () => {})
        let over = false
        const stopWork = vi.fn(async (_: string) => { over = true })
        open('/items/i-x', { stopWork, pauseItem, conversation: async (id) => { const c = await base.conversation(id); return { ...c, ...(over ? { stopped: true } : { busy: true }), turns: [...c.turns, { id: 'q9', role: 'me' as const, text: '数到一百' }, ...(over ? [] : [{ id: 'thinking', role: 'agent' as const, employeeId: c.employeeId, when: '', text: '', blocks: [], memories: 0, thinking: true }])] } } })
        click(await screen.findByRole('button', { name: '停下' }))
        expect(await screen.findByText(/停下了，没做完/)).toBeInTheDocument()
        expect(stopWork).toHaveBeenCalledTimes(1)
        expect(pauseItem).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: '停下' })).toBeNull()
    })
    it('概览 pauses the item', async () => {
        const pauseItem = vi.fn(async () => {})
        open('/items/i-x', { pauseItem })
        click(await screen.findByRole('button', { name: '概览' }))
        click(await screen.findByRole('button', { name: '暂停' }))
        await waitFor(() => expect(pauseItem).toHaveBeenCalledWith('i-x', true))
        expect(screen.getByText('守了哪些规矩')).toBeInTheDocument()
    })
    it('a failed load says so', async () => {
        open('/items/i-x', { conversation: async () => { throw new SourceError('服务器没响应') } })
        expect(await screen.findByRole('alert')).toHaveTextContent('这件事没取到：连不上服务器')
    })
})

describe('报告页', () => {
    it('shows the report; a word about it opens an item with its writer', async () => {
        const dispatch = vi.fn(async () => ({ itemId: 'i-x', conversationId: 'c-qh' }))
        const { router } = open('/r/r-brief', { dispatch })
        await head('晨报：昨晚交了 6 件，记住了 4 条新规则')
        say('问一句，或者说怎么改', '以后短一点')
        await waitFor(() => expect(router.state.location.pathname).toBe('/items/i-x'))
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'hq', text: expect.stringContaining('以后短一点') }), expect.any(String))
    })
    it('answers what the report still asks', async () => {
        open('/r/r-cover')
        click(await screen.findByRole('button', { name: '推荐 用 B' }))
        await screen.findByRole('group', { name: /你定了：用 B$/ })
    })
})

describe('report text', () => {
    it('a link stays the same one while the page updates, so a click is not lost', async () => {
        let next!: () => void
        const Page = () => { const [n, set] = useState(1); next = () => set(n + 1); return <><i>{n}</i><Markdown text="[去](https://a.example.com)" /></> }
        show(<Page />)
        const link = await screen.findByRole('link', { name: '去' })
        act(() => next())
        expect(await screen.findByText('2')).toBeInTheDocument()
        expect(screen.getByRole('link', { name: '去' })).toBe(link)
    })
    const show = (ui: React.ReactNode, source: Partial<DataSource> = {}) => render(<SourceContext.Provider value={Object.assign(createMockSource({ latency: 0 }), source)}><QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider></SourceContext.Provider>)
    it('callouts, bold next to Chinese marks, line breaks in tables, numbered headings', () => {
        const { container } = show(<ReportBody markdown={'## 1. 结论\n\n**先上。**后面再说\n\n> [!WARNING]\n> 数据只有一天\n\n| 甲 |\n| --- |\n| 一<br>二 |'} />)
        expect(container.querySelector('h2')?.textContent).toBe('1. 结论')
        expect(container.querySelector('strong')?.textContent).toBe('先上。')
        expect(container.querySelector('blockquote')).toHaveAttribute('data-tone', 'warn')
        expect(container.querySelector('blockquote')?.textContent).toContain('风险')
        expect(container.querySelector('td br')).not.toBeNull()
        expect(container.textContent).not.toMatch(/​|\[!|<br>/)
    })
    it('a private picture is read with the login; a lost one says so and can be tried again', async () => {
        const reportAsset = vi.fn().mockRejectedValueOnce(new SourceError('文件不在了', 'unavailable')).mockResolvedValue(new Blob(['x'], { type: 'image/png' }))
        show(<ReportView report={{ id: 'r1', title: '', employeeId: null, date: '', readMinutes: 1, lead: '', stats: [], body: '', markdown: '![图一](asset://a1)', itemId: null, itemTitle: null, conversationId: null, conversationTitle: null, decision: null }} />, { reportAsset })
        click(await screen.findByRole('button', { name: '重试' }))
        expect(await screen.findByRole('img', { name: '图一' })).toHaveAttribute('src', 'blob:x')
        expect(reportAsset).toHaveBeenCalledWith('r1', 'a1')
    })
    it('a web page report runs closed off from the app', () => {
        show(<ReportView report={{ id: 'r1', title: '网页', employeeId: null, date: '', readMinutes: 1, lead: '', stats: [], body: '', page: true, html: '<html><body>hi</body></html>', itemId: null, itemTitle: null, conversationId: null, conversationTitle: null, decision: null }} />)
        expect(screen.getByTitle('网页').getAttribute('sandbox')).not.toContain('allow-same-origin')
    })
    it('a diagram that cannot be drawn shows its source', async () => {
        const { container } = show(<Markdown text={'```mermaid\nnot a diagram\n```'} />)
        expect(container.querySelector('pre')?.textContent).toContain('not a diagram')
    })
})

describe('dense layout', () => {
    it('依据 with several places opens a list; one place jumps at once', async () => {
        const jump = [vi.fn(), vi.fn()]
        const refs = (n: number) => jump.slice(0, n).map((onJump, i) => ({ label: `第 ${i + 1} 处`, onJump }))
        const ask = (n: number) => <Ask decision={{ id: 'a', question: '上吗？', options: [{ id: 'o', label: '上' }] }} refs={refs(n)} onPick={() => {}} />
        const { rerender } = render(ask(1))
        fireEvent.click(screen.getByRole('button', { name: '看依据：第 1 处' }))
        expect(jump[0]).toHaveBeenCalledTimes(1)
        rerender(ask(2))
        fireEvent.click(screen.getByRole('button', { name: '看依据，2 处' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '第 2 处' }))
        expect(jump[1]).toHaveBeenCalledTimes(1)
    })
    it('an option that is cut short is opened, not picked: nobody decides on half a sentence', async () => {
        const onPick = vi.fn(), onOpen = vi.fn()
        render(<Ask quiet decision={{ id: 'a', question: '上吗？', options: [{ id: 'long', label: '很长的一句' }, { id: 'short', label: '不上' }] }} onPick={onPick} onOpen={onOpen} />)
        const long = screen.getByRole('button', { name: '很长的一句' })
        Object.defineProperty(long.querySelector('.m-opt__t')!, 'scrollHeight', { value: 60 }); Object.defineProperty(long.querySelector('.m-opt__t')!, 'clientHeight', { value: 40 })
        expect(long).toHaveAttribute('title', '很长的一句')
        click(long)
        expect(onOpen).toHaveBeenCalledTimes(1)
        expect(onPick).not.toHaveBeenCalled()
        click(screen.getByRole('button', { name: '不上' }))
        expect(onPick).toHaveBeenCalledWith('short')
    })
    it('以后别问我 is an icon with words for a screen reader, on the question at hand only', async () => {
        const muteAsk = vi.fn(async () => ({ memoryId: 'm', rule: '照推荐的做' }))
        open('/review?a=report%3Ahome%3A0', { muteAsk })
        await head('云朵首页换成新版吗？')
        const all = screen.getAllByRole('button', { name: '按推荐的做，以后别问我' })
        expect(all).toHaveLength(1)
        click(all[0]!)
        await waitFor(() => expect(muteAsk).toHaveBeenCalledWith('report:home:0', expect.any(String)))
    })
    it('a finished line opens its question again', async () => {
        open('/review', { asks: async () => (await createMockSource({ latency: 0 }).asks()).slice(0, 1) })
        await head('冬季橱窗用哪张海报？')
        press({ key: '2' })
        await head('过完了')
        expect(screen.getByRole('img', { name: '定了 1' })).toBeInTheDocument()
        click(screen.getByRole('button', { name: '改：冬季橱窗用哪张海报？你选了用 B' }))
        await head('冬季橱窗用哪张海报？')
    })
})

describe('without a network', () => {
    const net = (on: boolean) => { vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on); act(() => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) }) }
    afterEach(() => { net(true) })
    const bar = () => screen.queryByText(/你选的和写的先存着/)
    it('过一遍 says so; a pick is kept, not called done, and goes out when the network is back', async () => {
        const answerAsk = vi.fn(async () => {})
        open('/review', { answerAsk })
        await head('冬季橱窗用哪张海报？')
        expect(bar()).toBeNull()
        net(false)
        expect(bar()).toBeInTheDocument()
        press({ key: '2' })
        await screen.findByText('第 2 件，共 5 件')
        expect(screen.getByText('先存着，连上就发')).toBeInTheDocument()
        expect(answerAsk).not.toHaveBeenCalled()
        net(true)
        await waitFor(() => expect(answerAsk.mock.calls).toEqual([['report:cover:0', { optionId: 'o1' }, expect.any(String)]]))
        expect(bar()).toBeNull()
    })
    it('a kept pick that is taken back never goes out', async () => {
        const answerAsk = vi.fn(async () => {}), reopenAsk = vi.fn(async () => {})
        open('/review', { answerAsk, reopenAsk })
        await head('冬季橱窗用哪张海报？')
        net(false)
        press({ key: '2' })
        click(await screen.findByRole('button', { name: '撤回' }))
        await screen.findByText('撤回了')
        net(true)
        await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
        expect(answerAsk).not.toHaveBeenCalled()
        expect(reopenAsk).not.toHaveBeenCalled()
    })
    it('an item keeps what you say and what you pick', async () => {
        const reply = vi.fn(async () => {}), answerAsk = vi.fn(async () => {})
        open('/items/i-x', { reply, answerAsk })
        await head('读书会第一期：二楼更稳')
        net(false)
        say('接着说', '头图也换')
        expect(await screen.findByText(/橱窗编辑，先存着，连上就发/)).toBeInTheDocument()
        expect(screen.queryByText(/在做了/)).toBeNull()
        net(true)
        await waitFor(() => expect(reply).toHaveBeenCalledWith('c-qh', '头图也换', [], expect.any(String)))
    })
})

describe('words not sent yet', () => {
    it('stay with their question, and with their item, until they are sent', async () => {
        const type = (label: string, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } })
        open('/review?a=report%3Ahome%3A0')
        await head('云朵首页换成新版吗？')
        type('说说「云朵首页换成新版吗？」', '按钮再大')
        press({ key: '1' })
        expect(await screen.findByLabelText('说说「老用户也一起换吗？」')).toHaveValue('')
        cleanup()
        open('/items/i-x')
        await head('读书会第一期：二楼更稳')
        type('接着说', '写了一半')
        cleanup()
        open('/items/i-week')
        expect(await screen.findByLabelText('接着说')).toHaveValue('')
        cleanup()
        open('/items/i-x')
        expect(await screen.findByLabelText('接着说')).toHaveValue('写了一半')
        say('接着说', '写完了')
        await waitFor(() => expect(localStorage.getItem('matemind.draft.item:c-qh')).toBeNull())
        cleanup()
        open('/review?a=report%3Ahome%3A0')
        expect(await screen.findByLabelText('说说「云朵首页换成新版吗？」')).toHaveValue('按钮再大')
    })
})

describe('finding the way', () => {
    it('过一遍: Tab goes to every control in the text and on the side, and turns around at the ends', async () => {
        open('/review?a=report%3Acover%3A0')
        const h = await head('冬季橱窗用哪张海报？')
        await head('为什么推荐画人的')
        const layer = h.closest<HTMLElement>('[role="dialog"]')!, table = layer.querySelector<HTMLElement>('.m-table')!
        const tab = (from: HTMLElement, shiftKey = false) => { from.focus(); return fireEvent.keyDown(from, { key: 'Tab', shiftKey }) }
        // true = left to the browser. A table takes the focus too, and must not throw the user back to 退出.
        expect(tab(table)).toBe(true)
        expect(tab(within(layer).getByRole('button', { name: /用 B/ }))).toBe(true)
        const exit = within(layer).getByRole('button', { name: '退出' }), box = within(layer).getByLabelText('问一句，或者说怎么改')
        expect(tab(box)).toBe(false)
        expect(exit).toHaveFocus()
        expect(tab(exit, true)).toBe(false)
        expect(box).toHaveFocus()
    })
    it('?r= brings the report to the top; coming from the report page starts at the question', async () => {
        const seen: Element[] = []
        Element.prototype.scrollIntoView = function () { seen.push(this) }
        open('/items/i-x?r=r-x-account')
        await head('读书会第一期：二楼更稳')
        await waitFor(() => expect(seen.map((e) => e.className)).toEqual(['m-anchor']))
        cleanup(); seen.length = 0
        const { router } = open('/r/r-x-account')
        fireEvent.click(await screen.findByRole('button', { name: '看它所属的事项' }))
        await screen.findByText('好，开始吧。')
        expect(screen.getByText('到它所属的事项了：读书会第一期')).toBeInTheDocument()
        expect(router.state.location.search).toEqual({ r: 'r-x-account' })
        await head('读书会第一期：二楼更稳')
        expect(seen).toEqual([])
    })
    it('the page number opens the list of questions', async () => {
        open('/items/i-x')
        fireEvent.click(await screen.findByRole('button', { name: /^第几问/ }))
        fireEvent.click(await screen.findByRole('option', { name: /第 1 问.*帮我准备/ }))
        expect(await screen.findByText('1 / 2')).toBeInTheDocument()
    })
    it('the switch names who does each thing', async () => {
        open('/items/i-x')
        fireEvent.click(await screen.findByRole('button', { name: /^换一件事/ }))
        expect(await screen.findByPlaceholderText('找一件事')).toBeInTheDocument()
        const row = screen.getByRole('option', { name: /冬季橱窗用哪张海报/ })
        expect(row).toHaveTextContent('插画师')
        expect(within(row).getByRole('img', { name: '插画师' })).toBeInTheDocument()
    })
    it('概览 lists the newest report first', async () => {
        const base = createMockSource({ latency: 0 }), d = await base.item('i-x')
        open('/items/i-x', { item: async () => ({ ...d, deliveries: [1, 3, 2].map((n) => ({ id: `d${n}`, title: `报告 ${n}`, kind: 'report' as const, when: '', reportId: `r${n}`, at: n })) }) })
        fireEvent.click(await screen.findByRole('button', { name: '概览' }))
        const list = await screen.findByRole('list', { name: '交过的报告' })
        expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['报告 3', '报告 2', '报告 1'])
    })
    it('a report that is gone offers no retry', async () => {
        open('/r/nope')
        expect(await screen.findByRole('alert')).toHaveTextContent('报告没取到：服务器上没有这份报告，可能已经删掉了')
        expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    })
    it('a paused item says when the words will be read', async () => {
        const base = createMockSource({ latency: 0 }), d = await base.item('i-x')
        open('/items/i-x', { item: async () => ({ ...d, paused: true }) })
        expect(await screen.findByLabelText('接着说，放开后它会看到')).toBeInTheDocument()
    })
})

it('全部按推荐 works on a report page too; answered questions keep their place', async () => {
    const answerAsk = vi.fn(async () => {})
    const base = createMockSource({ latency: 0 }), asks = await base.asks()
    let list = asks
    open('/r/r-home', { asks: async () => list, answerAsk: async (id: string) => { list = list.filter((a) => a.id !== id); await answerAsk() } })
    click(await screen.findByRole('button', { name: '全部按推荐' }))
    await screen.findByText('2 个都按推荐定了')
    expect(answerAsk).toHaveBeenCalledTimes(2)
    const side = screen.getByRole('complementary')
    await waitFor(() => expect(within(side).getAllByRole('group', { name: /你定了/ }).map((e) => e.getAttribute('aria-label'))).toEqual(['云朵首页换成新版吗？你定了：换成新版', '老用户也一起换吗？你定了：先只给新来的人']))
    expect(within(side).getAllByRole('region').map((e) => e.getAttribute('aria-label'))).toEqual(['云朵首页换成新版吗？', '老用户也一起换吗？', '1 月 2 日对所有人上线吗？'])
    click(screen.getAllByRole('button', { name: '撤回' })[0]!)
    await screen.findByText('撤回了')
})

it('a question is never taken for a decision', () => {
    expect(['能换吗', '为什么是 B', '多少钱？', '有什么风险'].every(isQuestion)).toBe(true)
    expect(['用 B', '先不做，字再少一点', '没什么问题，上吧'].some(isQuestion)).toBe(false)
})

describe('目录', () => {
    const report = (markdown: string, more: object = {}) => ({ id: 'r', title: '报告', lead: '', body: '', markdown, ...more }) as never
    const LONG = '# 报告\n\n先说结论。\n\n## 1. 急事\n\n甲\n\n### 小标题\n\n乙\n\n## 2. `手册`\n\n丙\n\n## 要你定的\n\n```decide\n用哪个？\n- 甲\n- 乙\n```\n\n## 3. 其他\n\n丁'
    const labels = () => { click(screen.getByRole('button', { name: '目录' })); return screen.getAllByRole('option').map((o) => o.textContent) }
    it('lists the sections of a report, and a pick goes to its section', () => {
        const r = report(LONG)
        render(<><Contents report={r} /><ReportView report={r} /></>)
        expect(labels()).toEqual(['1. 急事', '2. 手册', '要你定的', '3. 其他'])
        click(screen.getByRole('option', { name: '2. 手册' }))
        expect(screen.queryByRole('listbox')).toBeNull()
        expect(document.querySelector('.m-hit')?.textContent).toContain('丙')
        // The same section again: the user scrolled away in between.
        document.querySelector('.m-hit')!.classList.remove('m-hit')
        labels(); click(screen.getByRole('option', { name: '2. 手册' }))
        expect(document.querySelector('.m-hit')?.textContent).toContain('丙')
    })
    it('leaves out a section whose question stands beside the text', () => {
        render(<Contents report={report(LONG)} beside={['用哪个？']} />)
        expect(labels()).toEqual(['1. 急事', '2. 手册', '3. 其他'])
    })
    it('is not there for a short report, nor for one that is a web page', () => {
        render(<><Contents report={report('## 一\n\n甲\n\n## 二\n\n乙')} /><Contents report={report(LONG, { html: '<p>x</p>' })} /></>)
        expect(screen.queryByRole('button', { name: '目录' })).toBeNull()
    })
})
