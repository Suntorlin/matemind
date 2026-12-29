import { describe, expect, it } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { Store } from '../../store'
import { createPublicReportsRoutes, rawDetailsToBlocks } from './publicReports'

function closeStore(store: Store): void {
    const db = (store as unknown as { db: Database }).db
    db.close()
}

describe('public report markdown rendering', () => {
    it('renders GFM markdown blocks with marked', async () => {
        const store = new Store(':memory:')

        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Markdown Feature Report',
            markdown: [
                '# Heading',
                '',
                '> quote line',
                '',
                '| A | B |',
                '| --- | --- |',
                '| 1 | 2 |',
                '',
                '- [x] done',
                '- [ ] todo',
                '',
                '~~strike~~'
            ].join('\n')
        })
        const share = store.reports.createShare({
            reportId: report.id,
            namespace: 'default'
        })

        const app = createPublicReportsRoutes({
            store,
            reportsStorageDir: '/tmp'
        })
        const response = await app.request(`http://localhost/share/r/${share.token}`)
        const html = await response.text()

        expect(response.status).toBe(200)
        expect(html).toContain('<table>')
        expect(html).toContain('<blockquote>')
        expect(html).toContain('<del>strike</del>')
        expect(html).toContain('type="checkbox"')

        closeStore(store)
    })

    it('sanitizes raw html and unsafe links while preserving asset links', async () => {
        const store = new Store(':memory:')

        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Sanitize Report',
            markdown: [
                '<script>alert(1)</script>',
                '',
                '[bad](javascript:alert(1))',
                '',
                '![shot](asset://asset-123)'
            ].join('\n')
        })
        const share = store.reports.createShare({
            reportId: report.id,
            namespace: 'default'
        })

        const app = createPublicReportsRoutes({
            store,
            reportsStorageDir: '/tmp'
        })
        const response = await app.request(`http://localhost/share/r/${share.token}`)
        const html = await response.text()

        expect(response.status).toBe(200)
        expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
        expect(html).toContain('<a href="#">bad</a>')
        expect(html).toContain(`/share/r/${share.token}/assets/asset-123`)

        closeStore(store)
    })

    it('leaves out uploads the text does not use (no attachments list)', async () => {
        const store = new Store(':memory:')

        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Asset Report',
            markdown: 'Body only'
        })
        const share = store.reports.createShare({
            reportId: report.id,
            namespace: 'default'
        })

        store.reports.createAsset({
            reportId: report.id,
            namespace: 'default',
            fileName: 'notes.md',
            storageKey: 'notes.md',
            mimeType: 'text/markdown',
            size: 12,
            caption: 'Release Notes'
        })
        store.reports.createAsset({
            reportId: report.id,
            namespace: 'default',
            fileName: 'bundle.zip',
            storageKey: 'bundle.zip',
            mimeType: 'application/zip',
            size: 12
        })

        const app = createPublicReportsRoutes({
            store,
            reportsStorageDir: '/tmp'
        })
        const response = await app.request(`http://localhost/share/r/${share.token}`)
        const html = await response.text()

        expect(response.status).toBe(200)
        // No attachments list: uploads the text does not use stay off the page.
        expect(html).not.toContain('<h2>附件</h2>')
        expect(html).not.toContain('Release Notes')
        expect(html).not.toContain('bundle.zip')

        closeStore(store)
    })

    it('opens text assets in a viewer page and supports download', async () => {
        const store = new Store(':memory:')

        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Text Asset Report',
            markdown: 'See assets'
        })
        const share = store.reports.createShare({
            reportId: report.id,
            namespace: 'default'
        })
        const asset = store.reports.createAsset({
            reportId: report.id,
            namespace: 'default',
            fileName: 'notes.txt',
            storageKey: 'notes.txt',
            mimeType: 'text/plain',
            size: 11
        })
        store.reports.updateReport({ id: report.id, namespace: 'default', markdown: `See [notes](asset://${asset.id})` })

        const storageRoot = join(tmpdir(), `matemind-report-test-${Date.now()}`)
        await mkdir(join(storageRoot, report.id), { recursive: true })
        await writeFile(join(storageRoot, report.id, asset.storageKey), 'hello world', 'utf8')

        const app = createPublicReportsRoutes({
            store,
            reportsStorageDir: storageRoot
        })

        const viewResponse = await app.request(`http://localhost/share/r/${share.token}/assets/${asset.id}/view`)
        const viewHtml = await viewResponse.text()
        expect(viewResponse.status).toBe(200)
        expect(viewHtml).toContain('hello world')
        expect(viewHtml).toContain('返回报告')
        expect(viewHtml).toContain('下载')

        const downloadResponse = await app.request(`http://localhost/share/r/${share.token}/assets/${asset.id}?download=1`)
        expect(downloadResponse.status).toBe(200)
        expect(downloadResponse.headers.get('content-disposition')).toContain('attachment;')

        closeStore(store)
    })
})

describe('public report inline media', () => {
    it('plays video and audio in the text and keeps only unused assets in the Assets list', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({ namespace: 'default', title: 'Media Report', markdown: '' })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const add = (fileName: string, mimeType: string) => store.reports.createAsset({
            reportId: report.id, namespace: 'default', fileName, storageKey: fileName, mimeType, size: 1
        })
        const video = add('demo.mp4', 'video/mp4')
        const audio = add('voice.mp3', 'audio/mpeg')
        const shot = add('shot.png', 'image/png')
        const pdf = add('spec.pdf', 'application/pdf')
        const unused = add('extra.png', 'image/png')
        store.reports.updateReport({
            id: report.id,
            namespace: 'default',
            markdown: [
                '![Demo run](asset://' + video.id + ')',
                '![Voice](asset://' + audio.id + ')',
                // An agent pasted the share asset link of another share in place of asset://<id>.
                '![Shot](https://matemind.example.com/share/r/old-token/assets/' + shot.id + ')',
                '![Spec](asset://' + pdf.id + ')'
            ].join('\n\n')
        })

        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })
        const html = await (await app.request(`http://localhost/share/r/${share.token}`)).text()
        const body = html

        expect(body).toContain(`<video controls playsinline preload="metadata" src="/share/r/${share.token}/assets/${video.id}"></video><figcaption>Demo run</figcaption>`)
        expect(body).toContain(`<audio controls preload="metadata" src="/share/r/${share.token}/assets/${audio.id}"></audio>`)
        expect(body).toContain(`<img loading="lazy" decoding="async" src="/share/r/${share.token}/assets/${shot.id}"`)
        expect(body).toContain(`<a href="/share/r/${share.token}/assets/${pdf.id}" target="_blank" rel="noreferrer">Spec</a> <a class="dl" href="/share/r/${share.token}/assets/${pdf.id}?download=1" download>下载</a>`)
        expect(body).not.toContain('<h2>附件</h2>')
        expect(body).not.toContain(unused.id)

        closeStore(store)
    })

    it('answers a byte range with 206 so Safari can play video', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({ namespace: 'default', title: 'Range Report', markdown: '' })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const asset = store.reports.createAsset({
            reportId: report.id, namespace: 'default', fileName: 'demo.mp4', storageKey: 'demo.mp4', mimeType: 'video/mp4', size: 10
        })
        store.reports.updateReport({ id: report.id, namespace: 'default', markdown: `![demo](asset://${asset.id})` })
        const storageRoot = join(tmpdir(), `matemind-report-range-${Date.now()}`)
        await mkdir(join(storageRoot, report.id), { recursive: true })
        await writeFile(join(storageRoot, report.id, asset.storageKey), '0123456789', 'utf8')
        const app = createPublicReportsRoutes({ store, reportsStorageDir: storageRoot })
        const url = `http://localhost/share/r/${share.token}/assets/${asset.id}`

        const partial = await app.request(url, { headers: { Range: 'bytes=2-5' } })
        expect(partial.status).toBe(206)
        expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
        expect(await partial.text()).toBe('2345')

        const full = await app.request(url)
        expect(full.status).toBe(200)
        expect(full.headers.get('accept-ranges')).toBe('bytes')
        expect(await full.text()).toBe('0123456789')

        expect((await app.request(url, { headers: { Range: 'bytes=20-' } })).status).toBe(416)

        closeStore(store)
    })
})

describe('public report page', () => {
    it('shows the full HTML page at the same share link after every update, sandboxed', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({ namespace: 'default', title: 'Daily', markdown: '# Summary' })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const app = createPublicReportsRoutes({ store, reportsStorageDir: tmpdir() })

        store.reports.setPage(report.id, 'default', '<!doctype html><html><body><script>1</script>day one</body></html>')
        const first = await app.request(`/share/r/${share.token}`)
        expect(first.headers.get('content-security-policy')).toContain('sandbox allow-scripts')
        expect(await first.text()).toContain('day one')

        store.reports.setPage(report.id, 'default', '<!doctype html><html><body>day two</body></html>')
        expect(await (await app.request(`/share/r/${share.token}`)).text()).toContain('day two')
        expect(await (await app.request(`/share/r/${share.token}?view=markdown`)).text()).toContain('Summary')

        store.reports.setPage(report.id, 'default', null)
        expect(await (await app.request(`/share/r/${share.token}`)).text()).toContain('Summary')
        closeStore(store)
    })

    it('sizes the app frame to a full page only inside the app', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({ namespace: 'default', title: 'Daily', markdown: '# Summary' })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const app = createPublicReportsRoutes({ store, reportsStorageDir: tmpdir() })
        store.reports.setPage(report.id, 'default', '<!doctype html><html><body><p>own page</p></body></html>')

        const inApp = await (await app.request(`/share/r/${share.token}?embed=1`)).text()
        expect(inApp).toContain('own page')
        expect(inApp).toContain('matemind-report-height')
        expect(inApp).toContain('matemind-report-wheel')
        // Sideways finger swipes are forwarded too (a frame swallows its touches), and the frame takes
        // sideways wheel / touch moves so the browser does not turn them into Back.
        expect(inApp).toContain('matemind-report-touch')
        expect(inApp).toContain('e.preventDefault();toApp({type:\'matemind-report-wheel\'')
        // A vertical scroll the frame keeps is reported too, so the app judges the whole stream (no flip from its sideways tail).
        expect(inApp).toContain('matemind-report-scroll')
        expect(inApp.indexOf('matemind-report-height')).toBeLessThan(inApp.indexOf('</body>'))

        const alone = await (await app.request(`/share/r/${share.token}`)).text()
        expect(alone).not.toContain('matemind-report-height')
        closeStore(store)
    })
})

describe('public report design', () => {
    it('renders decisions, image figures and one title, and serves the kit for full pages', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Design Report',
            status: 'done',
            markdown: [
                '# 发布结论',
                '',
                '![首页截图](https://example.com/a.png)',
                '',
                '```decide',
                'H 级：维持不能加入，还是允许加入？',
                '- 维持不能加入（推荐）',
                '- 允许加入但强提醒',
                '```'
            ].join('\n')
        })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })

        const html = await (await app.request(`http://localhost/share/r/${share.token}`)).text()
        expect(html).not.toContain('<h1>Design Report</h1>')
        expect(html).toContain('<span class="pill ok">done</span>')
        expect(html).toContain('<figure class="inline-media"><img loading="lazy" decoding="async" src="https://example.com/a.png" alt="首页截图"><figcaption>首页截图</figcaption></figure>')
        expect(html).toContain('<div class="dec" data-dec="H 级：维持不能加入，还是允许加入？">')
        expect(html).toContain('<button class="seg rec" type="button" data-opt="维持不能加入">维持不能加入（推荐）</button>')
        expect(html).toContain('<button class="seg" type="button" data-opt="允许加入但强提醒">')

        const css = await app.request('http://localhost/share/r/_kit/report.css')
        expect(css.headers.get('content-type')).toContain('text/css')
        const js = await app.request('http://localhost/share/r/_kit/report.js')
        expect(await js.text()).toContain('matemind-report-notes:')

        closeStore(store)
    })
})

describe('report layout blocks', () => {
    it('lays out stats, callouts, galleries, splits, cards and folds, and serves the guide', async () => {
        const store = new Store(':memory:')
        const report = store.reports.createReport({
            namespace: 'default',
            title: 'Layout',
            markdown: [
                '结论一句话。',
                '',
                '```stats',
                '*265 | 整页 HTML | 37%',
                '713 | 报告',
                '```',
                '',
                '> [!WARNING]',
                '> 旧报告不变。',
                '',
                '![a](https://example.com/a.png)',
                '![b](https://example.com/b.png)',
                '',
                '```split',
                '![c](https://example.com/c.png)',
                '---',
                '右边的说明',
                '```',
                '',
                '```cards',
                '### 甲（推荐）',
                '好',
                '---',
                '### 乙',
                '差',
                '```',
                '',
                '````details 日志',
                '```',
                'log line',
                '```',
                '````',
                '',
                '```timeline',
                '12-04 | 上线 | done',
                '```'
            ].join('\n')
        })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })
        const html = await (await app.request(`http://localhost/share/r/${share.token}`)).text()

        expect(html).toContain('<div class="tile key"><div class="tv">265</div><div class="tk">整页 HTML</div><div class="tn">37%</div></div>')
        expect(html).toContain('<div class="callout warn"><div class="cl">风险</div><p>旧报告不变。</p>')
        expect(html).toContain('<div class="gallery"><figure class="inline-media"><img loading="lazy" decoding="async" src="https://example.com/a.png"')
        expect(html).toContain('<div class="split media"><div class="col m">')
        expect(html).toContain('<div class="card rec"><h3>甲（推荐）</h3>')
        expect(html).toContain('<details class="fold"><summary>日志</summary><div class="fold-body"><pre><code>log line')
        expect(html).toContain('<li class="tl-item done"><div class="tlw">12-04</div><div class="tlx">上线</div></li>')

        const guide = await app.request('http://localhost/share/r/_kit/guide')
        expect(guide.status).toBe(200)
        expect(await (await app.request('http://localhost/share/r/_kit/guide.md')).text()).toContain('```stats')
        expect((await app.request('http://localhost/share/r/_kit/sample/phone.svg')).headers.get('content-type')).toContain('svg')

        closeStore(store)
    })
})


describe('reply pages', () => {
    it('lays a reply out with the report look, inside the app frame', async () => {
        const store = new Store(':memory:')
        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })
        const response = await app.request('/share/r/_kit/render', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ markdown: '结论一句话。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>', theme: 'dark' })
        })
        expect(response.status).toBe(200)
        const html = await response.text()
        expect(html).toContain('<html lang="zh-CN" class="embed" data-theme="dark">')
        expect(html).toContain('<base target="_blank" />')
        expect(html).toContain('<table')
        expect(html).not.toContain('<script>alert(1)</script>')
        closeStore(store)
    })
})

describe('raw details', () => {
    it('lays <details><summary> out as the details block and keeps a line break', async () => {
        const store = new Store(':memory:')
        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })
        const markdown = '正文\n\n<details><summary>提交</summary>\n\n- 第一条\n- 第二条\n\n```sh\ngit log\n```\n\n</details>\n\n| a | b |\n|---|---|\n| 一<br>二 | 3 |\n\n<span>x</span>'
        const response = await app.request('/share/r/_kit/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markdown }) })
        const html = await response.text()
        expect(html).toContain('<details class="fold"><summary>提交</summary>')
        expect(html).toContain('<li>第二条</li>')
        expect(html).toContain('git log')
        expect(html).not.toContain('&lt;details&gt;')
        expect(html).toContain('一<br>二')
        expect(html).toContain('&lt;span&gt;')
        closeStore(store)
    })

    it('leaves a details example inside a code fence alone', () => {
        const markdown = '```html\n<details><summary>t</summary>x</details>\n```'
        expect(rawDetailsToBlocks(markdown)).toBe(markdown)
    })
})

describe('reply page safety', () => {
    it('takes JSON only, is sandboxed and refuses a huge body', async () => {
        const store = new Store(':memory:')
        const app = createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' })
        const form = await app.request('/share/r/_kit/render', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"markdown":"x"}' })
        expect(form.status).toBe(415)
        const ok = await app.request('/share/r/_kit/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"markdown":"x"}' })
        expect(ok.headers.get('content-security-policy')).toContain('sandbox')
        const big = await app.request('/share/r/_kit/render', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': String(600 * 1024) }, body: JSON.stringify({ markdown: 'x'.repeat(600 * 1024) }) })
        expect(big.status).toBe(413)
        closeStore(store)
    })
})

describe('public share serves only the assets the current text uses', () => {
    async function setup() {
        const store = new Store(':memory:')
        const report = store.reports.createReport({ namespace: 'default', title: 'Takedown Report', markdown: '' })
        const share = store.reports.createShare({ reportId: report.id, namespace: 'default' })
        const make = (fileName: string, mimeType: string) =>
            store.reports.createAsset({ reportId: report.id, namespace: 'default', fileName, storageKey: fileName, mimeType, size: 4 })
        const clip = make('clip.mp4', 'video/mp4')
        const kept = make('kept.png', 'image/png')
        const notes = make('notes.md', 'text/markdown')
        const linked = make('linked.png', 'image/png')
        const storageRoot = join(tmpdir(), `matemind-report-takedown-${Date.now()}-${Math.random()}`)
        await mkdir(join(storageRoot, report.id), { recursive: true })
        for (const a of [clip, kept, linked]) await writeFile(join(storageRoot, report.id, a.storageKey), 'data', 'utf8')
        await writeFile(join(storageRoot, report.id, notes.storageKey), `![linked](asset://${linked.id})`, 'utf8')
        const app = createPublicReportsRoutes({ store, reportsStorageDir: storageRoot })
        const get = async (assetId: string, token = share.token) => (await app.request(`http://localhost/share/r/${token}/assets/${assetId}`)).status
        const view = async (assetId: string) => (await app.request(`http://localhost/share/r/${share.token}/assets/${assetId}/view`)).status
        return { store, report, share, clip, kept, notes, linked, app, get, view }
    }

    it('① an asset the text uses answers 200 (markdown, a pasted share link, a markdown asset one level down)', async () => {
        const t = await setup()
        t.store.reports.updateReport({
            id: t.report.id,
            namespace: 'default',
            markdown: `![clip](asset://${t.clip.id})\n\n![kept](https://example.com/share/r/old-token/assets/${t.kept.id})\n\n[notes](asset://${t.notes.id})`
        })
        expect(await t.get(t.clip.id)).toBe(200)
        expect(await t.get(t.kept.id)).toBe(200)
        expect(await t.view(t.notes.id)).toBe(200)
        expect(await t.get(t.linked.id)).toBe(200)
        const res = await t.app.request(`http://localhost/share/r/${t.share.token}/assets/${t.clip.id}`)
        expect(res.headers.get('cache-control')).toBe('private, max-age=300')
        closeStore(t.store)
    })

    it('② an asset the text no longer uses answers 404 at the same share link, right after the update', async () => {
        const t = await setup()
        t.store.reports.updateReport({ id: t.report.id, namespace: 'default', markdown: `![clip](asset://${t.clip.id})\n\n![kept](asset://${t.kept.id})` })
        expect(await t.get(t.clip.id)).toBe(200)
        // The clip is taken down: same link, same id.
        t.store.reports.updateReport({ id: t.report.id, namespace: 'default', markdown: `![kept](asset://${t.kept.id})` })
        expect(await t.get(t.clip.id)).toBe(404)
        expect(await (await t.app.request(`http://localhost/share/r/${t.share.token}/assets/${t.clip.id}`, { headers: { Range: 'bytes=0-0' } })).status).toBe(404)
        expect(await t.get(t.kept.id)).toBe(200)
        // A new share link of the same report does not bring it back.
        const fresh = t.store.reports.createShare({ reportId: t.report.id, namespace: 'default' })
        expect(await t.get(t.clip.id, fresh.token)).toBe(404)
        // Never used at all: 404 too, and the markdown text asset viewer follows the same rule.
        expect(await t.get(t.linked.id)).toBe(404)
        expect(await t.view(t.notes.id)).toBe(404)
        closeStore(t.store)
    })

    it('a full page counts as the text', async () => {
        const t = await setup()
        t.store.reports.setPage(t.report.id, 'default', `<img src="/share/r/${t.share.token}/assets/${t.kept.id}">`)
        expect(await t.get(t.kept.id)).toBe(200)
        expect(await t.get(t.clip.id)).toBe(404)
        closeStore(t.store)
    })

    it('③ a revoked share answers 404 even for an asset the text uses', async () => {
        const t = await setup()
        t.store.reports.updateReport({ id: t.report.id, namespace: 'default', markdown: `![kept](asset://${t.kept.id})` })
        expect(await t.get(t.kept.id)).toBe(200)
        t.store.reports.revokeShareByNamespace(t.report.id, t.share.id, 'default')
        expect(await t.get(t.kept.id)).toBe(404)
        expect((await t.app.request(`http://localhost/share/r/${t.share.token}`)).status).toBe(404)
        closeStore(t.store)
    })
})

describe('the way out of an old cached app', () => {
    it('is a page of its own, not a report, and is never cached', async () => {
        const store = new Store(':memory:')
        const res = await createPublicReportsRoutes({ store, reportsStorageDir: '/tmp' }).request('http://localhost/share/r/_kit/fresh')
        const html = await res.text()
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toBe('no-store')
        // In a sandbox the page would have another origin and could not reach the worker.
        expect(res.headers.get('content-security-policy')).toBeNull()
        expect(html).toContain('unregister()')
        expect(html).toContain("location.replace('/')")
        closeStore(store)
    })
})
