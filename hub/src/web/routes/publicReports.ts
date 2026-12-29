import { bodyLimit } from 'hono/body-limit'
import { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { marked, type Tokens } from 'marked'

import { CLEANED_SVG, cleanedAsset } from '../../cleanup/trash'
import type { Store, StoredReportAsset, StoredReportShare } from '../../store'
import { calloutOf, escapeHtml, fencedRanges, renderLayoutBlock, type BlockContext } from './reportBlocks'
import { REPORT_GUIDE_MD, sampleSvg } from './reportGuide'
import { LONG_CSS, takeLongMark } from './reportLong'
import { embedFullPage, REPORT_CSS, REPORT_JS, REPORT_KIT_CSS_PATH, REPORT_KIT_JS_PATH } from './reportTheme'


/**
 * A share link opens until it is revoked and until it expires. A report on show in the gallery keeps its links
 * open past their expiry, for as long as it stays on show.
 */
function shareOpens(share: StoredReportShare, store: Store): boolean {
    if (share.revokedAt !== null) {
        return false
    }
    if (share.expiresAt !== null && Date.now() > share.expiresAt) {
        return store.reports.isOnShow(share.reportId)
    }
    return true
}

/**
 * The asset ids a text refers to: `asset://<id>`, and share asset links (`/share/r/<token>/assets/<id>`) pasted with
 * any token. The same two forms the share page renders as assets.
 */
const ASSET_REF = /asset:\/\/([^\s)"'<>\]#?/]+)|\/share\/r\/[^/\s"'()<>]+\/assets\/([^/\s"'()<>?#\]]+)/g

export function assetRefsIn(text: string | null | undefined): Set<string> {
    const ids = new Set<string>()
    if (!text) return ids
    for (const match of text.matchAll(ASSET_REF)) {
        const raw = (match[1] ?? match[2] ?? '').trim()
        if (!raw) continue
        try {
            ids.add(decodeURIComponent(raw))
        } catch {
            ids.add(raw)
        }
    }
    return ids
}

type ReferencedCache = Map<string, { stamp: string; ids: Set<string> }>
const REFERENCED_CACHE_MAX = 500

/**
 * The assets the report's current text uses: its markdown, its full page, and the assets linked from a markdown
 * text asset it uses (the /view page renders those; one level). A public share link serves only these: an upload
 * the text no longer uses (replaced, or taken down for copyright) answers 404 at every share link.
 * Cached per report until the report or its page changes; a video asks for many byte ranges.
 */
export async function referencedAssetIds(store: Pick<Store, 'reports'>, storageDir: string, reportId: string, cache: ReferencedCache = new Map()): Promise<Set<string>> {
    const report = store.reports.getReport(reportId)
    if (!report) return new Set()
    // The text's hash too: two updates inside one millisecond keep the same updatedAt.
    const stamp = `${report.updatedAt}:${Bun.hash(report.markdown ?? '')}:${store.reports.pageUpdatedAt(reportId) ?? 0}`
    const hit = cache.get(reportId)
    if (hit && hit.stamp === stamp) return hit.ids
    const ids = assetRefsIn(report.markdown)
    if (store.reports.pageUpdatedAt(reportId) !== null) {
        for (const id of assetRefsIn(store.reports.getPageText(reportId))) ids.add(id)
    }
    for (const id of [...ids]) {
        const asset = store.reports.getAsset(reportId, id)
        if (!asset || normalizeAssetExt(asset.fileName) !== 'MD') continue
        const text = await readFile(reportAssetPath(storageDir, reportId, asset.storageKey), 'utf8').catch(() => null)
        for (const linked of assetRefsIn(text)) ids.add(linked)
    }
    if (cache.size >= REFERENCED_CACHE_MAX) cache.delete(cache.keys().next().value as string)
    cache.set(reportId, { stamp, ids })
    return ids
}

/** A report asset as the markdown sees it: where the reader gets it, and its type when the report has it. */
type AssetLink = { url: string; mimeType: string | null }
type AssetResolver = (assetId: string) => AssetLink

/** The id in a share asset link (`https://<host>/share/r/<token>/assets/<id>`) that an agent pasted in place of asset://<id>. */
const SHARE_ASSET_PATH = /^\/share\/r\/[^/]+\/assets\/([^/]+)$/

function resolveLink(rawUrl: string, resolveAsset: AssetResolver): AssetLink {
    const trimmed = rawUrl.trim()
    if (!trimmed) {
        return { url: '#', mimeType: null }
    }

    if (trimmed.startsWith('asset://')) {
        const assetId = trimmed.slice('asset://'.length).trim()
        if (!assetId) {
            return { url: '#', mimeType: null }
        }
        return resolveAsset(assetId)
    }

    if (trimmed.startsWith('#') || trimmed.startsWith('/')) {
        return { url: trimmed, mimeType: null }
    }

    try {
        const parsed = new URL(trimmed)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
            const shareAssetId = SHARE_ASSET_PATH.exec(parsed.pathname)?.[1]
            if (shareAssetId) {
                const asset = resolveAsset(decodeURIComponent(shareAssetId))
                if (asset.mimeType !== null) {
                    return asset
                }
            }
            return { url: parsed.toString(), mimeType: null }
        }
        return { url: '#', mimeType: null }
    } catch {
        return { url: '#', mimeType: null }
    }
}

/** In place of a type: the cleanup took this file away. */
const CLEANED = 'matemind/cleaned'
/** The answer for a file that the cleanup took away: a picture says it in its place, anything else in words. */
export const cleanedResponse = (mimeType: string): Response => (mimeType.toLowerCase().startsWith('image/')
    ? new Response(CLEANED_SVG, { headers: { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
    : new Response('已清理', { status: 410, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }))

function mediaKind(mimeType: string | null): 'image' | 'video' | 'audio' | 'file' | 'cleaned' | null {
    if (mimeType === null) return null
    if (mimeType === CLEANED) return 'cleaned'
    const mime = mimeType.toLowerCase()
    if (mime.startsWith('image/')) return 'image'
    if (mime.startsWith('video/')) return 'video'
    if (mime.startsWith('audio/')) return 'audio'
    return 'file'
}

function renderMediaFigure(media: string, caption: string): string {
    const figcaption = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''
    return `<figure class="inline-media">${media}${figcaption}</figure>`
}

/**
 * Agents write <details><summary>title</summary>...</details> out of habit. Raw HTML is escaped, so that
 * showed as stray tags; lay it out as the details block instead. Code examples are left as written.
 */
export function rawDetailsToBlocks(markdown: string): string {
    const code = fencedRanges(markdown)
    return markdown.replace(/<details[^>]*>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi, (match, title: string, body: string, at: number) => {
        if (code.some(([start, end]) => at >= start && at < end)) return match
        const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length))
        const ticks = '`'.repeat(Math.max(3, longest + 1))
        return `\n${ticks}details ${title.replace(/\s+/g, ' ').trim()}\n${body.trim()}\n${ticks}\n`
    })
}

function renderMarkdown(markdown: string, resolveAsset: AssetResolver): string {
    const renderer = new marked.Renderer()
    const defaultLink = renderer.link.bind(renderer)
    const defaultImage = renderer.image.bind(renderer)

    renderer.link = (token: Tokens.Link) => {
        const { url } = resolveLink(token.href, resolveAsset)
        return defaultLink({ ...token, href: url })
    }

    // ![caption](asset://<id>) shows the asset where it stands: a player for video and audio, a link for other files.
    renderer.image = (token: Tokens.Image) => {
        const { url, mimeType } = resolveLink(token.href, resolveAsset)
        const src = escapeHtml(url)
        switch (mediaKind(mimeType)) {
            case 'cleaned':
                return `<figure class="cleaned">已清理${token.text ? `<figcaption>${escapeHtml(token.text)}</figcaption>` : ''}</figure>`
            case 'video':
                return renderMediaFigure(`<video controls playsinline preload="metadata" src="${src}"></video>`, token.text)
            case 'audio':
                return renderMediaFigure(`<audio controls preload="metadata" src="${src}"></audio>`, token.text)
            case 'file': {
                // A report file opens in place and downloads from the link beside it (no separate attachments list).
                const open = `<a href="${src}" target="_blank" rel="noreferrer">${escapeHtml(token.text || url)}</a>`
                if (!/\/share\/r\/[^/]+\/assets\//.test(url)) return open
                const sep = url.includes('?') ? '&' : '?'
                return `${open} <a class="dl" href="${escapeHtml(url + sep + 'download=1')}" download>下载</a>`
            }
            default:
                // Loaded when the reader gets near, decoded off the main thread: a report with dozens of full-size
                // pictures otherwise pulls them all at once, and a phone runs out of memory or keeps jumping.
                return defaultImage({ ...token, href: url }).replace(/^<img /, '<img loading="lazy" decoding="async" ')
        }
    }

    const options = { async: false as const, gfm: true, breaks: true, renderer }
    let decisionCount = 0
    const ctx: BlockContext = {
        inner: (source) => marked.parse(source, options),
        inline: (source) => marked.parseInline(source, options),
        nextDecision: () => ++decisionCount
    }

    // A paragraph of only images and players is a figure; two or more side by side make a gallery.
    const defaultParagraph = renderer.paragraph.bind(renderer)
    renderer.paragraph = (token: Tokens.Paragraph) => {
        const parts = token.tokens.filter((t) => !(t.type === 'text' && !t.raw.trim()) && t.type !== 'br')
        if (parts.length === 0 || !parts.every((t) => t.type === 'image')) {
            return defaultParagraph(token)
        }
        const figures = parts.map((t) => {
            const html = renderer.image(t as Tokens.Image)
            if (html.startsWith('<figure')) return html
            if (html.startsWith('<a ')) return `<p>${html}</p>`
            return renderMediaFigure(html, (t as Tokens.Image).text)
        })
        return figures.length > 1 ? `<div class="gallery">${figures.join('\n')}</div>\n` : figures.join('\n')
    }

    // A fence named after a layout block (stats, split, cards, ...) lays its content out; other fences are code.
    const defaultCode = renderer.code.bind(renderer)
    renderer.code = (token: Tokens.Code) => renderLayoutBlock(token.lang, token.text, ctx) ?? defaultCode(token)

    // > [!WARNING] and the other GitHub alert names make a callout with a label.
    const defaultBlockquote = renderer.blockquote.bind(renderer)
    renderer.blockquote = (token: Tokens.Blockquote) => {
        const [first = '', ...rest] = token.text.split('\n')
        const callout = calloutOf(first)
        if (!callout) return defaultBlockquote(token)
        const body = [callout.rest, ...rest].join('\n').trim()
        return `<div class="callout ${callout.tone}"><div class="cl">${callout.label}</div>${ctx.inner(body)}</div>\n`
    }

    // Raw HTML is shown as text, except a bare line break, which tables often need.
    renderer.html = (token: Tokens.HTML | Tokens.Tag) => /^<br\s*\/?>$/i.test(token.text.trim()) ? '<br>' : escapeHtml(token.text)

    return marked.parse(rawDetailsToBlocks(markdown), options)
}

function reportAssetPath(root: string, reportId: string, storageKey: string): string {
    return join(root, reportId, storageKey)
}

function toPublicAssetUrl(token: string, assetId: string): string {
    return `/share/r/${encodeURIComponent(token)}/assets/${encodeURIComponent(assetId)}`
}

function toPublicAssetDownloadUrl(token: string, assetId: string): string {
    return `${toPublicAssetUrl(token, assetId)}?download=1`
}

function toContentDisposition(fileName: string, mode: 'inline' | 'attachment'): string {
    const safeFileName = fileName.replace(/"/g, '')
    return `${mode}; filename="${safeFileName}"`
}

/** One `bytes=start-end` range (end inclusive). Several ranges or a malformed header read as no range: the whole file. */
export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
    const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null
    if (!match || (match[1] === '' && match[2] === '')) return null
    if (match[1] === '') {
        const suffix = Number(match[2])
        if (suffix === 0 || size === 0) return 'unsatisfiable'
        return { start: Math.max(0, size - suffix), end: size - 1 }
    }
    const start = Number(match[1])
    const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
    if (start >= size || end < start) return 'unsatisfiable'
    return { start, end }
}

function normalizeAssetExt(fileName: string): string {
    const match = /\.([a-z0-9]+)$/i.exec(fileName.trim())
    return match?.[1]?.toUpperCase() ?? 'FILE'
}

function isTextAsset(asset: StoredReportAsset): boolean {
    const mime = asset.mimeType.toLowerCase()
    const ext = normalizeAssetExt(asset.fileName)
    return mime.startsWith('text/') || mime === 'application/json' || ext === 'TXT' || ext === 'MD'
}

function statusPill(status: string): string {
    const tone = /pass|ok|success|done|完成|通过|已上线/i.test(status)
        ? 'ok'
        : /fail|error|blocked|失败|阻塞/i.test(status)
            ? 'bad'
            : /wait|pending|review|draft|待|草稿|进行/i.test(status)
                ? 'warn'
                : ''
    if (!status || status === 'unknown') return ''
    return `<span class="pill${tone ? ` ${tone}` : ''}">${escapeHtml(status)}</span>`
}

function pageShell(options: { title: string; body: string; script: boolean; embed?: boolean; theme?: 'dark' | 'light' | null; long?: boolean }): string {
    const attrs = options.embed ? ` class="embed"${options.theme ? ` data-theme="${options.theme}"` : ''}` : ''
    return `<!doctype html>
<html lang="zh-CN"${attrs}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(options.title)} · Matemind</title>
${options.embed ? '  <base target="_blank" />\n' : ''}  <style>${REPORT_CSS}${options.long ? LONG_CSS : ''}</style>
  <script>(function(q){if(/[?&]embed=1/.test(q)){document.documentElement.classList.add('embed');var b=document.createElement('base');b.target='_blank';document.head.appendChild(b)}var t=(q.match(/[?&]theme=(dark|light)/)||[])[1];if(t)document.documentElement.setAttribute('data-theme',t)})(location.search)</script>
</head>
<body>
${options.body}
${options.script ? `<script>${REPORT_JS}</script>` : ''}
</body>
</html>`
}

function buildAssetPageHtml(options: {
    token: string
    reportTitle: string
    asset: StoredReportAsset
    contentHtml: string
}): string {
    return pageShell({
        title: `${options.asset.fileName} · ${options.reportTitle}`,
        script: false,
        body: `<div class="layout"><main class="doc">
    <h1>${escapeHtml(options.asset.caption ?? options.asset.fileName)}</h1>
    <div class="meta"><span class="pill">${escapeHtml(options.asset.fileName)}</span><span class="pill">${escapeHtml(options.asset.mimeType)}</span></div>
    ${options.contentHtml}
    <p class="asset-actions">
      <a href="${escapeHtml(`/share/r/${encodeURIComponent(options.token)}`)}">返回报告</a>
      <a href="${escapeHtml(toPublicAssetDownloadUrl(options.token, options.asset.id))}">下载</a>
    </p>
</main></div>`
    })
}

/** True when the markdown opens with its own "# " title, so the page does not print the title twice. */
function startsWithTitle(markdown: string): boolean {
    return /^\s*#\s+\S/.test(markdown)
}

function buildSharePageHtml(options: {
    token: string
    title: string
    status: string
    updatedAt: number
    markdown: string
    assets: StoredReportAsset[]
    /** Files that the cleanup took away. */ isCleaned: (assetId: string) => boolean
}): string {
    const assetsById = new Map(options.assets.map((asset) => [asset.id, asset]))
    const { long, markdown } = takeLongMark(options.markdown)
    const markdownHtml = renderMarkdown(markdown, (assetId) => {
        const asset = assetsById.get(assetId)
        return { url: toPublicAssetUrl(options.token, assetId), mimeType: options.isCleaned(assetId) ? CLEANED : asset?.mimeType ?? null }
    })

    // No attachments list: an upload the text does not use is an old version nobody reads. Files in the text download
    // from the link beside them, images from the viewer.
    const updated = new Date(options.updatedAt).toISOString()
    const meta = `<div class="meta">${statusPill(options.status)}<span>更新于 <time data-local datetime="${escapeHtml(updated)}">${escapeHtml(updated)}</time></span></div>`
    // The status line goes under the title, whether the page or the markdown writes the title.
    const ownTitle = startsWithTitle(markdown)
    const head = ownTitle ? '' : `<h1>${escapeHtml(options.title)}</h1>\n${meta}`
    const content = ownTitle ? markdownHtml.replace('</h1>', `</h1>\n${meta}`) : markdownHtml

    return pageShell({
        title: options.title,
        script: true,
        long,
        body: `<div class="layout"><main class="doc">
${head}
${content || '<p class="muted">（空报告）</p>'}
</main></div>`
    })
}

const FRESH_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>打开最新版</title></head>
<body style="font:16px/1.6 system-ui;padding:2rem"><p id="t">正在清掉旧页面，马上打开最新版。</p><p><a href="/">没有自动打开，点这里</a></p>
<script>(async () => {
  try {
    const all = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : []
    await Promise.all(all.map((r) => r.unregister()))
    if (window.caches) await Promise.all((await caches.keys()).map((k) => caches.delete(k)))
    location.replace('/')
  } catch (e) { document.getElementById('t').textContent = '没清掉。关掉这个网站的其他标签页，再打开一次这个地址。' }
})()</script></body></html>`

export function createPublicReportsRoutes(options: {
    store: Store
    reportsStorageDir: string
}): Hono {
    const app = new Hono()
    const referenced: ReferencedCache = new Map()

    // A reply that is not a report gets the report look too: the app posts the turn's final reply and shows
    // the page in a sandboxed frame (opaque origin), so nothing in the markdown can reach the app.
    app.post('/share/r/_kit/render', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.text('Too large', 413) }), async (c) => {
        // JSON only: a cross-site form can only send text/plain or form data.
        if (!(c.req.header('content-type') ?? '').startsWith('application/json')) return c.text('Unsupported media type', 415)
        const body = await c.req.json().catch(() => null) as { markdown?: unknown; theme?: unknown } | null
        const markdown = typeof body?.markdown === 'string' ? body.markdown.slice(0, 400_000) : ''
        const theme = body?.theme === 'dark' || body?.theme === 'light' ? body.theme : null
        const content = renderMarkdown(markdown, () => ({ url: '', mimeType: null }))
        return c.html(pageShell({
            title: 'Matemind',
            script: true,
            embed: true,
            theme,
            body: `<div class="layout"><main class="doc">\n${content || '<p class="muted">（空）</p>'}\n</main></div>`
        }), 200, {
            'Cache-Control': 'no-store',
            // Opened on its own, this page gets no origin of its own; the app shows it in a sandboxed frame anyway.
            'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox'
        })
    })

    // The report look for a full HTML page: <link rel="stylesheet" href="/share/r/_kit/report.css"> and
    // <script src="/share/r/_kit/report.js" defer></script>, with the content in <div class="layout"><main class="doc">.
    const kitHeaders = { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' }
    app.get(REPORT_KIT_CSS_PATH, (c) => c.body(REPORT_CSS, 200, { ...kitHeaders, 'Content-Type': 'text/css; charset=utf-8' }))
    app.get(REPORT_KIT_JS_PATH, (c) => c.body(REPORT_JS, 200, { ...kitHeaders, 'Content-Type': 'text/javascript; charset=utf-8' }))

    // The layout guide: the page shows every block; the markdown is what an agent reads to write a report.
    app.get('/share/r/_kit/guide', (c) => c.html(buildSharePageHtml({
        token: '_kit', title: 'Matemind 报告布局规范', status: '', updatedAt: Date.now(), markdown: REPORT_GUIDE_MD, assets: [], isCleaned: () => false
    })))
    app.get('/share/r/_kit/guide.md', (c) => c.body(REPORT_GUIDE_MD, 200, { ...kitHeaders, 'Content-Type': 'text/markdown; charset=utf-8' }))
    app.get('/share/r/_kit/sample/:name', (c) => {
        const svg = sampleSvg(c.req.param('name'))
        return svg ? c.body(svg, 200, { ...kitHeaders, 'Content-Type': 'image/svg+xml' }) : c.text('Not found', 404)
    })

    // The way out for a browser that is stuck on an old app: its service worker opens the cached app for every page and also
    // catches the way back from the login in front of the hub (Cloudflare Access), so signing in again does not help.
    // It leaves /share/ alone, and this path needs no login. Only the worker and the cached files go; nothing is signed out.
    app.get('/share/r/_kit/fresh', (c) => c.html(FRESH_PAGE, 200, { 'Cache-Control': 'no-store' }))

    const cleaned = (reportId: string, assetId: string) => cleanedAsset(options.store.database, options.reportsStorageDir, reportId, assetId)

    app.get('/share/r/:token', (c) => {
        const token = c.req.param('token')
        const share = options.store.reports.getShareByToken(token)
        if (!share || !shareOpens(share, options.store)) {
            return c.text('Report share not found', 404)
        }

        const report = options.store.reports.getReport(share.reportId)
        if (!report) {
            return c.text('Report not found', 404)
        }

        // A report with a full page shows it as is. The sandbox gives the page an opaque origin, so its scripts
        // run but cannot reach this site's cookies or storage. ?view=markdown still shows the markdown.
        const page = c.req.query('view') === 'markdown' ? null : options.store.reports.getPage(report.id)
        if (page) {
            // Inside the app (?embed=1) the page gets a small script that sizes the app's frame to it.
            const body = c.req.query('embed') === '1' ? embedFullPage(page.html) : page.html
            return c.body(body, 200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads allow-forms',
                'Cache-Control': 'no-cache',
                'X-Content-Type-Options': 'nosniff'
            })
        }

        const assets = options.store.reports.listAssets(report.id)
        const html = buildSharePageHtml({
            token,
            title: report.title,
            status: report.status,
            updatedAt: report.updatedAt,
            markdown: report.markdown,
            assets,
            isCleaned: (assetId) => cleaned(report.id, assetId) !== null
        })

        return c.html(html)
    })

    app.get('/share/r/:token/assets/:assetId/view', async (c) => {
        const token = c.req.param('token')
        const assetId = c.req.param('assetId')

        const share = options.store.reports.getShareByToken(token)
        if (!share || !shareOpens(share, options.store)) {
            return c.text('Asset not found', 404)
        }

        const report = options.store.reports.getReport(share.reportId)
        if (!report) {
            return c.text('Asset not found', 404)
        }

        const taken = cleaned(report.id, assetId)
        if (taken) return cleanedResponse(taken.mimeType)
        const asset = options.store.reports.getAsset(report.id, assetId)
        if (!asset || !isTextAsset(asset) || !(await referencedAssetIds(options.store, options.reportsStorageDir, report.id, referenced)).has(asset.id)) {
            return c.text('Asset not found', 404)
        }

        const filePath = reportAssetPath(options.reportsStorageDir, report.id, asset.storageKey)
        const raw = await readFile(filePath, 'utf8').catch(() => null)
        if (raw === null) {
            return c.text('Asset not found', 404)
        }

        const contentHtml = normalizeAssetExt(asset.fileName) === 'MD'
            ? renderMarkdown(raw, (linkedAssetId) => ({
                url: toPublicAssetUrl(token, linkedAssetId),
                mimeType: options.store.reports.getAsset(report.id, linkedAssetId)?.mimeType ?? null
            }))
            : `<pre><code>${escapeHtml(raw)}</code></pre>`

        return c.html(buildAssetPageHtml({
            token,
            reportTitle: report.title,
            asset,
            contentHtml
        }))
    })

    app.get('/share/r/:token/assets/:assetId', async (c) => {
        const token = c.req.param('token')
        const assetId = c.req.param('assetId')
        const download = c.req.query('download') === '1'

        const share = options.store.reports.getShareByToken(token)
        if (!share || !shareOpens(share, options.store)) {
            return c.text('Asset not found', 404)
        }

        const report = options.store.reports.getReport(share.reportId)
        if (!report) {
            return c.text('Asset not found', 404)
        }

        const taken = cleaned(report.id, assetId)
        if (taken) return cleanedResponse(taken.mimeType)
        const asset = options.store.reports.getAsset(report.id, assetId)
        if (!asset || !(await referencedAssetIds(options.store, options.reportsStorageDir, report.id, referenced)).has(asset.id)) {
            return c.text('Asset not found', 404)
        }

        const file = Bun.file(reportAssetPath(options.reportsStorageDir, report.id, asset.storageKey))
        const headers: Record<string, string> = {
            'Content-Type': asset.mimeType,
            // private and short: once the text drops an asset, a browser or proxy keeps it 5 minutes at most.
            'Cache-Control': 'private, max-age=300',
            'X-Content-Type-Options': 'nosniff',
            'Content-Disposition': toContentDisposition(asset.fileName, download ? 'attachment' : 'inline'),
            'Accept-Ranges': 'bytes'
        }

        // Safari plays a <video> only when the server answers byte ranges with 206.
        const range = parseByteRange(c.req.header('range'), file.size)
        if (range === 'unsatisfiable') {
            return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${file.size}` } })
        }
        if (range) {
            return new Response(file.slice(range.start, range.end + 1), {
                status: 206,
                headers: {
                    ...headers,
                    'Content-Range': `bytes ${range.start}-${range.end}/${file.size}`,
                    'Content-Length': `${range.end - range.start + 1}`
                }
            })
        }
        return new Response(file, { headers })
    })

    return app
}
