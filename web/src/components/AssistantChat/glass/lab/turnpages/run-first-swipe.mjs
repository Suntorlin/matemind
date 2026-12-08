#!/usr/bin/env node
/**
 * First swipe after load, with 液态玻璃翻页 on: does it turn the page or spring back?
 *
 *   PLAYWRIGHT=/path/to/node_modules/playwright node run-first-swipe.mjs [--runs N] [--busy MS] [--delays 3500,4000,4500,5000]
 *
 * Starts Vite (web/) on a free port, opens the harness (the real TurnPages, 6 made-up turns, glass on; requests
 * to /share are blocked, so nothing reaches a hub and the replies show without a frame), waits
 * `delay` ms after load, then sends 14 wheel events 16 ms apart with deltaX -40 through CDP
 * Input.dispatchMouseEvent without waiting for each (real browser input: event.timeStamp is the input time,
 * and a busy main thread gets them late, in a burst). `--busy MS` blocks the main thread MS ms at a
 * time during the first 6 s, as a page that is still loading does (default 0: the harness's own picture
 * taking at load already blocks the main thread for 0.5–2 s in headless Chromium). Reads window.__matemindGlass()
 * 2.5 s later: the page must be exactly one before the start page. Exit 1 when any run springs back or
 * turns more than one page. Page errors from the dev service worker are not counted.
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'

const here = dirname(fileURLToPath(import.meta.url))
const webDir = resolve(here, '../../../../../..')
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright')
const arg = (name, fallback) => {
    const i = process.argv.indexOf(name)
    return i >= 0 ? process.argv[i + 1] : fallback
}
const runs = Number(arg('--runs', '3'))
const busy = Number(arg('--busy', '0'))
const delays = arg('--delays', '3500,4000,4500,5000').split(',').map(Number)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const port = await new Promise((r) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
const vite = spawn(resolve(webDir, 'node_modules/.bin/vite'), ['--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: webDir, stdio: ['ignore', 'pipe', 'pipe'] })
await new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('vite did not start')), 30_000)
    vite.stdout.on('data', (d) => { if (String(d).includes('Local')) { clearTimeout(timer); ok() } })
})
const url = `http://127.0.0.1:${port}/src/components/AssistantChat/glass/lab/turnpages/index.html?glass=1&busyMs=${busy}&busyFor=6000`

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const results = []
try {
    // Warm Vite's transform cache so "load" means the same thing in every run.
    { const p = await browser.newPage(); await p.goto(url.replace(/busyMs=\d+/, 'busyMs=0')); await p.waitForFunction(() => typeof window.__matemindGlass === 'function', null, { timeout: 30_000 }); await p.close() }
    for (const delay of delays) {
        for (let run = 0; run < runs; run++) {
            const page = await browser.newPage({ viewport: { width: 900, height: 800 } })
            const errors = []
            // No hub: the reply would be rendered by the hub (/share/r/_kit/render, proxied by Vite to :3006).
            // Block it, so the reply shows inline (no frame) and the wheel lands on the pager itself.
            await page.route('**/share/**', (route) => route.abort())
            page.on('pageerror', (e) => { if (!String(e).includes('ServiceWorker')) errors.push(String(e)) })
            await page.goto(url)
            const loadedAt = Date.now()
            await page.waitForFunction(() => typeof window.__matemindGlass === 'function' && window.__matemindGlass().enabled, null, { timeout: 20_000 })
            const before = await page.evaluate(() => window.__matemindGlass())
            const frames = await page.evaluate(() => document.querySelectorAll('iframe').length)
            await page.mouse.move(450, 400)
            const wait = delay - (Date.now() - loadedAt)
            if (wait > 0) await sleep(wait)
            const sentAt = Date.now() - loadedAt
            // CDP, not page.mouse.wheel: Playwright waits until each event is handled, so a busy page would space
            // them out. A trackpad does not wait: send all 14 on time and let them queue, as real input does.
            const cdp = await page.context().newCDPSession(page)
            await page.evaluate(() => { window.__wheels = []; window.addEventListener('wheel', (e) => window.__wheels.push([Math.round(e.timeStamp), Math.round(performance.now()), e.deltaX]), { capture: true }) })
            const pending = []
            for (let i = 0; i < 14; i++) {
                pending.push(cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 450, y: 400, deltaX: -40, deltaY: 0, timestamp: Date.now() / 1000 }))
                await sleep(16)
            }
            await Promise.all(pending)
            await sleep(2500)
            const after = await page.evaluate(() => window.__matemindGlass())
            const wheels = await page.evaluate(() => window.__wheels)
            const pages = before.target - Math.round(after.position)
            const turned = pages === 1 && after.target === before.target - 1
            const outcome = pages === 1 ? 'TURNED 1' : pages === 0 ? 'SPRANG BACK' : `TURNED ${pages}`
            results.push({ delay, run, sentAt, from: before.target, to: after.target, position: after.position, turned, outcome, errors: errors.length, wheels, frames })
            await page.close()
        }
    }
} finally {
    await browser.close()
    vite.kill()
}
for (const r of results) console.log(`delay ${r.delay} run ${r.run}: sent at ${r.sentAt} ms, page ${r.from} → ${r.to} (position ${r.position.toFixed(3)}) ${r.outcome}${r.frames ? ` frames ${r.frames}` : ''}${r.errors ? ` errors ${r.errors}` : ''}\n    wheels [timeStamp, handled at]: ${r.wheels.map(([ts, at]) => `${ts}/${at}`).join(' ')}`)
const bad = results.filter((r) => !r.turned).length
const count = (o) => results.filter((r) => r.outcome === o).length
const more = results.filter((r) => r.outcome.startsWith('TURNED') && r.outcome !== 'TURNED 1').length
console.log(`busy ${busy} ms: ${count('TURNED 1')}/${results.length} turned one page, ${count('SPRANG BACK')} sprang back, ${more} turned more than one`)
process.exit(bad ? 1 : 0)
