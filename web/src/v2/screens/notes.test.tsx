import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import { SourceError, type DataSource } from '../api/source'
import { notesSent, packNotes, type NoteSet } from '../kit/noteStore'
import { zoomOf } from '../kit/parts/notes'
import { calm } from '../testing/calm'
import { renderAt } from '../testing/renderPage'

/** 批注 on a report, from the first word to the message. */
beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
    window.getSelection()?.removeAllRanges()
    // What a reload does: only what is on the disk is left.
    window.dispatchEvent(new StorageEvent('storage'))
})
it('places are divided by 字号: 120% on screen is 1.2, and 1 where nothing is drawn', () => {
    const el = document.createElement('div')
    expect(zoomOf(el)).toBe(1)
    Object.defineProperty(el, 'offsetWidth', { value: 100 }); el.getBoundingClientRect = () => ({ width: 120 }) as DOMRect
    expect(zoomOf(el)).toBe(1.2)
})
const reload = () => act(() => { window.dispatchEvent(new StorageEvent('storage')) })
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^(写批注|批注「)/ })
const write = (text: string) => { fireEvent.change(box(), { target: { value: text } }); fireEvent.keyDown(box(), { key: 'Enter' }) }
const point = (el: Element, name: string) => { fireEvent.pointerMove(el, { pointerType: 'mouse' }); fireEvent.click(screen.getByRole('button', { name })) }
const note = (el: Element, name: string, text: string) => { point(el, name); write(text) }
const select = async (from: Node, a: number, to: Node, b: number) => {
    const r = document.createRange()
    r.setStart(from, a); r.setEnd(to, b)
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(r)
    fireEvent(document, new Event('selectionchange'))
    fireEvent.click(await screen.findByRole('button', { name: '批注' }))
}
const send = () => fireEvent.click(screen.getByRole('button', { name: '一起发' }))

describe('批注 on a report', () => {
    it('a note whose words were all taken out is deleted, and 撤回 brings it back', async () => {
        renderAt('/r/r-x-account')
        note(await screen.findByText(/^第一期用二楼，椅子提前摆好/), '批注这一段', '椅子我来摆')
        fireEvent.click(screen.getByRole('button', { name: /看批注|1 条批注：|批注，/ }))
        fireEvent.change(box(), { target: { value: '' } }); fireEvent.keyDown(box(), { key: 'Enter' })
        expect(await screen.findByText('批注删了')).toBeTruthy()
        expect(screen.queryByRole('button', { name: '一起发' })).toBeNull()
        fireEvent.click(screen.getByText('撤回'))
        expect(await screen.findByRole('button', { name: '一起发' })).toBeTruthy()
        expect(localStorage.getItem('matemind.notes.r-x-account')).toContain('椅子我来摆')
    })

    it('a paragraph, a table row and some words go out as one message with the words of the box, to the item of the report', async () => {
        const reply = vi.fn(async () => {})
        renderAt('/r/r-x-account', { reply })
        const last = await screen.findByText(/^第一期用二楼，椅子提前摆好/)
        note(last, '批注这一段', '椅子我来摆')
        note(screen.getByText('近 30 天上座率'), '批注这一行', '换成近 7 天')
        await select(last.firstChild!, 3, last.firstChild!, 6)
        write('写清是哪一层')
        expect(screen.getByRole('button', { name: /3 条批注/ })).toBeTruthy()
        fireEvent.change(screen.getByPlaceholderText('还有要说的'), { target: { value: '今天改完' } })
        send()
        await waitFor(() => expect(reply).toHaveBeenCalled())
        const [to, text] = reply.mock.calls[0] as unknown as [string, string]
        expect(to).toBe('i-x')
        expect(text.split('\n').filter((l) => !l.startsWith('报告地址'))).toEqual([
            '3 条批注，请逐条处理。报告《读书会第一期：二楼更稳》',
            '1. 【两个地方对比】表格行「近 30 天上座率 | 81% | —」：换成近 7 天',
            '2. 【建议】段落「第一期用二楼，椅子提前摆好。院子先搭棚，第二期再用。」：椅子我来摆',
            '3. 【建议】「第一期用二楼，椅子提前摆好。院子先搭棚，第二期再用。」里的引文「用二楼」：写清是哪一层',
            '', '另外：今天改完',
        ])
        await waitFor(() => expect(localStorage.getItem('matemind.notes.r-x-account')).toBeNull())
    })

    it('stays on this device, shows a mark, and can be changed and removed with 撤回', async () => {
        renderAt('/r/r-x-account')
        note(await screen.findByText('建议'), '批注这个标题', '标题换成结论')
        await reload()
        fireEvent.click(await screen.findByRole('button', { name: '看批注，1 条' }))
        expect(box().value).toBe('标题换成结论')
        write('标题写成一句结论')
        expect(localStorage.getItem('matemind.notes.r-x-account')).toContain('标题写成一句结论')
        fireEvent.click(screen.getByRole('button', { name: '看批注，1 条' }))
        fireEvent.click(screen.getByRole('button', { name: '删掉这条批注' }))
        expect(screen.queryByRole('button', { name: /条批注/ })).toBeNull()
        fireEvent.click(within(await screen.findByText('批注删了').then((e) => e.closest<HTMLElement>('.m-toast')!)).getByRole('button', { name: '撤回' }))
        expect(await screen.findByRole('button', { name: /1 条批注/ })).toBeTruthy()
    })

    it('an empty note leaves nothing behind', async () => {
        renderAt('/r/r-x-account')
        point(await screen.findByText('建议'), '批注这个标题')
        fireEvent.keyDown(box(), { key: 'Escape' })
        expect(screen.queryByRole('textbox', { name: '写批注' })).toBeNull()
        expect(screen.queryByRole('button', { name: '一起发' })).toBeNull()
        expect(localStorage.getItem('matemind.notes.r-x-account')).toBeNull()
    })

    it('a failed send keeps the notes and the words', async () => {
        renderAt('/r/r-x-account', { reply: async () => { throw new SourceError('x') } })
        note(await screen.findByText('建议'), '批注这个标题', '标题换成结论')
        fireEvent.change(screen.getByPlaceholderText('还有要说的'), { target: { value: '今天改完' } })
        send()
        await screen.findByText(/^没发出去/)
        expect(screen.getByRole('button', { name: /1 条批注/ })).toBeTruthy()
        await waitFor(() => expect(screen.getByPlaceholderText<HTMLTextAreaElement>('还有要说的').value).toBe('今天改完'))
    })

    it('the list goes to the note, also when it is in a fold that is shut', async () => {
        const report = { ...(await createMockSource({ latency: 0 }).report('r-x-account')), markdown: '# X\n\n## 数据\n\n```details 明细\n第一行很重要\n```\n\n```decide\n先用哪边？\n- 二楼（推荐）\n- 院子\n```\n\n![两个地方的照片](asset://pic-1)' }
        renderAt('/r/r-x-account', { report: async () => report, reportAsset: async () => new Blob(['x'], { type: 'image/png' }), asks: async () => [], asksOfItem: async () => [] })
        const fold = async (open: boolean) => { const d = (await screen.findByText('明细')).closest('details')!; act(() => { d.open = open }); await act(async () => { d.dispatchEvent(new Event('toggle')) }); return d }
        await fold(true)
        note(await screen.findByText('第一行很重要'), '批注这一段', '放到外面来')
        note(screen.getByText('先用哪边？'), '批注这个问题', '两边都用呢')
        note(document.querySelector('.m-asset')!, '批注这张图', '换成浅色的')
        const d = await fold(false)
        fireEvent.click(screen.getByRole('button', { name: /3 条批注/ }))
        const list = screen.getByRole('list', { name: '批注' })
        expect(within(list).getByText('数据，问题「先用哪边？」')).toBeTruthy()
        expect(within(list).getByText('数据，图「两个地方的照片」')).toBeTruthy()
        fireEvent.click(within(list).getByText('放到外面来'))
        expect(d.open).toBe(true)
        await act(async () => { d.dispatchEvent(new Event('toggle')) })
        await waitFor(() => expect(box().value).toBe('放到外面来'))
    })

    it('a report that is a web page takes a note on the whole', async () => {
        const report = { ...(await createMockSource({ latency: 0 }).report('r-x-account')), html: '<p>页面</p>' }, reply = vi.fn(async () => {})
        renderAt('/r/r-x-account', { report: async () => report, reply })
        fireEvent.click(await screen.findByRole('button', { name: '批注整份' }))
        write('换成浅色')
        send()
        await waitFor(() => expect(reply).toHaveBeenCalledWith('i-x', expect.stringContaining('1. 【整份报告】换成浅色'), [], expect.anything()))
    })

    it('nobody to tell: no notes', async () => {
        const report = { ...(await createMockSource({ latency: 0 }).report('r-x-account')), itemId: null, employeeId: null }
        renderAt('/r/r-x-account', { report: async () => report })
        fireEvent.pointerMove(await screen.findByText('建议'), { pointerType: 'mouse' })
        expect(screen.queryByRole('button', { name: /^批注/ })).toBeNull()
    })
})

describe('批注 in 过一遍 and in the dialogue', () => {
    it('过一遍: they go to the thing of the report and decide nothing; what is not sent is named at the end', async () => {
        const reply = vi.fn(async () => {}), answerAsk = vi.fn(async () => {})
        renderAt('/review', { reply, answerAsk } as Partial<DataSource>)
        note(await screen.findByText('为什么推荐画人的'), '批注这个标题', '样本再多一点')
        fireEvent.change(screen.getByPlaceholderText(/^关于「.+」，还有要说的$/), { target: { value: '就用第一张' } })
        send()
        await waitFor(() => expect(reply).toHaveBeenCalled())
        expect((reply.mock.calls[0] as unknown as string[])[1]).toMatch(/标题「为什么推荐画人的」：样本再多一点[\s\S]*关于「冬季橱窗用哪张海报？」：就用第一张$/)
        expect(answerAsk).not.toHaveBeenCalled()
        await screen.findByText(/批注发过去了/)
        note(screen.getByText('为什么推荐画人的'), '批注这个标题', '还有一条')
        for (let i = 0; i < 5; i++) { calm(); fireEvent.click(screen.getByRole('button', { name: /^先放着/ })) }
        expect(await screen.findByRole('list', { name: '批注还没发' })).toBeTruthy()
    })

    it('撤回 of a waiting message puts the notes back on the report and the words into the box', async () => {
        const set: NoteSet = { id: 'r-x-account', keys: ['r-x-account'], title: '读书会第一期：二楼更稳', url: null, notes: [{ id: 'n1', kind: '标题', sec: 's-建议', where: '建议', sig: '建议', nth: 0, label: '建议', pos: 9, text: '标题换成结论' }] }
        const text = packNotes([set], '今天改完'), takeBackMessage = vi.fn(async () => {})
        notesSent(text, [set], '今天改完')
        const c = await createMockSource({ latency: 0 }).conversation('i-x')
        renderAt('/items/i-x?r=r-x-account', { takeBackMessage, conversation: async () => ({ ...c, turns: [{ id: 'm1', role: 'me', text, waiting: true }] }) })
        await screen.findByText('建议')
        expect(screen.queryByRole('button', { name: /条批注/ })).toBeNull()
        act(() => { fireEvent.keyDown(document.body, { key: 'ArrowLeft' }) })
        fireEvent.click(await screen.findByRole('button', { name: '撤回' }))
        await screen.findByText('撤回了，批注放回报告上了')
        expect(takeBackMessage).toHaveBeenCalledWith('m1')
        expect(JSON.parse(localStorage.getItem('matemind.notes.r-x-account')!).notes).toHaveLength(1)
        expect(localStorage.getItem('matemind.draft.item:' + c.id)).toBe('今天改完')
    })
})
