import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { createMockSource } from '../api/mock'
import { SourceError, type DataSource } from '../api/source'
import { calm } from '../testing/calm'
import { renderAt } from '../testing/renderPage'

/**
 * The user speaks to a thing that is over. The hub opens it again, or puts the words in a new
 * item and says which one; every page that sends words follows it there. In these tests that new item is i-cards.
 */
const NEW = 'i-cards', SAID = /原来那件已经结束，新开了一件接着做/
beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn()
    window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never
})
const click = (el: HTMLElement) => { calm(); fireEvent.click(el) }
const say = async (text: string, label = '问一句，或者说怎么改') => { const box = await screen.findByLabelText(label); fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key: 'Enter' }) }
/** What the words of the user were read from: the conversation of the new item. */
const heard = (over: Partial<DataSource> = {}) => {
    const base = createMockSource({ latency: 0 }), reply = vi.fn(async (..._: unknown[]): Promise<string | void> => NEW), conversation = vi.fn((id: string) => base.conversation(id === NEW ? 'i-x' : id))
    return { reply, conversation, answerAsk: vi.fn(async () => {}), ...over }
}

describe('a report page', () => {
    it('goes to the new item', async () => {
        const s = heard(), { router } = renderAt('/r/r-x-account', s)
        await say('为什么老是这样')
        await waitFor(() => expect(router.state.location.pathname).toBe(`/items/${NEW}`))
        expect(s.reply).toHaveBeenCalledExactlyOnceWith('i-x', expect.stringMatching(/^关于报告「.+」：为什么老是这样$/), [], expect.any(String))
        expect(await screen.findByText(SAID)).toBeInTheDocument()
    })
    it('goes to the same item when that one took the words', async () => {
        const { router } = renderAt('/r/r-x-account', heard({ reply: async () => {} }))
        await say('为什么老是这样')
        await waitFor(() => expect(router.state.location.pathname).toBe('/items/i-x'))
        expect(screen.queryByText(SAID)).toBeNull()
    })
    it('says why when nobody can take them, and keeps the words', async () => {
        const { router } = renderAt('/r/r-x-account', heard({ reply: async () => { throw new SourceError('这件事已经结束，接它的员工现在不在。新开一件，交给别的员工', 'conflict') } }))
        await say('为什么老是这样')
        expect(await screen.findByText(/没发出去：这件事已经结束，接它的员工现在不在/)).toBeInTheDocument()
        expect(screen.queryByText(/删掉/)).toBeNull()
        expect(router.state.location.pathname).toBe('/r/r-x-account')
        await waitFor(() => expect(screen.getByLabelText('问一句，或者说怎么改')).toHaveValue('为什么老是这样'))
    })
})

describe('the page of questions stays where it is, and shows the answer of the new item', () => {
    const attach = async (name: string) => {
        fireEvent.change(document.querySelector('.m-dock input[type="file"]')!, { target: { files: [new File(['x'], name, { type: 'text/plain' })] } })
        await waitFor(() => { expect(screen.getByText(name)).toBeInTheDocument(); expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument() })
    }
    const follows = async (s: ReturnType<typeof heard>, router: ReturnType<typeof renderAt>['router']) => {
        expect(await screen.findByText(SAID)).toBeInTheDocument()
        await waitFor(() => expect(s.conversation).toHaveBeenCalledWith(NEW))
        expect(router.state.location.pathname).toBe('/review')
        expect(s.answerAsk).not.toHaveBeenCalled()
        click(screen.getByRole('button', { name: '去看' }))
        await waitFor(() => expect(router.state.location.pathname).toBe(`/items/${NEW}`))
    }
    it('a question', async () => {
        const s = heard(), { router } = renderAt('/review', s)
        await screen.findByRole('heading', { name: '冬季橱窗用哪张海报？' })
        await say('B 的字能换吗')
        await follows(s, router)
    })
    it('words with a file', async () => {
        const s = heard(), { router } = renderAt('/review', s)
        await screen.findByRole('heading', { name: '冬季橱窗用哪张海报？' })
        await attach('封面.txt'); await say('照这张改')
        await follows(s, router)
        expect(s.reply).toHaveBeenCalledWith('i-x', expect.any(String), [expect.objectContaining({ name: '封面.txt' })], expect.any(String))
    })
})

it('a dialogue that ended a moment ago: the page goes on in the new item, and nothing waits in the old one', async () => {
    const { router } = renderAt('/items/i-x', heard())
    await say('再改一下', '接着说')
    await waitFor(() => expect(router.state.location.pathname).toBe(`/items/${NEW}`))
    expect(localStorage.getItem('matemind.outbox')).toBeNull()
})
