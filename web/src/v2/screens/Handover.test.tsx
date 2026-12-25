import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockSource } from '../api/mock'
import { SourceError } from '../api/source'
import { leadUnder } from './Handover'
import { renderAt } from '../testing/renderPage'

afterEach(() => { vi.unstubAllGlobals() })
const PLACE = '说一段总评，小哈分给对应的人'

describe('交班', () => {
    it('the card on 收件箱 opens it; the result is first, the items link to the work', async () => {
        const { router } = renderAt('/')
        fireEvent.click(await screen.findByText('昨晚'))
        expect(await screen.findByRole('heading', { name: '昨晚的交班' })).toBeTruthy()
        for (const name of ['做完 12', '没做完 1', '没来问你，它们自己处理了 4', '退回重做 2']) expect(screen.getByRole('img', { name })).toBeTruthy()
        expect(router.state.location.pathname).toBe('/handover')
        expect(screen.getByText('雷雨提醒页').closest('a')?.getAttribute('href')).toMatch(/^\/items\//)
        // One line each: what they wanted to ask, how it went; the whole text opens in place.
        const held = within(screen.getByRole('list', { name: '没来问你的' }))
        expect(held.getAllByRole('listitem')).toHaveLength(4)
        expect(held.getAllByText('能退回，先用竖版').length).toBeGreaterThan(0)
        expect(screen.getAllByText('2 张封面字超过 6 个').length).toBeGreaterThan(0)
        expect(screen.getByText(/花了 12.4 美元/)).toBeTruthy()
    })

    it('cost that was not measured is not mentioned', async () => {
        const h = await createMockSource({ latency: 0 }).handover()
        renderAt('/handover', { handover: async () => ({ ...h!, costUsd: null }) })
        await screen.findByText(/雷雨提醒页做好了/)
        expect(screen.queryByText(/美元/)).toBeNull()
    })

    it('the text does not say the title again', async () => {
        expect(leadUnder('昨晚做完 4 件：《记忆系统…》、《全部页面（新导航）：已交齐，…》等。')).toBe('')
        expect(leadUnder('昨晚做完 1 件：《a》。有 2 件没做完：2 件卡住。')).toBe('有 2 件没做完：2 件卡住。')
        expect(leadUnder('昨晚没有做完的事。有 1 件没做完：1 件等你定。')).toBe('有 1 件没做完：1 件等你定。')
        expect(leadUnder('做完的有《a》、《b（c）：d，…》等。没做完的，1 件卡住。')).toBe('没做完的，1 件卡住。')
        const h = await createMockSource({ latency: 0 }).handover()
        renderAt('/handover', { handover: async () => ({ ...h!, done: 4, unfinished: 0, costUsd: null, lead: '昨晚做完 4 件：《a》、《b》等。' }) })
        expect(await screen.findByRole('img', { name: '做完 4' })).toBeTruthy()
        expect(document.body.textContent).not.toContain('昨晚做完 4 件')
    })

    it('a comment opens the plan; leaving puts it back in the box', async () => {
        renderAt('/handover')
        const box = (await screen.findByLabelText(PLACE)) as HTMLTextAreaElement
        fireEvent.change(box, { target: { value: '封面字太多。云朵桌面版的分享图改竖版。' } })
        fireEvent.keyDown(box, { key: 'Enter' })
        expect(await screen.findByText('听到 2 件事')).toBeTruthy()
        fireEvent.click(screen.getByText('退出'))
        await waitFor(() => expect(box.value).toBe('封面字太多。云朵桌面版的分享图改竖版。'))
    })

    it('none yet: says when it comes, no comment box. Not loaded: says so', async () => {
        renderAt('/handover', { handover: async () => null })
        expect(await screen.findByText(/^小哈每天早上写一份/)).toBeTruthy()
        expect(screen.queryByLabelText(PLACE)).toBeNull()
        cleanup()
        renderAt('/handover', { handover: async () => { throw new SourceError('HTTP 404', 'not_found') } })
        expect(await screen.findByText('交班没取到：服务器还没有这个功能。')).toBeTruthy()
    })
})
