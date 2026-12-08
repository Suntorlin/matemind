import { bodyLimit } from 'hono/body-limit'
import { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { marked, type Tokens } from 'marked'

import type { Store, StoredReportAsset, StoredReportShare } from '../../store'
import { calloutOf, escapeHtml, renderLayoutBlock, type BlockContext } from './reportBlocks'
import { REPORT_GUIDE_MD, sampleSvg } from './reportGuide'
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

function mediaKind(mimeType: string | null): 'image' | 'video' | 'audio' | 'file' | null {
    if (mimeType === null) return null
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

/** Where fenced code blocks sit in a markdown text, so a rewrite can leave code examples alone. */
function fencedRanges(markdown: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = []
    let offset = 0
    let open: { start: number; fence: string } | null = null
    for (const line of markdown.split('\n')) {
        const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1]
        if (fence && !open) open = { start: offset, fence }
        else if (fence && open && fence[0] === open.fence[0] && fence.length >= open.fence.length && line.trim() === fence) {
            ranges.push([open.start, offset + line.length])
            open = null
        }
        offset += line.length + 1
    }
    if (open) ranges.push([open.start, markdown.length])
    return ranges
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
            case 'video':
                return renderMediaFigure(`<video controls playsinline preload="metadata" src="${src}"></video>`, token.text)
            case 'audio':
                return renderMediaFigure(`<audio controls preload="metadata" src="${src}"></audio>`, token.text)
            case 'file':
                return `<a href="${src}" target="_blank" rel="noreferrer">${escapeHtml(token.text || url)}</a>`
            default:
                return defaultImage({ ...token, href: url })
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

function toPublicAssetViewUrl(token: string, assetId: string): string {
    return `/share/r/${encodeURIComponent(token)}/assets/${encodeURIComponent(assetId)}/view`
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

function isImageAsset(asset: StoredReportAsset): boolean {
    return asset.mimeType.toLowerCase().startsWith('image/')
}

function isTextAsset(asset: StoredReportAsset): boolean {
    const mime = asset.mimeType.toLowerCase()
    const ext = normalizeAssetExt(asset.fileName)
    return mime.startsWith('text/') || mime === 'application/json' || ext === 'TXT' || ext === 'MD'
}

function renderAssetCard(token: string, asset: StoredReportAsset): string {
    const inlineUrl = toPublicAssetUrl(token, asset.id)
    const viewUrl = isTextAsset(asset) ? toPublicAssetViewUrl(token, asset.id) : inlineUrl
    const downloadUrl = toPublicAssetDownloadUrl(token, asset.id)
    const label = escapeHtml(asset.caption ?? asset.fileName)
    const meta = `${normalizeAssetExt(asset.fileName)} · ${escapeHtml(asset.mimeType)}`

    if (isImageAsset(asset)) {
        return `<figure class="asset-card">
            <a class="asset-preview asset-preview-image" href="${escapeHtml(viewUrl)}" target="_blank" rel="noreferrer">
                <img src="${escapeHtml(inlineUrl)}" alt="${label}" loading="lazy" />
            </a>
            <figcaption>
                <div class="asset-title">${label}</div>
                <div class="muted">${meta}</div>
                <div class="asset-actions">
                    <a href="${escapeHtml(viewUrl)}" target="_blank" rel="noreferrer">打开</a>
                    <a href="${escapeHtml(downloadUrl)}">下载</a>
                </div>
            </figcaption>
        </figure>`
    }

    const kind = mediaKind(asset.mimeType)
    if (kind === 'video' || kind === 'audio') {
        const player = kind === 'video'
            ? `<video controls playsinline preload="metadata" src="${escapeHtml(inlineUrl)}"></video>`
            : `<audio controls preload="metadata" src="${escapeHtml(inlineUrl)}"></audio>`
        return `<figure class="asset-card">
            <div class="asset-preview asset-preview-media">${player}</div>
            <figcaption>
                <div class="asset-title">${label}</div>
                <div class="muted">${meta}</div>
                <div class="asset-actions">
                    <a href="${escapeHtml(downloadUrl)}">下载</a>
                </div>
            </figcaption>
        </figure>`
    }

    const assetKind = (() => {
        const ext = normalizeAssetExt(asset.fileName)
        return isTextAsset(asset) && ext === 'FILE' ? 'TEXT' : ext
    })()
    return `<figure class="asset-card">
        <a class="asset-preview asset-preview-generic" href="${escapeHtml(viewUrl)}" target="_blank" rel="noreferrer">
            <span class="asset-ext">${escapeHtml(assetKind)}</span>
        </a>
        <figcaption>
            <div class="asset-title">${label}</div>
            <div class="muted">${meta}</div>
            <div class="asset-actions">
                ${isTextAsset(asset)
                    ? `<a href="${escapeHtml(viewUrl)}" target="_blank" rel="noreferrer">打开</a>`
                    : ''
                }
                <a href="${escapeHtml(downloadUrl)}">下载</a>
            </div>
        </figcaption>
    </figure>`
}

/** The status as a coloured pill: green for done, red for failed, amber for waiting, grey otherwise. */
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

function pageShell(options: { title: string; body: string; script: boolean; embed?: boolean; theme?: 'dark' | 'light' | null }): string {
    const attrs = options.embed ? ` class="embed"${options.theme ? ` data-theme="${options.theme}"` : ''}` : ''
    return `<!doctype html>
<html lang="zh-CN"${attrs}>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(options.title)} · Matemind</title>
${options.embed ? '  <base target="_blank" />\n' : ''}  <style>${REPORT_CSS}</style>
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
}): string {
    const assetsById = new Map(options.assets.map((asset) => [asset.id, asset]))
    const usedAssetIds = new Set<string>()
    const markdownHtml = renderMarkdown(options.markdown, (assetId) => {
        const asset = assetsById.get(assetId)
        if (asset) usedAssetIds.add(assetId)
        return { url: toPublicAssetUrl(options.token, assetId), mimeType: asset?.mimeType ?? null }
    })

    const extraAssets = options.assets.filter((asset) => !usedAssetIds.has(asset.id))
    const extraAssetsHtml = extraAssets.length > 0
        ? `<h2>附件</h2>
            <div class="asset-grid">
                ${extraAssets.map((asset) => renderAssetCard(options.token, asset)).join('\n')}
            </div>`
        : ''

    const updated = new Date(options.updatedAt).toISOString()
    const meta = `<div class="meta">${statusPill(options.status)}<span>更新于 <time data-local datetime="${escapeHtml(updated)}">${escapeHtml(updated)}</time></span></div>`
    // The status line goes under the title, whether the page or the markdown writes the title.
    const ownTitle = startsWithTitle(options.markdown)
    const head = ownTitle ? '' : `<h1>${escapeHtml(options.title)}</h1>\n${meta}`
    const content = ownTitle ? markdownHtml.replace('</h1>', `</h1>\n${meta}`) : markdownHtml

    return pageShell({
        title: options.title,
        script: true,
        body: `<div class="layout"><main class="doc">
${head}
${content || '<p class="muted">（空报告）</p>'}
${extraAssetsHtml}
</main></div>`
    })
}

export function createPublicReportsRoutes(options: {
    store: Store
    reportsStorageDir: string
}): Hono {
    const app = new Hono()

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
        token: '_kit', title: 'Matemind 报告布局规范', status: '', updatedAt: Date.now(), markdown: REPORT_GUIDE_MD, assets: []
    })))
    app.get('/share/r/_kit/guide.md', (c) => c.body(REPORT_GUIDE_MD, 200, { ...kitHeaders, 'Content-Type': 'text/markdown; charset=utf-8' }))
    app.get('/share/r/_kit/sample/:name', (c) => {
        const svg = sampleSvg(c.req.param('name'))
        return svg ? c.body(svg, 200, { ...kitHeaders, 'Content-Type': 'image/svg+xml' }) : c.text('Not found', 404)
    })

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
            assets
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

        const asset = options.store.reports.getAsset(report.id, assetId)
        if (!asset || !isTextAsset(asset)) {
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

    app.get('/share/r/:token/assets/:assetId', (c) => {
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

        const asset = options.store.reports.getAsset(report.id, assetId)
        if (!asset) {
            return c.text('Asset not found', 404)
        }

        const file = Bun.file(reportAssetPath(options.reportsStorageDir, report.id, asset.storageKey))
        const headers: Record<string, string> = {
            'Content-Type': asset.mimeType,
            'Cache-Control': 'public, max-age=3600',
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
