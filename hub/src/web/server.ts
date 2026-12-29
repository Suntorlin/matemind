import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { logger } from 'hono/logger'
import { redactUrlSecrets } from '../utils/redact'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { configuration } from '../configuration'
import { PROTOCOL_VERSION } from '@matemind/protocol'
import type { SyncEngine } from '../sync/syncEngine'
import { createAuthMiddleware, type WebAppEnv } from './middleware/auth'
import { brainRoomOptionsFromEnv, createBrainRoomRoutes } from './routes/brainRoom'
import { createAuthRoutes } from './routes/auth'
import { createBindRoutes } from './routes/bind'
import { createEventsRoutes } from './routes/events'
import { createSessionsRoutes } from './routes/sessions'
import { createMessagesRoutes } from './routes/messages'
import { createTeamControlRoutes } from './routes/teamControl'
import { createTurnsRoutes } from './routes/turns'
import { createPermissionsRoutes } from './routes/permissions'
import { createMachinesRoutes } from './routes/machines'
import { createGitRoutes } from './routes/git'
import { createCliRoutes } from './routes/cli'
import { createPushRoutes } from './routes/push'
import { createVoiceRoutes } from './routes/voice'
import { createUsageRoutes } from './routes/usage'
import { createGroupsRoutes } from './routes/groups'
import { createMemoryRoutes } from './routes/memory'
import { createMemoriesRoutes } from './routes/memories'
import { createCompanionJournalRoutes } from './routes/companionJournal'
import { createReportsRoutes } from './routes/reports'
import { createPublicReportsRoutes } from './routes/publicReports'
import { createPrivateSharesMiddleware } from './middleware/privateShares'
import { readInstanceFlags } from '../v2/kernel/flags'
import { createGalleryRoutes } from './routes/gallery'
import { createReportNotesRoutes } from './routes/reportNotes'
import type { ReportPublicBaseUrlSettings } from '../config/reportPublicBaseUrl'
import { createEmployeeRoutes } from './routes/employees'
import { createProtocolRoutes } from './routes/protocol'
import { createInboundRoutes } from './routes/inbound'
import { createSettingsRoutes } from './routes/settings'
import { createBackupRoutes } from './routes/backup'
import type { BackupKeeper } from '../backup/keeper'
import { createCleanupRoutes } from './routes/cleanup'
import type { CleanupKeeper } from '../cleanup/keeper'
import type { SSEManager } from '../sse/sseManager'
import type { VisibilityTracker } from '../visibility/visibilityTracker'
import type { Server as BunServer } from 'bun'
import type { Server as SocketEngine } from '@socket.io/bun-engine'
import type { WebSocketData } from '@socket.io/bun-engine'
import { loadEmbeddedAssetMap, type EmbeddedWebAsset } from './embeddedAssets'
import { createCompressionMiddleware, serveCompressedStaticFile } from './compression'
import { isBunCompiled } from '../utils/bunCompiled'
import type { Store } from '../store'
import type { V2App } from '../v2/boot'

function findWebappDistDir(): { distDir: string; indexHtmlPath: string } {
    const candidates = [
        join(process.cwd(), '..', 'web', 'dist'),
        join(import.meta.dir, '..', '..', '..', 'web', 'dist'),
        join(process.cwd(), 'web', 'dist')
    ]

    for (const distDir of candidates) {
        const indexHtmlPath = join(distDir, 'index.html')
        if (existsSync(indexHtmlPath)) {
            return { distDir, indexHtmlPath }
        }
    }

    const distDir = candidates[0]
    return { distDir, indexHtmlPath: join(distDir, 'index.html') }
}

// Vite fingerprints everything under /assets/, so those can be cached forever. The entry
// points that reference them must revalidate: Cloudflare caches .js at the edge for hours,
// which kept serving the previous sw.js (and its precached index.html) after a deploy.
function webCacheControl(pathname: string): string | null {
    if (pathname.startsWith('/assets/')) {
        return 'public, max-age=31536000, immutable'
    }
    if (pathname === '/sw.js' || pathname === '/index.html' || pathname === '/manifest.webmanifest') {
        return 'no-cache'
    }
    return null
}

async function serveEmbeddedAsset(
    asset: EmbeddedWebAsset,
    pathname: string,
    reqHeaders: Headers,
    method: string
): Promise<Response> {
    const cacheControl = webCacheControl(pathname)
    const compressed = await serveCompressedStaticFile({
        filePath: asset.sourcePath,
        cacheControl,
        reqHeaders,
        method,
        mimeType: asset.mimeType
    })
    if (compressed) {
        return compressed
    }
    const headers: Record<string, string> = { 'Content-Type': asset.mimeType }
    if (cacheControl) {
        headers['Cache-Control'] = cacheControl
    }
    return new Response(Bun.file(asset.sourcePath), { headers })
}

function isStaticAssetRequest(pathname: string): boolean {
    return /\.(?:js|css|map|json|webmanifest|wasm|png|jpe?g|gif|svg|webp|ico|woff2?|ttf)$/i.test(pathname)
}

function createWebApp(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    vapidPublicKey: string
    reportsStorageDir: string
    reportPublicBaseUrl: ReportPublicBaseUrlSettings
    dataDir: string
    fallbackPublicUrl: string
    corsOrigins?: string[]
    embeddedAssetMap: Map<string, EmbeddedWebAsset> | null
    relayMode?: boolean
    officialWebUrl?: string
    v2?: V2App
    backup?: BackupKeeper
    cleanup?: CleanupKeeper
}): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    // The request log prints the query too: a token in it is cut out (redact.ts).
    app.use('*', logger((line, ...rest) => console.log(redactUrlSecrets(line), ...rest)))
    app.use('*', createCompressionMiddleware())

    // Health check endpoint (no auth required)
    app.get('/health', (c) => c.json({ status: 'ok', protocolVersion: PROTOCOL_VERSION }))

    const corsOrigins = options.corsOrigins ?? configuration.corsOrigins
    const corsOriginOption = corsOrigins.includes('*') ? '*' : corsOrigins
    const corsMiddleware = cors({
        origin: corsOriginOption,
        allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowHeaders: ['authorization', 'content-type', 'if-none-match'],
        exposeHeaders: ['etag']
    })
    app.use('/api/*', corsMiddleware)
    app.use('/cli/*', corsMiddleware)

    app.route('/cli', createCliRoutes(options.getSyncEngine, options.v2?.mcp))

    app.route('/api', createAuthRoutes(options.jwtSecret, options.store))
    app.route('/api', createBindRoutes(options.jwtSecret, options.store))

    app.use('/api/*', createAuthMiddleware(options.jwtSecret))
    // v2 routes (/api/v2/*), generated from the V2_ROUTES contract table.
    options.v2?.router.mount(app as unknown as Hono)
    options.v2?.mcp.mount(app as unknown as Hono, undefined, '/api')
    app.route('/api', createEventsRoutes(options.getSseManager, options.getSyncEngine, options.getVisibilityTracker))
    app.route('/api', createSessionsRoutes(options.getSyncEngine))
    app.route('/api', createMessagesRoutes(options.getSyncEngine))
    app.route('/api', createTeamControlRoutes(options.getSyncEngine))
    app.route('/api', createTurnsRoutes(options.getSyncEngine))
    app.route('/api', createPermissionsRoutes(options.getSyncEngine))
    app.route('/api', createMachinesRoutes(options.getSyncEngine))
    app.route('/api', createGitRoutes(options.getSyncEngine))
    app.route('/api', createPushRoutes(options.store, options.vapidPublicKey))
    app.route('/api', createVoiceRoutes(async (path, init) => app.request(path, init)))
    app.route('/api', createBrainRoomRoutes({
        jwtSecret: options.jwtSecret,
        dispatch: async (path, init) => app.request(path, init),
        ...brainRoomOptionsFromEnv()
    }))
    app.route('/api', createUsageRoutes())
    app.route('/api', createGroupsRoutes(options.getSyncEngine))
    app.route('/api', createMemoryRoutes())
    app.route('/api', createMemoriesRoutes(options.getSyncEngine, options.v2))
    app.route('/api', createCompanionJournalRoutes(options.store))
    app.route('/api', createSettingsRoutes(options.store, undefined, options.getSyncEngine))
    if (options.backup) app.route('/api', createBackupRoutes(options.backup))
    if (options.cleanup) app.route('/api', createCleanupRoutes(options.cleanup))
    app.route('/api', createEmployeeRoutes(options.getSyncEngine))
    app.route('/api', createProtocolRoutes(options.getSyncEngine, options.store, async (path, init) => app.request(path, init)))
    const reportPublicBaseUrlState: { value: ReportPublicBaseUrlSettings } = {
        value: options.reportPublicBaseUrl
    }

    app.route('/api', createReportsRoutes({
        store: options.store,
        reportsStorageDir: options.reportsStorageDir,
        getReportPublicBaseUrl: () => reportPublicBaseUrlState.value,
        setReportPublicBaseUrl: (settings) => {
            reportPublicBaseUrlState.value = settings
        },
        dataDir: options.dataDir,
        fallbackPublicUrl: options.fallbackPublicUrl,
        getHandoffService: () => options.getSyncEngine()?.getHandoffService() ?? null
    }))

    app.route('/api', createGalleryRoutes({
        store: options.store,
        getReportPublicBaseUrl: () => reportPublicBaseUrlState.value
    }))

    app.route('/api', createReportNotesRoutes({ store: options.store, getSyncEngine: options.getSyncEngine }))

    // Trial instance: shares copied before they were revoked elsewhere must not be public (MATEMIND_PUBLIC_SHARES_DISABLED).
    if (readInstanceFlags().publicSharesDisabled) app.use('/share/*', createPrivateSharesMiddleware(options.jwtSecret))

    app.route('/', createPublicReportsRoutes({
        store: options.store,
        reportsStorageDir: options.reportsStorageDir
    }))

    // The inbound hooks live outside the JWT wall: the random slug in the path is the secret.
    app.route('/', createInboundRoutes({ store: options.store, getSyncEngine: options.getSyncEngine }))

    // Skip static serving in relay mode, show helpful message on root
    if (options.relayMode) {
        const officialUrl = options.officialWebUrl || 'https://app.hapi.run'
        app.get('/', (c) => {
            return c.html(`<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Matemind Hub</title></head>
<body style="font-family: system-ui; padding: 2rem; max-width: 600px;">
<h1>Matemind Hub</h1>
<p>This hub is running in relay mode. Please use the official web app:</p>
<p><a href="${officialUrl}">${officialUrl}</a></p>
<details>
<summary>Why am I seeing this?</summary>
<p style="margin-top: 0.5rem; color: #666;">
When relay mode is enabled, all traffic flows through our relay infrastructure with end-to-end encryption.
To reduce bandwidth and improve performance, the frontend is served separately
from GitHub Pages instead of through the relay tunnel.
</p>
</details>
</body>
</html>`)
        })
        return app
    }

    if (options.embeddedAssetMap) {
        const embeddedAssetMap = options.embeddedAssetMap
        const indexHtmlAsset = embeddedAssetMap.get('/index.html')

        if (!indexHtmlAsset) {
            app.get('*', (c) => {
                return c.text(
                    'Embedded Mini App is missing index.html. Rebuild the executable after running bun run build:web.',
                    503
                )
            })
            return app
        }

        app.use('*', async (c, next) => {
            if (c.req.path.startsWith('/api')) {
                return await next()
            }

            if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
                return await next()
            }

            const asset = embeddedAssetMap.get(c.req.path)
            if (asset) {
                return await serveEmbeddedAsset(asset, c.req.path, c.req.raw.headers, c.req.method)
            }

            if (c.req.path.startsWith('/assets/') || isStaticAssetRequest(c.req.path)) {
                return c.text('Asset not found', 404)
            }

            return await next()
        })

        app.get('*', async (c, next) => {
            if (c.req.path.startsWith('/api')) {
                await next()
                return
            }

            return await serveEmbeddedAsset(indexHtmlAsset, '/index.html', c.req.raw.headers, c.req.method)
        })

        return app
    }

    const { distDir, indexHtmlPath } = findWebappDistDir()

    if (!existsSync(indexHtmlPath)) {
        app.get('/', (c) => {
            return c.text(
                'Mini App is not built.\n\nRun:\n  cd web\n  bun install\n  bun run build\n',
                503
            )
        })
        return app
    }

    // Hono's Bun serveStatic adapter does not finalize the context reliably on
    // the Bun versions used by the isolated runner. Serve the built files
    // explicitly so every branch returns a Response (and never leaks paths).
    const serveBuiltFile = async (pathname: string, reqHeaders: Headers, method: string): Promise<Response | null> => {
        const filePath = resolve(distDir, `.${pathname}`)
        const root = resolve(distDir)
        if (filePath !== root && !filePath.startsWith(`${root}/`)) return null
        return await serveCompressedStaticFile({
            filePath,
            cacheControl: webCacheControl(pathname),
            reqHeaders,
            method
        })
    }

    app.get('*', async (c, next) => {
        if (c.req.path.startsWith('/api')) {
            return await next()
        }

        if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return await next()
        if (isStaticAssetRequest(c.req.path) || c.req.path.startsWith('/assets/')) {
            return (await serveBuiltFile(c.req.path, c.req.raw.headers, c.req.method)) ?? c.text('Asset not found', 404)
        }
        return (await serveBuiltFile('/index.html', c.req.raw.headers, c.req.method)) ?? c.text('Mini App is not built', 503)
    })

    return app
}

export async function startWebServer(options: {
    getSyncEngine: () => SyncEngine | null
    getSseManager: () => SSEManager | null
    getVisibilityTracker: () => VisibilityTracker | null
    jwtSecret: Uint8Array
    store: Store
    vapidPublicKey: string
    reportsStorageDir: string
    reportPublicBaseUrl: ReportPublicBaseUrlSettings
    dataDir: string
    fallbackPublicUrl: string
    socketEngine: SocketEngine
    corsOrigins?: string[]
    relayMode?: boolean
    officialWebUrl?: string
    v2?: V2App
    backup?: BackupKeeper
    cleanup?: CleanupKeeper
}): Promise<BunServer<WebSocketData>> {
    const isCompiled = isBunCompiled()
    const embeddedAssetMap = isCompiled ? await loadEmbeddedAssetMap() : null
    const app = createWebApp({
        getSyncEngine: options.getSyncEngine,
        getSseManager: options.getSseManager,
        getVisibilityTracker: options.getVisibilityTracker,
        jwtSecret: options.jwtSecret,
        store: options.store,
        vapidPublicKey: options.vapidPublicKey,
        reportsStorageDir: options.reportsStorageDir,
        reportPublicBaseUrl: options.reportPublicBaseUrl,
        dataDir: options.dataDir,
        fallbackPublicUrl: options.fallbackPublicUrl,
        corsOrigins: options.corsOrigins,
        embeddedAssetMap,
        relayMode: options.relayMode,
        officialWebUrl: options.officialWebUrl,
        v2: options.v2,
        backup: options.backup,
        cleanup: options.cleanup
    })

    const socketHandler = options.socketEngine.handler()

    const server = Bun.serve({
        hostname: configuration.listenHost,
        port: configuration.listenPort,
        idleTimeout: Math.max(30, socketHandler.idleTimeout),
        maxRequestBodySize: socketHandler.maxRequestBodySize,
        websocket: socketHandler.websocket,
        fetch: (req, server) => {
            const url = new URL(req.url)
            if (url.pathname.startsWith('/socket.io/')) {
                return socketHandler.fetch(req, server)
            }
            return app.fetch(req)
        }
    })

    console.log(`[Web] hub listening on ${configuration.listenHost}:${configuration.listenPort}`)
    console.log(`[Web] public URL: ${configuration.publicUrl}`)

    return server
}
