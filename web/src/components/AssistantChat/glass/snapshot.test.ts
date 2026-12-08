import { afterEach, describe, expect, it, vi } from 'vitest'
import { drawBlurredPlaceholder, readableFrameDocument, resetSnapshotProbe, snapshotSection } from './snapshot'

/** Canvas 2D stand-in that records fill calls. */
function fake2d(opts: { taint?: boolean } = {}) {
    const fills: string[] = []
    const ctx = {
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
        textBaseline: 'alphabetic',
        filter: 'none',
        scale: vi.fn(), save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn(),
        moveTo: vi.fn(), arcTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn(), translate: vi.fn(),
        drawImage: vi.fn(), fillText: vi.fn(),
        fillRect(..._a: number[]) { fills.push(String(this.fillStyle)) },
        getImageData() {
            if (opts.taint) throw new DOMException('tainted', 'SecurityError')
            return { data: new Uint8ClampedArray(4) }
        }
    }
    return { ctx, fills }
}

function section(html: string): HTMLElement {
    const el = document.createElement('section')
    el.innerHTML = html
    document.body.appendChild(el)
    return el
}

afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
    resetSnapshotProbe()
})

describe('snapshotSection failure branches', () => {
    it('returns null when the 2d context is missing', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
        expect(await snapshotSection(section('<p>hi</p>'), { painterOnly: true })).toBeNull()
    })

    it('returns null when drawing throws', async () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => { throw new Error('boom') })
        expect(await snapshotSection(section('<p>hi</p>'))).toBeNull()
    })

    it('returns null when the result canvas is tainted', async () => {
        const { ctx } = fake2d({ taint: true })
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
        expect(await snapshotSection(section('<p>hi</p>'), { painterOnly: true })).toBeNull()
    })

    it('painter path succeeds with a working 2d context', async () => {
        const { ctx } = fake2d()
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
        const result = await snapshotSection(section('<p>hi</p>'), { painterOnly: true, width: 100, height: 80, pixelRatio: 2 })
        expect(result?.method).toBe('painter')
        expect(result?.canvas.width).toBe(200)
        expect(result?.canvas.height).toBe(160)
    })

    it('foreignObject probe failing (image never loads in jsdom) falls back to the painter', async () => {
        const { ctx } = fake2d()
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
        // jsdom does not load images: make it fail fast instead of hanging.
        const desc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src')!
        vi.spyOn(HTMLImageElement.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement, v: string) {
            desc.set!.call(this, v)
            queueMicrotask(() => this.onerror?.(new Event('error')))
        })
        const result = await snapshotSection(section('<p>hi</p>'), { width: 10, height: 10 })
        expect(result?.method).toBe('painter')
    })
})

describe('frames', () => {
    it('a sandboxed frame without allow-same-origin is not readable', () => {
        const el = section('<iframe sandbox="allow-scripts allow-popups" srcdoc="<p>x</p>"></iframe>')
        expect(readableFrameDocument(el.querySelector('iframe')!)).toBeNull()
    })

    it('a frame whose contentDocument throws is not readable', () => {
        const el = section('<iframe></iframe>')
        const frame = el.querySelector('iframe')!
        Object.defineProperty(frame, 'contentDocument', { get() { throw new DOMException('cross-origin', 'SecurityError') } })
        expect(readableFrameDocument(frame)).toBeNull()
    })

    it('a same-origin frame is readable', () => {
        const el = section('<iframe></iframe>')
        expect(readableFrameDocument(el.querySelector('iframe')!)).not.toBeNull()
    })

    it('the placeholder is page-coloured, never white on a dark page', () => {
        const { ctx, fills } = fake2d()
        drawBlurredPlaceholder(ctx as unknown as CanvasRenderingContext2D, 0, 0, 300, 200, 'rgb(20, 20, 24)')
        expect(fills[0]).toBe('rgb(20, 20, 24)')
        expect(fills.some((f) => f.startsWith('rgba(255,255,255'))).toBe(true) // light bars on dark
        expect(fills.at(-1)).toMatch(/^rgba\(30,30,36/)
    })

    it('a transparent page colour gives a white base, then grey bars and a veil', () => {
        const { ctx, fills } = fake2d()
        drawBlurredPlaceholder(ctx as unknown as CanvasRenderingContext2D, 0, 0, 300, 200, 'transparent')
        expect(fills[0]).toBe('#ffffff')
        expect(fills.length).toBeGreaterThan(3)
    })
})
