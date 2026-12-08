/**
 * Takes a picture of the visible part of a page (a scrolling <section>) for the glass renderer.
 * No dependencies and nothing fetched from outside.
 *
 * Two ways to draw, tried in this order:
 * 1. SVG foreignObject: a styled clone of the DOM drawn as an image. Close to the real page. Safari (and some
 *    WebViews) taint a canvas that draws such an image; a one-time probe finds that, and then path 2 is used.
 * 2. Painter: walks the DOM and draws backgrounds, borders, images and text lines with canvas 2D. Coarser
 *    (no shadows, gradients or transforms), but never taints the canvas.
 *
 * Iframes: a same-origin frame (readable contentDocument) is painted with path 2. A cross-origin or sandboxed
 * frame (the reply frame has no allow-same-origin) gets a blurred placeholder: soft bars on the page colour,
 * never white and never a hole.
 *
 * Any failure gives null; the caller then uses the plain sliding pager.
 */

export interface SnapshotOptions {
    /** Device pixels per CSS pixel; use renderer.pixelRatio(). Default 1. */
    pixelRatio?: number
    /** Size of the picture in CSS pixels. Default: the element's client size. */
    width?: number
    height?: number
    /** Colour under everything. Default: the first non-transparent background up the tree, else white. */
    background?: string
    /** Skip path 1 (tests, or a caller that knows the browser taints). */
    painterOnly?: boolean
    /**
     * Awaited before each heavy step (cloning the page, painting its frames). A caller in the middle of an
     * animation resolves it in idle time, so the steps fall between frames.
     */
    waitIdle?: () => Promise<void>
}

export type SnapshotMethod = 'foreign-object' | 'painter'

export interface SnapshotResult {
    canvas: HTMLCanvasElement
    method: SnapshotMethod
    /** Frames that could not be read and were drawn as a blurred placeholder. */
    blurredFrames: number
}

const MAX_NODES = 6000

function isTransparent(color: string): boolean {
    return !color || color === 'transparent' || /rgba\([^)]*,\s*0\s*\)$/.test(color)
}

/** Background colour the element sits on. */
export function effectiveBackground(el: Element): string {
    let node: Element | null = el
    while (node) {
        const view = node.ownerDocument.defaultView
        const bg = view ? view.getComputedStyle(node).backgroundColor : ''
        if (!isTransparent(bg)) return bg
        node = node.parentElement
    }
    return '#ffffff'
}

function makeCanvas(doc: Document, w: number, h: number, ratio: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const canvas = doc.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * ratio))
    canvas.height = Math.max(1, Math.round(h * ratio))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2d context unavailable')
    ctx.scale(ratio, ratio)
    return { canvas, ctx }
}

/** True when reading pixels back works, so WebGL can upload the canvas. */
export function isCanvasReadable(canvas: HTMLCanvasElement): boolean {
    try {
        const ctx = canvas.getContext('2d')
        if (!ctx) return false
        ctx.getImageData(0, 0, 1, 1)
        return true
    } catch {
        return false
    }
}

const IMAGE_TIMEOUT_MS = 1500

/** Loads an image; rejects on error or after 1.5 s (an SVG image that never fires must not stall a page turn). */
function loadImage(src: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image()
        const timer = setTimeout(() => reject(new Error('image load timed out')), IMAGE_TIMEOUT_MS)
        img.decoding = 'async'
        img.onload = () => { clearTimeout(timer); resolve(img) }
        img.onerror = () => { clearTimeout(timer); reject(new Error('image load failed')) }
        img.src = src
    })
}

function svgDataUrl(markup: string, w: number, h: number): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="100%" height="100%">${markup}</foreignObject></svg>`
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

let foreignObjectProbe: Promise<boolean> | null = null

/** One-time check: can this browser draw an SVG foreignObject image without tainting the canvas? */
export function canUseForeignObject(): Promise<boolean> {
    if (!foreignObjectProbe) {
        foreignObjectProbe = (async () => {
            try {
                if (typeof document === 'undefined' || typeof XMLSerializer === 'undefined') return false
                const img = await loadImage(svgDataUrl('<div xmlns="http://www.w3.org/1999/xhtml" style="width:4px;height:4px;background:#f00"></div>', 4, 4))
                const { canvas, ctx } = makeCanvas(document, 4, 4, 1)
                ctx.drawImage(img, 0, 0)
                const px = ctx.getImageData(1, 1, 1, 1).data
                // Some engines draw nothing instead of tainting; treat that as "no" too.
                return px[0] > 200 && px[3] > 200 && canvas.width === 4
            } catch {
                return false
            }
        })()
    }
    return foreignObjectProbe
}

/** Test hook: forget the probe result. */
export function resetSnapshotProbe(): void {
    foreignObjectProbe = null
}

// ---------------------------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------------------------

/** The frame's document when this page may read it; null for cross-origin or sandboxed frames. */
export function readableFrameDocument(frame: HTMLIFrameElement): Document | null {
    try {
        const sandbox = frame.getAttribute('sandbox')
        if (sandbox !== null && !/(^|\s)allow-same-origin(\s|$)/.test(sandbox)) return null
        const doc = frame.contentDocument
        if (!doc || !doc.documentElement) return null
        // Touching the body throws for cross-origin frames in some engines.
        void doc.body?.childElementCount
        return doc
    } catch {
        return null
    }
}

/** Soft placeholder for a frame we cannot read: page colour with blurred grey bars, so the glass has texture. */
export function drawBlurredPlaceholder(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, background: string): void {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.fillStyle = isTransparent(background) ? '#ffffff' : background
    ctx.fillRect(x, y, w, h)
    const dark = isDarkColor(ctx.fillStyle as string)
    const bar = dark ? 'rgba(255,255,255,0.10)' : 'rgba(20,24,40,0.08)'
    const supportsFilter = typeof ctx.filter === 'string'
    if (supportsFilter) ctx.filter = 'blur(6px)'
    ctx.fillStyle = bar
    const pad = Math.min(24, w * 0.06)
    let cy = y + pad
    let i = 0
    while (cy < y + h - pad) {
        const lineW = (w - pad * 2) * (i % 4 === 3 ? 0.55 : i % 5 === 0 ? 0.4 : 0.92)
        const lineH = i % 5 === 0 ? 18 : 11
        ctx.fillRect(x + pad, cy, lineW, lineH)
        cy += lineH + (i % 5 === 4 ? 26 : 12)
        i++
    }
    if (supportsFilter) ctx.filter = 'none'
    // A light veil so the placeholder reads as "blurred", even where ctx.filter is missing (older Safari).
    ctx.fillStyle = dark ? 'rgba(30,30,36,0.25)' : 'rgba(245,246,250,0.35)'
    ctx.fillRect(x, y, w, h)
    ctx.restore()
}

function isDarkColor(color: string): boolean {
    const m = /^#([0-9a-f]{6})$/i.exec(color)
    let r = 255, g = 255, b = 255
    if (m) {
        const n = parseInt(m[1], 16)
        r = n >> 16; g = (n >> 8) & 255; b = n & 255
    } else {
        const p = /rgba?\(([^)]+)\)/.exec(color)
        if (p) [r, g, b] = p[1].split(',').map((v) => parseFloat(v))
    }
    return 0.299 * r + 0.587 * g + 0.114 * b < 110
}

// ---------------------------------------------------------------------------------------------
// Painter (path 2)
// ---------------------------------------------------------------------------------------------

function sameOriginImage(img: HTMLImageElement): boolean {
    try {
        const src = img.currentSrc || img.src
        if (!src) return false
        if (src.startsWith('data:') || src.startsWith('blob:')) return true
        const url = new URL(src, img.ownerDocument.baseURI)
        return url.origin === img.ownerDocument.defaultView?.location.origin || img.crossOrigin !== null
    } catch {
        return false
    }
}

function fontOf(cs: CSSStyleDeclaration): string {
    return `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2))
    ctx.beginPath()
    ctx.moveTo(x + rr, y)
    ctx.arcTo(x + w, y, x + w, y + h, rr)
    ctx.arcTo(x + w, y + h, x, y + h, rr)
    ctx.arcTo(x, y + h, x, y, rr)
    ctx.arcTo(x, y, x + w, y, rr)
    ctx.closePath()
}

interface PaintContext {
    ctx: CanvasRenderingContext2D
    /** Viewport origin of the picture, in the element's own document coordinates. */
    originX: number
    originY: number
    width: number
    height: number
    background: string
    blurred: number
    nodes: number
    depth: number
}

function visible(pc: PaintContext, r: { left: number; top: number; right: number; bottom: number }): boolean {
    return r.right > pc.originX && r.left < pc.originX + pc.width && r.bottom > pc.originY && r.top < pc.originY + pc.height
}

function paintText(pc: PaintContext, node: Text, cs: CSSStyleDeclaration): void {
    const text = node.data
    if (!text.trim()) return
    const doc = node.ownerDocument
    const range = doc.createRange()
    range.selectNodeContents(node)
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0)
    if (!rects.length || !rects.some((r) => visible(pc, r))) return
    const { ctx } = pc
    ctx.font = fontOf(cs)
    ctx.fillStyle = cs.color
    ctx.textBaseline = 'alphabetic'
    const drawLine = (s: string, r: DOMRect) => {
        if (!s.trim() || !visible(pc, r)) return
        // Baseline: approximate from the line box; fonts sit ~80% down the box.
        const size = parseFloat(cs.fontSize) || 16
        const baseline = r.top + (r.height + size * 0.72) / 2
        ctx.fillText(s, r.left - pc.originX, baseline - pc.originY)
    }
    // One box per line (a line split in parts, e.g. by bidi text, joins into one).
    const lines: DOMRect[] = []
    for (const r of rects) {
        const last = lines[lines.length - 1]
        if (last && Math.abs(r.top - last.top) <= Math.max(2, r.height / 2)) {
            const left = Math.min(last.left, r.left)
            lines[lines.length - 1] = new DOMRect(left, last.top, Math.max(last.right, r.right) - left, Math.max(last.height, r.height))
        } else lines.push(r)
    }
    if (lines.length === 1) {
        drawLine(text, lines[0])
        return
    }
    // Wrapped text: where each line starts. Character tops grow with the offset, so a binary search finds the
    // first character of a line in a few layout reads (one per character was most of the picture time).
    const topAt = (i: number): number => {
        for (let k = i; k < Math.min(text.length, i + 4); k++) {
            range.setStart(node, k)
            range.setEnd(node, k + 1)
            const r = range.getBoundingClientRect()
            if (r.width !== 0 || r.height !== 0) return r.top
        }
        return Infinity
    }
    const starts: number[] = [0]
    const startOf = (line: number): number => {
        if (line >= lines.length) return text.length
        for (let li = starts.length; li <= line; li++) {
            const threshold = lines[li].top - Math.max(2, lines[li].height / 2)
            let lo = starts[li - 1] + 1
            let hi = text.length
            while (lo < hi) {
                const mid = (lo + hi) >> 1
                if (topAt(mid) >= threshold) hi = mid
                else lo = mid + 1
            }
            starts.push(lo)
        }
        return starts[line]
    }
    const bottom = pc.originY + pc.height
    for (let li = 0; li < lines.length; li++) {
        if (lines[li].top >= bottom) break
        if (!visible(pc, lines[li])) continue
        drawLine(text.slice(startOf(li), startOf(li + 1)), lines[li])
    }
}

function paintElement(pc: PaintContext, el: Element): void {
    if (++pc.nodes > MAX_NODES) return
    const view = el.ownerDocument.defaultView
    if (!view) return
    const cs = view.getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return
    const r = el.getBoundingClientRect()
    const { ctx } = pc
    const x = r.left - pc.originX
    const y = r.top - pc.originY
    const onScreen = visible(pc, r)

    if (onScreen && r.width > 0 && r.height > 0) {
        const opacity = parseFloat(cs.opacity)
        ctx.save()
        if (opacity < 1) ctx.globalAlpha *= opacity
        const radius = parseFloat(cs.borderTopLeftRadius) || 0
        if (!isTransparent(cs.backgroundColor)) {
            ctx.fillStyle = cs.backgroundColor
            roundRectPath(ctx, x, y, r.width, r.height, radius)
            ctx.fill()
        }
        const bw = parseFloat(cs.borderTopWidth) || 0
        if (bw > 0 && cs.borderTopStyle !== 'none' && !isTransparent(cs.borderTopColor)) {
            ctx.strokeStyle = cs.borderTopColor
            ctx.lineWidth = bw
            roundRectPath(ctx, x + bw / 2, y + bw / 2, r.width - bw, r.height - bw, radius)
            ctx.stroke()
        }
        const tag = el.tagName
        if (tag === 'IMG') {
            const img = el as HTMLImageElement
            if (img.complete && img.naturalWidth > 0 && sameOriginImage(img)) {
                try { ctx.drawImage(img, x, y, r.width, r.height) } catch { /* skip */ }
            } else {
                ctx.fillStyle = 'rgba(127,127,127,0.12)'
                ctx.fillRect(x, y, r.width, r.height)
            }
        } else if (tag === 'CANVAS') {
            try {
                const c = el as HTMLCanvasElement
                if (c.width > 0 && c.height > 0 && isCanvasReadable(c)) ctx.drawImage(c, x, y, r.width, r.height)
            } catch { /* skip */ }
        } else if (tag === 'SVG' || tag === 'svg') {
            // Inline icons: a faint mark keeps the layout readable without serialising SVG.
            ctx.fillStyle = isTransparent(cs.color) ? 'rgba(127,127,127,0.3)' : cs.color
            ctx.globalAlpha *= 0.35
            roundRectPath(ctx, x + r.width * 0.2, y + r.height * 0.2, r.width * 0.6, r.height * 0.6, 2)
            ctx.fill()
        } else if (tag === 'IFRAME') {
            paintFrame(pc, el as HTMLIFrameElement, r)
        }
        ctx.restore()
        if (tag === 'IMG' || tag === 'CANVAS' || tag === 'IFRAME' || tag === 'svg' || tag === 'SVG') return
    }

    // Children: also when this box is off screen, since overflowing children may be on screen.
    if (cs.overflow !== 'visible' && !onScreen) return
    ctx.save()
    if (cs.overflow !== 'visible' && r.width > 0 && r.height > 0) {
        ctx.beginPath()
        ctx.rect(x, y, r.width, r.height)
        ctx.clip()
    }
    for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1) paintElement(pc, child as Element)
        else if (child.nodeType === 3 && cs.visibility !== 'hidden') paintText(pc, child as Text, cs)
    }
    ctx.restore()
}

function paintFrame(pc: PaintContext, frame: HTMLIFrameElement, r: DOMRect): void {
    const x = r.left - pc.originX
    const y = r.top - pc.originY
    const doc = pc.depth < 2 ? readableFrameDocument(frame) : null
    const body = doc?.body
    if (!doc || !body) {
        pc.blurred++
        drawBlurredPlaceholder(pc.ctx, x, y, r.width, r.height, pc.background)
        return
    }
    try {
        const { ctx } = pc
        ctx.save()
        ctx.beginPath()
        ctx.rect(x, y, r.width, r.height)
        ctx.clip()
        const frameBg = effectiveBackground(body)
        ctx.fillStyle = isTransparent(frameBg) ? pc.background : frameBg
        ctx.fillRect(x, y, r.width, r.height)
        // The frame's content box starts after its border and padding.
        const cs = frame.ownerDocument.defaultView?.getComputedStyle(frame)
        const offX = (parseFloat(cs?.borderLeftWidth ?? '0') || 0) + (parseFloat(cs?.paddingLeft ?? '0') || 0)
        const offY = (parseFloat(cs?.borderTopWidth ?? '0') || 0) + (parseFloat(cs?.paddingTop ?? '0') || 0)
        ctx.translate(x + offX, y + offY)
        const inner: PaintContext = { ...pc, originX: 0, originY: 0, width: r.width, height: r.height, depth: pc.depth + 1, blurred: 0 }
        paintElement(inner, doc.documentElement)
        pc.nodes = inner.nodes
        pc.blurred += inner.blurred
        ctx.restore()
    } catch {
        pc.blurred++
        drawBlurredPlaceholder(pc.ctx, x, y, r.width, r.height, pc.background)
    }
}

/** Path 2: draw the visible part of `el` with canvas 2D. Throws on failure. */
export function paintSnapshot(el: HTMLElement, w: number, h: number, ratio: number, background: string): SnapshotResult {
    const doc = el.ownerDocument
    const { canvas, ctx } = makeCanvas(doc, w, h, ratio)
    ctx.fillStyle = background
    ctx.fillRect(0, 0, w, h)
    const box = el.getBoundingClientRect()
    const pc: PaintContext = { ctx, originX: box.left, originY: box.top, width: w, height: h, background, blurred: 0, nodes: 0, depth: 0 }
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.clip()
    for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1) paintElement(pc, child as Element)
        else if (child.nodeType === 3) paintText(pc, child as Text, doc.defaultView!.getComputedStyle(el))
    }
    ctx.restore()
    return { canvas, method: 'painter', blurredFrames: pc.blurred }
}

// ---------------------------------------------------------------------------------------------
// foreignObject (path 1)
// ---------------------------------------------------------------------------------------------

const SKIP_PROPS = new Set(['transition', 'animation', 'will-change', 'cursor', 'pointer-events', 'user-select', '-webkit-user-select'])

function inlineStyles(source: Element, target: Element): void {
    const view = source.ownerDocument.defaultView
    if (!view) return
    const cs = view.getComputedStyle(source)
    let text = ''
    for (let i = 0; i < cs.length; i++) {
        const prop = cs[i]
        if (SKIP_PROPS.has(prop) || prop.startsWith('transition') || prop.startsWith('animation')) continue
        text += `${prop}:${cs.getPropertyValue(prop)};`
    }
    target.setAttribute('style', text)
}

interface FrameHole { x: number; y: number; w: number; h: number; frame: HTMLIFrameElement }

/** Clone with computed styles inlined. Frames become empty boxes; we draw them on top afterwards. */
function cloneForSvg(el: HTMLElement, origin: DOMRect, holes: FrameHole[]): HTMLElement {
    const clone = el.cloneNode(true) as HTMLElement
    const src: Element[] = [el, ...Array.from(el.querySelectorAll('*'))]
    const dst: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))]
    if (src.length > MAX_NODES) throw new Error('page too large for foreignObject snapshot')
    for (let i = 0; i < src.length; i++) {
        const s = src[i]
        const d = dst[i]
        if (!d) continue
        inlineStyles(s, d)
        const tag = s.tagName
        if (tag === 'IFRAME') {
            const r = s.getBoundingClientRect()
            holes.push({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height, frame: s as HTMLIFrameElement })
            const box = d.ownerDocument.createElement('div')
            box.setAttribute('style', `${d.getAttribute('style') ?? ''};background:transparent`)
            d.replaceWith(box)
            dst[i] = box
        } else if (tag === 'SCRIPT' || tag === 'NOSCRIPT') {
            d.remove()
        } else if (tag === 'CANVAS') {
            const img = d.ownerDocument.createElement('img')
            try {
                img.src = (s as HTMLCanvasElement).toDataURL()
            } catch { /* tainted canvas: leave an empty box */ }
            img.setAttribute('style', d.getAttribute('style') ?? '')
            d.replaceWith(img)
        } else if (tag === 'IMG') {
            const img = s as HTMLImageElement
            // An SVG image cannot fetch anything; inline readable pictures as data URLs, drop the rest.
            if (img.complete && img.naturalWidth > 0 && sameOriginImage(img)) {
                try {
                    const c = s.ownerDocument.createElement('canvas')
                    c.width = img.naturalWidth
                    c.height = img.naturalHeight
                    c.getContext('2d')?.drawImage(img, 0, 0)
                    ;(d as HTMLImageElement).src = c.toDataURL()
                } catch {
                    d.removeAttribute('src')
                }
            } else {
                d.removeAttribute('src')
            }
            d.removeAttribute('srcset')
        }
    }
    // The section scrolls; show the part on screen.
    clone.style.overflow = 'hidden'
    clone.style.margin = '0'
    clone.style.transform = 'none'
    return clone
}

async function foreignObjectSnapshot(el: HTMLElement, w: number, h: number, ratio: number, background: string, waitIdle?: () => Promise<void>): Promise<SnapshotResult> {
    const doc = el.ownerDocument
    if (waitIdle) await waitIdle()
    const origin = el.getBoundingClientRect()
    const holes: FrameHole[] = []
    const clone = cloneForSvg(el, origin, holes)
    const scrollTop = el.scrollTop
    const scrollLeft = el.scrollLeft
    clone.style.width = `${w}px`
    clone.style.height = `${h}px`
    // Wrap the children in a shifted box so the clone shows the scrolled part.
    const inner = doc.createElement('div')
    inner.setAttribute('style', `transform:translate(${-scrollLeft}px,${-scrollTop}px)`)
    while (clone.firstChild) inner.appendChild(clone.firstChild)
    clone.appendChild(inner)
    clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
    const markup = new XMLSerializer().serializeToString(clone)
    const img = await loadImage(svgDataUrl(markup, w, h))
    const { canvas, ctx } = makeCanvas(doc, w, h, ratio)
    ctx.fillStyle = background
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)
    let blurred = 0
    if (waitIdle && holes.length) await waitIdle()
    for (const hole of holes) {
        if (hole.x + hole.w < 0 || hole.y + hole.h < 0 || hole.x > w || hole.y > h) continue
        const pc: PaintContext = { ctx, originX: origin.left, originY: origin.top, width: w, height: h, background, blurred: 0, nodes: 0, depth: 0 }
        paintFrame(pc, hole.frame, hole.frame.getBoundingClientRect())
        blurred += pc.blurred
    }
    if (!isCanvasReadable(canvas)) throw new Error('foreignObject tainted the canvas')
    return { canvas, method: 'foreign-object', blurredFrames: blurred }
}

/**
 * Picture of what `el` shows now (its client box, at its current scroll), or null on any failure.
 * The canvas is always readable (untainted), so WebGL can upload it.
 */
export async function snapshotSection(el: HTMLElement, options: SnapshotOptions = {}): Promise<SnapshotResult | null> {
    try {
        const w = Math.max(1, Math.round(options.width ?? el.clientWidth))
        const h = Math.max(1, Math.round(options.height ?? el.clientHeight))
        const ratio = options.pixelRatio && options.pixelRatio > 0 ? options.pixelRatio : 1
        const background = options.background ?? effectiveBackground(el)
        if (!options.painterOnly && await canUseForeignObject()) {
            try {
                return await foreignObjectSnapshot(el, w, h, ratio, background, options.waitIdle)
            } catch {
                // Fall through to the painter.
            }
        }
        const result = paintSnapshot(el, w, h, ratio, background)
        if (!isCanvasReadable(result.canvas)) return null
        return result
    } catch {
        return null
    }
}
