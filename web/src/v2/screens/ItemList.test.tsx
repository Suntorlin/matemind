import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import type { Item } from '../api/model'
import { calm } from '../testing/calm'
import { renderAt } from '../testing/renderPage'

const wide = (on: boolean) => vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: on && q.includes('min-width: 1280px'), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as never)

describe('事项 in a wide window: three columns', () => {
    beforeEach(() => { wide(true) })
    afterEach(() => { vi.restoreAllMocks() })
    const list = () => screen.findByRole('navigation', { name: '事项' })

    it('opens an item at once, marks it in the list, and leaves /items out of the history', async () => {
        const { router } = renderAt('/items')
        await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/items\/.+/))
        const on = await waitFor(() => { const x = document.querySelector('.m-listrow[aria-current="page"]'); expect(x).toBeTruthy(); return x! })
        expect(router.state.location.pathname).toBe(on.getAttribute('href'))
        expect(router.history.length).toBe(1)
    })

    it('switching keeps the list as it is; 概览 stands on the right', async () => {
        const { router } = renderAt('/items/i-x')
        const nav = await list()
        fireEvent.change(await within(nav).findByRole('searchbox').catch(() => nav), { target: { value: '' } })
        const other = await waitFor(() => { const x = [...nav.querySelectorAll('a')].find((a) => a.getAttribute('href') !== '/items/i-x'); expect(x).toBeTruthy(); return x! })
        fireEvent.click(other)
        await waitFor(() => expect(router.state.location.pathname).toBe(other.getAttribute('href')))
        expect(await list()).toBe(nav) // the same element: its scroll and what is unfolded stay
        expect(await screen.findByRole('heading', { name: '概览' })).toBeTruthy() // always there, no button for it
        expect(screen.queryByRole('button', { name: '返回' })).toBeNull()
    })

    it('概览: a question that went from the card by itself says why, and 找回 asks it again', async () => {
        const markAsks = vi.fn(async () => ({ gone: [], decided: [] }))
        renderAt('/items/i-x', { markAsks, notAsked: async () => [{ id: 'h', askId: 'inbox:9', question: '几点提醒？', why: '因为你选了「不收」，这题不用答了', when: '11:44' }, { id: 'k', question: '用哪个时区？', why: '你定过，北京时间', when: '10:02' }] })
        fireEvent.click(await screen.findByRole('button', { name: '几点提醒？：找回' }))
        await waitFor(() => expect(markAsks).toHaveBeenCalledWith(['inbox:9'], { op: 'open' }))
        expect(screen.queryByRole('button', { name: '用哪个时区？：找回' })).toBeNull()
    })
    it('a question that did not come to the user stands in the 概览 of its item, with the words it stands on', async () => {
        const notAsked = vi.fn(async (_: string) => [{ id: 'h', question: '现在上线吗？', why: '你在对话里说过「那你上线吧」，他交付说已经做完', when: '11:44' }])
        renderAt('/items/i-x', { notAsked })
        const list = await screen.findByRole('list', { name: '没来问你的' })
        expect(within(list).getByText('现在上线吗？')).toBeTruthy()
        expect(within(list).getByText(/那你上线吧/)).toBeTruthy()
        expect(notAsked.mock.calls[0]).toEqual(['i-x'])
    })
    it('危险命令 that an item ran stand in its 概览, as a record; the dialogue of an employee has none', async () => {
        const dangers = vi.fn(async (_?: string) => [{ id: 'd', what: '推送代码（git push）', employeeId: 'qh', item: 'i-x', when: '21:03' }])
        renderAt('/items/i-x', { dangers })
        expect(within(await screen.findByRole('list', { name: '跑过的危险命令' })).getByText('推送代码（git push）')).toBeTruthy()
        expect(dangers.mock.calls[0]).toEqual(['i-x'])
        cleanup(); dangers.mockClear()
        const base = createMockSource({ latency: 0 }), all = await base.items()
        renderAt('/items/i-x', { dangers, items: async () => ({ ...all, items: all.items.filter((i) => i.id !== 'i-x') }) })
        await screen.findByRole('heading', { name: '概览' })
        expect(dangers).not.toHaveBeenCalled()
    })

    it('a right click on a row: 置顶 moves it to the top; 归档 and 放回列表 are gone', async () => {
        renderAt('/items/i-x')
        const nav = await list(), row = () => nav.querySelector('a[href="/items/i-x"]')!
        await waitFor(() => expect(row()).toBeTruthy())
        fireEvent.contextMenu(row())
        fireEvent.click(await screen.findByRole('menuitem', { name: '置顶' }))
        const top = await within(nav).findByRole('region', { name: '置顶的' })
        expect(top.contains(row())).toBe(true)
        fireEvent.contextMenu(row())
        await screen.findByRole('menuitem', { name: '关闭' })
        for (const name of ['归档', '放回列表', '重新打开']) expect(screen.queryByRole('menuitem', { name })).toBeNull()
    })

    describe('关闭 and 重启 are one pair', () => {
        beforeEach(() => { localStorage.removeItem('matemind:closeAsked') })
        afterEach(() => { localStorage.removeItem('matemind:closeAsked') })
        const base: Item = { id: 'in', title: '交了的', status: '交了，等你看', employeeId: 'mk', state: 'wait', side: 'given', handedIn: true, reopens: true, createdAt: 3, updatedAt: 1 }
        const open = async (items: Item[]) => {
            const did: string[] = [], log = (what: string) => vi.fn(async (id: string) => { did.push(`${what} ${id}`) })
            renderAt(`/items/${items[0]!.id}`, { items: async () => ({ summary: '', items, doneCount: 0 }), closeItem: log('close'), reopenItem: log('reopen'), pauseItem: vi.fn(async (id: string, on: boolean) => { did.push(`${on ? 'pause' : 'go'} ${id}`) }) })
            const nav = await list()
            const pick = async (title: string, name: string) => { fireEvent.contextMenu(await within(nav).findByText(title)); fireEvent.click(await screen.findByRole('menuitem', { name })) }
            return { did, nav, pick }
        }

        it('what stands still closes at once; 重启 in the line below opens it again', async () => {
            const { did, pick } = await open([base])
            await pick('交了的', '关闭')
            await screen.findByText('「交了的」关了，在「做完的」里')
            expect(screen.queryByRole('dialog')).toBeNull()
            expect(did).toEqual(['close in'])
            const line = screen.getByText('「交了的」关了，在「做完的」里').parentElement!
            expect(within(line).queryByText('撤回')).toBeNull()
            fireEvent.click(within(line).getByText('重启'))
            await screen.findByText('重启了，说一句就接着做')
            expect(did).toEqual(['close in', 'reopen in'])
        })

        it('work that goes on is broken off, so it asks first', async () => {
            const { did, pick } = await open([{ ...base, side: 'team', state: 'busy', handedIn: undefined }])
            await pick('交了的', '关闭')
            const ask = await screen.findByRole('dialog')
            expect(did).toEqual([])
            fireEvent.click(within(ask).getByRole('button', { name: '关闭' }))
            await waitFor(() => expect(did).toEqual(['close in']))
        })

        it('asks only the first time; 不关 does not count as asked', async () => {
            const busy: Item = { ...base, side: 'team', state: 'busy', handedIn: undefined }
            const { did, pick } = await open([busy, { ...busy, id: 'two', title: '第二件' }])
            await pick('交了的', '关闭')
            fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '不关' }))
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
            await pick('交了的', '关闭')
            fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '关闭' }))
            await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
            await pick('第二件', '关闭')
            await waitFor(() => expect(did).toEqual(['close in', 'close two']))
            expect(screen.queryByRole('dialog')).toBeNull()
        })

        it('what 重启 cannot bring back asks every time, and says so', async () => {
            localStorage.setItem('matemind:closeAsked', '1')
            const { did, pick } = await open([{ ...base, reopens: false }])
            await pick('交了的', '关闭')
            expect(within(await screen.findByRole('dialog')).getByText(/关了不能重启/)).toBeTruthy()
            expect(did).toEqual([])
        })

        it('重启 of a closed one lets its own pause go, never the hold of a thing not started; 关闭 takes it back', async () => {
            const done: Item = { ...base, side: 'done', state: 'done', status: '做完了', paused: true, pauseReason: 'user' }, note: Item = { ...done, id: 'n', title: '没开工的', pauseReason: 'draft' }
            const { did, nav, pick } = await open([done, note])
            const shelf = await within(nav).findByRole('region', { name: '做完的' })
            if (!within(shelf).queryByText('没开工的')) fireEvent.click(within(shelf).getByRole('button', { name: /列出来/ }))
            await pick('没开工的', '重启')
            await waitFor(() => expect(did).toEqual(['reopen n']))
            await pick('交了的', '重启')
            await waitFor(() => expect(did.slice(1)).toEqual(['reopen in', 'go in']))
            const line = (await screen.findAllByText('重启了，说一句就接着做')).at(-1)!.parentElement!
            fireEvent.click(within(line).getByText('关闭'))
            await waitFor(() => expect(did.at(-1)).toBe('close in'))
        })
    })

    it('挂起 works for a thing only written down: off the list, back by itself, and 取消挂起', async () => {
        const note: Item = { id: 'n1', title: '订蛋糕', status: '暂停', employeeId: 'mk', state: 'done', side: 'note', paused: true, pauseReason: 'draft', createdAt: 2, updatedAt: 1 }, other: Item = { ...note, id: 'n2', title: '别的事', createdAt: 1 }
        const markItems = vi.fn(async (_: string[], m: { snoozedUntil?: number | null }) => { note.snoozedUntil = m.snoozedUntil ?? undefined }), pauseItem = vi.fn(async () => {})
        renderAt('/items/n2', { items: async () => ({ summary: '', items: [{ ...note }, other], doneCount: 0 }), markItems, pauseItem })
        const nav = await list()
        fireEvent.contextMenu(await within(nav).findByText('订蛋糕'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '挂起' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: /^明天早上/ }))
        await screen.findByText(/挂起了，明天 08:00 回来/)
        expect(pauseItem).not.toHaveBeenCalled() // nothing goes on, so nothing is stopped
        const shelf = await within(nav).findByRole('region', { name: '挂起的' })
        fireEvent.click(within(shelf).getByRole('button', { name: /列出来/ }))
        expect(within(shelf).getByText('明天 08:00 回来')).toBeTruthy()
        fireEvent.contextMenu(within(shelf).getByText('订蛋糕'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '取消挂起' }))
        await waitFor(() => expect(within(nav).queryByRole('region', { name: '挂起的' })).toBeNull())
    })

    it('a thing whose 挂起 is over stands on top; 挂起 of work stops it until then', async () => {
        const back: Item = { id: 'b', title: '到期的', status: '暂停', employeeId: 'mk', state: 'done', side: 'note', paused: true, pauseReason: 'draft', createdAt: 1, updatedAt: 1, snoozedUntil: Date.now() - 60_000 }, work: Item = { ...back, id: 'w', title: '在做的事', side: 'team', state: 'busy', paused: false, pauseReason: undefined, snoozedUntil: undefined }
        const markItems = vi.fn(async () => {}), snoozeWork = vi.fn(async () => {})
        renderAt('/items/w', { items: async () => ({ summary: '', items: [work, back], doneCount: 0 }), markItems, snoozeWork })
        const nav = await list()
        expect(within(await within(nav).findByRole('region', { name: '挂起到期，回来了' })).getByText('到期的')).toBeTruthy()
        fireEvent.contextMenu(within(nav).getByText('在做的事'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '挂起' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: /^两天后/ }))
        await waitFor(() => expect(markItems).toHaveBeenCalledWith(['w'], { snoozedUntil: expect.any(Number) }))
        expect(snoozeWork).toHaveBeenCalledWith('w', expect.any(Number))
    })

    it('取消挂起 lets go of its own stop only: a thing paused before stays paused', async () => {
        const base: Item = { id: 'a', title: '本来就暂停', status: '暂停', employeeId: 'mk', state: 'done', side: 'team', paused: true, pauseReason: 'user', createdAt: 1, updatedAt: 1, snoozedUntil: Date.now() + 3_600_000 }, own: Item = { ...base, id: 'b', title: '为它停的', pauseReason: 'snooze' }
        const markItems = vi.fn(async () => {}), snoozeWork = vi.fn(async () => {}), pauseItem = vi.fn(async () => {})
        renderAt('/items/a', { items: async () => ({ summary: '', items: [base, own], doneCount: 0 }), markItems, snoozeWork, pauseItem })
        const nav = await list(), wake = async (title: string) => { fireEvent.contextMenu(await within(nav).findByText(title)); fireEvent.click(await screen.findByRole('menuitem', { name: '取消挂起' })) }
        await wake('本来就暂停')
        await waitFor(() => expect(markItems).toHaveBeenCalledWith(['a'], { snoozedUntil: null }))
        await wake('为它停的')
        await waitFor(() => expect(snoozeWork).toHaveBeenCalledWith('b', null))
        expect(pauseItem).not.toHaveBeenCalled()
    })

    it('重命名 and 关闭 ask in a small window; 关闭 only runs after the yes', async () => {
        const closeItem = vi.fn(async () => {}), { source } = renderAt('/items/i-x', { closeItem }), nav = await list()
        const menu = async (name: string) => { fireEvent.contextMenu(await waitFor(() => { const a = nav.querySelector('a[href="/items/i-x"]'); expect(a).toBeTruthy(); return a! })); fireEvent.click(await screen.findByRole('menuitem', { name })) }
        await menu('重命名')
        fireEvent.change(await screen.findByRole('textbox', { name: '名字' }), { target: { value: '新名字' } })
        fireEvent.click(screen.getByRole('button', { name: '改好' }))
        await within(nav).findByText('新名字')
        expect((await source.items()).items.find((i) => i.id === 'i-x')!.title).toBe('新名字')
        await menu('关闭')
        expect(closeItem).not.toHaveBeenCalled()
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(closeItem).toHaveBeenCalledWith('i-x'))
        const reopenItem = vi.spyOn(source, 'reopenItem')
        fireEvent.click(await screen.findByRole('button', { name: '重启' }))
        await waitFor(() => expect(reopenItem).toHaveBeenCalledWith('i-x', expect.any(String)))
    })

    it('多选: tick a whole group, then 关闭 them together', async () => {
        const many: Item[] = Array.from({ length: 4 }, (_, n) => ({ id: `n${n}`, title: `第 ${n} 件`, status: '暂停', employeeId: 'mk', state: 'done', side: 'note', paused: true, pauseReason: 'draft', reopens: true, createdAt: 1000 - n, updatedAt: 1 }))
        const closeItem = vi.fn(async (_: string) => {})
        renderAt('/items/n1', { items: async () => ({ summary: '', items: many, doneCount: 0 }), closeItem })
        const nav = await list()
        fireEvent.contextMenu(await within(nav).findByText('第 2 件'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '多选' }))
        fireEvent.click(await within(nav).findByRole('button', { name: '全选' }))
        fireEvent.click(within(await within(nav).findByRole('toolbar')).getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(closeItem.mock.calls).toEqual([['n0'], ['n1'], ['n2'], ['n3']]))
        expect(within(nav).queryByRole('toolbar')).toBeNull()
    })

    it('a sideways swipe on the trackpad turns one page; an up-and-down one turns none', async () => {
        renderAt('/items/i-x')
        const at = await screen.findByText(/^(\d+) \/ \1$/), n = Number(at.textContent!.split(' / ')[0]), box = document.querySelector('.m-work__main')!
        const wheel = (deltaX: number, deltaY: number) => { for (let k = 0; k < 6; k++) fireEvent.wheel(box, { deltaX, deltaY }) }
        wheel(0, -40)
        expect(screen.getByText(`${n} / ${n}`)).toBeTruthy()
        await new Promise((r) => setTimeout(r, 180)) // a new swipe, not the rest of the first
        wheel(-40, 2)
        expect(await screen.findByText(`${n - 1} / ${n}`)).toBeTruthy()
    })

    it('questions of a report of the old system have their options, and say that they may be settled', async () => {
        const old = { id: 'report:o:1', question: '旧问题？', why: null, options: [{ id: 'a', label: '甲', recommended: true }, { id: 'b', label: '乙', recommended: false }], employeeId: null, lineId: 'i-x', reportId: 'r1', title: '旧', lock: null, createdAt: 1, old: true, answer: null }
        const answerAsk = vi.fn(async () => {})
        renderAt('/items/i-x', { asks: async () => [], asksOfItem: async (_, reports) => reports.map((reportId) => ({ ...old, reportId })), answerAsk })
        const side = await screen.findByRole('complementary')
        const b = await within(side).findByRole('button', { name: /乙/ })
        await calm()
        fireEvent.click(b)
        expect(within(side).getByText(/有的你可能已经定过/)).toBeTruthy()
        await waitFor(() => expect(answerAsk).toHaveBeenCalled())
    })

    it('↓ walks the list', async () => {
        renderAt('/items/i-x')
        const nav = await list(), rows = await waitFor(() => { const l = [...nav.querySelectorAll('a')]; expect(l.length).toBeGreaterThan(1); return l })
        rows[0]!.focus()
        fireEvent.keyDown(rows[0]!, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(rows[1])
    })

    it('a thing deep in a long group is in sight', async () => {
        const many: Item[] = Array.from({ length: 40 }, (_, n) => ({ id: `n${n}`, title: `第 ${n} 件`, status: '暂停', employeeId: 'mk', state: 'done', side: 'note', paused: true, pauseReason: 'draft', createdAt: 1000 - n, updatedAt: 1 }))
        renderAt('/items/n33', { items: async () => ({ summary: '', items: many, doneCount: 0 }) })
        const nav = await list()
        await waitFor(() => expect(within(nav).getByText('第 33 件')).toBeTruthy())
    })

    it('收起 works for the group the open thing is in, and another one opened there opens it again', async () => {
        const note: Item = { id: 'n', title: '别的事', status: '', employeeId: 'mk', state: 'done', side: 'note', paused: true, pauseReason: 'draft', createdAt: 2, updatedAt: 1 }
        const items: Item[] = [note, ...['a1', 'a2'].map((id) => ({ ...note, id, title: `做完 ${id}`, side: 'done' as const, paused: false }))]
        const { router } = renderAt('/items/a1', { items: async () => ({ summary: '', items, doneCount: 0 }) }), nav = await list()
        const shelf = await within(nav).findByRole('region', { name: '做完的' })
        expect(within(shelf).getByText('做完 a1')).toBeTruthy()
        fireEvent.click(within(shelf).getByRole('button', { name: '收起' }))
        expect(within(shelf).queryByText('做完 a1')).toBeNull()
        fireEvent.click(within(shelf).getByRole('button', { name: /列出来/ }))
        expect(within(shelf).getByText('做完 a1')).toBeTruthy()
        fireEvent.click(within(shelf).getByRole('button', { name: '收起' }))
        void router.navigate({ to: '/items/a2' })
        expect(await within(shelf).findByText('做完 a2')).toBeTruthy()
    })

    it('a narrow window has the list page and the item page, as before', async () => {
        vi.restoreAllMocks(); wide(false)
        const { router } = renderAt('/items')
        await screen.findByRole('region', { name: '要你定的' })
        expect(router.state.location.pathname).toBe('/items')
        expect(document.querySelector('.m-three')).toBeNull()
    })

    it('一件事 in several hands: marked while one of its parts is on the right, → opens it, the keys walk it, and 更多 has its menu', async () => {
        renderAt('/items/i-site-words')
        const nav = await list(), head = await within(nav).findByRole('link', { name: /官网改版/ }), open = () => within(nav).getByRole('button', { name: /^(看里面几份|收起)：官网改版/ }).getAttribute('aria-expanded')
        expect([open(), head.getAttribute('aria-current')]).toEqual(['false', 'page'])
        head.focus(); fireEvent.keyDown(head, { key: 'ArrowRight' })
        expect([open(), head.getAttribute('aria-current')]).toEqual(['true', null])
        expect(nav.querySelector('a[href="/items/i-site-words"]')!.getAttribute('aria-current')).toBe('page')
        head.focus(); fireEvent.keyDown(head, { key: 'ArrowDown' })
        expect(document.activeElement!.getAttribute('href')).toBe('/items/i-site')
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
        expect(document.activeElement).toBe(head)
        fireEvent.keyDown(head, { key: 'ArrowLeft' })
        expect(open()).toBe('false')
        fireEvent.click(within(nav).getByRole('button', { name: '更多：官网改版' }))
        expect(await screen.findByRole('menuitem', { name: '拆开' })).toBeTruthy()
    })

    it('the right column says which thing it belongs to, and shows the other half, up to three parts without a click', async () => {
        renderAt('/items/i-site-words')
        const line = await waitFor(() => { const x = document.querySelector<HTMLElement>('.m-work__side .m-openline'); expect(x).toBeTruthy(); return x! })
        expect(line.textContent).toContain('官网改版')
        expect(within(screen.getByRole('list', { name: '另一半' })).getByRole('link').getAttribute('href')).toBe('/items/i-site')
        fireEvent.click(line)
        expect(screen.queryByRole('list', { name: '另一半' })).toBeNull()
    })
})
