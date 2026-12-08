import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGlassFlip, pictureWindow, splitPosition, type GlassFlipStrip } from './glassFlip'

function makeStrip(index = 0): GlassFlipStrip & { translates: number[] } {
    const strip = {
        width: 400,
        activeIndex: index,
        allowTouchMove: true,
        translates: [] as number[],
        setTransition: () => {},
        setTranslate: (x: number) => { strip.translates.push(x) },
        slideTo: (i: number) => { strip.activeIndex = i; strip.translates.push(-i * 400) },
    }
    return strip
}

function makeHost(): HTMLElement {
    const host = document.createElement('div')
    Object.defineProperty(host, 'clientWidth', { value: 400 })
    Object.defineProperty(host, 'clientHeight', { value: 700 })
    document.body.appendChild(host)
    return host
}

/** jsdom has no WebGL: the controller must fall back to the plain sliding strip. */
describe('glassFlip without WebGL', () => {
    afterEach(() => {
        vi.useRealTimers()
        document.body.innerHTML = ''
    })

    it('splits a position into the page below and the offset', () => {
        expect(splitPosition(2.25, 5)).toEqual({ base: 2, offset: 0.25 })
        expect(splitPosition(3, 5)).toEqual({ base: 3, offset: 0 })
        expect(splitPosition(-0.1, 5)).toEqual({ base: 0, offset: -0.1 })
        expect(splitPosition(4.2, 5).base).toBe(4)
        expect(splitPosition(4.2, 5).offset).toBeCloseTo(0.2)
    })

    it('takes the touches from the strip, adds one hidden canvas, and cleans up', () => {
        const host = makeHost()
        const strip = makeStrip(2)
        const flip = createGlassFlip({ host, strip, count: 5, sectionOf: () => null, onTarget: () => {}, debugName: null })
        expect(strip.allowTouchMove).toBe(false)
        const canvases = host.querySelectorAll('canvas')
        expect(canvases).toHaveLength(1)
        expect((canvases[0] as HTMLCanvasElement).style.opacity).toBe('0')
        expect(flip.debug()).toMatchObject({ available: false, textureCount: 0, position: 2, settled: true })
        flip.dispose()
        expect(host.querySelector('canvas')).toBeNull()
        expect(strip.allowTouchMove).toBe(true)
    })

    it('a key flip slides the strip to a whole page, follows the target, never shows the canvas', async () => {
        const host = makeHost()
        const strip = makeStrip(0)
        const targets: number[] = []
        const flip = createGlassFlip({ host, strip, count: 5, sectionOf: () => null, onTarget: (i) => targets.push(i), debugName: '__glassTest' })
        expect(typeof (window as unknown as Record<string, unknown>).__glassTest).toBe('function')
        flip.key(1)
        flip.key(1)
        await new Promise((r) => setTimeout(r, 1200))
        const d = flip.debug()
        expect(d.position).toBe(2)
        expect(d.settled).toBe(true)
        expect(d.glass).toBe(0)
        expect(d.canvasVisible).toBe(false)
        expect(targets.at(-1)).toBe(2)
        expect(strip.activeIndex).toBe(2)
        expect(strip.translates.at(-1)).toBe(-800)
        flip.dispose()
        expect((window as unknown as Record<string, unknown>).__glassTest).toBeUndefined()
    })

    it('a jump stands on the page at once', () => {
        const host = makeHost()
        const strip = makeStrip(0)
        const flip = createGlassFlip({ host, strip, count: 5, sectionOf: () => null, onTarget: () => {}, debugName: null })
        flip.goTo(4, false)
        expect(flip.debug()).toMatchObject({ position: 4, settled: true })
        expect(strip.activeIndex).toBe(4)
        flip.dispose()
    })
})

describe('pictureWindow', () => {
    it('at rest: the page and both neighbours, inside the ends', () => {
        expect(pictureWindow(3, 3, true, 10).sort()).toEqual([2, 3, 4])
        expect(pictureWindow(0, 0, true, 10).sort()).toEqual([0, 1])
        expect(pictureWindow(9, 9, true, 10).sort()).toEqual([8, 9])
    })

    it('in motion: the two pages drawn and the next one in the direction of travel', () => {
        expect(pictureWindow(4.6, 2, false, 10).sort()).toEqual([3, 4, 5])
        expect(pictureWindow(4.2, 6, false, 10).sort()).toEqual([4, 5, 6])
        expect(pictureWindow(8.5, 9, false, 10).sort()).toEqual([8, 9])
    })
})

/* ---- with a WebGL stand-in and pictures that resolve at once */

const snapshotCalls: number[] = []
vi.mock('@/components/AssistantChat/glass/snapshot', async (importOriginal) => {
    const real = await importOriginal<typeof import('./snapshot')>()
    return {
        ...real,
        snapshotSection: vi.fn(async (el: HTMLElement) => {
            snapshotCalls.push(Number(el.dataset.turnIndex))
            return { canvas: document.createElement('canvas'), method: 'foreign-object', blurredFrames: 0 }
        }),
    }
})

function fakeWebGL() {
    const uniforms: Record<string, unknown[]> = {}
    let tex = 0
    const noop = () => {}
    return {
        uniforms,
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, TEXTURE_2D: 8, TEXTURE0: 17, TEXTURE1: 18, RENDERER: 20,
        isContextLost: () => false,
        getParameter: () => 'Apple GPU',
        getExtension: () => null,
        createShader: () => ({}), shaderSource: noop, compileShader: noop, getShaderParameter: () => true, getShaderInfoLog: () => '', deleteShader: noop,
        createProgram: () => ({}), attachShader: noop, linkProgram: noop, getProgramParameter: () => true, getProgramInfoLog: () => '', useProgram: noop, deleteProgram: noop,
        createBuffer: () => ({}), bindBuffer: noop, bufferData: noop, getAttribLocation: () => 0, enableVertexAttribArray: noop, vertexAttribPointer: noop,
        getUniformLocation: (_p: unknown, name: string) => ({ name }),
        uniform1i: noop,
        uniform1f: (u: { name: string }, v: number) => { uniforms[u.name] = [v] },
        uniform3f: (u: { name: string }, ...v: number[]) => { uniforms[u.name] = v },
        createTexture: () => ({ id: ++tex }), deleteTexture: noop, bindTexture: noop, texParameteri: noop, texImage2D: noop, activeTexture: noop,
        drawArrays: noop, viewport: noop,
    }
}

function makeSections(host: HTMLElement, count: number) {
    const sections: HTMLElement[] = []
    for (let i = 0; i < count; i++) {
        const s = document.createElement('section')
        s.dataset.turnIndex = String(i)
        s.dataset.turnId = `t${i}`
        s.appendChild(document.createElement('p'))
        let scrollHeight = 700
        Object.defineProperty(s, 'clientWidth', { value: 400 })
        Object.defineProperty(s, 'clientHeight', { value: 700 })
        Object.defineProperty(s, 'scrollHeight', { get: () => scrollHeight })
        ;(s as HTMLElement & { grow: () => void }).grow = () => { scrollHeight += 50 }
        host.appendChild(s)
        sections.push(s)
    }
    return sections as (HTMLElement & { grow: () => void })[]
}

const frames = (n: number) => new Promise<void>((resolve) => {
    let left = n
    const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step))
    requestAnimationFrame(step)
})

describe('glassFlip with WebGL', () => {
    let gl: ReturnType<typeof fakeWebGL>
    beforeEach(() => {
        gl = fakeWebGL()
        snapshotCalls.length = 0
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
            return kind === 'webgl2' ? (gl as unknown as WebGL2RenderingContext) : null
        } as unknown as HTMLCanvasElement['getContext'])
    })
    afterEach(() => {
        vi.restoreAllMocks()
        document.body.innerHTML = ''
        document.documentElement.removeAttribute('data-theme')
    })

    async function ready(start = 2) {
        const host = makeHost()
        const sections = makeSections(host, 5)
        const strip = makeStrip(start)
        const flip = createGlassFlip({ host, strip, count: 5, sectionOf: (i) => sections[i] ?? null, onTarget: () => {}, debugName: null })
        await new Promise((r) => setTimeout(r, 400)) // prefetch delay + idle
        await frames(2)
        return { host, sections, strip, flip }
    }

    it('takes pictures of the page and its neighbours at rest, at most 3 textures', async () => {
        const { flip } = await ready()
        const d = flip.debug()
        expect(d.available).toBe(true)
        expect(d.pictures).toEqual([1, 2, 3])
        expect(d.textureCount).toBeLessThanOrEqual(3)
        flip.dispose()
    })

    it('a page that changed since its picture still slides with glass (stale-while-revalidate), then is taken again at rest', async () => {
        const { sections, flip } = await ready()
        sections[2].grow()
        sections[3].grow()
        const before = snapshotCalls.length
        let sawGlass = false
        flip.key(1)
        for (let i = 0; i < 40 && !flip.debug().settled; i++) {
            await frames(1)
            const d = flip.debug()
            if (d.mode === 'glass' && d.canvasVisible) sawGlass = true
        }
        expect(sawGlass).toBe(true)
        expect(flip.debug().missedFrames).toBe(0)
        await new Promise((r) => setTimeout(r, 1300))
        await frames(2)
        expect(snapshotCalls.length).toBeGreaterThan(before)
        expect(flip.debug().pictures).toEqual([2, 3, 4])
        flip.dispose()
    })

    it('a page with no picture yet: the DOM shows, the glass mode stays, and the picture is taken during the motion', async () => {
        const { flip } = await ready(1)
        // Glide two pages: page 3 has no picture when the motion starts.
        flip.goTo(3, true)
        for (let i = 0; i < 60 && !flip.debug().settled; i++) {
            await frames(1)
            expect(flip.debug().mode === 'dom').toBe(false)
        }
        expect(snapshotCalls).toContain(3)
        expect(flip.debug().framesDrawn).toBeGreaterThan(0)
        flip.dispose()
    })

    it('follows the page theme: the dark look on data-theme=dark, pictures taken again', async () => {
        const { flip } = await ready()
        expect(flip.debug().theme).toBe('light')
        flip.key(1)
        await frames(3)
        expect(gl.uniforms.uGlow).toEqual([0])
        await new Promise((r) => setTimeout(r, 1300))
        document.documentElement.setAttribute('data-theme', 'dark')
        await Promise.resolve()
        expect(flip.debug().theme).toBe('dark')
        expect(flip.debug().pictures).toEqual([])
        await new Promise((r) => setTimeout(r, 400))
        await frames(2)
        expect(flip.debug().pictures.length).toBeGreaterThan(0)
        flip.key(1)
        await frames(3)
        expect(gl.uniforms.uGlow).toEqual([1])
        expect(gl.uniforms.uDisperse?.[0]).toBeGreaterThan(1)
        flip.dispose()
    })
})
