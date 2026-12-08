#!/usr/bin/env node
/**
 * Runs the glass-layer lab in headless browsers.
 *
 *   PLAYWRIGHT=/path/to/node_modules/playwright node run-lab.mjs [outDir] [--webkit]
 *
 * Bundles lab.ts with `bun build`, serves it on a local port, and runs four scenarios:
 * normal, painter (canvas painter instead of foreignObject), nogl (getContext returns null), lose (WEBGL_lose_context mid-swipe), snapfail (snapshots throw).
 * Each turns 3 pages (drag, trackpad wheel, arrow key), then sends a wheel and an arrow key inside the
 * sandboxed report frame and checks that the outer page changes. Checks: 0 console errors, screenshots not white.
 * Exit code 1 when any check fails.
 */
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const outDir = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? '/tmp/glass-lab')
const useWebkit = process.argv.includes('--webkit')
const require = createRequire(import.meta.url)
const { chromium, webkit } = require(process.env.PLAYWRIGHT ?? 'playwright')

const site = join(outDir, 'site')
mkdirSync(site, { recursive: true })
execFileSync('bun', ['build', join(here, 'lab.ts'), '--outfile', join(site, 'lab.js'), '--target', 'browser'], { stdio: 'inherit' })
copyFileSync(join(here, 'index.html'), join(site, 'index.html'))

const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    const file = join(site, path === '/' ? 'index.html' : path)
    try {
        const body = readFileSync(file)
        res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' })
        res.end(body)
    } catch {
        res.writeHead(404)
        res.end()
    }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Share of pixels that are not near-white, measured in a scratch page. */
async function nonWhiteRatio(browser, png) {
    const p = await browser.newPage()
    const ratio = await p.evaluate(async (b64) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + b64
        await img.decode()
        const c = document.createElement('canvas')
        c.width = img.width
        c.height = img.height
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0)
        const d = ctx.getImageData(0, 0, c.width, c.height).data
        let n = 0
        for (let i = 0; i < d.length; i += 4) if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) n++
        return n / (d.length / 4)
    }, png.toString('base64'))
    await p.close()
    return ratio
}

async function waitRest(page) {
    await sleep(60) // input from a frame arrives by postMessage, one task later
    for (let i = 0; i < 80; i++) {
        const s = await page.evaluate(() => window.__lab.state())
        if (!s.moving && s.glass === 0 && Math.abs(s.pos - Math.round(s.pos)) < 1e-4) return
        await sleep(50)
    }
}

async function runScenario(browser, engine, scenario) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    const errors = []
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
    await page.goto(base + '?scenario=' + scenario)
    await page.waitForFunction(() => window.__lab)
    await sleep(800) // let snapshots of pages 1-2 finish
    const shots = []
    const pagesSeen = [await page.evaluate(() => window.__lab.page())]
    const shot = async (name) => {
        const file = join(outDir, `${engine}-${scenario}-${name}.png`)
        const png = await page.screenshot({ path: file })
        shots.push({ file, nonWhite: Number((await nonWhiteRatio(browser, png)).toFixed(3)) })
    }

    // Turn 1: drag (mid-drag screenshot shows the glass; the lose scenario drops the context here).
    await page.mouse.move(330, 500)
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) {
        await page.mouse.move(330 - i * 14, 500)
        await sleep(16)
        if (i === 6 && scenario === 'lose') await page.evaluate(() => window.__lab.loseContext())
    }
    await shot('mid-drag')
    await page.mouse.move(100, 500, { steps: 3 })
    await page.mouse.up()
    await waitRest(page)
    pagesSeen.push(await page.evaluate(() => window.__lab.page()))
    await sleep(400)

    // Turn 2: trackpad two-finger swipe (wheel deltaX) outside the frame.
    await page.mouse.move(200, 120)
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(30, 0); await sleep(16) }
    await waitRest(page)
    pagesSeen.push(await page.evaluate(() => window.__lab.page()))
    await sleep(400)

    // Turn 3: arrow key.
    await page.keyboard.press('ArrowRight')
    await sleep(120)
    await shot('key-mid')
    await waitRest(page)
    pagesSeen.push(await page.evaluate(() => window.__lab.page()))
    await shot('rest')

    // Inside the sandboxed report frame (page 2): wheel and arrow key must turn the outer page.
    await page.keyboard.press('ArrowLeft'); await waitRest(page)
    await page.keyboard.press('ArrowLeft'); await waitRest(page)
    await sleep(300)
    const beforeFrame = await page.evaluate(() => window.__lab.page())
    const frameBox = await page.locator('section[data-turn-index="1"] iframe').boundingBox()
    await page.mouse.move(frameBox.x + frameBox.width / 2, frameBox.y + frameBox.height / 2)
    for (let i = 0; i < 8; i++) { await page.mouse.wheel(30, 0); await sleep(16) }
    await waitRest(page)
    const afterWheel = await page.evaluate(() => window.__lab.page())
    await page.keyboard.press('ArrowLeft'); await waitRest(page) // back to page 2
    const sandboxFrame = page.frames().filter((f) => f.parentFrame() === page.mainFrame())
    let afterKey = null
    for (const f of sandboxFrame) {
        // The sandboxed frame is the one whose element has a sandbox attribute.
        const el = await f.frameElement()
        if ((await el.getAttribute('data-lab-frame')) !== 'sandbox') continue
        await f.locator('body').click({ position: { x: 20, y: 20 } })
        await f.locator('body').press('ArrowRight')
        await waitRest(page)
        afterKey = await page.evaluate(() => window.__lab.page())
    }
    const state = await page.evaluate(() => window.__lab.state())
    const glassDebug = await page.evaluate(() => window.__matemindGlass())
    await context.close()
    return {
        engine, scenario, errors, pagesSeen, shots, state, glassDebug,
        frameWheel: { before: beforeFrame, after: afterWheel },
        frameKey: { before: 1, after: afterKey }
    }
}

const results = []
const engines = [['chromium', chromium, { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }]]
if (useWebkit) engines.push(['webkit', webkit, {}])
for (const [name, type, opts] of engines) {
    const browser = await type.launch(opts)
    for (const scenario of ['normal', 'painter', 'nogl', 'lose', 'snapfail']) results.push(await runScenario(browser, name, scenario))
    await browser.close()
}
server.close()

let failed = false
for (const r of results) {
    const turned = r.pagesSeen.join('→')
    const okTurns = r.pagesSeen[3] === 3
    const okErrors = r.errors.length === 0
    const okShots = r.shots.every((s) => s.nonWhite > 0.02)
    const okFrame = r.frameWheel.after === r.frameWheel.before + 1 && r.frameKey.after === 2
    if (!(okTurns && okErrors && okShots && okFrame)) failed = true
    console.log(`${r.engine}/${r.scenario}: pages ${turned} ${okTurns ? 'ok' : 'FAIL'} | errors ${r.errors.length} | nonWhite ${r.shots.map((s) => s.nonWhite).join(',')} ${okShots ? 'ok' : 'FAIL'} | frame wheel ${r.frameWheel.before}→${r.frameWheel.after}, key 1→${r.frameKey.after} ${okFrame ? 'ok' : 'FAIL'} | glassFrames ${r.state.glassFrames} | debug ${JSON.stringify(r.glassDebug)} | log ${r.state.log.join(',') || '-'}`)
    if (r.errors.length) console.log('  errors:', r.errors)
}
writeFileSync(join(outDir, 'results.json'), JSON.stringify(results, null, 2))
console.log('results:', join(outDir, 'results.json'))
process.exit(failed ? 1 : 0)
