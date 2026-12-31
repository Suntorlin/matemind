import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { onlineManager } from '@tanstack/react-query'
import { createMockSource } from '../api/mock'
import { SourceError, type DataSource } from '../api/source'
import type { DispatchInput, Turn } from '../api/model'
import { Work, returnDraft } from '../kit'
import { PageFrame, fileName } from '../kit/parts/read'
import { calm } from '../testing/calm'
import { readAgain, renderAt, renderPage } from '../testing/renderPage'

const base = createMockSource({ latency: 0 })
const box = () => screen.findByLabelText<HTMLTextAreaElement>(/^接着说/)
const say = async (text: string) => { const b = await box(); fireEvent.change(b, { target: { value: text } }); fireEvent.keyDown(b, { key: 'Enter' }) }
const click = (el: HTMLElement) => { calm(); fireEvent.click(el) }
const me = (id: string, text: string, more: object = {}): Turn => ({ id, role: 'me', text, ...more })
const him = (id: string, text: string, more: object = {}): Turn => ({ id, role: 'agent', employeeId: 'hq', when: '', text, blocks: [], memories: 0, ...more })
const talk = (turns: Turn[], more: object = {}): Partial<DataSource> => ({ conversation: async (id) => ({ ...(await base.conversation(id)), turns, ...more }) })
/** The query client hears of the network only while a page is up, so it is told as well. */
const net = (on: boolean) => { onlineManager.setOnline(on); vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(on); act(() => { window.dispatchEvent(new Event(on ? 'online' : 'offline')) }) }

beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
})
afterEach(() => { cleanup(); localStorage.clear(); net(true); vi.restoreAllMocks(); sessionStorage.clear() })

describe('the words of the user', () => {
    it('撤回 with words in the box keeps both, the ones that come back first', async () => {
        renderAt('/items/i-x', { ...talk([me('q9', '第一段', { waiting: true })]), takeBackMessage: async () => {} })
        fireEvent.change(await box(), { target: { value: '后来写的' } })
        click(screen.getByRole('button', { name: '撤回' }))
        await waitFor(async () => expect((await box()).value).toBe('第一段\n后来写的'))
        expect(localStorage.getItem('matemind.draft.item:c-qh') ?? localStorage.getItem('matemind.draft.item:i-x')).toBe('第一段\n后来写的')
    })
    it('the same words come back once', () => {
        returnDraft('k', '一'); returnDraft('k', '一')
        expect(localStorage.getItem('matemind.draft.k')).toBe('一')
    })
    it('said without a network, twice: both stay on the page, live through a reload, and go out once from any page', async () => {
        const reply = vi.fn(async (..._: unknown[]) => {})
        renderAt('/items/i-x', { reply })
        await box(); net(false)
        await say('断网一'); await say('断网二')
        expect(await screen.findByText('没有网络。存着 2 条，连上就发。')).toBeInTheDocument()
        expect(screen.getByText('4 / 4')).toBeInTheDocument()
        expect((await box()).value).toBe('')
        cleanup()
        expect(reply).not.toHaveBeenCalled()
        net(true)
        renderAt('/staff', { reply })
        await screen.findByText('先存着的 2 条发出去了')
        expect(reply.mock.calls.map((c) => c[1])).toEqual(['断网一', '断网二'])
        expect(new Set(reply.mock.calls.map((c) => c[3])).size).toBe(2)
    })
    it('kept words can be taken back into the box', async () => {
        renderAt('/items/i-x')
        await box(); net(false)
        await say('先别发')
        click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(async () => expect((await box()).value).toBe('先别发'))
        expect(localStorage.getItem('matemind.outbox')).toBeNull()
        net(true)
    })
    it('a page that closes while the words are on their way sends them again with the same id', async () => {
        const first = vi.fn((..._: unknown[]) => new Promise<void>(() => {}))
        renderAt('/items/i-x', { reply: first })
        await say('正在发')
        await waitFor(() => expect(first).toHaveBeenCalled())
        const id = first.mock.calls[0]![3]
        expect(JSON.parse(localStorage.getItem('matemind.outbox')!)[0]).toMatchObject({ id, text: '正在发' })
    })
})

describe('words said while he works on the ones before', () => {
    const busy = { id: 'thinking', role: 'agent', employeeId: 'hq', when: '', text: '', blocks: [], memories: 0, thinking: true, work: { since: Date.now() - 35_000, until: null, steps: [{ at: 1, tool: 'WebSearch', about: '夏日短片', done: false }] } } as Turn
    it('the first goes on in sight, the second says that it waits its turn, and leads there', async () => {
        renderAt('/items/i-x', { ...talk([me('a', '改成两分钟'), busy, me('b', '还需要一个连载', { waiting: true })]), takeBackMessage: async () => {} })
        expect(await screen.findByText('还需要一个连载')).toBeInTheDocument()
        expect(screen.getByText(/排着队，他做完上一句就看/)).toBeInTheDocument(); expect(screen.getByRole('button', { name: '撤回' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: '看他正在做的那句' })).toHaveTextContent(/上一句在做，已经 3\d 秒/)
        click(screen.getByRole('button', { name: '看他正在做的那句' }))
        expect(await screen.findByText('改成两分钟')).toBeInTheDocument()
        expect(screen.getByText(/在做，已经/)).toBeInTheDocument(); expect(screen.getByText('在搜「夏日短片」')).toBeInTheDocument()
        expect(screen.queryByText(/还没答/)).toBeNull(); expect(screen.getByRole('button', { name: '停下' })).toBeInTheDocument()
    })
    it('a third one counts what is in front of it', async () => {
        renderAt('/items/i-x', talk([me('a', '一'), busy, me('b', '二', { waiting: true }), me('c', '三', { waiting: true })]))
        expect(await screen.findByText(/排着队，前面还有 2 句/)).toBeInTheDocument()
    })
})

describe('a long dialogue', () => {
    it('reads the older part by itself, counts all, and stays on the page the user is on', async () => {
        let more = true
        const old = [me('a', '最早的一问'), him('a1', '答一')], late = [me('b', '第二问'), him('b1', '答二'), me('c', '第三问'), him('c1', '答三')]
        let open!: () => void
        const gate = new Promise<void>((r) => { open = r })
        renderAt('/items/i-x', { conversation: async (id) => ({ ...(await base.conversation(id)), turns: more ? late : [...old, ...late], earlier: more || undefined }), earlier: async () => { await gate; more = false } })
        expect(await screen.findByText('2 / 2+')).toBeInTheDocument()
        await act(async () => {})
        fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
        await screen.findByText('第二问')
        await act(async () => { open() })
        expect(await screen.findByText('2 / 3')).toBeInTheDocument()
        expect(screen.getByText('第二问')).toBeInTheDocument()
        fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
        expect(await screen.findByText('最早的一问')).toBeInTheDocument()
    })
})

describe('several answers to one question', () => {
    it('says how many came before the last one, in words, and which model answered', async () => {
        renderAt('/items/i-x', talk([me('q', '你是什么模型？'), him('a', '我看一下'), him('b', '我是主管', { work: { since: 0, until: 19_000, steps: [], model: 'gpt-6.2-sol' } })]))
        expect(await screen.findByText('用时 19 秒，GPT-6.2 Sol')).toBeInTheDocument()
        click(screen.getByRole('button', { name: /以前的 1 条/ })); expect(await screen.findByText('我看一下')).toBeInTheDocument()
    })
})

describe('the newest words are on top', () => {
    const gave: Turn = { id: 'p', role: 'peer', who: '分身', way: 'gave', text: '查完了' }
    const long = '很长的一段。'.repeat(60)
    const scroller = () => document.querySelector<HTMLElement>('.m-work__main')!
    it('the last result stands whole right under the question; the answer from before and the rest is one line under it, closed, and opens in the order it was said', async () => {
        renderAt('/items/i-x', talk([me('q', '怎么进门？'), him('a', '走前门', { when: '16:50' }), gave, him('b', '前门在修', { late: true, when: '17:00' }), him('c', '今天从后门进', { late: true, when: '17:01' })]))
        const top = await screen.findByText('今天从后门进'), line = screen.getByRole('button', { name: /以前的 2 条/ })
        expect(screen.getByText('怎么进门？').compareDocumentPosition(top) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(top.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        // The line says how the answer to the question began.
        expect(line).toHaveTextContent('16:50 走前门'); expect(line).toHaveAttribute('aria-expanded', 'false'); expect(screen.queryByText('前门在修')).toBeNull()
        click(line)
        const group = within(screen.getByRole('group', { name: '以前的 2 条' }))
        expect(group.getByText('走前门').compareDocumentPosition(group.getByText('前门在修')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(screen.getByText('今天从后门进')).toBeInTheDocument()
        click(line); expect(screen.queryByText('前门在修')).toBeNull()
    })
    it('one answer: no line, nothing more than before', async () => {
        renderAt('/items/i-x', talk([me('q', '查一下'), gave, him('b', '十二款能用', { late: true })]))
        expect(await screen.findByText('十二款能用')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /以前的|还有/ })).toBeNull(); expect(document.querySelector('.m-later')).toBeNull()
    })
    it('words said on the way and words about something else are not the newest; they are still there', async () => {
        renderAt('/items/i-x', talk([me('q', '查一下'), him('a', '在查了'), gave, him('b', '查完了，十二款能用', { late: true }), him('n', '这条提醒不用管', { late: true, aside: 'other' }), him('s', '我再核对一下', { late: true, aside: 'step' })]))
        const top = await screen.findByText('查完了，十二款能用'); expect(top.closest('.m-later')).toBeNull(); expect(screen.queryByText('这条提醒不用管')).toBeNull()
        click(screen.getByRole('button', { name: /还有 3 条/ })); expect(screen.getByText('这条提醒不用管')).toBeInTheDocument(); expect(screen.getByText('我再核对一下')).toBeInTheDocument(); expect(screen.getByText('在查了')).toBeInTheDocument()
    })
    it('a failure at the end stands over the last that was said', async () => {
        renderAt('/items/i-x', talk([me('q', '查一下'), him('a', '在查了'), gave, him('b', '查完了'), him('x', '', { late: true, error: '账号登录过期了' })]))
        const bad = await screen.findByRole('alert'); expect(bad).toHaveTextContent('没答完：账号登录过期了')
        expect(bad.compareDocumentPosition(screen.getByText('查完了')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); expect(screen.getByRole('button', { name: /以前的 1 条/ })).toBeInTheDocument()
    })
    it('long words on top: the way to the rest is beside the name too, where it is seen at once', async () => {
        renderAt('/items/i-x', talk([me('q', '写三版'), him('a', '三版在这：版本 2'), gave, him('b', long, { late: true })]))
        await screen.findByText(long)
        const both = screen.getAllByRole('button', { name: /以前的 1 条/ }); expect(both).toHaveLength(2); expect(both[0]!.closest('.m-by')).not.toBeNull()
        click(both[0]!); expect(Element.prototype.scrollIntoView).toHaveBeenCalled(); expect(screen.getByText('三版在这：版本 2')).toBeInTheDocument(); expect(screen.getAllByRole('button', { name: /以前的 1 条/ })).toHaveLength(1)
    })
    it('an earlier page shows its own words, also after a way there and back', async () => {
        renderAt('/items/i-x', talk([me('q', '第一问'), him('a', '先查'), gave, him('b', '第一问的结果', { late: true }), me('q2', '第二问'), him('c', '第二问的结果')]))
        expect(await screen.findByText('第二问的结果')).toBeInTheDocument()
        fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
        expect(await screen.findByText('第一问的结果')).toBeInTheDocument(); expect(screen.getByRole('button', { name: /以前的 1 条/ })).toHaveTextContent('先查')
        fireEvent.keyDown(document.body, { key: 'ArrowRight' }); expect(await screen.findByText('第二问的结果')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /以前的/ })).toBeNull()
    })
    describe('while the page is open', () => {
        const start = [me('q', '查一下'), him('a', '第一个结果', { when: '16:50' })], then = [...start, gave, him('b', '第二个结果', { late: true, when: '17:01' })]
        /** A dialogue that gets more words while the page is open. */
        const open = async (from: Turn[]) => { let now = from; renderAt('/items/i-x', { conversation: async (id) => ({ ...(await base.conversation(id)), turns: now }) }); return { set: (t: Turn[]) => { now = t; act(() => readAgain()) } } }
        it('what the user reads stays, and a line at the lower edge leads to the newer one', async () => {
            const g = await open(start); await screen.findByText('第一个结果')
            scroller().scrollTop = 300; g.set(then)
            const line = await screen.findByRole('button', { name: /有新的.*17:01 第二个结果/ })
            expect(screen.getByText('第一个结果').closest('.m-later')).toBeNull(); expect(scroller().scrollTop).toBe(300); expect(screen.queryByRole('button', { name: /以前的|还有/ })).toBeNull()
            click(line); expect(screen.getByText('第二个结果')).toBeInTheDocument(); expect(screen.queryByText('第一个结果')).toBeNull(); expect(scroller().scrollTop).toBe(0)
            expect(screen.queryByRole('button', { name: /有新的/ })).toBeNull(); click(screen.getByRole('button', { name: /以前的 1 条/ })); expect(screen.getByText('第一个结果')).toBeInTheDocument()
        })
        it('the report under the text stays too: one that only the newer words bring comes with them', async () => {
            const block = (...ids: string[]) => ({ blocks: ids.map((reportId) => ({ kind: 'report', title: '', reportId })) }), first = [me('q', '查一下'), him('a', '第一个结果', block('r1'))]
            let now = first
            renderAt('/items/i-x', { report: async (id) => ({ id, title: `报告 ${id}`, html: '', markdown: '正文', lead: '', body: '', decisions: [] }) as never, conversation: async (id) => ({ ...(await base.conversation(id)), turns: now }) })
            await screen.findByRole('heading', { name: '报告 r1' }); scroller().scrollTop = 300
            now = [...first, gave, him('b', '第二个结果', { late: true, when: '17:01', ...block('r1', 'r2') })]; act(() => readAgain())
            const line = await screen.findByRole('button', { name: /有新的/ }); expect(screen.getByRole('heading', { name: '报告 r1' })).toBeInTheDocument(); expect(screen.queryByText('报告 r2')).toBeNull(); expect(screen.queryByRole('list', { name: '这次交的报告' })).toBeNull()
            click(line); expect(await screen.findByRole('heading', { name: '报告 r2' })).toBeInTheDocument()
        })
        it('a page that has just opened takes the newest at once; so do words said on the way, also later', async () => {
            const g = await open(start); await screen.findByText('第一个结果')
            g.set(then); expect(await screen.findByText('第二个结果')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /有新的/ })).toBeNull()
            cleanup()
            const w = await open([me('q', '查一下'), him('a', '我先看看', { aside: 'step' })]); await screen.findByText('我先看看')
            scroller().scrollTop = 300; w.set([me('q', '查一下'), him('a', '我先看看', { aside: 'step' }), him('b', '看完了')])
            expect(await screen.findByText('看完了')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /有新的/ })).toBeNull()
        })
        it('at the top of the page it stays too, once the page has been open for a while; not in a tab nobody looks at', async () => {
            const g = await open(start); await screen.findByText('第一个结果')
            const t = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(t + 60_000)
            g.set(then); expect(await screen.findByRole('button', { name: /有新的/ })).toBeInTheDocument(); expect(screen.getByText('第一个结果')).toBeInTheDocument()
            cleanup(); vi.restoreAllMocks(); Element.prototype.scrollIntoView = vi.fn()
            const h = await open(start); await screen.findByText('第一个结果')
            vi.spyOn(Date, 'now').mockReturnValue(t + 60_000); vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
            h.set(then); expect(await screen.findByText('第二个结果')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /有新的/ })).toBeNull()
        })
    })
})

describe('an answer that did not come', () => {
    it('says why in words, with 重试 and the original folded away', async () => {
        const reply = vi.fn(async () => {})
        renderAt('/items/i-x', { ...talk([me('q', '接着做'), him('x', '', { error: '员工用的 Claude 账号登录过期了，要重新登录', raw: 'Failed to authenticate' })]), reply })
        expect(await screen.findByRole('alert')).toHaveTextContent('没答完：员工用的 Claude 账号登录过期了，要重新登录')
        expect(screen.getByText('Failed to authenticate').closest('details')).not.toHaveAttribute('open')
        click(screen.getByRole('button', { name: '重试' }))
        await waitFor(() => expect(reply).toHaveBeenCalledWith('c-qh', '接着做', [], expect.any(String)))
    })
    it('a model the account cannot run: one press takes the default, or 5.5 when the default is the one that cannot run, keeps how long it thinks, and asks again', async () => {
        const reply = vi.fn(async () => {}), setRun = vi.fn(async () => {})
        const raw = "There's an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it."
        renderAt('/items/i-x', { ...talk([me('q', '接着做'), him('x', '', { error: '员工用的 Claude 账号用不了 Opus 5.6', raw })]), item: async (id) => ({ ...(await base.item(id)), runs: { model: 'claude-opus-5-6', effort: 'high', own: { model: 'claude-opus-5-6', effort: 'high' } } }), reply, setRun })
        click(await screen.findByRole('button', { name: '换 Opus 5.5 再试' }))
        await waitFor(() => expect(reply).toHaveBeenCalledWith('c-qh', '接着做', [], expect.any(String)))
        expect(setRun).toHaveBeenCalledWith('i-x', { model: 'claude-opus-5-5', effort: 'high' })
        expect(setRun.mock.invocationCallOrder[0]).toBeLessThan(reply.mock.invocationCallOrder[0]!)
    })
})

describe('what the employee does, while it works and after', () => {
    const st = (tool: string, about: string | null, done = true) => ({ at: 1, tool, about, done })
    it('says each step and how long it takes; no word twice', async () => {
        renderAt('/items/i-x', { ...talk([me('q', '查一下'), { id: 'thinking', role: 'agent', employeeId: 'qh', when: '', text: '', blocks: [], memories: 0, thinking: true, work: { since: Date.now() - 23_000, until: null, steps: [st('think', null), ...[1, 2, 3, 4].map((n) => st('WebSearch', `词${n}`)), st('WebFetch', 'x.com', false)] } }]) })
        const list = await screen.findByRole('list', { name: '正在做的步骤' })
        expect(within(list).getByText('在看 x.com').closest('li')).toHaveAttribute('data-now')
        expect(within(list).queryByText('搜了「词1」')).toBeNull()
        click(within(list).getByRole('button', { name: '前面还有 2 步' }))
        expect(within(list).getByText('搜了「词1」')).toBeInTheDocument()
        expect(screen.getByText(/已经/)).toHaveTextContent(/在做，已经 2\d 秒/)
    })
    it('an answer says how it came about, in one line that opens', async () => {
        renderAt('/items/i-x', { ...talk([me('q', '查一下'), him('a', '答案', { work: { since: 0, until: 41_000, steps: [st('WebSearch', '词'), st('say', '答案')] } })]) })
        const b = await screen.findByRole('button', { name: '搜了 1 次，用时 41 秒' })
        expect(screen.queryByText('搜了「词」')).toBeNull()
        click(b); expect(screen.getByText('搜了「词」')).toBeInTheDocument()
    })
    it('另开一件 stands beside the words, not under them', async () => {
        renderAt('/items/i-x', talk([me('q0', '先做首页'), him('a0', '好了'), me('q', '顺便做张海报')]))
        const b = await screen.findByRole('button', { name: '这句另开一件，不算这件的' })
        expect(b.parentElement!.textContent).toContain('顺便做张海报')
        // One icon: its words are the tip, and take no room beside the words of the user.
        expect(b.textContent).toBe('')
    })
})

describe('另开一件', () => {
    const go = (q: Turn, over: Partial<DataSource> = {}) => {
        const did: string[] = [], dispatch = vi.fn(async (i: DispatchInput) => { did.push(i.itemId ? `tell ${i.itemId}` : `new ${i.employeeId}`); return { itemId: i.itemId ?? 'i-new', conversationId: 'x' } })
        const stopWork = vi.fn(async (id: string) => { did.push(`stop ${id}`) }), takeBackMessage = vi.fn(async (id: string) => { did.push(`back ${id}`) })
        renderAt('/items/i-x', { ...talk([me('q0', '先做首页'), him('a0', '好了'), q]), dispatch, stopWork, takeBackMessage, ...over })
        return { did, dispatch }
    }
    const press = async () => { await screen.findAllByText(/橱窗编辑/); click(await screen.findByRole('button', { name: '这句另开一件，不算这件的' })) }
    it('not read yet: out of this item, into a new one with the same employee and files', async () => {
        const { did, dispatch } = go(me('q', '顺便做张海报', { waiting: true, files: [{ name: 'a.png', size: '3 KB', url: '/api/v2/attachments/att_9f' }] }))
        await press()
        expect(await screen.findByText('另开了一件，还是给橱窗编辑')).toBeInTheDocument()
        expect(did).toEqual(['back q', 'new qh'])
        expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ text: '顺便做张海报', attachments: [expect.objectContaining({ id: 'att_9f' })] }), expect.any(String))
    })
    it('read already: he stops here and is told; words with notes and words of others have no such button', async () => {
        const { did } = go(me('q', '顺便做张海报'))
        await press()
        expect(await screen.findByText('另开了一件，还是给橱窗编辑。也告诉他了，那句不算这件的')).toBeInTheDocument()
        expect(did).toEqual(['new qh', 'stop c-qh', 'tell c-qh'])
    })
    it('not on what it was opened with, and not on 批注', async () => {
        renderAt('/items/i-x', talk([me('q', '先做首页')])); await screen.findByText('先做首页')
        expect(screen.queryByRole('button', { name: /这句另开一件/ })).toBeNull()
        cleanup()
        go(me('q', '2 条批注，请逐条处理。报告《X》'))
        await screen.findByText(/条批注，请逐条处理/)
        expect(screen.queryByRole('button', { name: /这句另开一件/ })).toBeNull()
    })
})

describe('what is over, and what has not begun', () => {
    it('words open a finished thing again, then go out', async () => {
        const did: string[] = [], reopenItem = vi.fn(async (id: string) => { did.push(`open ${id}`) }), reply = vi.fn(async () => { did.push('say'); return undefined as never })
        renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), side: 'done', status: '做完了', reopens: true }), reopenItem, reply })
        const box = await screen.findByRole('textbox', { name: '做完了，再说就重启' })
        fireEvent.change(box, { target: { value: '再起一个' } })
        click(screen.getByRole('button', { name: '发送' }))
        await waitFor(() => expect(did).toEqual(['open i-x', 'say']))
    })
    it('a closed thing says so, has no box, and shows words that were never sent', async () => {
        localStorage.setItem('matemind.draft.item:c-qh', '没发的话')
        renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), side: 'done', status: '做完了', paused: true, pauseReason: 'draft' }) })
        expect(await screen.findByText('做完了，不能接着说了')).toBeInTheDocument()
        expect(screen.queryByRole('textbox')).toBeNull()
        expect(screen.getByText('没发的话')).toBeInTheDocument()
        click(await screen.findByRole('button', { name: '更多' }))
        click(await screen.findByRole('menuitem', { name: '概览' }))
        expect(await screen.findByText('做完了')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /^(继续|暂停)$/ })).toBeNull()
    })
    it('概览 of a thing only written down offers no 继续, and says 归谁', async () => {
        renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), side: 'note', paused: true, pauseReason: 'draft' }) })
        click(await screen.findByRole('button', { name: '概览' }))
        const sheet = await screen.findByRole('dialog', { name: '概览' })
        expect(within(sheet).queryByRole('button', { name: '继续' })).toBeNull()
        expect(within(sheet).getByText('归谁')).toBeInTheDocument()
    })
})

describe('要你定的', () => {
    it('what was not decided is said under its question, and in a toast', async () => {
        const asks = await base.asks(), two = asks.filter((a) => a.reportId === 'r-home')
        renderAt(`/r/r-home`, { asks: async () => two, answerAsk: async () => { throw new SourceError('x', 'unavailable') } })
        const first = await screen.findByRole('region', { name: two[0]!.question })
        click(within(first).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
        await waitFor(() => expect(first.closest('.m-slot')!.querySelector('[role="alert"]')).toHaveTextContent('没定成'))
        expect(await screen.findByText(new RegExp(`「${two[0]!.question.slice(0, 8)}.*没定成`))).toBeInTheDocument()
    })
    it('its employee takes a question out of the report: it says why here too, with the words begun, and goes to the item', async () => {
        const WHY = '小设 18:57 更新了报告，里面没有这道题了', one = { ...(await base.asks()).find((a) => a.options.length > 1)!, id: 'inbox:1', reportId: null, lineId: 'i-x', lock: null }, box = { now: [one] }, reply = vi.fn(async () => {})
        renderAt('/items/i-x', { reply, asks: async () => box.now, asksOfItem: async () => [], askStates: async (ids) => ids.map((id) => ({ id, state: 'gone', lost: { why: WHY } })), answerAsk: async () => { box.now = []; throw new SourceError('x', 'not_found', { why: WHY }) }, ...talk([me('q', '问'), him('a', '答')]) })
        const at = () => screen.getByRole('region', { name: one.question })
        await screen.findByRole('region', { name: one.question })
        click(within(at()).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
        await waitFor(() => expect(at()).toHaveTextContent(`${WHY}。你刚选的「${one.options[0]!.label}」没记下`))
        click(within(at()).getByRole('button', { name: /^告诉/ }))
        await waitFor(() => expect(reply).toHaveBeenCalledWith('i-x', `《${one.title}》「${one.question}」我选「${one.options[0]!.label}」`, [], expect.any(String)))
        await waitFor(() => expect(screen.queryByRole('region', { name: one.question })).toBeNull())
    })
    it('the same question of two reports is asked once, and one answer settles both', async () => {
        const one = (await base.asks()).find((a) => a.options.length > 1)!, answerAsk = vi.fn(async (..._: unknown[]) => {})
        const twin = (id: string) => ({ ...one, id, reportId: null, lineId: 'i-x', lock: null })
        renderAt('/items/i-x', { asks: async () => [twin('inbox:1'), twin('inbox:2')], asksOfItem: async () => [], answerAsk, ...talk([me('q', '问'), him('a', '答')]) })
        expect(await screen.findAllByRole('region', { name: one.question })).toHaveLength(1)
        click(within(screen.getByRole('region', { name: one.question })).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
        await waitFor(() => expect(answerAsk.mock.calls.map((c) => c[0])).toEqual(['inbox:1', 'inbox:2']))
    })
    it('an earlier version of a question, from the old system, is not asked beside the new one, also after that is decided', async () => {
        const one = (await base.asks()).find((a) => a.reportId === 'r-home')!, link = 'https://mate.example.com/share/r/'
        const live = { ...one, id: 'report:new:0', reportId: 'r-new_890123456789' }, old = { ...one, id: 'report:old:0', reportId: 'r-old_890123456789', old: true, answer: null, options: [{ id: 'x', label: '别的说法', recommended: true, note: null }] }
        let list = [live], done: object[] = []
        const answerAsk = vi.fn(async (..._: unknown[]) => { list = []; done = [{ ...live, old: false, answer: live.options[0]!.label }] })
        const over = { asks: async () => list, asksOfItem: async () => [old, ...done] as never, answerAsk, report: async (id: string) => ({ ...(await base.report('r-home')), id }), ...talk([me('q', '问'), him('a', `${link}r-new_890123456789 ${link}r-old_890123456789`)]) }
        renderAt('/items/i-x', over)
        expect(await screen.findAllByRole('region', { name: one.question })).toHaveLength(1)
        click(within(screen.getByRole('region', { name: one.question })).getAllByRole('button').find((b) => b.className.includes('m-opt'))!)
        await waitFor(() => expect(answerAsk.mock.calls.map((c) => c[0])).toEqual(['report:new:0']))
        cleanup()
        renderAt('/items/i-x', over)
        await screen.findByRole('group', { name: new RegExp('你定了：') })
        expect(screen.getAllByRole('region', { name: one.question })).toHaveLength(1)
    })
    it('an answered question of the last answer stays in reach when words wait behind it', async () => {
        const decision = { id: 'd1', question: '用哪个？', options: [{ id: 'a', label: '甲' }], answer: '甲' }
        renderAt('/items/i-x', { asks: async () => [], asksOfItem: async () => [], ...talk([me('q', '问'), him('a', '答', { blocks: [{ kind: 'ask', decision }] }), me('w', '再说一句', { waiting: true })]) })
        await screen.findByText('再说一句')
        expect(await screen.findByRole('group', { name: '用哪个？你定了：甲' })).toBeInTheDocument()
    })
    it('a question of a report that was put off is not asked, on its item and on its own page; one that waits is', async () => {
        const one = (await base.asks()).find((a) => a.reportId === 'r-home')!, key = 'r-new_890123456789', q = (n: number, more: object) => ({ ...one, id: `report:${key}:${n}`, reportId: key, question: `第 ${n} 题？`, old: false, answer: null, ...more })
        const list = [q(1, { snoozedUntil: Date.now() + 3_600_000 }), q(2, {}), q(3, { answer: '不用定了' })]
        const over = { asks: async () => [], asksOfItem: async () => list as never, report: async (id: string) => ({ ...(await base.report('r-home')), id }), ...talk([me('q', '问'), him('a', `https://mate.example.com/share/r/${key}`)]) }
        for (const at of ['/items/i-x', `/r/${key}`]) {
            renderAt(at, over)
            expect(await screen.findByRole('region', { name: '第 2 题？' })).toBeInTheDocument()
            expect(screen.queryByRole('region', { name: '第 1 题？' })).toBeNull(); expect(screen.getByRole('group', { name: '第 3 题？你定了：不用定了' })).toBeInTheDocument()
            cleanup()
        }
    })
    it('on a phone it folds when the user reads on, and a tap opens it', () => {
        renderPage(<Work side={<p>选项</p>} fold={{ key: 1, n: 3, first: '用哪个？' }}>正文</Work>)
        return screen.findByRole('button', { name: '3 个要你定' }).then((line) => {
            const text = screen.getByText('正文').parentElement!
            const scroll = (top: number) => { text.scrollTop = top; fireEvent.scroll(text) }
            scroll(400) // a jump to a report, not the user
            expect(line).toHaveAttribute('aria-expanded', 'true')
            fireEvent.touchMove(text); scroll(410); scroll(440)
            expect(line).toHaveAttribute('aria-expanded', 'false')
            expect(line).toHaveTextContent('用哪个？')
            fireEvent.click(line)
            expect(line).toHaveAttribute('aria-expanded', 'true')
        })
    })
})

describe('files and links', () => {
    const show = (ui: React.ReactNode, over: Partial<DataSource> = {}) => renderPage(ui, Object.assign(createMockSource({ latency: 0 }), over))
    it('a file that was sent has its name and opens', async () => {
        const attachment = vi.fn(async () => new Blob(['x'], { type: 'image/png' })), opened = vi.fn()
        URL.createObjectURL = vi.fn(() => 'blob:x')
        window.addEventListener('matemind-report-image', opened)
        renderAt('/items/i-x', { attachment, ...talk([me('q', '看这张', { files: [{ name: '首页.png', size: '3 KB', url: '/api/v2/attachments/att_1' }, { name: '旧的.txt', size: '1 KB' }] })]) })
        click(await screen.findByRole('button', { name: /首页\.png/ }))
        await waitFor(() => expect((opened.mock.calls[0]?.[0] as CustomEvent)?.detail.items[0]).toMatchObject({ name: '首页.png' }))
        expect(attachment).toHaveBeenCalledWith('/api/v2/attachments/att_1')
        expect(screen.getByText('旧的.txt').closest('button')).toBeNull()
        window.removeEventListener('matemind-report-image', opened)
    })
    it('a report on this page has a way to its own page in a new tab: a short one, and one that is a web page', async () => {
        const way = async () => (await screen.findByRole('link', { name: '在新标签页打开这份报告' }))
        renderAt('/items/i-x?r=r-9', { report: async () => ({ ...(await base.report('r-home')), id: 'r-9', html: undefined, markdown: '短短一句' }), ...talk([me('q', '问'), him('a', '好')]) })
        const a = await way()
        expect([a.getAttribute('href'), a.getAttribute('target'), a.getAttribute('rel')]).toEqual(['/r/r-9', '_blank', 'noopener'])
        expect(screen.queryByRole('button', { name: '目录' })).toBeNull()
        cleanup()
        renderAt('/items/i-x?r=r-9', { report: async () => ({ ...(await base.report('r-home')), id: 'r-9', html: '<p>网页</p>' }), ...talk([me('q', '问'), him('a', '好')]) })
        expect((await way()).getAttribute('href')).toBe('/r/r-9')
        cleanup()
        // On its own page there is nothing to open.
        renderAt('/r/r-9', { report: async () => ({ ...(await base.report('r-home')), id: 'r-9', markdown: '短短一句' }) })
        await screen.findByText('短短一句')
        expect(screen.queryByRole('link', { name: '在新标签页打开这份报告' })).toBeNull()
    })
    it('a report link opens here when the report is here, else where it leads', async () => {
        const away = vi.spyOn(window, 'open').mockReturnValue(null), link = (t: string) => `[${t}](https://mate.example.com/share/r/${t})`
        const { router } = renderAt('/items/i-x', { report: async (id) => { if (id.startsWith('gone')) throw new SourceError('没有', 'not_found'); return { ...(await base.report('r-home')), id } }, ...talk([me('q', '问'), him('a', `${link('here_567890123456')} ${link('gone_567890123456')}`)]) })
        const find = (t: string) => screen.findByRole('link', { name: t })
        fireEvent.click(await find('gone_567890123456'))
        await waitFor(() => expect(away).toHaveBeenCalledWith('https://mate.example.com/share/r/gone_567890123456', '_blank', 'noopener'))
        fireEvent.click(await find('here_567890123456'))
        await waitFor(() => expect(router.state.location.pathname).toBe('/r/here_567890123456'))
        expect(away).toHaveBeenCalledTimes(1)
    })
    it('a picture is saved under its words, not under a number', () => {
        expect(fileName('首页 / 改后', 'image/jpeg')).toBe('首页 改后.jpg')
        expect(fileName('图.png', 'image/png')).toBe('图.png')
        expect(fileName('', 'image/svg+xml')).toBe('图.svg')
    })
    it('a place in a web page report: the app scrolls to it, and only for its own frame', async () => {
        show(<div data-testid="box" style={{ overflowY: 'auto' }}><PageFrame html={'<body><a href="#s1">一</a></body>'} title="网页" /></div>)
        const frame = await screen.findByTitle<HTMLIFrameElement>('网页'), scrollBy = vi.fn()
        screen.getByTestId('box').scrollBy = scrollBy as never
        expect(frame.srcdoc).toContain("matemind-report-goto")
        const post = (source: unknown, y: number) => window.dispatchEvent(new MessageEvent('message', { data: { type: 'matemind-report-goto', y }, source: source as Window }))
        post(window, 900); expect(scrollBy).not.toHaveBeenCalled()
        post(frame.contentWindow, 900); expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 892 }))
    })
})

it('交付物 shows those of this page; the others, and what did not move here, are one line', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
    const at = (id: string, n: number, refs = [id]) => ({ id, title: `报告 ${id}`, when: '', at: n, refs })
    const link = (t: string) => `https://mate.example.com/share/r/${t}`
    renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), deliveries: [] }), reportsHere: async () => [at('r2', 2, ['tok_new_90123456']), at('r1', 1, ['tok_old_90123456'])], report: async () => { throw new SourceError('没有', 'not_found') }, asks: async () => [], ...talk([me('q', '问'), him('a', `${link('tok_old_90123456')} ${link('tok_lost_0123456')}`), me('q2', '再问'), him('b', link('tok_new_90123456'))]) })
    const list = await screen.findByRole('list', { name: '交付物' })
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['报告 r2'])
    const more = screen.getByRole('button', { name: '还有 1 份' }); expect(more).toHaveAttribute('aria-expanded', 'false'); expect(screen.queryByText('报告 r1')).toBeNull(); expect(screen.queryByText('另有 1 份没迁来')).toBeNull()
    click(more)
    expect(within(screen.getByRole('list', { name: '其他轮的交付物' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['报告 r1']); expect(screen.getByText('另有 1 份没迁来')).toBeInTheDocument()
    click(more); expect(screen.queryByText('报告 r1')).toBeNull()
})

it('交付物 goes with the page: all of that page, whatever their titles say, and a page without any says so', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
    const at = (id: string, n: number, title = `报告 ${id}`) => ({ id, title, when: '', at: n, refs: [id] }), block = (id: string) => ({ blocks: [{ kind: 'report', title: '', reportId: id }] })
    const list = () => within(screen.getByRole('list', { name: '交付物' })).getAllByRole('button').map((b) => b.textContent)
    renderAt('/items/i-x', { item: async (id) => ({ ...(await base.item(id)), deliveries: [{ id: 'd9', title: '分身的报告', when: '', at: 9, reportId: 'r9' }, { id: 'd8', title: '合并请求', when: '', at: 8, url: 'https://git.example.com/pull/8' }] }) as never, reportsHere: async () => [at('r9', 9), at('r3', 3, '（已作废）报告 r3'), at('r2', 2), at('r1', 1)], report: async () => { throw new SourceError('没有', 'not_found') }, asks: async () => [], ...talk([me('q', '问'), him('a', '一 https://git.example.com/pull/8', block('r1')), me('q2', '再问'), him('b', '二', block('r2')), him('c', '三', block('r3')), me('q3', '好了吗'), him('d', '还没')]) })
    expect(await screen.findByText('这一轮没有交付物')).toBeInTheDocument(); expect(screen.queryByRole('list', { name: '交付物' })).toBeNull(); expect(screen.getByRole('button', { name: '还有 5 份' })).toHaveAttribute('aria-expanded', 'false')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' }); await waitFor(() => expect(list()).toEqual(['（已作废）报告 r3', '报告 r2'])); expect(screen.queryByText('这一轮没有交付物')).toBeNull()
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' }); await waitFor(() => expect(list()).toEqual(['报告 r1'])); expect(within(screen.getByRole('list', { name: '交付物' })).getByRole('link', { name: /合并请求/ })).toBeInTheDocument()
})

describe('one of several parts of one thing', () => {
    beforeEach(() => { window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never })
    it('what went along stands under the words in one line and opens; it is not in the words, also not in the list of questions', async () => {
        renderAt('/items/i-site-words')
        const line = await screen.findByRole('button', { name: '带上了：这是「官网改版」的一部分，另一半是店面设计师在做「官网首页改版」' })
        expect(screen.getByText('官网的文案重写一遍，短一点。')).toBeTruthy()
        expect(screen.queryByText(/【背景】/)).toBeNull()
        expect(screen.queryByText(/要滑三次/)).toBeNull()
        fireEvent.click(line)
        expect(screen.getByText(/要滑三次/)).toBeTruthy()
    })
    it('撤回 gives back only the words of the user', async () => {
        renderAt('/items/i-x', { ...talk([me('q9', '改首页', { waiting: true, background: '这是「官网改版」的一部分。' })]), takeBackMessage: async () => {} })
        await screen.findByText('带上了：这是「官网改版」的一部分')
        click(screen.getByRole('button', { name: '撤回' }))
        await waitFor(async () => expect((await box()).value).toBe('改首页'))
    })
    it('概览 says what it belongs to; the other half stands under it and leads there', async () => {
        const { router } = renderAt('/items/i-site-words')
        fireEvent.click(await screen.findByRole('button', { name: '更多' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '概览' }))
        const d = within(await screen.findByRole('dialog', { name: '概览' })), whole = await d.findByRole('button', { name: /官网改版/ })
        expect(whole.getAttribute('aria-expanded')).toBe('true')
        const other = within(d.getByRole('list', { name: '另一半' })).getByRole('link')
        expect(other.textContent).toBe('店面设计师交了第一版，等你看第一屏只留一个按钮，其余往下排')
        fireEvent.click(other)
        await waitFor(() => expect(router.state.location.pathname).toBe('/items/i-site'))
    })
    it('a thing that stands alone has no such line', async () => {
        renderAt('/items/i-x')
        fireEvent.click(await screen.findByRole('button', { name: '更多' }))
        fireEvent.click(await screen.findByRole('menuitem', { name: '概览' }))
        await within(await screen.findByRole('dialog', { name: '概览' })).findByText('归谁')
        expect(screen.queryByText('属于')).toBeNull()
    })
})

describe('between employees, and what 小哈 answers', () => {
    const q = { id: 'q', role: 'me' as const, text: '夏天做什么？' }
    it('what colleagues said is one line, opened by a click; the answer stands on the page', async () => {
        renderAt('/items/i-x', talk([q, { id: 'p', role: 'peer', who: '橱窗编辑', way: 'gave', text: '三个方向，风筝最稳' }, { id: 'a', role: 'agent', employeeId: 'ds', when: '刚刚', text: '做风筝', blocks: [], memories: 0 }]))
        expect(await screen.findByText('做风筝')).toBeTruthy()
        expect(screen.queryByText('三个方向，风筝最稳')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: /和橱窗编辑来往 1 句/ }))
        expect(screen.getByText('三个方向，风筝最稳')).toBeTruthy(); expect(screen.getByText('橱窗编辑交回')).toBeTruthy()
    })
    it('小哈 is asked: it says so, and nothing about 暂停', async () => {
        renderAt('/items/i-x', talk([q], { asksXiaoha: true, busy: false }))
        expect(await screen.findByText('等小哈回答，答了就出现在这里')).toBeTruthy(); expect(screen.queryByText(/还没答|暂停着/)).toBeNull()
    })
    it('a card answered in own words on another day says 你说 as well', async () => {
        const decision = { id: 'd', question: '用什么颜色？', options: [{ id: 'a', label: '红', recommended: false }], answer: '浅蓝' }
        renderAt('/items/i-x', { asks: async () => [], asksOfItem: async () => [], ...talk([me('q', '问'), him('a', '答', { blocks: [{ kind: 'ask', decision }] })]) })
        expect(await screen.findByText(/你说：浅蓝/)).toBeTruthy()
    })
})

describe('整条换人', () => {
    const item = async (more: object = {}) => ({ ...(await base.item('i-x')), side: 'team' as const, state: 'busy' as const, ...more })
    const over = (more: Partial<DataSource> = {}, own: object = {}) => {
        const dispatch = vi.fn(async (i: DispatchInput) => ({ itemId: i.itemId!, conversationId: 'x' })), given: unknown[] = [], takeBackItem = vi.fn(async (...a: unknown[]) => { given.push(a.slice(0, 3)) })
        return { dispatch, given, source: { item: () => item(own), items: async () => { const l = await base.items(); return { ...l, items: l.items.map((i) => (i.id === 'i-x' ? { ...i, side: 'team' as const, state: 'busy' as const, ...own } : i)) } }, dispatch, takeBackItem, ...more } as Partial<DataSource> }
    }
    it('概览: 归谁 is the name itself; picked where it stands, and 撤回 gives it back', async () => {
        const { dispatch, given, source } = over()
        renderAt('/items/i-x', source)
        click(await screen.findByRole('button', { name: '概览' }))
        const sheet = await screen.findByRole('dialog', { name: '概览' })
        expect(within(sheet).queryByRole('link', { name: /橱窗编辑/ })).toBeNull()
        click(await within(sheet).findByRole('button', { name: /^归谁/ }))
        expect(screen.queryByRole('option', { name: /小哈/ })).toBeNull()
        const other = screen.getAllByRole('option').find((o) => !/橱窗编辑/.test(o.textContent!))!
        click(other)
        await waitFor(() => expect(given).toEqual([['i-x', expect.not.stringMatching(/^qh$/), null]]))
        click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(() => expect(given[1]).toEqual(['i-x', 'qh', null]))
        // No words go along: the title is not said to the new owner as if the user had said it.
        expect(dispatch).not.toHaveBeenCalled()
    })
    it('a finished one is not given away: its name leads to the employee', async () => {
        renderAt('/items/i-x', over({}, { side: 'done' }).source)
        click(await screen.findByRole('button', { name: '概览' }))
        const sheet = await screen.findByRole('dialog', { name: '概览' })
        expect(await within(sheet).findByRole('link', { name: /橱窗编辑/ })).toBeInTheDocument()
        expect(within(sheet).queryByRole('button', { name: /^归谁/ })).toBeNull()
    })
    it('撤回 stands at the newest line that says it changed hands, and only there; the one who did not finish is named', async () => {
        const { given, source } = over(talk([me('q0', '先做首页'), me('h1', '你把这件交给小文了', { moved: 'mk' }), him('a1', '接手了'), me('h2', '小文把这件交给橱窗编辑了：是橱窗的事', { moved: 'mk' }), him('a2', '我来')]))
        renderAt('/items/i-x', source)
        click(await screen.findByRole('button', { name: '撤回' }))
        await waitFor(() => expect(given).toEqual([['i-x', 'mk', null]]))
        fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
        await screen.findByText('你把这件交给小文了')
        const main = document.querySelector('.m-turn')!
        expect(within(main as HTMLElement).queryByRole('button', { name: '撤回' })).toBeNull()
        fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
        expect(await screen.findByText(/推广策划，停下了，没做完/)).toBeInTheDocument()
        expect(screen.queryByText(/还没答/)).toBeNull()
    })
})
