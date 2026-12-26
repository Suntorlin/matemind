import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SourceContext } from '../api/hooks'
import { createMockSource } from '../api/mock'
import { SourceError, type DataSource } from '../api/source'
import type { MemoryEntry } from '../api/model'
import { clearToast, forgetKept } from '../kit'
import { MemoryOutbox } from './memoryDraft'
import { MemoryPage, branches, cellsFor, matches, missing } from './Memory'

const go = vi.fn()
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => go, useRouter: () => ({ history: { back: vi.fn(), location: { state: {} } } }) }))

function open(patch: Partial<DataSource> = {}, entry?: string) {
    const source = Object.assign(createMockSource({ latency: 0 }), patch) as DataSource
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 0 } } })}><SourceContext.Provider value={source}><MemoryPage entry={entry} /><MemoryOutbox /></SourceContext.Provider></QueryClientProvider>)
    return source
}
const button = (name: RegExp | string) => screen.findByRole('button', { name })
const click = async (name: RegExp | string) => fireEvent.click(await button(name))
/** An entry's row in the tree (last night's list may name the same entry). */
const rule = async (text: string) => waitFor(() => { const b = [...document.querySelectorAll<HTMLElement>('button.m-rule')].find((x) => x.textContent?.startsWith(text)); if (!b) throw new Error(`no row ${text}`); return b })
const inToast = (label: string) => fireEvent.click(within(document.querySelector<HTMLElement>('.m-toast')!).getByText(label))
const stage = (name: string) => within(screen.getByRole('group', { name: '一条记忆的三个阶段' })).getByRole('button', { name: new RegExp(`^${name}`) })
const undo = () => inToast('撤回')

beforeEach(() => go.mockClear())
afterEach(() => { cleanup(); clearToast(); localStorage.clear(); sessionStorage.clear(); forgetKept() })

describe('MemoryPage', () => {
    it('shows the three stages with counts, and a click shows that stage', async () => {
        open()
        await waitFor(() => expect(stage('候选').textContent).toContain('2'))
        await button(/红色只表示出错/)
        fireEvent.click(stage('候选'))
        await button(/菜单照片先拍切面/)
        expect(screen.queryByText('红色只表示出错')).toBeNull()
    })

    it('what moves an entry on is on the arrow, and in words after pressing the stage you are in', async () => {
        open()
        await rule('红色只表示出错')
        expect(screen.getByRole('img', { name: '满 3 次或你点头，就生效' }).title).toBe('满 3 次或你点头，就生效')
        expect(screen.queryByText(/员工自己总结的先放这里/)).toBeNull()
        fireEvent.click(stage('生效'))
        expect((await screen.findByText(/员工自己总结的先放这里/)).textContent).toBe('候选：员工自己总结的先放这里。满 3 次或你点头，就生效。')
        expect(screen.getByText(/员工照着做/).textContent).toBe('生效：员工照着做，记下用了几次。被取代或你不要，就停用。')
    })

    it('one entry is one line with its numbers; the line above says what the pictures mean', async () => {
        open()
        const row = await rule('红色只表示出错')
        expect(row.querySelectorAll('.m-clamp1')).toHaveLength(1)
        expect([...row.querySelectorAll('.m-cell')].map((c) => c.textContent)).toEqual(['提到 4', '用上 41', '拦下 6', '最近用 今天'])
        expect([...row.querySelectorAll('.m-cell svg')]).toHaveLength(4)
        expect([...document.querySelectorAll('.m-rule--head .m-cell')].map((c) => c.getAttribute('title'))).toEqual(['你和员工提到过几次', '员工交活时真用上几次', '拦下不合规矩的做法几次', '最近用'])
    })

    it('a long tree: the team first 15, an employee folded with its most used entry on the line, up to 20 in full', async () => {
        const make = (n: number, who: string | null, tag: string): MemoryEntry[] => Array.from({ length: n }, (_, i) => ({
            id: `${tag}${i}`, text: `${tag} 第 ${i} 条`, facet: '经验', src: '', srcRefs: [], uses: '', versions: [], stage: 'active', counts: { mentioned: i === 7 ? 9 : 1, carried: 0, used: 0 },
            address: who ? { kind: 'employee', id: who } : { kind: 'you' }, addressLabel: '', coordinates: { user: 'default', ...(who ? { employee: who } : {}) },
        }))
        const entries = [...make(31, null, '全队'), ...make(20, 'ds', '设计')]
        open({ memorySearch: async () => ({ query: '', total: 51, summary: '', groups: [{ name: '', entries }], dist: [], facets: [] }) })
        await rule('全队 第 7 条')
        const rows = () => document.querySelectorAll('button.m-rule').length
        expect(rows()).toBe(15)
        const who = await button(/^店面设计师/)
        expect([who.getAttribute('aria-expanded'), who.textContent]).toEqual(['false', '店面设计师20 条设计 第 7 条'])
        fireEvent.click(who)
        expect(rows()).toBe(35)
        await click('还有 16 条 ›')
        expect(rows()).toBe(51)
        // Nobody counts 用上 yet: the column stays, says why, and has no number.
        expect(document.querySelector('.m-rule--head [data-k="used"]')!.getAttribute('title')).toMatch(/^还没开始记/)
        expect(document.querySelector('button.m-rule [data-k="used"]')!.textContent).toBe('')
    })

    it('counts the lists while the hub has no stages, and shows one column without last night', async () => {
        open({ memoryStages: () => Promise.reject(new SourceError('no', 'not_found')) })
        await waitFor(() => expect(stage('停用').textContent).toContain('2'))
        expect(screen.queryByText('昨晚整理的')).toBeNull()
        expect(document.querySelector('.m-cols')).toBeNull()
    })

    it('edits the text in place, shows the old version, and takes it back', async () => {
        open()
        await click(/红色只表示出错/)
        const text = await screen.findByLabelText('这条的文字')
        fireEvent.change(text, { target: { value: '红色只给出错用' } }); fireEvent.blur(text)
        await screen.findByText('上一版：红色只表示出错')
        undo()
        await waitFor(() => expect((screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('红色只表示出错'))
    })

    it('keeps the new text when saving fails, with the reason and a retry', async () => {
        const editMemory = vi.fn(() => Promise.reject(new SourceError('服务器没响应')))
        open({ editMemory })
        await click(/红色只表示出错/)
        const text = await screen.findByLabelText('这条的文字') as HTMLTextAreaElement
        fireEvent.change(text, { target: { value: '红色只给出错用' } }); fireEvent.blur(text)
        await screen.findByText(/还没存上，先放在这台设备上，连上自动存/)
        expect(text.value).toBe('红色只给出错用')
        await click('重试')
        await waitFor(() => expect(editMemory).toHaveBeenCalledTimes(2))
    })

    it('a change that was not saved is still here after a reload, and goes out by itself when the hub is back', async () => {
        open({ editMemory: () => Promise.reject(new SourceError('服务器没响应')) })
        await click(/红色只表示出错/)
        const text = await screen.findByLabelText('这条的文字')
        fireEvent.change(text, { target: { value: '红色只给出错用' } }); fireEvent.blur(text)
        await screen.findByText(/还没存上/)
        cleanup(); forgetKept() // a reload: only the device remembers
        const source = open(), edit = vi.spyOn(source, 'editMemory')
        const waits = await screen.findByRole('list', { name: '还没存上的改动' })
        expect(waits.textContent).toContain('红色只给出错用连上自动存')
        await waitFor(() => expect(edit).toHaveBeenCalledWith('m-red', { text: '红色只给出错用' }), { timeout: 4_000 })
        await screen.findByText('连上了，改的那条记忆存好了')
        await waitFor(() => expect(screen.queryByRole('list', { name: '还没存上的改动' })).toBeNull())
        expect(localStorage.getItem('matemind.memory.m-red')).toBeNull()
    })

    it('words that were only typed stay too, and wait for the user', async () => {
        open()
        await click(/红色只表示出错/)
        fireEvent.change(await screen.findByLabelText('这条的文字'), { target: { value: '写到一半' } })
        cleanup(); forgetKept()
        open()
        await click('去看：写到一半')
        expect((await screen.findByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('写到一半')
    })

    /** Another tab changed m-red: its new text is an entry of its own, and the hub refuses a change of the old one. */
    const elsewhere = () => {
        const base = createMockSource({ latency: 0 }), at = { moved: false }
        const fresh = async () => ({ ...(await base.memoryEntry('m-red')), id: 'm-red2', text: '别处改的' })
        const editMemory = vi.fn(async (id: string, patch: { text?: string }) => { if (id === 'm-red' && at.moved) throw new SourceError('旧的一版不能改', 'invalid_transition'); return { ...(await fresh()), id: 'm-red3', text: patch.text! } })
        return { at, over: {
            editMemory, memoryEntry: async (id: string) => (at.moved && id.startsWith('m-red') ? fresh() : base.memoryEntry(id)),
            memorySearch: async (...a: Parameters<DataSource['memorySearch']>) => { const r = await base.memorySearch(...a), now = await fresh(); return { ...r, groups: r.groups.map((g) => ({ ...g, entries: g.entries.map((e) => (at.moved && e.id === 'm-red' ? now : e)) })) } },
        } as Partial<DataSource>, editMemory }
    }
    for (const mine of [true, false]) it(`changed elsewhere meanwhile: both texts show, and the user keeps ${mine ? 'his own' : 'the one of now'}`, async () => {
        const x = elsewhere()
        open(x.over)
        await click(/红色只表示出错/)
        const text = await screen.findByLabelText('这条的文字')
        x.at.moved = true
        fireEvent.change(text, { target: { value: '我写的' } }); fireEvent.blur(text)
        expect((await screen.findByText(/这条刚被改过/)).textContent).toBe('这条刚被改过。下面是你写的，还没存。现在是：别处改的')
        expect((screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('我写的')
        await click(mine ? '留我写的' : '留现在的')
        if (mine) await waitFor(() => expect(x.editMemory).toHaveBeenLastCalledWith('m-red2', { text: '我写的' }))
        else await waitFor(() => expect((screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('别处改的'))
        expect(screen.queryByText(/这条刚被改过/)).toBeNull()
    })

    it('a text over the limit is not cut: it says how long it is and is not saved', async () => {
        const source = open(), edit = vi.spyOn(source, 'editMemory')
        await click(/红色只表示出错/)
        const text = await screen.findByLabelText('这条的文字') as HTMLTextAreaElement
        fireEvent.change(text, { target: { value: '字'.repeat(601) } }); fireEvent.blur(text)
        await screen.findByText('最多 600 个字，现在 601 个，删短了才能存')
        expect([text.value.length, edit.mock.calls.length]).toEqual([601, 0])
    })

    it('one press pins it, says what that does, and takes it back', async () => {
        const source = open(), edit = vi.spyOn(source, 'editMemory')
        await click(/红色只表示出错/)
        await click('置顶，每次开工都带上')
        await screen.findByText('置顶了，每次开工都带上')
        expect(edit).toHaveBeenCalledWith('m-red', { pinned: true })
        await button('取消置顶')
        undo()
        await button('置顶，每次开工都带上')
    })

    it('after a reload the page is looked at as before', async () => {
        open()
        await rule('红色只表示出错')
        fireEvent.click(stage('候选'))
        await rule('菜单照片先拍切面')
        cleanup(); open()
        await rule('菜单照片先拍切面')
        expect(stage('候选').getAttribute('aria-pressed')).toBe('true')
    })

    it('changes who keeps it, by its coordinates', async () => {
        const source = open(), edit = vi.spyOn(source, 'editMemory')
        await click(/红色只表示出错/)
        await click(/谁要守/)
        fireEvent.click(await screen.findByRole('option', { name: /只有店面设计师守/ }))
        await screen.findByText('改成只有店面设计师守了')
        expect(edit).toHaveBeenCalledWith('m-red', { coordinates: { user: 'default', employee: 'ds' } })
    })

    it('stops one, says so after its row is gone, and brings it back', async () => {
        open()
        await click(/红色只表示出错/)
        await click('不要这条了')
        await screen.findByText('停用了，员工不再照做')
        await waitFor(() => expect(screen.queryByLabelText('这条的文字')).toBeNull())
        undo()
        await screen.findByLabelText('这条的文字')
    })

    it('a candidate says what it still needs and can start now', async () => {
        const source = open(), edit = vi.spyOn(source, 'editMemory')
        fireEvent.click(stage('候选'))
        await click(/菜单照片先拍切面/)
        await screen.findByText('2，再提 1 次就生效，30 天没人提就停用')
        await click('现在就生效')
        await screen.findByText('生效了，员工会照着做')
        expect(edit).toHaveBeenCalledWith('m-voice', { status: 'active' })
    })

    it('a stopped one says why; one that was replaced has no 重新启用', async () => {
        open()
        fireEvent.click(stage('停用'))
        fireEvent.click(await rule('报告别写太长'))
        await screen.findByText('被新的一条取代了')
        expect(screen.queryByText('重新启用')).toBeNull()
        fireEvent.click(await rule('晚上不上线'))
        await button('重新启用')
    })

    it('searches this stage while typing without asking the hub, and says when nothing is found', async () => {
        const source = open(), search = vi.spyOn(source, 'memorySearch')
        await button(/红色只表示出错/)
        const box = screen.getByRole('searchbox')
        fireEvent.change(box, { target: { value: '积分' } })
        await screen.findByText('找到 2 条')
        fireEvent.change(box, { target: { value: '没有这个词' } })
        await screen.findByText('生效的里面没有「没有这个词」')
        expect(search.mock.calls.every(([q]) => q === '')).toBe(true)
    })

    it('searches 候选 and 停用 the same way, and keeps the words when the stage changes', async () => {
        open()
        await rule('红色只表示出错')
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '切面' } })
        await screen.findByText(/生效的里面没有/)
        fireEvent.click(stage('候选'))
        await rule('菜单照片先拍切面')
        await screen.findByText('找到 1 条')
        fireEvent.click(stage('停用'))
        await screen.findByText('停用的里面没有「切面」')
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: '上线' } })
        await rule('晚上不上线')
    })

    it('says how to save while the text is being edited, and keeps the line in place after', async () => {
        open()
        fireEvent.click(await rule('红色只表示出错'))
        const text = await screen.findByLabelText('这条的文字')
        expect(screen.queryByText(/点别处就保存/)).toBeNull()
        fireEvent.focus(text)
        const hint = screen.getByText(/点别处就保存/)
        expect([hint.textContent, hint.hasAttribute('data-on')]).toEqual(['点别处就保存，Esc 不改', true])
        fireEvent.blur(text)
        expect([hint.isConnected, hint.hasAttribute('data-on')]).toEqual([true, false])
    })

    it('after a stop, 去看 goes to 停用 and opens it there; 撤回 there goes back to 生效', async () => {
        open()
        fireEvent.click(await rule('红色只表示出错'))
        await click('不要这条了')
        await screen.findByText('停用了，员工不再照做')
        inToast('去看')
        await button('重新启用')
        expect([stage('停用').getAttribute('aria-pressed'), (screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value]).toEqual(['true', '红色只表示出错'])
        await click('重新启用')
        await screen.findByText('生效了，员工会照着做')
        undo()
        await button('重新启用')
        expect(stage('停用').getAttribute('aria-pressed')).toBe('true')
    })

    it('last night: a line opens its entry, in 停用 too', async () => {
        open()
        const night = async (text: string) => fireEvent.click(await within(await screen.findByRole('list', { name: '昨晚整理的' })).findByRole('button', { name: new RegExp(`^(作废|转正)：${text}`) }))
        await night('晚上不上线')
        await waitFor(() => expect((screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('晚上不上线'))
        expect(stage('停用').getAttribute('aria-pressed')).toBe('true')
        await screen.findByText('昨晚整理时停的，30 天没人再提')
        expect(screen.getByRole('button', { name: '作废：晚上不上线，30 天没人再提' }).title).toBe('作废：晚上不上线，30 天没人再提')
        await night('截图前 375')
        await waitFor(() => expect((screen.getByLabelText('这条的文字') as HTMLTextAreaElement).value).toMatch(/^截图前 375/))
        expect(stage('生效').getAttribute('aria-pressed')).toBe('true')
    })

    it('last night: in one column it is one folded line above the tree, with what happened as counts', async () => {
        const spy = vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() } as never)
        open()
        const line = await button(/^昨晚整理的/)
        expect([line.getAttribute('aria-expanded'), [...line.querySelectorAll('.m-stat')].map((x) => x.textContent)]).toEqual(['false', ['新增 1', '合并 1', '转正 1', '作废 1']])
        expect(screen.queryByRole('button', { name: /^作废：/ })).toBeNull()
        expect(line.compareDocumentPosition(await rule('红色只表示出错')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        fireEvent.click(line)
        await button('作废：晚上不上线，30 天没人再提')
        spy.mockRestore()
    })

    it('last night: undo one change; the line of what waits goes to 过一遍', async () => {
        const source = open(), revert = vi.spyOn(source, 'revertMemory')
        await click('撤回：晚上不上线')
        await screen.findByText('已撤回')
        expect(revert).toHaveBeenCalledWith('m-late')
        await click(/条要你定/)
        expect(go).toHaveBeenCalledWith({ to: '/review?a=inbox%3Aa-conflict' })
    })

    it('opens the entry of the address in its own stage, and does not pull back later', async () => {
        open({}, 'm-voice')
        expect((await screen.findByLabelText('这条的文字') as HTMLTextAreaElement).value).toBe('菜单照片先拍切面')
        expect(stage('候选').getAttribute('aria-pressed')).toBe('true')
        await click('现在就生效')
        await screen.findByText('生效了，员工会照着做')
        expect(stage('候选').getAttribute('aria-pressed')).toBe('true')
    })

    it('an empty stage says what will come there', async () => {
        open({ memorySearch: async () => ({ query: '', total: 0, summary: '', groups: [], dist: [], facets: [] }) })
        await screen.findByText('还没有生效的')
    })

    it('a failed list says so with a retry', async () => {
        open({ memorySearch: () => Promise.reject(new SourceError('服务器没响应')) })
        await screen.findByText(/记忆没取到/)
        await button('重试')
    })
})

describe('the tree', () => {
    const m = (id: string, coordinates: Record<string, string>, extra: Partial<MemoryEntry> = {}): MemoryEntry => ({
        id, text: id, facet: '经验', src: '', srcRefs: [], uses: '', versions: [], stage: 'active', coordinates, counts: { mentioned: 1, carried: 3, used: 0 },
        address: coordinates.employee ? { kind: 'employee', id: coordinates.employee } : coordinates.domain ? { kind: 'domain', name: 'Acme' } : { kind: 'you' },
        addressLabel: [coordinates.employee, coordinates.domain && '领域 Acme'].filter(Boolean).join(' › ') || '你', ...extra,
    })
    const list = [m('a', { user: 'default' }), m('b', { user: 'default', employee: 'e1' }), m('c', { user: 'default', employee: 'e1', domain: 'acme' }), m('d', { user: 'default', domain: 'acme' })]

    it('every entry has one place in both views', () => {
        const shape = (v: 'employee' | 'domain') => branches(list, v, (id) => `员工${id}`).map((b) => [b.title, b.groups.map((g) => [g.name, g.entries.map((e) => e.id).join()])])
        expect(shape('employee')).toEqual([['全队都守的', [[null, 'a']]], ['员工e1', [[null, 'b'], ['Acme', 'c']]], ['做 Acme 的都守', [[null, 'd']]]])
        expect(shape('domain')).toEqual([['全队都守的', [[null, 'a']]], ['Acme', [['谁做都守', 'd'], ['员工e1守', 'c']]], ['没分领域的', [['员工e1守', 'b']]]])
    })

    it('the employees stand in the user\'s order; without one, who has most is first', () => {
        const two = [...list, m('f', { user: 'default', employee: 'e2' })], titles = (order?: (a: string, b: string) => number) => branches(two, 'employee', (id) => id, order).map((b) => b.title)
        expect(titles()).toEqual(['全队都守的', 'e1', 'e2', '做 Acme 的都守'])
        expect(titles((a, b) => b.localeCompare(a))).toEqual(['全队都守的', 'e2', 'e1', '做 Acme 的都守'])
    })

    it('拦下 and 最近用 have a column only with numbers; 用上 always, on a phone only with numbers', () => {
        expect(cellsFor(list, 'active')(list[0]).map((c) => [c.name, c.value, !!c.wide])).toEqual([['提到', '1', false], ['用上', '', true]])
        const used = [m('x', {}, { counts: { mentioned: 1, carried: 1, used: 2, blocked: 1 } }), list[0]]
        expect(cellsFor(used, 'active')(used[0]).map((c) => [c.name, c.value, !!c.wide])).toEqual([['提到', '1', true], ['用上', '2', false], ['拦下', '1', false]])
    })

    it('counts what a candidate still needs, and matches every word', () => {
        expect([1, 2, 3, 5].map(missing)).toEqual([2, 1, 1, 1])
        expect(matches(list[2], 'ACME c')).toBe(true)
        expect(matches(list[2], 'acme z')).toBe(false)
    })
})
