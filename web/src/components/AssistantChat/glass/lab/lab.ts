/**
 * Test page for the glass layer (not part of the app build). Four "one question per page" pages; page 2 holds a
 * sandboxed frame like the reply frame, page 3 a same-origin frame. At rest the real DOM shows; while moving the
 * glass canvas shows. When WebGL or a snapshot fails, the page slides like the current pager.
 *
 * ?scenario=nogl      getContext('webgl*') returns null
 * ?scenario=snapfail  canvas 2D throws, so every snapshot fails
 * ?scenario=painter   skip foreignObject, use the canvas painter (what Safari gets when foreignObject taints)
 * ?scenario=lose      normal; the runner calls __lab.loseContext() mid-swipe
 */
import { createGlassRenderer, exposeGlassDebug, type GlassRenderer } from '../glassRenderer'
import { snapshotSection, type SnapshotResult } from '../snapshot'

const scenario = new URLSearchParams(location.search).get('scenario') ?? 'normal'

if (scenario === 'nogl') {
    const orig = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
        if (kind.includes('webgl')) return null
        return (orig as (...a: unknown[]) => unknown).call(this, kind, ...rest)
    } as typeof orig
}
if (scenario === 'snapfail') {
    const orig = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
        if (kind === '2d') throw new Error('snapshot fault (lab)')
        return (orig as (...a: unknown[]) => unknown).call(this, kind, ...rest)
    } as typeof orig
}

const FORWARDER = `<script>
function toApp(m){try{parent.postMessage(m,'*')}catch(e){}}
window.addEventListener('wheel',function(e){if(Math.abs(e.deltaX)>Math.abs(e.deltaY)){e.preventDefault();toApp({type:'matemind-report-wheel',dx:e.deltaX,dy:e.deltaY})}},{passive:false});
document.addEventListener('keydown',function(e){if(e.key==='ArrowLeft'||e.key==='ArrowRight')toApp({type:'matemind-report-key',key:e.key})});
<\/script>`

const FRAME_BODY = `<style>body{margin:0;font:15px/1.6 -apple-system,system-ui,sans-serif;color:#1d2433;background:#f6f7fb;padding:16px}
h3{margin:0 0 8px}.k{display:inline-block;background:#1d2433;color:#fff;border-radius:10px;padding:10px 14px;font-size:22px;font-weight:700}
.bar{height:10px;border-radius:5px;background:linear-gradient(90deg,#7c5cff,#33b6ff);margin:10px 0}</style>
<h3>报告：本周交付</h3><p>报告框里的内容。横向滑动和方向键会转给外层翻页。</p><div class="k">87%</div><div class="bar"></div><div class="bar" style="width:60%"></div>`

const PAGES = [
    { q: '第 1 问：玻璃层什么时候出现？', a: '只在翻页移动时出现。停下后 200 毫秒内收回，页面恢复成真实的 DOM，可以选字和点链接。', stat: '200ms', frame: '' },
    { q: '第 2 问：报告框能参与效果吗？', a: '沙箱报告框读不到内容，这块画成模糊占位。外层其他内容照常拍快照。', stat: '模糊', frame: 'sandbox' },
    { q: '第 3 问：同源框怎么处理？', a: '同源框可以读 contentDocument，用画笔路径画进快照。', stat: '同源', frame: 'same' },
    { q: '第 4 问：WebGL 不可用怎么办？', a: '渲染器报告不可用，调用方退回平移翻页。不报错，不白屏。', stat: '降级', frame: '' }
]

function buildPage(p: (typeof PAGES)[number], i: number): HTMLElement {
    const s = document.createElement('section')
    s.dataset.turnIndex = String(i)
    s.className = 'page'
    s.innerHTML = `<h2>${p.q}</h2><p class="meta">第 ${i + 1} 页 · 12:0${i}</p><p>${p.a}</p>
<table><tr><th>项目</th><th>结果</th></tr><tr><td>纹理槽</td><td>3 个</td></tr><tr><td>DPR 上限</td><td>2</td></tr></table>
<div class="stat"><div class="n">${p.stat}</div><div class="l">关键数字</div></div>`
    if (p.frame) {
        const f = document.createElement('iframe')
        if (p.frame === 'sandbox') f.setAttribute('sandbox', 'allow-scripts allow-popups allow-popups-to-escape-sandbox')
        f.setAttribute('data-lab-frame', p.frame)
        f.srcdoc = FRAME_BODY + FORWARDER
        s.appendChild(f)
    }
    return s
}

const stage = document.getElementById('stage') as HTMLElement
const track = document.getElementById('track') as HTMLElement
const canvas = document.getElementById('glass') as HTMLCanvasElement
const pages = PAGES.map((p, i) => buildPage(p, i))
pages.forEach((p) => track.appendChild(p))
const N = pages.length

const log: string[] = []
let renderer: GlassRenderer | null = createGlassRenderer(canvas, {
    onUnavailable: (reason) => { log.push('unavailable:' + reason); canvas.style.display = 'none' },
    onRestored: () => { log.push('restored'); snaps.clear() }
})
exposeGlassDebug(window as unknown as Record<string, unknown>)

let W = stage.clientWidth
let H = stage.clientHeight
const resize = () => {
    W = stage.clientWidth
    H = stage.clientHeight
    renderer?.resize(W, H)
    snaps.clear()
}

// Snapshot cache per page; null = failed (that page turns without glass).
const snaps = new Map<number, SnapshotResult | null>()
const pending = new Set<number>()
function ensureSnap(i: number) {
    if (i < 0 || i >= N || snaps.has(i) || pending.has(i) || !renderer?.available) return
    pending.add(i)
    void snapshotSection(pages[i], { pixelRatio: renderer.pixelRatio(), width: W, height: H, painterOnly: scenario === 'painter' }).then((r) => {
        pending.delete(i)
        snaps.set(i, r)
        if (!r) log.push('snapshot-null:' + i)
    })
}

// Motion state.
let pos = 0
let dragging = false
let anim: { from: number; to: number; start: number; dur: number } | null = null
let lastPos = 0
let lastT = performance.now()
let glass = 0
let lastMotion = 0
let mode: 'dom' | 'glass' = 'dom'
let glassFrames = 0

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const rubber = (p: number) => (p < 0 ? p * 0.35 : p > N - 1 ? N - 1 + (p - (N - 1)) * 0.35 : p)
// cubic-bezier(0.33, 0.5, 0.6, 1), solved for x by Newton steps.
function ease(x: number): number {
    const cx = 3 * 0.33, bx = 3 * (0.6 - 0.33) - cx, ax = 1 - cx - bx
    const cy = 3 * 0.5, by = 3 * (1 - 0.5) - cy, ay = 1 - cy - by
    let t = x
    for (let i = 0; i < 6; i++) {
        const fx = ((ax * t + bx) * t + cx) * t - x
        const d = (3 * ax * t + 2 * bx) * t + cx
        if (Math.abs(d) < 1e-6) break
        t -= fx / d
    }
    return ((ay * t + by) * t + cy) * t
}
function animateTo(target: number, velocity = 0) {
    const to = clamp(Math.round(target), 0, N - 1)
    const dist = Math.abs(to - pos)
    const dur = clamp(280 + dist * 420 - Math.abs(velocity) * 60, 280, 820)
    anim = { from: pos, to, start: performance.now(), dur }
}
const go = (d: number) => animateTo(Math.round(anim ? anim.to : pos) + d)

// Input: pointer drag, trackpad wheel, keys, and messages from frames.
let dragStart = { x: 0, pos: 0 }
let vel = 0
stage.addEventListener('pointerdown', (e) => {
    dragging = true
    anim = null
    dragStart = { x: e.clientX, pos }
    stage.setPointerCapture(e.pointerId)
})
stage.addEventListener('pointermove', (e) => {
    if (!dragging) return
    pos = rubber(dragStart.pos - (e.clientX - dragStart.x) / W)
})
const endDrag = () => {
    if (!dragging) return
    dragging = false
    const bias = Math.abs(vel) > 0.6 ? Math.sign(vel) * 0.5 : 0
    animateTo(pos + bias, vel)
}
stage.addEventListener('pointerup', endDrag)
stage.addEventListener('pointercancel', endDrag)
let wheelIdle = 0
function feedWheel(dx: number) {
    anim = null
    pos = rubber(clamp(pos + dx / W, -0.3, N - 0.7))
    clearTimeout(wheelIdle)
    wheelIdle = window.setTimeout(() => { wheelIdle = 0; animateTo(pos + Math.sign(vel) * 0.3, vel) }, 120)
}
stage.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    e.preventDefault()
    feedWheel(e.deltaX)
}, { passive: false })
window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') go(1)
    else if (e.key === 'ArrowLeft') go(-1)
})
window.addEventListener('message', (e) => {
    const d = e.data as { type?: string; dx?: number; key?: string } | null
    if (d?.type === 'matemind-report-wheel') feedWheel(Number(d.dx) || 0)
    else if (d?.type === 'matemind-report-key') go(d.key === 'ArrowRight' ? 1 : -1)
})

function frame(now: number) {
    const dt = Math.max(0.001, (now - lastT) / 1000)
    if (anim) {
        const u = clamp((now - anim.start) / anim.dur, 0, 1)
        pos = anim.from + (anim.to - anim.from) * ease(u)
        if (u >= 1) { pos = anim.to; anim = null }
    }
    vel = vel * 0.6 + ((pos - lastPos) / dt) * 0.4
    const speed = Math.abs(pos - lastPos) / dt
    if (speed > 0.02) {
        lastMotion = now
        glass += (clamp(0.2 + speed / 2.2, 0, 1) - glass) * 0.4
    } else if (now - lastMotion > 20) {
        glass = Math.max(0, glass - dt / 0.18)
    }
    lastPos = pos
    lastT = now

    const cur = clamp(Math.round(pos), 0, N - 1)
    const offset = pos - cur
    const atRest = !dragging && !anim && glass === 0 && Math.abs(offset) < 1e-4

    let drew = false
    if (!atRest && renderer?.available) {
        const need = [cur, offset > 0 ? cur + 1 : offset < 0 ? cur - 1 : cur].filter((i) => i >= 0 && i < N)
        const ready = need.every((i) => snaps.get(i))
        if (ready) {
            const pic = (i: number) => (i >= 0 && i < N ? snaps.get(i)?.canvas ?? null : null)
            drew = renderer.setTextures(pic(cur - 1), pic(cur), pic(cur + 1)) && renderer.render(offset, glass)
        }
    }
    mode = drew ? 'glass' : 'dom'
    if (drew) glassFrames++
    canvas.style.visibility = drew ? 'visible' : 'hidden'
    track.style.visibility = drew ? 'hidden' : 'visible'
    track.style.transform = `translate3d(${-pos * W}px,0,0)`
    if (atRest) [cur - 1, cur, cur + 1].forEach(ensureSnap)

    const badge = document.getElementById('badge')
    if (badge) badge.textContent = `${cur + 1}/${N} · ${mode} · ${renderer?.available ? 'WebGL' : '平移'}`
    requestAnimationFrame(frame)
}

resize()
window.addEventListener('resize', resize)
requestAnimationFrame(frame)

Object.assign(window, {
    __lab: {
        scenario,
        page: () => clamp(Math.round(pos), 0, N - 1),
        state: () => ({ pos, moving: dragging || anim !== null || wheelIdle !== 0, mode, glass, glassFrames, snaps: Array.from(snaps.entries()).map(([i, s]) => [i, s ? s.method : null, s?.blurredFrames ?? 0]), log }),
        loseContext: () => {
            const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null
            gl?.getExtension('WEBGL_lose_context')?.loseContext()
        },
        snapReady: () => [0, 1].every((i) => snaps.has(i)),
        dispose: () => { renderer?.dispose(); renderer = null }
    }
})
