import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanPart } from '../api/desk'
import type { InboxEntry, Item } from '../api/model'
import { createMockSource } from '../api/mock'
import { SourceError } from '../api/source'
import { calm } from '../testing/calm'
import { renderAt } from '../testing/renderPage'
import { givenOf, sortInbox } from './Home'

afterEach(() => { vi.unstubAllGlobals() })

const box = async () => (await screen.findByLabelText('交代事情')) as HTMLTextAreaElement
const say = async (text: string) => { const b = await box(); fireEvent.change(b, { target: { value: text } }); fireEvent.keyDown(b, { key: 'Enter' }) }
const entry = (id: string, over: Partial<InboxEntry>): InboxEntry => ({ id, group: 'done', employeeId: 'ds', state: 'done', say: id, ctx: '', when: '', to: null, createdAt: 0, ...over })

describe('收件箱', () => {
    it('one thing starts at once; 撤回 takes away the item it opened', async () => {
        const discardNote = vi.fn(async () => {}), runPlan = vi.fn(async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }))
        renderAt('/', { discardNote, runPlan })
        await say('圣诞封面换成竖版')
        expect(await screen.findByText(/^交给.+了。插画和海报归它$/)).toBeTruthy()
        expect((await box()).value).toBe('')
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(discardNote).toHaveBeenCalledWith('new-1'))
        expect(await screen.findByText('撤回了，字放回框里了')).toBeTruthy()
        expect((await box()).value).toBe('圣诞封面换成竖版')
    })

    it('换人 hands the new item to the one you pick', async () => {
        const dispatch = vi.fn(async () => ({ itemId: 'new-1', conversationId: 'new-1' }))
        renderAt('/', { dispatch, runPlan: async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }) })
        await say('圣诞封面换成竖版')
        fireEvent.click(await screen.findByText('换人'))
        fireEvent.click(within(await screen.findByRole('dialog', { name: '换成谁' })).getByText('店面设计师'))
        await waitFor(() => expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'new-1', employeeId: 'ds' }), expect.any(String)))
        expect(await screen.findByText('换成店面设计师了')).toBeTruthy()
        // 撤回 gives it back to the one who had it.
        const first = (dispatch.mock.calls as unknown as [{ employeeId: string }][])[0]![0]
        fireEvent.click(screen.getByText('撤回'))
        expect(await screen.findByText(/^还给.+了$/)).toBeTruthy()
        const second = (dispatch.mock.calls as unknown as [{ itemId: string; employeeId: string }][])[1]![0]
        expect(second.itemId).toBe('new-1')
        expect(second.employeeId).not.toBe(first.employeeId)
    })

    describe('added to an older item', () => {
        const part = { id: 'p0', kind: 'do' as const, title: '首页再改一版', points: [], employeeId: 'ds', reason: '它手上正在做「首页改版」', lineId: 'old', lineTitle: '首页改版', segments: [0] }
        const open = async (over: Parameters<typeof renderAt>[1] = {}) => {
            const discardNote = vi.fn(async () => {}), takeBackMessage = vi.fn(async (_: string) => {})
            const runPlan = vi.fn(async ([p]: PlanPart[]) => ({ started: [p!.lineId ? { partId: 'p0', lineId: 'old', memoryId: null, messageId: 'q1', note: '话已经送到，这件还暂停着，放开后接着做' } : { partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }))
            renderAt('/', { plan: async (t) => ({ segments: [t], parts: [part] }), runPlan, discardNote, takeBackMessage, ...over })
            await screen.findAllByRole('img', { name: '店面设计师' })
            await say('首页再改一版')
            await screen.findByText('交给店面设计师了，并进「首页改版」。话已经送到，这件还暂停着，放开后接着做')
            return { discardNote, takeBackMessage, runPlan }
        }
        it('says which one; 撤回 takes the words out of it and leaves the item', async () => {
            const { discardNote, takeBackMessage } = await open()
            expect(screen.queryByText('换人')).toBeNull()
            fireEvent.click(screen.getByText('撤回'))
            expect(await screen.findByText('撤回了，字放回框里了')).toBeTruthy()
            expect(takeBackMessage).toHaveBeenCalledWith('q1')
            expect(discardNote).not.toHaveBeenCalled()
            expect((await box()).value).toBe('首页再改一版')
        })
        it('另开一件 takes the words out first, then opens a new item with 换人 and 撤回', async () => {
            const { discardNote, takeBackMessage, runPlan } = await open()
            fireEvent.click(screen.getByText('另开一件'))
            expect(await screen.findByText('交给店面设计师了。另开了一件')).toBeTruthy()
            expect(takeBackMessage).toHaveBeenCalledWith('q1')
            expect(runPlan.mock.calls[1]![0]).toEqual([{ ...part, lineId: null, lineTitle: undefined, reason: '另开了一件' }])
            expect(screen.getByText('换人')).toBeTruthy()
            fireEvent.click(screen.getByText('撤回'))
            await waitFor(() => expect(discardNote).toHaveBeenCalledWith('new-1'))
        })
        it('read already: it opens all the same; he stops, and hears that it is not for that item', async () => {
            const stopWork = vi.fn(async () => {}), dispatch = vi.fn(async () => ({ itemId: 'old', conversationId: 'old' }))
            const { runPlan } = await open({ stopWork, dispatch, takeBackMessage: async () => { throw new SourceError('in a round', 'invalid_transition') } })
            fireEvent.click(screen.getByText('另开一件'))
            expect(await screen.findByText('交给店面设计师了。另开了一件')).toBeTruthy()
            expect(runPlan).toHaveBeenCalledTimes(2)
            await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ itemId: 'old', employeeId: 'ds', text: expect.stringContaining('刚才那句不算这件的：「首页再改一版」'), attachments: [] }, expect.any(String)))
            expect(stopWork).toHaveBeenCalledWith('old')
        })
        it('taken back, but the new one did not open: the words are in the box again', async () => {
            let n = 0
            await open({ runPlan: async () => { if (n++) throw new SourceError('员工都在忙'); return { started: [{ partId: 'p0', lineId: 'old', memoryId: null, messageId: 'q1', note: '话已经送到，这件还暂停着，放开后接着做' }], failed: [] } } })
            fireEvent.click(screen.getByText('另开一件'))
            expect(await screen.findByText('没另开：员工都在忙。话已经撤回，字放回框里了')).toBeTruthy()
            expect((await box()).value).toBe('首页再改一版')
        })
    })

    it('praise is not a failure: it says so, the words stay, and one tap hands them over all the same', async () => {
        const runPlan = vi.fn(async (_: PlanPart[]) => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }))
        renderAt('/', { runPlan })
        await say('整体不错')
        expect(await screen.findByText('这句没有要做的，没有交代出去。字还在框里')).toBeTruthy()
        expect(runPlan).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('照样交代'))
        await waitFor(() => expect(runPlan).toHaveBeenCalled())
        expect(runPlan.mock.calls[0]![0]).toMatchObject([{ id: 'p0', kind: 'do', title: '整体不错', segments: [0] }])
        await waitFor(async () => expect((await box()).value).toBe(''))
    })

    it('a note about the last message does not cover the plan of the next one', async () => {
        renderAt('/')
        await say('整体不错')
        await screen.findByText(/没有要做的/)
        await say('圣诞封面再亮一点。云朵桌面版的分享图改成竖版')
        await screen.findByRole('dialog', { name: '听到的事' })
        expect(screen.queryByText(/没有要做的/)).toBeNull()
    })

    it('what is typed while the words are on their way stays, also after a reload', async () => {
        let go = () => {}
        const held = new Promise<void>((r) => { go = r })
        renderAt('/', { runPlan: async () => { await held; return { started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] } } })
        await say('把门口的灯换了')
        fireEvent.change(await box(), { target: { value: '把门口的灯换了，还有窗帘' } })
        go()
        await screen.findByText(/^交给/)
        await waitFor(async () => expect((await box()).value).toBe('，还有窗帘'))
        cleanup()
        renderAt('/')
        expect((await box()).value).toBe('，还有窗帘')
    })

    it('words changed in the middle on their way are all kept: rather twice than lost', async () => {
        let go = () => {}
        const held = new Promise<void>((r) => { go = r })
        renderAt('/', { runPlan: async () => { await held; return { started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] } } })
        await say('把门口的灯换了')
        fireEvent.change(await box(), { target: { value: '把门口的大灯换了' } })
        go()
        await screen.findByText(/^交给/)
        expect((await box()).value).toBe('把门口的大灯换了')
    })

    describe('files and the pick stay with the draft', () => {
        const file = new File(['1'], '表.csv', { type: 'text/csv' })
        const add = async (f: File) => fireEvent.paste(await box(), { clipboardData: { files: [f] } })
        const pick = async (name: RegExp) => { fireEvent.click(await screen.findByRole('button', { name: /^交给谁/ })); fireEvent.click(await screen.findByRole('option', { name })) }
        it('a reload keeps both; sending clears both', async () => {
            const plan = vi.fn(async (t: string) => ({ segments: [t], parts: [{ id: 'p0', kind: 'do' as const, title: t, points: [], employeeId: 'ds', reason: '你选了它', lineId: null, segments: [0] }] }))
            const runPlan = vi.fn(async (_p: PlanPart[], _f: unknown[]) => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }))
            renderAt('/')
            await add(file)
            await screen.findByText('1 B')
            fireEvent.change(await box(), { target: { value: '照这个表格订货' } })
            await pick(/店面设计师/)
            cleanup()
            renderAt('/', { plan, runPlan })
            expect(await screen.findByText('表.csv')).toBeTruthy()
            expect(await screen.findByRole('button', { name: '交给谁：店面设计师' })).toBeTruthy()
            fireEvent.keyDown(await box(), { key: 'Enter' })
            await waitFor(() => expect(runPlan).toHaveBeenCalled())
            expect(plan.mock.calls[0]).toEqual(['照这个表格订货', 'ds'])
            expect(runPlan.mock.calls[0]![1]).toMatchObject([{ name: '表.csv' }])
            await waitFor(() => expect(screen.queryByText('表.csv')).toBeNull())
            expect(screen.getByRole('button', { name: '交给谁：自动' })).toBeTruthy()
            // 撤回 brings the words, the pick and the file back.
            fireEvent.click(screen.getByText('撤回'))
            await screen.findByText('撤回了，字放回框里了')
            expect((await box()).value).toBe('照这个表格订货')
            expect(screen.getByText('表.csv')).toBeTruthy()
            expect(screen.getByRole('button', { name: '交给谁：店面设计师' })).toBeTruthy()
        })
        it('撤回 does not write over words that were typed since', async () => {
            renderAt('/', { runPlan: async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null }], failed: [] }) })
            await say('圣诞封面换成竖版')
            await screen.findByText(/^交给/)
            await waitFor(async () => expect((await box()).value).toBe(''))
            fireEvent.change(await box(), { target: { value: '下一件' } })
            fireEvent.click(screen.getByText('撤回'))
            await screen.findByText('撤回了，字放回框里了')
            expect((await box()).value).toBe('圣诞封面换成竖版\n下一件')
        })
        it('a file that was not up when the page closed is named, and holds the words', async () => {
            const runPlan = vi.fn(async () => ({ started: [], failed: [] }))
            renderAt('/', { upload: () => new Promise(() => {}) })
            await add(file)
            await screen.findByText('在传', { selector: '.m-note' })
            fireEvent.change(await box(), { target: { value: '照这个表格订货' } })
            fireEvent.keyDown(await box(), { key: 'Enter' })
            expect(await screen.findByText('「表.csv」还在传，传完再发。字还在框里')).toBeTruthy()
            cleanup()
            renderAt('/', { runPlan })
            expect(await screen.findByText('没传上：页面关过，要重新选')).toBeTruthy()
            fireEvent.keyDown(await box(), { key: 'Enter' })
            expect(await screen.findByText(/^「表.csv」没传上：页面关过，要重新选。还没发/)).toBeTruthy()
            expect(screen.queryByText('重传')).toBeNull()
            fireEvent.click(screen.getByText('去掉'))
            await waitFor(() => expect(screen.queryByText('表.csv')).toBeNull())
            expect(runPlan).not.toHaveBeenCalled()
        })
        it('an empty or too large file says so and is not offered again; a lost connection is', async () => {
            const upload = vi.fn(async () => { throw new SourceError('服务器没响应') })
            renderAt('/', { upload })
            await add(new File([], '空.txt'))
            expect(await screen.findByText('没传上：是空文件')).toBeTruthy()
            const big = new File(['1'], '大.zip'); Object.defineProperty(big, 'size', { value: 49 * 1024 * 1024 })
            await add(big)
            expect(await screen.findByText(/^没传上：太大，有 .+，最多 25 MB$/)).toBeTruthy()
            expect(upload).not.toHaveBeenCalled()
            expect(screen.queryByText('重传')).toBeNull()
            await add(file)
            expect(await screen.findByText('没传上：连不上服务器')).toBeTruthy()
            expect(screen.getByRole('button', { name: '重传 表.csv' })).toBeTruthy()
        })
    })

    it('with the 主管 because nobody was sure: it says why, also beside a note', async () => {
        renderAt('/', { plan: async (t) => ({ segments: [t], parts: [{ id: 'p0', kind: 'do', title: t, points: [], employeeId: null, reason: '你说了不给店面设计师，先给主管', lineId: null, segments: [0] }] }),
            runPlan: async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null, note: '已经建好，员工还暂停着，放开后开工' }], failed: [] }) })
        await say('整个设计系统过一遍，不要给店面设计师')
        expect(await screen.findByText('交给主管了：你说了不给店面设计师。已经建好，员工还暂停着，放开后开工')).toBeTruthy()
    })

    it('a frozen instance: says it is made and waits, not that it started', async () => {
        renderAt('/', { runPlan: async () => ({ started: [{ partId: 'p0', lineId: 'new-1', memoryId: null, note: '已经建好，员工还暂停着，放开后开工' }], failed: [] }) })
        await say('圣诞封面换成竖版')
        expect(await screen.findByText(/^交给.+了。已经建好，员工还暂停着，放开后开工$/)).toBeTruthy()
    })

    it('the same words sent again after a lost answer go out with the same id; after a success with a new one', async () => {
        const ids: (string | undefined)[] = [], parts: string[] = []
        let lost = true
        renderAt('/', { runPlan: async (p, _f, id) => { ids.push(id); parts.push(p[0].id); if (lost) throw new SourceError('服务器没回应'); return { started: [{ partId: p[0].id, lineId: 'new-1', memoryId: null }], failed: [] } },
            plan: async (t) => ({ segments: [t], parts: [{ id: `p-${Math.random()}`, kind: 'do', title: t, points: [], employeeId: 'ds', reason: '', lineId: null, segments: [0] }] }) })
        await say('首页再改一版')
        await screen.findByText('没交出去：服务器没回应。字还在框里')
        lost = false
        await say('首页再改一版')
        await waitFor(() => expect(ids).toHaveLength(2))
        expect(ids[0]).toBeTruthy()
        expect(ids[1]).toBe(ids[0])
        expect(parts[1]).toBe(parts[0])
        await waitFor(async () => expect((await box()).value).toBe(''))
        await say('首页再改一版')
        await waitFor(() => expect(ids).toHaveLength(3))
        expect(ids[2]).not.toBe(ids[0])
    })

    describe('without a network', () => {
        const net = (on: boolean) => { vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on); act(() => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) }) }
        const mount = () => { const plan = vi.fn(async (t: string) => ({ segments: [t], parts: [{ id: 'p0', kind: 'do' as const, title: t, points: [], employeeId: 'ds', reason: '', lineId: null, segments: [0] }] })); return { plan, ...renderAt('/', { plan }) } }
        afterEach(() => { vi.restoreAllMocks() })

        it('it is kept and goes out by itself when the network is back', async () => {
            const { plan } = mount()
            await box()
            net(false)
            await say('首页再改一版')
            expect(await screen.findByText('先存着，连上就发')).toBeTruthy()
            expect((await box()).value).toBe('首页再改一版')
            expect(plan).not.toHaveBeenCalled()
            net(true)
            await waitFor(() => expect(plan).toHaveBeenCalledTimes(1), { timeout: 3000 })
            expect(await screen.findByText(/^交给.+了$/)).toBeTruthy()
            expect((await box()).value).toBe('')
            expect(screen.queryByText('先存着，连上就发')).toBeNull()
        })

        it('changing the words or 先不发 takes it back: nothing goes out by itself', async () => {
            const { plan } = mount()
            await box()
            net(false)
            await say('首页再改一版')
            fireEvent.click(await screen.findByText('先不发'))
            expect(screen.queryByText('先存着，连上就发')).toBeNull()
            await say('首页再改两版')
            fireEvent.change(await box(), { target: { value: '首页再改' } })
            net(true)
            await act(async () => { await new Promise((r) => setTimeout(r, 1000)) })
            expect(plan).not.toHaveBeenCalled()
            expect((await box()).value).toBe('首页再改')
        })

        it('left to another page: it says so there, and one tap sends it', async () => {
            const { plan, router } = mount()
            await box()
            net(false)
            await say('首页再改一版')
            await screen.findByText('先存着，连上就发')
            await act(() => router.navigate({ to: '/staff' as never }))
            net(true)
            fireEvent.click(await screen.findByText('去发'))
            await waitFor(() => expect(plan).toHaveBeenCalledTimes(1), { timeout: 3000 })
        })
    })

    it('a failed start keeps the words and says why', async () => {
        renderAt('/', { plan: async () => { throw new SourceError('员工都在忙') } })
        await say('圣诞封面换成竖版')
        expect(await screen.findByText('没交出去：员工都在忙。字还在框里')).toBeTruthy()
        expect((await box()).value).toBe('圣诞封面换成竖版')
    })

    it('the first decision is answered in place, with 撤回', async () => {
        const answerAsk = vi.fn(async () => {})
        renderAt('/', { answerAsk })
        const b = await screen.findByText('用 B')
        fireEvent.click(b) // Just appeared: a click meant for what stood here before.
        expect(answerAsk).not.toHaveBeenCalled()
        calm()
        fireEvent.click(b)
        await waitFor(() => expect(answerAsk).toHaveBeenCalledWith('report:cover:0', { optionId: 'o1' }, expect.any(String)))
        expect(await screen.findByText(/^用 B，已经告诉/)).toBeTruthy()
    })

    it('撤回 of a decision says so and brings the question back', async () => {
        renderAt('/')
        const b = await screen.findByText('用 B')
        calm()
        fireEvent.click(b)
        await screen.findByText(/^用 B，已经告诉/)
        await waitFor(() => expect(screen.queryByText('冬季橱窗用哪张海报？')).toBeNull())
        fireEvent.click(screen.getByText('撤回'))
        expect(await screen.findByText('撤回了')).toBeTruthy()
        expect(await screen.findByText('冬季橱窗用哪张海报？')).toBeTruthy()
    })

    describe('the first decision when it cannot simply go out', () => {
        const net = (on: boolean) => { vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on); act(() => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) }) }
        afterEach(() => { vi.restoreAllMocks() })

        it('without a network it says it is kept, can be taken back, and goes out when the network is there', async () => {
            const answerAsk = vi.fn(async () => {})
            renderAt('/', { answerAsk })
            const b = () => screen.getByText('用 B').closest('button')!
            await screen.findByText('用 B')
            net(false); calm(); fireEvent.click(b())
            const row = b().closest('li')!
            expect(within(row).getByText('先存着，连上就发')).toBeTruthy()
            expect(b().getAttribute('aria-pressed')).toBe('true')
            fireEvent.click(within(row).getByText('撤回'))
            expect(within(row).queryByText('先存着，连上就发')).toBeNull()
            calm(); fireEvent.click(b())
            expect(answerAsk).not.toHaveBeenCalled()
            net(true)
            await waitFor(() => expect(answerAsk).toHaveBeenCalledTimes(1))
            expect(await screen.findByText(/^用 B，已经告诉/)).toBeTruthy()
        })

        it('decided elsewhere: no retry that cannot work, but the way back to that answer', async () => {
            const reopenAsk = vi.fn(async () => {})
            renderAt('/', { reopenAsk, answerAsk: async () => { throw new SourceError('这件你已经定过了（想改就先撤回，再重新选）', 'invalid_transition') } })
            const b = await screen.findByText('用 B')
            calm(); fireEvent.click(b)
            expect(await screen.findByText('这件在别处定过了，你刚才选的没算')).toBeTruthy()
            expect(screen.queryByText(/没定成/)).toBeNull()
            fireEvent.click(screen.getByText('撤回那次'))
            await waitFor(() => expect(reopenAsk).toHaveBeenCalledWith('report:cover:0'))
        })
    })

    it('看报告 stands only on a line that has a report', async () => {
        const one = (await createMockSource({ latency: 0 }).asks())[0]!, long = [{ id: 'a', label: '先把取货码放大，其余不动，看三天数据', recommended: true }]
        renderAt('/', { asks: async () => [{ ...one, options: long }] })
        expect(await screen.findByText('看报告')).toBeTruthy()
        cleanup()
        renderAt('/', { asks: async () => [{ ...one, id: 'inbox:1', reportId: null, options: long }] })
        await screen.findByText('冬季橱窗用哪张海报？')
        expect(screen.queryByText('看报告')).toBeNull()
    })

    it('「…」 of a thing: 不用定了 takes all of it off the list without opening it, 先放着 puts it under the list with its time', async () => {
        renderAt('/')
        const title = /^云朵首页新版：看懂的人变多，城市列表变难找，3 个问题：更多$/
        fireEvent.click(await screen.findByRole('button', { name: title }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '3 题都不用定了' }))
        await screen.findByText('3 题不用定了')
        await screen.findByRole('heading', { name: '4 件要你定' })
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByRole('heading', { name: '5 件要你定' })
        fireEvent.click(screen.getByRole('button', { name: title }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '先放着' })); fireEvent.click(screen.getByRole('menuitem', { name: '明天早上' }))
        fireEvent.click(await screen.findByRole('button', { name: /^先放着 1 件/ }))
        expect(await screen.findByText('明天 08:00 回来')).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: /：现在定$/ }))
        await screen.findByRole('heading', { name: '5 件要你定' })
    })

    it('a question that is not in its report any more: 不用定了 and 先放着 do not fail, and picking says who changed what', async () => {
        const why = '小设 18:57 更新了报告，里面没有这道题了'
        renderAt('/', { markAsks: async (l) => ({ gone: l.map((id) => ({ id, why })), decided: [] }), answerAsk: async () => { throw new SourceError(`${why}，你的选择没记下`, 'not_found') } })
        const more = () => screen.getByRole('button', { name: '冬季橱窗用哪张海报？：更多' }), status = () => document.querySelector('.m-toast')
        await screen.findByRole('button', { name: '冬季橱窗用哪张海报？：更多' })
        fireEvent.click(more()); fireEvent.click(await screen.findByRole('menuitem', { name: '不用定了' }))
        await waitFor(() => expect(status()).toHaveTextContent(`「冬季橱窗用哪张海报？」收起了：${why}`))
        expect(status()).not.toHaveTextContent(/撤回|再试/)
        await waitFor(() => expect(more()).toBeEnabled())
        fireEvent.click(more()); fireEvent.click(await screen.findByRole('menuitem', { name: '先放着' })); fireEvent.click(screen.getByRole('menuitem', { name: '明天早上' }))
        await waitFor(() => expect(status()).toHaveTextContent(`收起了：${why}`))
        expect(status()).not.toHaveTextContent(/撤回|再试/)
        calm()
        fireEvent.click(screen.getByRole('button', { name: /用 B/ }))
        await waitFor(() => expect(document.querySelector('.m-now')).toHaveAttribute('class', 'm-now'))
        expect(screen.queryByText(/重试|再试/)).toBeNull()
    })
    it('answered on the list, and gone: the choice stays above the list, and one press tells the employee', async () => {
        const all = await createMockSource({ latency: 0 }).asks(), box = { now: all }, reply = vi.fn(async () => {})
        renderAt('/', { reply, asks: async () => box.now, answerAsk: async () => { box.now = all.slice(1); throw new SourceError('x', 'not_found', { why: '小设 18:57 更新了报告，里面没有这道题了' }) } })
        const pick = await screen.findByRole('button', { name: /用 B/ })
        calm(); fireEvent.click(pick)
        const at = await screen.findByRole('region', { name: '冬季橱窗用哪张海报？' })
        expect(at).toHaveTextContent('小设 18:57 更新了报告，里面没有这道题了。你刚选的「用 B」没记下')
        fireEvent.click(within(at).getByRole('button', { name: /^告诉.+我选这个$/ }))
        await waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith('i-x', '《冬季橱窗的 3 张海报，推荐 B》「冬季橱窗用哪张海报？」我选「用 B」', [], expect.any(String)))
        await waitFor(() => expect(screen.queryByRole('region', { name: '冬季橱窗用哪张海报？' })).toBeNull())
    })

    it('says that a newer report asks something alike, and that older ones went into it', async () => {
        const base = await createMockSource({ latency: 0 }).asks()
        renderAt('/', { asks: async () => [{ ...base[4]!, maybeOld: { reportId: 'n', title: '新的那份' } }, { ...base[6]!, older: [{ id: 'x', reportId: 'o', title: '旧的' }] }] })
        expect(await screen.findByText('可能过时，新的在「新的那份」')).toBeTruthy()
        expect(screen.getByText('1 份旧报告的同一题并进来了')).toBeTruthy()
    })

    it('a report with several questions is one line: its title, how many as a number, and one tap to 过一遍', async () => {
        const base = createMockSource({ latency: 0 }), asks = (await base.asks()).filter((a) => a.id.startsWith('report:home'))
        const { router } = renderAt('/', { asks: async () => asks })
        expect(await screen.findByRole('heading', { name: '1 件要你定' })).toBeTruthy()
        const rows = within(screen.getByRole('list', { name: '要你定的' })).getAllByRole('listitem')
        expect(rows).toHaveLength(1)
        expect(within(rows[0]!).getByRole('img', { name: '问题 3' })).toBeTruthy()
        expect(screen.queryByText('老用户也一起换吗？')).toBeNull()
        fireEvent.click(screen.getByText('云朵首页新版：看懂的人变多，城市列表变难找'))
        await waitFor(() => expect(router.state.location.pathname).toBe('/review'))
    })

    it('every decision has its line, up to 20; a longer list starts with 15 and opens in place', async () => {
        const one = (await createMockSource({ latency: 0 }).asks())[0]!
        const many = (n: number) => async () => Array.from({ length: n }, (_, i) => ({ ...one, id: `inbox:${i}`, reportId: null, question: `第 ${i + 1} 个问题怎么定？` }))
        const lines = () => within(screen.getByRole('list', { name: '要你定的' })).getAllByRole('listitem').length
        renderAt('/', { asks: many(20) })
        await screen.findByRole('heading', { name: '20 件要你定' })
        expect(lines()).toBe(20)
        cleanup()
        renderAt('/', { asks: many(30) })
        await screen.findByRole('heading', { name: '30 件要你定' })
        expect(lines()).toBe(15)
        fireEvent.click(screen.getByText('还有 15 件 ›'))
        expect(lines()).toBe(30)
    })

    it('a question with long options does not squeeze them in: it opens beside its report', async () => {
        const one = (await createMockSource({ latency: 0 }).asks())[0]!
        renderAt('/', { asks: async () => [{ ...one, options: [{ id: 'a', label: '先把取货码放大，其余不动，看三天数据', recommended: true }, { id: 'b', label: '不改', recommended: false }] }] })
        expect((await screen.findByText('冬季橱窗用哪张海报？')).closest('a')?.getAttribute('href')).toMatch(/^\/review\?a=/)
        expect(screen.queryByRole('group', { name: '选一个' })).toBeNull()
    })

    describe('「…」 on what was handed in and on what runs', () => {
        const base = createMockSource({ latency: 0 })
        const with_ = async (side: 'you' | 'team') => {
            const items = await base.items(), home = await base.home(), item = { ...items.items.find((i) => i.side !== 'done' && !i.paused)!, id: 'i-t', title: '测试的事', side, paused: undefined, pinned: undefined, snoozedUntil: undefined, reopens: true, group: null, quick: undefined } as Item
            const markItems = vi.fn(async (_: string[], m: object) => { Object.assign(item, 'pinned' in m ? { pinned: (m as { pinned: unknown }).pinned ? 5 : undefined } : m) }), pauseItem = vi.fn(async () => {}), closeItem = vi.fn(async (_: string) => { item.side = 'done' }), reopenItem = vi.fn(async (_: string) => { item.side = side }), snoozeWork = vi.fn(async () => {})
            const inbox = [entry('没有事项的报告', { to: { kind: 'report', id: 'r-1' } }), entry('测试的事交了', { to: { kind: 'item', id: 'i-t' } })]
            renderAt('/', { items: async () => ({ ...items, items: [{ ...item }] }), home: async () => ({ ...home, inbox, items: side === 'team' ? [{ ...item }] : [] }), markItems, pauseItem, closeItem, reopenItem, snoozeWork })
            return { markItems, pauseItem, closeItem, reopenItem, snoozeWork }
        }
        const more = async (n = 0) => fireEvent.click((await screen.findAllByRole('button', { name: '测试的事：更多' }))[n]!)
        const words = () => screen.getAllByRole('menuitem').map((m) => m.textContent)
        it('交给你看的: 关闭 takes it off the list and 重启 brings it back; what belongs to no item has no button', async () => {
            const { closeItem, reopenItem } = await with_('you')
            await more()
            expect(words()).toEqual(['挂起', '置顶', '关闭'])
            expect(screen.queryByRole('button', { name: /没有事项的报告.*更多/ })).toBeNull()
            fireEvent.click(screen.getByRole('menuitem', { name: '关闭' }))
            await waitFor(() => expect(screen.queryByText('测试的事交了')).toBeNull())
            expect(closeItem).toHaveBeenCalledWith('i-t')
            expect(screen.getByText('没有事项的报告')).toBeTruthy()
            fireEvent.click(await screen.findByText('重启'))
            expect(await screen.findByText('测试的事交了')).toBeTruthy()
            expect(reopenItem).toHaveBeenCalled()
        })
        it('交给你看的: 置顶 puts it first, with its mark', async () => {
            await with_('you')
            await more(); fireEvent.click(screen.getByRole('menuitem', { name: '置顶' }))
            const list = screen.getByRole('list', { name: '交给你看的' })
            await waitFor(() => expect(within(list).getAllByRole('listitem')[0]!.textContent).toContain('测试的事交了'))
            expect(within(list).getByRole('img', { name: '置顶' })).toBeTruthy()
        })
        it('在做: 暂停, 挂起, 置顶, 关闭; 关闭 asks first', async () => {
            const { pauseItem, closeItem } = await with_('team'), doing = async () => fireEvent.click(await within(await screen.findByRole('list', { name: '在做的事' })).findByRole('button', { name: '测试的事：更多' }))
            await doing()
            expect(words()).toEqual(['暂停', '挂起', '置顶', '关闭'])
            fireEvent.click(screen.getByRole('menuitem', { name: '暂停' }))
            await waitFor(() => expect(pauseItem).toHaveBeenCalledWith('i-t', true))
            await screen.findByText('暂停了')
            await doing(); fireEvent.click(screen.getByRole('menuitem', { name: '关闭' }))
            const ask = await screen.findByRole('dialog')
            expect(closeItem).not.toHaveBeenCalled()
            fireEvent.click(within(ask).getByRole('button', { name: '关闭' }))
            await waitFor(() => expect(closeItem).toHaveBeenCalledWith('i-t'))
        })
        it('挂起 is off the list until its time', () => {
            const e = entry('a', { to: { kind: 'item', id: 'x' } }), at = (snoozedUntil: number) => givenOf([e], () => ({ snoozedUntil }) as never).length
            expect([at(Date.now() + 60_000), at(Date.now() - 60_000)]).toEqual([0, 1])
        })
    })

    it('leftovers are one row, with or without an employee; the check-up and answered-above decisions are out', () => {
        const list = [
            entry('a', { group: 'stuck', state: 'stuck', say: '遗留问题 3 天没人再提：血压没存上', employeeId: null }),
            entry('b', { group: 'stuck', state: 'stuck', say: '遗留问题 3 天没人再提：页面无照片', employeeId: 'ds' }),
            entry('c', { group: 'stuck', state: 'stuck', say: '发布脚本停了', employeeId: 'ds' }),
            entry('d', { brief: true }), entry('e', {}),
            entry('f', { group: 'reply', decision: { id: 'f', question: '?', options: [] } }),
        ]
        expect(sortInbox(list, true)).toMatchObject({ leftovers: 2, list: [{ id: 'c' }, { id: 'e' }] })
        // Without the asks list the decisions still show somewhere.
        expect(sortInbox(list, false).list.map((e) => e.id)).toEqual(['c', 'e', 'f'])
    })

    it('no handover, no card; a missing asks list says so and the rest of the page works', async () => {
        renderAt('/', { handover: async () => { throw new SourceError('HTTP 404', 'not_found') }, asks: async () => { throw new SourceError('HTTP 404', 'not_found') } })
        expect(await screen.findByText('要你定的没取到：服务器还没有这个功能。')).toBeTruthy()
        expect(await screen.findByRole('list', { name: '在做的事' })).toBeTruthy()
        expect(screen.queryByText('昨晚')).toBeNull()
    })

    it('dictation shows words while they are heard; typing ends it', async () => {
        type R = { onresult: (e: unknown) => void; onend: () => void }
        let rec: R | null = null
        class Fake { onresult = () => {}; onend = () => {}; constructor() { rec = this as unknown as R } start() {} stop() { this.onend() } }
        vi.stubGlobal('webkitSpeechRecognition', Fake)
        renderAt('/')
        fireEvent.click(await screen.findByRole('button', { name: '说话' }))
        const heard = (t: string, isFinal: boolean) => act(() => rec!.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: t }], { isFinal })] }))
        heard('封面', false)
        expect((await box()).value).toBe('封面')
        heard('封面再亮', false)
        expect((await box()).value).toBe('封面再亮')
        heard('封面再亮一点', true)
        fireEvent.click(screen.getByRole('button', { name: '说完了' }))
        expect((await box()).value).toBe('封面再亮一点')
        expect(screen.getByText('交代')).toBeTruthy()
    })
})

describe('放到主屏幕', () => {
    const ua = navigator.userAgent
    afterEach(() => { Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true }); localStorage.clear() })
    it('on an iPhone it is a line of the page, says how, and stays away once it was refused', async () => {
        Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 Version/26.2 Mobile/15E148 Safari/604.1', configurable: true })
        renderAt('/')
        const list = await screen.findByRole('list', { name: '放到主屏幕' })
        expect(list.closest('.fixed')).toBeNull()
        fireEvent.click(screen.getByText('放到主屏幕')); expect(await screen.findByText('往下找，点「添加到主屏幕」')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: '知道了' }))
        fireEvent.click(screen.getByRole('button', { name: '不用了' })); await waitFor(() => expect(screen.queryByRole('list', { name: '放到主屏幕' })).toBeNull())
    })
})
