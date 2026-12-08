import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGlassRenderer, getGlassDebugState, glassPixelRatio, exposeGlassDebug, MAX_GLASS_TEXTURES, SOFTWARE_PIXEL_BUDGET, GLASS_FRAGMENT_SHADER, GLASS_LOOK_DARK, GLASS_LOOK_LIGHT, glassLookFor } from './glassRenderer'

type Call = { name: string; args: unknown[] }

/** Minimal WebGL stand-in: records calls; options switch on failures. */
function fakeGL(opts: { compileOk?: boolean; renderer?: string } = {}) {
    const calls: Call[] = []
    let lost = false
    let texId = 0
    const constants = {
        VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4, ARRAY_BUFFER: 5, STATIC_DRAW: 6,
        FLOAT: 7, TEXTURE_2D: 8, TEXTURE_WRAP_S: 9, TEXTURE_WRAP_T: 10, CLAMP_TO_EDGE: 11, TEXTURE_MIN_FILTER: 12,
        TEXTURE_MAG_FILTER: 13, LINEAR: 14, RGBA: 15, UNSIGNED_BYTE: 16, TEXTURE0: 17, TEXTURE1: 18, TRIANGLES: 19, RENDERER: 20
    }
    const record = (name: string, ret?: unknown) => (...args: unknown[]) => { calls.push({ name, args }); return ret }
    const gl = {
        ...constants,
        calls,
        lose() { lost = true },
        isContextLost: () => lost,
        getParameter: (p: number) => (p === constants.RENDERER ? (opts.renderer ?? 'Apple GPU') : null),
        getExtension: () => null,
        createShader: record('createShader', {}),
        shaderSource: record('shaderSource'),
        compileShader: record('compileShader'),
        getShaderParameter: () => opts.compileOk ?? true,
        getShaderInfoLog: () => 'bad shader',
        deleteShader: record('deleteShader'),
        createProgram: record('createProgram', {}),
        attachShader: record('attachShader'),
        linkProgram: record('linkProgram'),
        getProgramParameter: () => true,
        getProgramInfoLog: () => '',
        useProgram: record('useProgram'),
        createBuffer: record('createBuffer', {}),
        bindBuffer: record('bindBuffer'),
        bufferData: record('bufferData'),
        getAttribLocation: () => 0,
        enableVertexAttribArray: record('enableVertexAttribArray'),
        vertexAttribPointer: record('vertexAttribPointer'),
        getUniformLocation: (_p: unknown, name: string) => ({ name }),
        uniform1i: record('uniform1i'),
        uniform1f: record('uniform1f'),
        uniform3f: record('uniform3f'),
        createTexture: (...args: unknown[]) => { calls.push({ name: 'createTexture', args }); return { id: ++texId } },
        deleteTexture: record('deleteTexture'),
        bindTexture: record('bindTexture'),
        texParameteri: record('texParameteri'),
        texImage2D: record('texImage2D'),
        activeTexture: record('activeTexture'),
        drawArrays: record('drawArrays'),
        viewport: record('viewport'),
        deleteProgram: record('deleteProgram')
    }
    return gl
}

function canvasWith(gl: unknown | (() => unknown)) {
    const canvas = document.createElement('canvas')
    canvas.getContext = vi.fn((kind: string) => {
        if (kind !== 'webgl2' && kind !== 'webgl' && kind !== 'experimental-webgl') return null
        return typeof gl === 'function' ? (gl as () => unknown)() : gl
    }) as unknown as HTMLCanvasElement['getContext']
    return canvas
}

const page = () => document.createElement('canvas')
const count = (gl: ReturnType<typeof fakeGL>, name: string) => gl.calls.filter((c) => c.name === name).length
const flush = () => new Promise<void>((r) => queueMicrotask(r))

afterEach(() => vi.restoreAllMocks())

describe('texture slots', () => {
    it('never creates more than 3 textures while paging through many pages', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        const pages = Array.from({ length: 10 }, page)
        for (let i = 0; i < pages.length; i++) {
            expect(r.setTextures(pages[i - 1] ?? null, pages[i], pages[i + 1] ?? null)).toBe(true)
            expect(r.render(0.4, 0.8)).toBe(true)
        }
        expect(r.textureCount()).toBeLessThanOrEqual(MAX_GLASS_TEXTURES)
        expect(count(gl, 'createTexture')).toBe(3)
    })

    it('a page turn uploads only the new neighbour', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        const [a, b, c, d] = [page(), page(), page(), page()]
        r.setTextures(a, b, c)
        expect(count(gl, 'texImage2D')).toBe(3)
        r.setTextures(b, c, d)
        expect(count(gl, 'texImage2D')).toBe(4)
        r.setTextures(b, c, d)
        expect(count(gl, 'texImage2D')).toBe(4)
        r.setTextures(b, c, d, { reupload: true })
        expect(count(gl, 'texImage2D')).toBe(7)
    })

    it('first and last page: missing neighbours take no slot', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(null, page(), null)
        expect(r.textureCount()).toBe(1)
        expect(r.render(0.3, 1)).toBe(true) // overscroll past the last page
        expect(r.render(-0.3, 1)).toBe(true)
    })

    it('render needs a current page', () => {
        const r = createGlassRenderer(canvasWith(fakeGL()))
        expect(r.render(0, 0)).toBe(false)
    })

    it('glass is 0 at rest and faded near a page boundary', () => {
        const r = createGlassRenderer(canvasWith(fakeGL()))
        r.setTextures(page(), page(), page())
        r.render(0, 1)
        expect(r.glass()).toBe(0)
        r.render(0.5, 1)
        expect(r.glass()).toBeCloseTo(1)
        r.render(0.03, 1)
        expect(r.glass()).toBeGreaterThan(0)
        expect(r.glass()).toBeLessThan(0.5)
    })
})

describe('unavailable state', () => {
    it('getContext returning null: unavailable, callback once, no throw', async () => {
        const onUnavailable = vi.fn()
        const r = createGlassRenderer(canvasWith(null), { onUnavailable })
        expect(r.available).toBe(false)
        expect(r.unavailableReason()).toBe('no-context')
        expect(r.setTextures(null, page(), null)).toBe(false)
        expect(r.render(0.5, 1)).toBe(false)
        await flush()
        expect(onUnavailable).toHaveBeenCalledTimes(1)
        expect(onUnavailable).toHaveBeenCalledWith('no-context', undefined)
    })

    it('getContext throwing: unavailable, no throw', () => {
        const r = createGlassRenderer(canvasWith(() => { throw new Error('boom') }))
        expect(r.available).toBe(false)
        expect(r.unavailableReason()).toBe('no-context')
    })

    it('shader compile error: init-error', async () => {
        const onUnavailable = vi.fn()
        const r = createGlassRenderer(canvasWith(fakeGL({ compileOk: false })), { onUnavailable })
        expect(r.available).toBe(false)
        expect(r.unavailableReason()).toBe('init-error')
        await flush()
        expect(onUnavailable.mock.calls[0][0]).toBe('init-error')
    })

    it('webglcontextlost: unavailable, slots dropped; restore re-inits', async () => {
        const gl = fakeGL()
        const canvas = canvasWith(gl)
        const onUnavailable = vi.fn()
        const onRestored = vi.fn()
        const r = createGlassRenderer(canvas, { onUnavailable, onRestored })
        r.setTextures(page(), page(), page())
        const lost = new Event('webglcontextlost', { cancelable: true })
        canvas.dispatchEvent(lost)
        expect(lost.defaultPrevented).toBe(true)
        expect(r.available).toBe(false)
        expect(r.unavailableReason()).toBe('context-lost')
        expect(r.textureCount()).toBe(0)
        expect(r.render(0.5, 1)).toBe(false)
        canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
        await flush()
        expect(onUnavailable).toHaveBeenCalledTimes(1)

        canvas.dispatchEvent(new Event('webglcontextrestored'))
        await flush()
        expect(r.available).toBe(true)
        expect(onRestored).toHaveBeenCalledTimes(1)
        expect(r.setTextures(null, page(), page())).toBe(true)
    })

    it('a context lost without the event is caught at the next render', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(null, page(), page())
        gl.lose()
        expect(r.render(0.5, 1)).toBe(false)
        expect(r.unavailableReason()).toBe('context-lost')
    })

    it('a GL call throwing during render: render-error, no throw', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(null, page(), page())
        gl.drawArrays = () => { throw new Error('gpu reset') }
        expect(r.render(0.5, 1)).toBe(false)
        expect(r.unavailableReason()).toBe('render-error')
    })

    it('dispose frees textures and reports disposed', () => {
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(page(), page(), page())
        r.dispose()
        expect(count(gl, 'deleteTexture')).toBe(3)
        expect(r.available).toBe(false)
        expect(r.unavailableReason()).toBe('disposed')
    })
})

describe('pixel ratio and debug handle', () => {
    it('caps at 2 on a GPU, and keeps a software rasteriser under its pixel budget', () => {
        expect(glassPixelRatio(3, 390, 844, false)).toBe(2)
        expect(glassPixelRatio(2, 1280, 800, false)).toBe(2)
        expect(glassPixelRatio(NaN, 100, 100, false)).toBe(1)
        for (const [w, h] of [[808, 536], [390, 844]]) {
            const r = glassPixelRatio(2, w, h, true)
            expect(w * h * r * r).toBeLessThanOrEqual(SOFTWARE_PIXEL_BUDGET)
        }
        expect(glassPixelRatio(2, 2560, 1440, true)).toBe(0.75)
        expect(glassPixelRatio(1, 300, 300, true)).toBe(1)
    })

    it('resize uses the capped ratio for the drawing buffer', () => {
        const canvas = canvasWith(fakeGL({ renderer: 'Google SwiftShader' }))
        const r = createGlassRenderer(canvas, { devicePixelRatio: 2 })
        expect(r.resize(1280, 800)).toBe(0.75)
        expect(canvas.width).toBe(960)
        expect(r.resize(390, 844)).toBe(0.95)
        expect(canvas.height).toBe(Math.round(844 * 0.95))
    })

    it('debug state follows the last renderer', () => {
        const target: Record<string, unknown> = {}
        exposeGlassDebug(target)
        const r = createGlassRenderer(canvasWith(fakeGL()))
        r.setTextures(null, page(), page())
        r.render(0.5, 0.6)
        const read = target.__matemindGlass as typeof getGlassDebugState
        expect(read()).toMatchObject({ available: true, textureCount: 2 })
        expect(read().glass).toBeCloseTo(0.6)
        r.dispose()
        expect(read()).toMatchObject({ available: false, textureCount: 0 })
    })
})

describe('look per theme', () => {
    const lastUniform = (gl: ReturnType<typeof fakeGL>, name: string) =>
        gl.calls.filter((c) => (c.name === 'uniform1f' || c.name === 'uniform3f') && (c.args[0] as { name: string }).name === name).at(-1)?.args.slice(1)

    it('light look is the prototype: all factors 1, no glow, the old highlight and overscroll colours', () => {
        expect(GLASS_LOOK_LIGHT).toEqual({ refraction: 1, dispersion: 1, highlight: 1, highlightColor: [1, 0.99, 1], shadow: 1, glow: 0, background: [0.955, 0.96, 0.975] })
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(page(), page(), page())
        r.render(0.5, 1)
        expect(lastUniform(gl, 'uRefract')).toEqual([1])
        expect(lastUniform(gl, 'uGlow')).toEqual([0])
        expect(lastUniform(gl, 'uHiColor')).toEqual([1, 0.99, 1])
    })

    it('dark look is stronger and is used from the next frame', () => {
        expect(GLASS_LOOK_DARK.refraction).toBeGreaterThan(1)
        expect(GLASS_LOOK_DARK.dispersion).toBeGreaterThan(1)
        expect(GLASS_LOOK_DARK.highlight).toBeGreaterThan(1)
        expect(GLASS_LOOK_DARK.glow).toBe(1)
        const gl = fakeGL()
        const r = createGlassRenderer(canvasWith(gl))
        r.setTextures(page(), page(), page())
        r.setLook(GLASS_LOOK_DARK)
        r.render(0.5, 1)
        expect(lastUniform(gl, 'uDisperse')).toEqual([GLASS_LOOK_DARK.dispersion])
        expect(lastUniform(gl, 'uGlow')).toEqual([1])
        r.setLook(GLASS_LOOK_LIGHT)
        r.render(0.4, 1)
        expect(lastUniform(gl, 'uGlow')).toEqual([0])
    })

    it('every look uniform is declared in the shader', () => {
        for (const u of ['uRefract', 'uDisperse', 'uHighlight', 'uHiColor', 'uShadow', 'uGlow', 'uBg']) expect(GLASS_FRAGMENT_SHADER).toContain(`uniform ${u === 'uHiColor' || u === 'uBg' ? 'vec3' : 'float'} ${u};`)
        expect(/^[\x00-\x7f]*$/.test(GLASS_FRAGMENT_SHADER)).toBe(true)
    })

    it('dark look takes the page colour for the overscroll background', () => {
        expect(glassLookFor('dark', 'rgb(18, 18, 20)').background).toEqual([18 / 255, 18 / 255, 20 / 255])
        expect(glassLookFor('dark', 'transparent')).toBe(GLASS_LOOK_DARK)
        expect(glassLookFor('light', 'rgb(0, 0, 0)')).toBe(GLASS_LOOK_LIGHT)
    })
})
