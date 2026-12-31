import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import type { DataSource } from '../api/source'
import type { Item } from '../api/model'
import { renderAt, renderPage } from '../testing/renderPage'
import { backAt } from './itemActions'
import { ItemsPage, isHanded } from './Items'
import { canGoOn, goOnWord } from './itemActions'

const many = (n: number): Item[] => Array.from({ length: n }, (_, i) => ({
    id: `n${i}`, title: `第 ${i} 件记下的事`, status: '暂停', employeeId: 'mk', state: 'done', side: 'note', paused: true, migrated: true,
    createdAt: Date.now() - (i < 10 ? 1 : 5) * 86_400_000, updatedAt: Date.now(),
}))
const withItems = (items: Item[], more: Partial<DataSource> = {}): DataSource => ({ ...createMockSource({ latency: 0 }), items: async () => ({ summary: '', items, doneCount: 0 }), ...more })

describe('ItemsPage', () => {
    it('groups by what each thing needs, leaves out empty groups and keeps 做完的 closed', async () => {
        renderPage(<ItemsPage />)
        expect(await screen.findByRole('region', { name: '要你定的' })).toBeTruthy()
        expect(within(screen.getByRole('region', { name: '卡住了的' })).getByRole('button', { name: '放开它' })).toBeTruthy()
        expect(screen.getByRole('region', { name: '交给你看的' })).toBeTruthy()
        expect(screen.getByRole('region', { name: '在做的' })).toBeTruthy()
        expect(screen.queryByRole('region', { name: '暂停的' })).toBeNull()
        const done = screen.getByRole('region', { name: '做完的' })
        expect(within(done).queryByRole('list')).toBeNull()
        fireEvent.click(within(done).getByText('列出来 ›'))
        expect(within(done).getByRole('list')).toBeTruthy()
    })

    it('不用你看的 is a shut group of its own: still open, and not under 做完的', async () => {
        renderPage(<ItemsPage />, withItems([{ ...many(1)[0]!, id: 's', title: '看过那件', side: 'seen', state: 'done' }]))
        const shelf = await screen.findByRole('region', { name: '不用你看的' })
        expect(within(shelf).queryByRole('list')).toBeNull()
        fireEvent.click(within(shelf).getByText('列出来 ›'))
        expect(within(shelf).getByText('看过那件')).toBeTruthy()
        expect(screen.queryByRole('region', { name: '做完的' })).toBeNull()
    })

    it('what an employee sent out by itself has no row and is in no number', async () => {
        const one = many(1)[0]!, base = { ...one, side: 'team' as const, state: 'busy' as const, status: '在做', paused: false, migrated: undefined }
        renderPage(<ItemsPage />, withItems([{ ...base, id: 'x', title: '做一个发布片' }, { ...base, id: 'h', title: '模板', helper: { of: 'x' } }, { ...base, id: 'o', title: '自己开的', side: 'done', state: 'done', helper: { of: null } }]))
        expect(await screen.findByText('做一个发布片')).toBeTruthy()
        expect(within(screen.getByRole('region', { name: '在做的' })).getAllByRole('listitem')).toHaveLength(1)
        expect(screen.queryByText('模板')).toBeNull()
        expect(screen.queryByRole('region', { name: '做完的' })).toBeNull()
    })

    it('the dialogue of an employee: 关闭 asks nothing and can be taken back; no 重命名, no 合成, and 挂起 does not stop the employee', async () => {
        const closeItem = vi.fn(async () => {}), reopenItem = vi.fn(async () => {}), snoozeWork = vi.fn(async () => {}), markItems = vi.fn(async () => {}), title = '在吗（和推广策划的对话）'
        renderPage(<ItemsPage />, withItems([{ ...many(1)[0]!, id: 'm', title, side: 'team', state: 'busy', status: '在做', paused: false, migrated: undefined, running: true, resident: true, reopens: true }], { closeItem, reopenItem, snoozeWork, markItems }))
        const menu = async () => fireEvent.contextMenu(await screen.findByText(title))
        await menu()
        expect(screen.getAllByRole('menuitem').map((x) => x.textContent)).toEqual(['挂起', '置顶', '多选', '关闭'].map((x) => expect.stringContaining(x)))
        fireEvent.click(screen.getByRole('menuitem', { name: /挂起/ }))
        fireEvent.click(await screen.findByRole('menuitem', { name: /两天后/ }))
        await waitFor(() => expect(markItems).toHaveBeenCalled())
        expect(snoozeWork).not.toHaveBeenCalled()
        await menu()
        fireEvent.click(screen.getByRole('menuitem', { name: /关闭/ }))
        await waitFor(() => expect(closeItem).toHaveBeenCalledWith('m'))
        fireEvent.click(await screen.findByRole('button', { name: '重启' }))
        await waitFor(() => expect(reopenItem).toHaveBeenCalled())
    })

    it('a row opens the item itself', async () => {
        renderPage(<ItemsPage />)
        expect((await screen.findByText('读书会第一期')).closest('a')?.getAttribute('href')).toBe('/items/i-x')
    })

    it('hands a noted item over, and 撤回 brings it back with its old owner', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<ItemsPage />, src)
        fireEvent.click(await screen.findByRole('button', { name: /^交给/ }))
        fireEvent.click(await screen.findByRole('option', { name: /推广策划/ }))
        await screen.findByText('交给推广策划了')
        const of = async () => (await src.items()).items.find((i) => i.id === 'i-lawyer')!
        expect(await of()).toMatchObject({ side: 'team', employeeId: 'mk' })
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByText('撤回了，还在「先记下的」里')
        expect(await of()).toMatchObject({ side: 'note', employeeId: 'zg' })
    })

    /** Like a hub on trial: the owner changes, the draft hold stays. */
    const onTrial = () => {
        const src = createMockSource({ latency: 0 })
        let owner = 'zg'
        const item = (): Item => ({ ...many(1)[0], migrated: undefined, id: 'cake', title: '给妈妈订蛋糕', employeeId: owner, pauseReason: 'draft' })
        return { ...src, items: async () => ({ summary: '', items: [item()], doneCount: 0 }), employees: async () => (await src.employees()).map((e) => ({ ...e, pauseReason: 'trial' })),
            dispatch: async (d: { employeeId: string }) => { owner = d.employeeId; return { itemId: 'cake', conversationId: 'cake' } }, takeBackItem: async (_: string, e: string | null) => { owner = e! } } as DataSource
    }

    it('on trial a handed item moves to its own group with the name, also after a reload; 撤回 brings it back', async () => {
        const src = onTrial()
        renderPage(<ItemsPage />, src)
        expect(await screen.findByText('给妈妈订蛋糕')).toBeTruthy()
        expect(screen.queryByRole('region', { name: '已经交给，等放开' })).toBeNull()
        fireEvent.click(await screen.findByRole('button', { name: /^交给/ }))
        fireEvent.click(await screen.findByRole('option', { name: /推广策划/ }))
        await screen.findByText('交给推广策划了。员工还暂停着，放开后开工')
        const group = await screen.findByRole('region', { name: '已经交给，等放开' })
        expect(within(group).getByText('给推广策划')).toBeTruthy()
        fireEvent.click(screen.getByText('撤回'))
        await screen.findByText('撤回了，还在「先记下的」里')
        await waitFor(() => expect(screen.queryByRole('region', { name: '已经交给，等放开' })).toBeNull())
        fireEvent.click(screen.getByRole('button', { name: /^交给/ }))
        fireEvent.click(await screen.findByRole('option', { name: /推广策划/ }))
        await screen.findByRole('region', { name: '已经交给，等放开' })
        cleanup()
        renderPage(<ItemsPage />, src)
        expect(within(await screen.findByRole('region', { name: '已经交给，等放开' })).getByText('给妈妈订蛋糕')).toBeTruthy()
    })

    it('the list of employees joins areas with 、 and does not repeat the name', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<ItemsPage />, withItems(many(1), { employees: async () => (await src.employees()).map((e) => (e.id === 'ch' ? { ...e, domains: 'cloudy' } : e)) }))
        fireEvent.click(await screen.findByRole('button', { name: /^交给/ }))
        expect((await screen.findByRole('option', { name: /^Cloudy/ })).textContent).toBe('Cloudy')
        expect(screen.getByRole('option', { name: /橱窗编辑/ }).textContent).toBe('橱窗编辑读书会、橱窗、通知')
    })

    it('says under the row that it was not handed over, and can retry', async () => {
        let n = 0
        renderPage(<ItemsPage />, withItems(many(1), { dispatch: async () => { n++; throw new Error('员工不在线') } }))
        fireEvent.click(await screen.findByRole('button', { name: /^交给/ }))
        fireEvent.click(await screen.findByRole('option', { name: /店面设计师/ }))
        fireEvent.click(within(await screen.findByRole('alert')).getByText('重试'))
        await waitFor(() => expect(n).toBe(2))
    })

    it('writes a new one down without starting it; a failure keeps the words; Esc leaves', async () => {
        const src = createMockSource({ latency: 0 })
        let fail = true
        renderPage(<ItemsPage />, { ...src, note: (t: string) => (fail ? Promise.reject(new Error('x')) : src.note(t)) })
        fireEvent.click(await screen.findByRole('button', { name: '记一件新的，先不开工' }))
        const box = await screen.findByRole<HTMLInputElement>('textbox', { name: '记一件新的，先不开工' })
        expect(document.activeElement).toBe(box)
        fireEvent.change(box, { target: { value: '给妈妈订蛋糕' } })
        fireEvent.click(screen.getByText('记下'))
        await screen.findByRole('alert')
        expect(box.value).toBe('给妈妈订蛋糕')
        fail = false
        fireEvent.click(screen.getByText('重试'))
        expect(await screen.findByText('给妈妈订蛋糕')).toBeTruthy()
        expect(box.value).toBe('')
        fireEvent.keyDown(box, { key: 'Escape' })
        expect(screen.queryByRole('textbox', { name: '记一件新的，先不开工' })).toBeNull()
    })

    it('one thing is one line: title, what came out last as a report picture, the day; no line of its own for a day', async () => {
        renderPage(<ItemsPage />, withItems([{ ...many(1)[0], title: '官网落地页转化率优化', last: '两版首页的对比', notedAt: '昨天' }]))
        const row = (await screen.findByText('官网落地页转化率优化')).closest('a')!
        expect(row.textContent).toBe('官网落地页转化率优化上次交了：两版首页的对比昨天')
        expect(within(row).getByTitle('上次交了：两版首页的对比').querySelector('svg')).toBeTruthy()
        expect(screen.queryByRole('heading', { name: '昨天' })).toBeNull()
    })

    it('shows up to 20 whole, a longer list from 15 on request, and finds one by typing', async () => {
        renderPage(<ItemsPage />, withItems(many(20)))
        expect(within(await screen.findByRole('list', { name: '先记下的' })).getAllByRole('listitem')).toHaveLength(20)
        cleanup()
        renderPage(<ItemsPage />, withItems(many(30)))
        const list = await screen.findByRole('list', { name: '先记下的' })
        expect(within(list).getAllByRole('listitem')).toHaveLength(15)
        fireEvent.click(screen.getByText('还有 15 件 ›'))
        expect(within(list).getAllByRole('listitem')).toHaveLength(30)
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '第 27 件' } })
        expect(within(screen.getByRole('list', { name: '找到的事' })).getAllByRole('listitem')).toHaveLength(1)
    })

    it('shows no search box for a short list, and groups by employee on request', async () => {
        renderPage(<ItemsPage />, withItems(many(3)))
        fireEvent.click(await screen.findByRole('button', { name: /^怎么看/ }))
        expect(screen.queryByRole('searchbox')).toBeNull()
        fireEvent.click(await screen.findByRole('option', { name: '按员工看' }))
        expect(await screen.findByRole('region', { name: '推广策划' })).toBeTruthy()
    })
})

describe('isHanded', () => {
    const people = new Map([['zg', { id: 'zg', position: 'supervisor' }], ['mk', { id: 'mk', position: 'staff' }]]) as unknown as Parameters<typeof isHanded>[1]
    const it1 = { ...many(1)[0], migrated: undefined, pauseReason: 'draft' }
    it('reads it from the owner and the hold', () => {
        expect(isHanded({ ...it1, employeeId: 'zg' }, people)).toBe(false)
        expect(isHanded({ ...it1, employeeId: 'mk' }, people)).toBe(true)
        expect(isHanded({ ...it1, employeeId: 'mk', migrated: true }, people)).toBe(false)
        // The cutover renames the hold of moved work from draft to migrated: it stays 先记下的 until it is handed over.
        expect(isHanded({ ...it1, employeeId: 'mk', migrated: true, pauseReason: 'migrated' }, people)).toBe(false)
        expect(isHanded({ ...it1, employeeId: 'mk', migrated: true, pauseReason: 'migrated', handed: true }, people)).toBe(true)
        expect(isHanded({ ...it1, employeeId: 'mk', migrated: true, pauseReason: 'trial' }, people)).toBe(true)
        expect(isHanded({ ...it1, employeeId: 'mk', migrated: true, handed: true }, people)).toBe(true)
        expect(isHanded({ ...it1, employeeId: 'mk', pauseReason: 'user' }, people)).toBe(false)
    })
})

describe('canGoOn', () => {
    it('what was handed over and stopped by the system can be let go; what is only written down is handed over instead', () => {
        const i = (side: 'note' | 'team', pauseReason: string) => ({ ...many(1)[0]!, side, paused: true, pauseReason })
        expect([i('note', 'manual'), i('note', 'draft'), i('note', 'migrated'), i('team', 'user')].map((x) => [canGoOn(x), goOnWord(x)])).toEqual([[true, '放开'], [false, '继续'], [false, '继续'], [true, '继续']])
    })
})

describe('the list on its own page (a window below 1280)', () => {
    const rows = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem')
    const pick = async (title: string) => { fireEvent.contextMenu(await screen.findByText(title)); fireEvent.click(await screen.findByRole('menuitem', { name: '多选' })) }

    it('comes back as it was left: the unfolded group, the height and the focus; then the words', async () => {
        const { router } = renderAt('/items', { items: async () => ({ summary: '', items: many(40), doneCount: 0 }) })
        fireEvent.click(await screen.findByText('还有 25 件 ›'))
        const page = () => document.querySelector('.m-main')!
        page().scrollTop = 700
        fireEvent.scroll(page())
        fireEvent.click(screen.getByText('第 33 件记下的事'))
        await waitFor(() => expect(router.state.location.pathname).toBe('/items/n33'))
        // The page of the item has taken the place of the list.
        await waitFor(() => expect(screen.queryByRole('list', { name: '先记下的' })).toBeNull())
        router.history.back()
        await screen.findByRole('list', { name: '先记下的' })
        expect(rows('先记下的')).toHaveLength(40)
        expect(page().scrollTop).toBe(700)
        expect((document.activeElement as HTMLElement).getAttribute('href')).toBe('/items/n33')
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '第 27' } })
        fireEvent.click(screen.getByText('第 27 件记下的事'))
        await waitFor(() => expect(router.state.location.pathname).toBe('/items/n27'))
        router.history.back()
        expect((await screen.findByRole<HTMLInputElement>('searchbox')).value).toBe('第 27')
        expect(rows('找到的事')).toHaveLength(1)
    })

    it('按员工看 stays after a reload, and has 多选 too', async () => {
        const src = () => withItems(many(3))
        renderPage(<ItemsPage />, src())
        fireEvent.click(await screen.findByRole('button', { name: /^怎么看/ }))
        fireEvent.click(await screen.findByRole('option', { name: '按员工看' }))
        await screen.findByRole('region', { name: '推广策划' })
        cleanup()
        renderPage(<ItemsPage />, src())
        await screen.findByRole('region', { name: '推广策划' })
        await pick('第 1 件记下的事')
        expect(await screen.findAllByRole('checkbox')).toHaveLength(3)
        fireEvent.click(screen.getByRole('button', { name: '全选' }))
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '关闭' }))
        fireEvent.click(within(await screen.findByRole('dialog', { name: '关闭这 3 件？' })).getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull())
    })

    it('Esc leaves 多选, but an open window takes the first Esc', async () => {
        renderPage(<ItemsPage />, withItems(many(3)))
        await pick('第 1 件记下的事')
        fireEvent.click(within(await screen.findByRole('toolbar')).getByRole('button', { name: '关闭' }))
        const ask = await screen.findByRole('dialog')
        fireEvent.keyDown(ask, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        expect(screen.getByTitle('选了 1 件')).toBeTruthy()
        fireEvent.keyDown(document.body, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull())
    })

    it('关闭 and then 不关: what was ticked is still ticked', async () => {
        const closeItem = vi.fn(async () => {})
        renderPage(<ItemsPage />, withItems(many(3), { closeItem }))
        await pick('第 1 件记下的事')
        fireEvent.click(await screen.findByRole('checkbox', { name: /第 2 件/ }))
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '关闭' }))
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '不关' }))
        expect(screen.getByTitle('选了 2 件')).toBeTruthy()
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '关闭' }))
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(closeItem).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull())
    })

    it('↓ and ↑ walk the rows, over the groups', async () => {
        renderPage(<ItemsPage />)
        await screen.findByRole('region', { name: '要你定的' })
        const all = [...document.querySelectorAll<HTMLElement>('.m-rows a, .m-rows .m-bunch__b')]
        all[0]!.focus()
        for (let n = 0; n < 3; n++) fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
        expect(document.activeElement).toBe(all[3])
        fireEvent.keyDown(all[3]!, { key: 'ArrowUp' })
        expect(document.activeElement).toBe(all[2])
    })

    it('撤回 of 记下 takes the thing away and says so', async () => {
        const src = createMockSource({ latency: 0 })
        renderPage(<ItemsPage />, src)
        fireEvent.click(await screen.findByRole('button', { name: '记一件新的，先不开工' }))
        fireEvent.change(await screen.findByRole('textbox', { name: '记一件新的，先不开工' }), { target: { value: '给妈妈订蛋糕' } })
        fireEvent.click(screen.getByText('记下'))
        await screen.findByText('给妈妈订蛋糕')
        fireEvent.click(await screen.findByText('撤回'))
        await screen.findByText('撤回了')
        await waitFor(() => expect(screen.queryByText('给妈妈订蛋糕')).toBeNull())
        expect((await src.items()).items.some((i) => i.title === '给妈妈订蛋糕')).toBe(false)
    })
})

describe('撤回 gives back what was there', () => {
    const later = Date.now() + 3 * 86_400_000
    it('a thing handed over already stays handed over; a thing written down keeps its own hold', async () => {
        const takeBackItem = vi.fn(async () => {}), dispatch = vi.fn(async () => ({ itemId: 'x', conversationId: 'x' }))
        const give = async (title: string) => { fireEvent.contextMenu(await screen.findByText(title)); fireEvent.click(await screen.findByRole('menuitem', { name: '交给' })); fireEvent.click(await screen.findByRole('menuitem', { name: /店面设计师/ })); fireEvent.click(await screen.findByText('撤回')) }
        renderPage(<ItemsPage />, withItems([{ ...many(1)[0]!, id: 'h', title: '落地页体检', pauseReason: 'trial' }, { ...many(1)[0]!, id: 'm', title: '迁来的事', pauseReason: 'migrated' }], { takeBackItem, dispatch }))
        await give('落地页体检')
        await waitFor(() => expect(takeBackItem).toHaveBeenLastCalledWith('h', 'mk', null))
        expect(await screen.findByText('撤回了，还是给推广策划')).toBeTruthy()
        await give('迁来的事')
        await waitFor(() => expect(takeBackItem).toHaveBeenLastCalledWith('m', 'mk', 'migrated'))
        expect(await screen.findByText('撤回了，还在「先记下的」里')).toBeTruthy()
    })

    it('挂起 of several: each gets its own time back, and work that was stopped until then stops until then', async () => {
        const base = many(1)[0]!, work: Item = { ...base, side: 'team', paused: true, pauseReason: 'snooze', snoozedUntil: later }
        const items: Item[] = [{ ...base, id: 'a', title: '甲', snoozedUntil: later }, { ...base, id: 'b', title: '乙' }, { ...work, id: 'w', title: '丙' }, { ...work, id: 'go', title: '丁', paused: false, pauseReason: undefined, snoozedUntil: undefined }]
        const markItems = vi.fn(async () => {}), snoozeWork = vi.fn(async () => {})
        renderPage(<ItemsPage />, withItems(items, { markItems, snoozeWork }))
        fireEvent.contextMenu(await screen.findByText('乙'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '多选' }))
        fireEvent.click(await screen.findByRole('checkbox', { name: /丁/ }))
        fireEvent.click(within(screen.getByRole('region', { name: '挂起的' })).getByRole('button', { name: /列出来/ }))
        fireEvent.click(within(screen.getByRole('region', { name: '挂起的' })).getByRole('button', { name: '全选' }))
        fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: '挂起' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: /^两天后/ }))
        const undo = await screen.findByText('撤回')
        // The one that was 挂起 already: its stop moves to the new time too.
        expect(snoozeWork.mock.calls.map((c: unknown[]) => c[0])).toEqual(['w', 'go'])
        markItems.mockClear(); snoozeWork.mockClear()
        fireEvent.click(undo)
        await screen.findByText('撤回了')
        expect(markItems.mock.calls).toEqual([[['a', 'w'], { snoozedUntil: later }], [['b', 'go'], { snoozedUntil: null }]])
        expect(snoozeWork.mock.calls).toEqual([['w', later], ['go', null]])
    })

    it('取消置顶: back to its old place', async () => {
        let down = false
        const markItems = vi.fn(async () => { if (down) throw new Error('Failed to fetch') })
        renderPage(<ItemsPage />, withItems([{ ...many(1)[0]!, title: '甲', pinned: 123 }], { markItems }))
        fireEvent.contextMenu(await screen.findByText('甲'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '取消置顶' }))
        const undo = await screen.findByText('撤回')
        down = true
        fireEvent.click(undo)
        await screen.findByText('没撤回：连不上服务器')
        down = false
        fireEvent.click(screen.getByText('再试')) // one tap takes it back, not a second question
        await screen.findByText('撤回了')
        expect(markItems).toHaveBeenLastCalledWith(['n0'], { pinned: 123 })
    })
})

describe('words that say what is wrong', () => {
    it('a name that is too long says the limit before it is sent', async () => {
        const renameItem = vi.fn(async () => {})
        renderPage(<ItemsPage />, withItems(many(1), { renameItem }))
        fireEvent.contextMenu(await screen.findByText('第 0 件记下的事'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '重命名' }))
        fireEvent.change(await screen.findByRole('textbox', { name: '名字' }), { target: { value: '长'.repeat(201) } })
        const box = await screen.findByRole('textbox', { name: '名字，最多 200 字，现在 201 字' })
        fireEvent.keyDown(box, { key: 'Enter' })
        expect(screen.getByRole<HTMLButtonElement>('button', { name: '改好' }).disabled).toBe(true)
        expect(renameItem).not.toHaveBeenCalled()
        fireEvent.change(box, { target: { value: '长'.repeat(200) } })
        fireEvent.click(screen.getByRole('button', { name: '改好' }))
        await waitFor(() => expect(renameItem).toHaveBeenCalled())
    })

    it('without a network 挂起 says so at once, sends nothing later, and can be tried again', async () => {
        const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
        window.dispatchEvent(new Event('offline'))
        try {
            const markItems = vi.fn(async () => { if (!navigator.onLine) throw new Error('Failed to fetch') })
            renderPage(<ItemsPage />, withItems(many(1), { markItems }))
            // The list itself is there from before the network went.
            online.mockReturnValue(true); window.dispatchEvent(new Event('online'))
            const row = await screen.findByText('第 0 件记下的事')
            online.mockReturnValue(false); window.dispatchEvent(new Event('offline'))
            fireEvent.contextMenu(row)
            fireEvent.click(await screen.findByRole('menuitem', { name: '置顶' }))
            expect(await screen.findByText('没改成：现在没有网络')).toBeTruthy()
            online.mockReturnValue(true); window.dispatchEvent(new Event('online'))
            expect(markItems).toHaveBeenCalledTimes(1)
            fireEvent.click(screen.getByText('再试'))
            expect(await screen.findByText(/置顶了/)).toBeTruthy()
        } finally { online.mockRestore(); window.dispatchEvent(new Event('online')) }
    })

    it('a day in another year has its year', () => {
        const now = new Date(2026, 11, 30, 12)
        expect(backAt(new Date(2026, 11, 31, 8).getTime(), now)).toBe('明天 08:00 回来')
        expect(backAt(new Date(2027, 0, 4, 8).getTime(), now)).toBe('2027/1/4 08:00 回来')
        expect(backAt(new Date(2026, 11, 28, 8).getTime(), new Date(2026, 11, 22, 8))).toBe('12/28 08:00 回来')
    })
})

describe('一件事 in several hands: one row', () => {
    const g = { id: 'g', title: '官网改版', lineIds: ['a', 'b'], summaryLineId: null as string | null, createdAt: 1, closedAt: null }
    const it_ = (id: string, more: Partial<Item>): Item => ({ id, title: id, status: '在做', employeeId: 'ds', state: 'busy', side: 'team', updatedAt: 1, group: null, ...more })
    const two = (more: Partial<Item>[] = [], group = g) => [it_('a', { title: '首页重排', status: '交了，等你看', side: 'given', state: 'wait', handedIn: true, group, ...more[0] }), it_('b', { title: '写文案', employeeId: 'mk', group, ...more[1] })]
    const head = () => screen.findByRole('button', { name: /官网改版/, expanded: false })

    it('stands where the one that needs the user stands, with how many are in; a click goes to that one, the button at its end opens it, the summary first', async () => {
        renderPage(<ItemsPage />, withItems([...two([], { ...g, summaryLineId: 's' }), it_('s', { title: '官网改版：汇总', employeeId: 'zg', group: { ...g, summaryLineId: 's' } }), it_('x', { title: '别的' })]))
        const shelf = await screen.findByRole('region', { name: '交给你看的' }), row = await within(shelf).findByRole('link', { name: /官网改版/ })
        expect(screen.queryByText('写文案')).toBeNull()
        expect(within(screen.getByRole('region', { name: '在做的' })).getAllByRole('listitem')).toHaveLength(1)
        expect(within(row).getByRole('img', { name: '做完或交了 1/2' })).toBeTruthy()
        expect(within(row).getByText('交了，等你看')).toBeTruthy()
        expect(within(row).getAllByRole('img').map((x) => x.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['店面设计师', '推广策划']))
        expect(row.getAttribute('href')).toBe('/items/s') // handed in is not asking: the summary
        fireEvent.click(await head())
        expect(within(screen.getByRole('list', { name: '官网改版，里面几份' })).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/items/s', '/items/a', '/items/b'])
        expect(screen.getByText('汇总').closest('a')!.getAttribute('href')).toBe('/items/s')
    })

    it('goes to the part that asks or is stuck; without a summary to the one that needs the user most', async () => {
        const href = async (...x: Parameters<typeof two>) => { cleanup(); renderPage(<ItemsPage />, withItems([...two(...x), it_('s', { title: '汇总', employeeId: 'zg', group: x[1] ?? null })])); return (await screen.findByRole('link', { name: /官网改版/ })).getAttribute('href') }
        const sum = { ...g, summaryLineId: 's' }
        expect(await href()).toBe('/items/a')
        expect(await href([{}, { side: 'ask', state: 'wait' }], sum)).toBe('/items/b')
        expect(await href([{}, { state: 'stuck' }], sum)).toBe('/items/b')
        expect(await href([{}, { side: 'given', state: 'wait', handedIn: true }], sum)).toBe('/items/s')
    })

    it('all over: with 做完的. One whose others are gone is a row of its own', async () => {
        renderPage(<ItemsPage />, withItems(two([{ side: 'done', state: 'done' }, { side: 'done', state: 'done' }])))
        fireEvent.click(await within(await screen.findByRole('region', { name: '做完的' })).findByText('列出来 ›'))
        expect((await head()).parentElement!.querySelector('[role=img][aria-label="做完或交了 2/2"]')).toBeTruthy()
        cleanup()
        renderPage(<ItemsPage />, withItems([two()[0]!]))
        expect((await screen.findByText('首页重排')).closest('a')).toBeTruthy()
        expect(screen.getByTitle('属于「官网改版」')).toBeTruthy()
    })

    it('by employee nothing is joined, and each says which thing it is in; words of one part find that part, the name finds all', async () => {
        renderPage(<ItemsPage />, withItems([...two(), ...many(12)]))
        fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '写文案' } })
        const hits = () => screen.getByRole('list', { name: '找到的事' })
        expect(within(hits()).getAllByRole('link')).toHaveLength(1)
        expect(within(hits()).getByTitle('属于「官网改版」')).toBeTruthy()
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '官网' } })
        expect(within(hits()).getByRole('button', { name: /官网改版/ })).toBeTruthy()
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '' } })
        fireEvent.click(screen.getByRole('button', { name: /^怎么看/ }))
        fireEvent.click(await screen.findByRole('option', { name: '按员工看' }))
        expect(screen.getByText('写文案').closest('a')).toBeTruthy()
        expect(screen.getAllByTitle('属于「官网改版」')).toHaveLength(2)
    })

    it('its menu: 重命名, 汇总一下, 拆开 with 撤回, and 关闭 that says how many go with it', async () => {
        const updateGroup = vi.fn(async (..._: unknown[]) => null), createGroup = vi.fn(async (..._: unknown[]) => g)
        renderPage(<ItemsPage />, withItems(two(), { updateGroup, createGroup } as never))
        const pick = async (name: string) => { fireEvent.contextMenu(await head()); fireEvent.click(await screen.findByRole('menuitem', { name })) }
        await pick('重命名')
        const box = within(await screen.findByRole('dialog', { name: '重命名' })).getByRole<HTMLInputElement>('textbox')
        expect(box.value).toBe('官网改版')
        fireEvent.change(box, { target: { value: '新官网' } }); fireEvent.click(screen.getByRole('button', { name: '改好' }))
        await screen.findByText('改好了')
        await pick('汇总一下')
        expect(await screen.findByText('主管去汇总了，先按交了的 1 份')).toBeTruthy()
        await pick('拆开')
        await screen.findByText(/拆开了/)
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(createGroup.mock.calls[0]!.slice(0, 2)).toEqual(['官网改版', ['a', 'b']]))
        await pick('关闭')
        const d = within(await screen.findByRole('dialog', { name: '关闭「官网改版」？' }))
        expect(d.getByText('会一起关掉 2 件：「首页重排」「写文案」。')).toBeTruthy()
        fireEvent.click(d.getByRole('button', { name: '关闭' }))
        await waitFor(() => expect(updateGroup.mock.calls.map((c) => c.slice(0, 2))).toEqual([['g', { op: 'rename', title: '新官网' }], ['g', { op: 'summarize' }], ['g', { op: 'dissolve' }], ['g', { op: 'close' }]]))
        expect(updateGroup.mock.calls.map((c) => typeof c[2])).toEqual(['undefined', 'string', 'undefined', 'undefined']) // only a summary makes something new
    })

    it('one part can be taken out again; of two, 撤回 joins them once more', async () => {
        const updateGroup = vi.fn(async () => null), createGroup = vi.fn(async () => g)
        renderPage(<ItemsPage />, withItems(two(), { updateGroup, createGroup } as never))
        fireEvent.click(await head())
        fireEvent.contextMenu(screen.getByText('写文案'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '从这件里拿出来' }))
        await screen.findByText('从「官网改版」拿出来了')
        expect(updateGroup).toHaveBeenCalledWith('g', { op: 'remove', lineIds: ['b'] })
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(createGroup).toHaveBeenCalled())
    })

    it('多选: the row ticks all of it, and shows when only some are ticked', async () => {
        renderPage(<ItemsPage />, withItems([...two(), it_('x', { title: '别的' })]))
        fireEvent.contextMenu(await head())
        fireEvent.click(await screen.findByRole('menuitem', { name: '多选' }))
        const tick = (name: RegExp | string) => screen.getByRole('checkbox', { name })
        expect(tick(/^官网改版/).getAttribute('aria-checked')).toBe('true')
        expect(screen.getByText('2 件')).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: '看里面几份：官网改版' }))
        fireEvent.click(tick('写文案'))
        expect(tick(/^官网改版/).getAttribute('aria-checked')).toBe('mixed')
        fireEvent.click(within(screen.getByRole('region', { name: '交给你看的' })).getByText('全选'))
        expect(tick('写文案').getAttribute('aria-checked')).toBe('true')
        fireEvent.click(screen.getByRole('button', { name: '合成一件事' }))
        expect(await screen.findByText('它们已经是一件事了：「官网改版」')).toBeTruthy()
    })

    it('合成一件事: a name, 撤回; one that is in another already is refused in words', async () => {
        const updateGroup = vi.fn(async () => null), createGroup = vi.fn(async (..._: unknown[]) => ({ ...g, id: 'g2' }))
        renderPage(<ItemsPage />, withItems([...two(), it_('x', { title: '投放页面' }), it_('y', { title: '投放素材' })], { updateGroup, createGroup } as never))
        fireEvent.contextMenu(await screen.findByText('投放页面'))
        fireEvent.click(await screen.findByRole('menuitem', { name: '合成一件事' }))
        const join = () => screen.getByRole<HTMLButtonElement>('button', { name: '合成一件事' })
        expect(join().disabled).toBe(true)
        fireEvent.click(screen.getByRole('checkbox', { name: /^投放素材/ })); fireEvent.click(screen.getByRole('checkbox', { name: /^官网改版/ }))
        fireEvent.click(join())
        expect(await screen.findByText('「首页重排」已经在「官网改版」里了，先从那件里拿出来')).toBeTruthy()
        fireEvent.click(screen.getByRole('checkbox', { name: /^官网改版/ })); fireEvent.click(join())
        const d = within(await screen.findByRole('dialog', { name: '2 件合成一件事' })), box = d.getByRole<HTMLInputElement>('textbox')
        expect(box.value).toBe('投放')
        fireEvent.change(box, { target: { value: '夏天投放' } }); fireEvent.click(d.getByRole('button', { name: '合成' }))
        await screen.findByText('合成「夏天投放」了')
        expect(createGroup.mock.calls[0]!.slice(0, 2)).toEqual(['夏天投放', ['x', 'y']])
        expect(screen.queryByRole('checkbox')).toBeNull()
        fireEvent.click(screen.getByText('撤回'))
        await waitFor(() => expect(updateGroup).toHaveBeenCalledWith('g2', { op: 'dissolve' }))
    })

    it('a hub that cannot do it: nothing offers it', async () => {
        renderPage(<ItemsPage />, withItems([it_('x', { title: '投放页面', group: undefined })]))
        fireEvent.contextMenu(await screen.findByText('投放页面'))
        await screen.findByRole('menuitem', { name: '多选' })
        expect(screen.queryByRole('menuitem', { name: '合成一件事' })).toBeNull()
        fireEvent.click(screen.getByRole('menuitem', { name: '多选' }))
        expect(screen.queryByRole('button', { name: '合成一件事' })).toBeNull()
    })
})
