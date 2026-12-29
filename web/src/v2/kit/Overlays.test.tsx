import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { Menu } from './Overlays'

let height = 300, resized: () => void = () => {}
function Host() {
    const btn = useRef<HTMLButtonElement>(null)
    return <><button ref={btn}>交给</button><Menu trigger={btn} label="交给" onClose={() => {}}>内容</Menu></>
}
/** jsdom has no layout: the trigger sits at `top`, the menu is as tall as `height`. */
function open(top: number) {
    vi.stubGlobal('innerHeight', 800); vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('ResizeObserver', class { constructor(f: () => void) { resized = f } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240)
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 180, top, bottom: top + 44, width: 80, height: 44, x: 100, y: top, toJSON: () => ({}) })
    render(<Host />)
    return screen.getByLabelText('交给')
}
const grow = (h: number) => act(() => { height = h; resized() })

describe('Menu stays at its trigger', () => {
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); height = 300 })

    it('opened upwards, its bottom edge stays 4 above the trigger when the list gets shorter or longer', () => {
        const menu = open(700)
        expect(menu.style.bottom).toBe('104px') // 800 - 700 + 4
        expect(menu.style.top).toBe('')
        grow(80); expect(menu.style.bottom).toBe('104px')
        grow(400); expect(menu.style.bottom).toBe('104px')
    })

    it('opened downwards, it goes back under the trigger after it was pushed up', () => {
        const menu = open(100)
        expect(menu.style.top).toBe('148px')
        grow(700); expect(menu.style.top).toBe('84px') // 800 - 700 - 16
        grow(80); expect(menu.style.top).toBe('148px')
    })
})

describe('Menu on the home screen of a phone', () => {
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); height = 300; document.querySelector('.m-app')?.remove() })
    it('a tall one stops under the clock, where the page starts', () => {
        const page = document.createElement('div')
        page.className = 'm-app'; page.style.paddingTop = '62px'; document.body.append(page)
        height = 740
        expect(open(100).style.top).toBe('78px') // 62 + 16, not 800 - 740 - 16
    })
})

describe('Menu when the page moves under it', () => {
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
    const moved = (touch: boolean) => {
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: touch && q.includes('coarse'), addEventListener() {}, removeEventListener() {} }))
        const onClose = vi.fn()
        function One() { const btn = useRef<HTMLButtonElement>(null); return <><textarea aria-label="框" /><button ref={btn}>模型</button><Menu trigger={btn} label="模型" onClose={onClose}>内容</Menu></> }
        const r = render(<One />)
        act(() => { window.dispatchEvent(new Event('resize')); document.dispatchEvent(new Event('scroll')) })
        return { onClose, r }
    }
    it('with a mouse it closes', () => { expect(moved(false).onClose).toHaveBeenCalled() })
    it('on a phone that is the keyboard going away: it stays, and a touch outside still closes it', () => {
        const { onClose } = moved(true); expect(onClose).not.toHaveBeenCalled()
        act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) }); expect(onClose).toHaveBeenCalledTimes(1)
    })
})
