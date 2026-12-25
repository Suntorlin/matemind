import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { hintOf } from './hints'
import { Tips } from './Tips'

afterEach(() => { cleanup(); vi.useRealTimers() })
/** jsdom has no pointerType of its own. */
const over = (el: Element, pointerType: string) => { const e = new MouseEvent('pointerover', { bubbles: true }); Object.defineProperty(e, 'pointerType', { value: pointerType }); fireEvent(el, e) }
const rest = (el: Element, ms = 400, by = 'mouse') => { over(el, by); act(() => { vi.advanceTimersByTime(ms) }) }

describe('hover tips', () => {
    it('says the name and what it does; the tip of the browser stands aside and comes back', () => {
        vi.useFakeTimers()
        render(<div className="m-app"><button aria-label="挂起" title="挂起"><i /></button><button>随便一句话</button><p>字</p><Tips /></div>)
        const b = screen.getByRole('button', { name: '挂起' })
        rest(b, 100); expect(screen.queryByRole('tooltip')).toBeNull()
        act(() => { vi.advanceTimersByTime(300) })
        expect(screen.getByRole('tooltip').textContent).toBe('挂起先收起来，到时间自动回到列表。在做的会先停下')
        expect(b.hasAttribute('title')).toBe(false)
        rest(screen.getByText('字'))
        expect(screen.queryByRole('tooltip')).toBeNull()
        expect(b.getAttribute('title')).toBe('挂起')
        rest(screen.getByText('随便一句话')); expect(screen.queryByRole('tooltip')).toBeNull()
        rest(b); fireEvent.pointerDown(b); expect(screen.queryByRole('tooltip')).toBeNull()
    })
    it('nothing on touch', () => {
        vi.useFakeTimers()
        render(<div className="m-app"><button aria-label="归档" title="归档"><i /></button><Tips /></div>)
        rest(screen.getByRole('button'), 900, 'touch')
        expect(screen.queryByRole('tooltip')).toBeNull()
        rest(screen.getByRole('button'), 900)
        expect(screen.getByRole('tooltip')).toBeTruthy()
    })
    it('the longest key wins, and a word that only begins alike gets none', () => {
        expect(hintOf('取消挂起，明天 08:00 回来')).toBe('现在就拿回列表')
        expect(hintOf('「X」另开一件')).toBeNull()
        expect(hintOf('要你定 3')).toBe('等你做决定的')
        expect(hintOf('交给店面设计师了')).toBeNull()
        expect(hintOf('晨报，开着')).toBe('到时间就做。点一下关掉')
    })
})
