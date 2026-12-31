/**
 * Matemind Hub - Main Entry Point
 *
 * Provides:
 * - Web app + HTTP API
 * - Socket.IO for CLI connections
 * - SSE updates for the web UI
 * - Optional Telegram bot for notifications and Mini App entrypoint
 */

import './legacyEnv'
import { tokenHint } from './utils/redact'
import { v1SpawnGuard } from './v2/kernel/v1SpawnGuard'
import { getLinesRuntime } from './v2/lines/runtime'
import { createConfiguration, type ConfigSource } from './configuration'
import { Store } from './store'
import { SyncEngine, type SyncEvent } from './sync/syncEngine'
import { loadAlertWebhook, sendWebhookText } from './schedules/alerts'
import { NotificationHub } from './notifications/notificationHub'
import type { NotificationChannel } from './notifications/notificationTypes'
import { HappyBot } from './telegram/bot'
import { startWebServer } from './web/server'
import { BLOBS_FOLDER, BlobStore, bindBlobs } from './blobs/blobStore'
import { bootV2, startV2Ticker } from './v2/boot'
import { paidCallsFrozen, readInstanceFlags } from './v2/kernel/flags'
import { connectLinesToV1 } from './v2/lines/executors/connectV1'
import { connectStaffToV1 } from './v2/identity/connectV1'
import { getOrCreateJwtSecret } from './config/jwtSecret'
import { createSocketServer } from './socket/server'
import { SSEManager } from './sse/sseManager'
import { getOrCreateVapidKeys } from './config/vapidKeys'
import { PushService } from './push/pushService'
import { PushNotificationChannel } from './push/pushNotificationChannel'
import { VisibilityTracker } from './visibility/visibilityTracker'
import { TunnelManager } from './tunnel'
import { waitForTunnelTlsReady } from './tunnel/tlsGate'
import QRCode from 'qrcode'
import type { Server as BunServer } from 'bun'
import type { WebSocketData } from '@socket.io/bun-engine'
import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getSettingsFile, readSettings } from './config/settings'
import { mkdirSync } from 'node:fs'
import { loadReportPublicBaseUrlSettings } from './config/reportPublicBaseUrl'
import { backupJob, jobArgs } from './backup/job'
import { BackupKeeper } from './backup/keeper'
import { cleanupJob } from './cleanup/job'
import { CleanupKeeper } from './cleanup/keeper'

/** Format config source for logging */
function formatSource(source: ConfigSource | 'generated'): string {
    switch (source) {
        case 'env':
            return 'environment'
        case 'file':
            return 'settings.json'
        case 'default':
            return 'default'
        case 'generated':
            return 'generated'
    }
}

type RelayFlagSource = 'default' | '--relay' | '--no-relay'

function resolveRelayFlag(args: string[]): { enabled: boolean; source: RelayFlagSource } {
    let enabled = false
    let source: RelayFlagSource = 'default'

    for (const arg of args) {
        if (arg === '--relay') {
            enabled = true
            source = '--relay'
        } else if (arg === '--no-relay') {
            enabled = false
            source = '--no-relay'
        }
    }

    return { enabled, source }
}

function normalizeOrigin(value: string): string {
    const trimmed = value.trim()
    if (!trimmed) {
        return ''
    }
    try {
        return new URL(trimmed).origin
    } catch {
        return trimmed
    }
}

function normalizeOrigins(origins: string[]): string[] {
    const normalized = origins
        .map(normalizeOrigin)
        .filter(Boolean)
    if (normalized.includes('*')) {
        return ['*']
    }
    return Array.from(new Set(normalized))
}

function mergeCorsOrigins(base: string[], extra: string[]): string[] {
    if (base.includes('*') || extra.includes('*')) {
        return ['*']
    }
    const merged = new Set<string>()
    for (const origin of base) {
        merged.add(origin)
    }
    for (const origin of extra) {
        merged.add(origin)
    }
    return Array.from(merged)
}

/** One card for each job that fails, however many days it does. */
const jobCard = (job: string) => `${job}:failed`

let syncEngine: SyncEngine | null = null
let happyBot: HappyBot | null = null
let webServer: BunServer<WebSocketData> | null = null
let sseManager: SSEManager | null = null
let visibilityTracker: VisibilityTracker | null = null
let notificationHub: NotificationHub | null = null
let tunnelManager: TunnelManager | null = null

async function main() {
    console.log('Matemind Hub starting...')

    // Load configuration (async - loads from env/file with persistence)
    const relayApiDomain = process.env.MATEMIND_RELAY_API || 'relay.hapi.run'
    const relayFlag = resolveRelayFlag(process.argv)
    const officialWebUrl = process.env.MATEMIND_OFFICIAL_WEB_URL || 'https://app.hapi.run'
    const config = await createConfiguration()
    const baseCorsOrigins = normalizeOrigins(config.corsOrigins)
    const relayCorsOrigin = normalizeOrigin(officialWebUrl)
    const corsOrigins = relayFlag.enabled
        ? mergeCorsOrigins(baseCorsOrigins, relayCorsOrigin ? [relayCorsOrigin] : [])
        : baseCorsOrigins

    // Display CLI API token information
    if (config.cliApiTokenIsNew) {
        console.log('')
        console.log('='.repeat(70))
        console.log('  NEW CLI_API_TOKEN GENERATED')
        console.log('='.repeat(70))
        console.log('')
        // Not in full: this goes to a log file. The whole token is in the settings file below.
        console.log(`  Token: ${tokenHint(config.cliApiToken)}`)
        console.log('')
        console.log(`  Saved to: ${config.settingsFile}`)
        console.log('')
        console.log('='.repeat(70))
        console.log('')
    } else {
        console.log(`[Hub] CLI_API_TOKEN: loaded from ${formatSource(config.sources.cliApiToken)}`)
    }

    // Display other configuration sources
    console.log(`[Hub] MATEMIND_LISTEN_HOST: ${config.listenHost} (${formatSource(config.sources.listenHost)})`)
    console.log(`[Hub] MATEMIND_LISTEN_PORT: ${config.listenPort} (${formatSource(config.sources.listenPort)})`)
    console.log(`[Hub] MATEMIND_PUBLIC_URL: ${config.publicUrl} (${formatSource(config.sources.publicUrl)})`)

    if (!config.telegramEnabled) {
        console.log('[Hub] Telegram: disabled (no TELEGRAM_BOT_TOKEN)')
    } else {
        const tokenSource = formatSource(config.sources.telegramBotToken)
        console.log(`[Hub] Telegram: enabled (${tokenSource})`)
        const notificationSource = formatSource(config.sources.telegramNotification)
        console.log(`[Hub] Telegram notifications: ${config.telegramNotification ? 'enabled' : 'disabled'} (${notificationSource})`)
    }

    // Display tunnel status
    if (relayFlag.enabled) {
        console.log(`[Hub] Tunnel: enabled (${relayFlag.source}), API: ${relayApiDomain}`)
    } else {
        console.log(`[Hub] Tunnel: disabled (${relayFlag.source})`)
    }

    const store = new Store(config.dbPath)
    // Large pictures of messages and report pages go into files, next to the attachments.
    bindBlobs(store.database, new BlobStore(join(process.env.MATEMIND_V2_ATTACHMENTS_DIR ?? join(config.dataDir, 'v2-attachments'), BLOBS_FOLDER)))
    // MATEMIND_DRILL=1: virtual clock from the drill module, no real-time ticker (drills call /__drill/tick).
    const drill = process.env.MATEMIND_DRILL === '1'
    const drillClock = drill ? (await import('./v2/drill/clock')).createDrillClock() : undefined
    if (!drill && !process.env.MATEMIND_VAULT_DIR?.trim()) {
        // The home folders of the employees: the same rule as the runner (cli resolveVaultRoot), so on one machine both use one folder.
        const { vaultRoot } = ((await readSettings(getSettingsFile(config.dataDir))) ?? {}) as { vaultRoot?: string }
        process.env.MATEMIND_VAULT_DIR = process.env.MATEMIND_VAULT_ROOT?.trim() || vaultRoot?.trim() || join(config.dataDir, 'vault')
    }
    const v2App = await bootV2({ db: store.database, clock: drillClock, drill, flags: readInstanceFlags() })
    const stopV2Ticker = drill ? () => {} : startV2Ticker(v2App)
    const reportPublicBaseUrlSettings = await loadReportPublicBaseUrlSettings({
        dataDir: config.dataDir,
        fallbackPublicUrl: config.publicUrl
    })
    console.log(`[Hub] Report public base URL: ${reportPublicBaseUrlSettings.value} (${reportPublicBaseUrlSettings.source})`)
    const jwtSecret = await getOrCreateJwtSecret()
    const vapidKeys = await getOrCreateVapidKeys(config.dataDir)
    const vapidSubject = process.env.VAPID_SUBJECT ?? 'https://github.com/Suntorlin/matemind'
    const pushService = new PushService(vapidKeys, vapidSubject, store)
    const instanceFlags = readInstanceFlags()
    console.log(`[Hub] Instance: ${instanceFlags.instance}; schedules ${instanceFlags.schedulesPaused ? 'PAUSED' : 'on'}; outbound ${instanceFlags.outboundDisabled ? 'DISABLED' : 'on'}; lines autospawn ${instanceFlags.linesAutospawnDisabled ? 'DISABLED' : 'on'}; public shares ${instanceFlags.publicSharesDisabled ? 'DISABLED' : 'on'}; paid calls ${paidCallsFrozen(instanceFlags) ? 'FROZEN' : 'on'}; trial ${instanceFlags.trialFrozen ? 'FROZEN' : 'off'}${instanceFlags.trialFrozenExcept.length ? ` except ${instanceFlags.trialFrozenExcept.join(',')}` : ''}`)
    if (instanceFlags.outboundDisabled) {
        // Trial instance: no web push leaves this hub. In-app inbox and SSE still work.
        pushService.sendToNamespace = async () => {}
    }

    visibilityTracker = new VisibilityTracker()
    sseManager = new SSEManager(30_000, visibilityTracker)

    const socketServer = createSocketServer({
        store,
        jwtSecret,
        corsOrigins,
        getSession: (sessionId) => {
            if (syncEngine) {
                return syncEngine.getSession(sessionId) ?? null
            }
            return store.sessions.getSession(sessionId)
        },
        onWebappEvent: (event: SyncEvent) => syncEngine?.handleRealtimeEvent(event),
        onSessionAlive: (payload) => syncEngine?.handleSessionAlive(payload),
        onSessionEnd: (payload) => syncEngine?.handleSessionEnd(payload),
        onMachineAlive: (payload) => syncEngine?.handleMachineAlive(payload)
    })

    syncEngine = new SyncEngine(store, socketServer.io, socketServer.rpcRegistry, sseManager)
    syncEngine.setMemoryNotifier(async (namespace, notice) => {
        await pushService.sendToNamespace(namespace, {
            title: notice.title,
            body: notice.body,
            tag: 'memory-review',
            data: { type: 'memory-review', sessionId: '', url: notice.url }
        })
    })

    syncEngine.setPushNotifier(async (namespace, notice) => {
        await pushService.sendToNamespace(namespace, {
            title: notice.title,
            body: notice.body,
            tag: notice.tag,
            data: { type: 'task', sessionId: '', url: notice.url }
        })
    })
    syncEngine.setReportShareBase(reportPublicBaseUrlSettings.value)
    // v2 lines drive v1 sessions through this adapter (round protocol, spawn, archive).
    if (!drill) {
        // Default placement for v2 lines that name no machine or folder: this machine, and a scratch
        // folder under the data dir (trial safety: never a real repository by default).
        const v2WorkDir = process.env.MATEMIND_V2_WORK_DIR ?? join(config.dataDir, 'work')
        mkdirSync(v2WorkDir, { recursive: true })
        const engine = syncEngine
        connectStaffToV1(v2App.kernel, engine)
        connectLinesToV1(v2App.kernel, {
            // Claude sessions only on the machine's account pool (never the machine's default login).
            spawnSession: (machineId, directory, agent, model, effort, account) => engine.spawnPooledSession(machineId, directory, agent, model, account ?? null, effort) as never,
            resumeSession: (from, machineId, directory, model, effort, account) => engine.resumePooledSession(from, machineId, directory, model, effort, account ?? null),
            sendMessage: (sessionId, payload, trusted) => engine.sendMessage(sessionId, payload as never, trusted) as never,
            roundRpc: (sessionId, method, params) => engine.roundRpc(sessionId, method, params),
            cliConnection: (sessionId) => engine.cliConnection(sessionId),
            archiveSession: (sessionId) => engine.archiveOrStop(sessionId),
            sessionExists: (sessionId) => engine.getSession(sessionId) != null,
            defaultPlacement: () => {
                const own = engine.getOnlineMachinesByNamespace('default').find((m) => m.id === process.env.MATEMIND_V2_DEFAULT_MACHINE)
                const any = own ?? engine.getOnlineMachinesByNamespace('default')[0]
                return any ? { machineId: any.id, directory: v2WorkDir } : null
            },
            setRoundSink: (sink) => engine.setRoundSink(sink),
            setV2FactSink: (sink) => engine.setV2FactSink(sink),
            setLineIdentity: (sessionId, identity) => engine.setLineIdentity(sessionId, identity),
            v2Employees: () => engine.v2Employees(),
            v2SessionOwner: (sessionId) => engine.v2SessionOwner(sessionId),
            v2SessionStart: (sessionId) => engine.v2SessionStart(sessionId),
            v2SaidSince: (sessionId, since) => engine.v2SaidSince(sessionId, since),
            v2SessionEnded: (sessionId) => engine.v2SessionEnded(sessionId),
            v2MachineAgents: () => engine.v2MachineAgents(),
            v2MachineOnline: (machineId) => engine.getOnlineMachinesByNamespace('default').some((m) => m.id === machineId),
            runnerSessions: (machineId) => engine.v2RunnerSessions(machineId),
            sleep: engine.v2Sleep(),
            setRunnerBackSink: (sink) => engine.setRunnerBackSink(sink),
            isGroupMember: (groupId, sessionId) => engine.isGroupMember(groupId, sessionId),
            setGroupMentionRouter: (router) => engine.setGroupMentionRouter(router),
            addGroupMessage: (options) => engine.addGroupMessage(options),
        })
        // The old (v1) ways to start a session obey the v2 trial freeze too: wake, the new-session form, resume.
        // Same rule as the v2 scheduler: frozen → refused, except an employee in MATEMIND_TRIAL_FROZEN_EXCEPT.
        engine.setSpawnGuard(v1SpawnGuard(() => v2App.kernel.scheduler.instanceFrozen(), v2App.kernel.flags.trialFrozenExcept, (sessionId) => {
            const lines = getLinesRuntime(v2App.kernel).scheduler, line = lines.store.lineBySession(sessionId)
            return line ? lines.ownerOf(line.id) : null
        }))
    }

    // The jobs of the night, each in a process of its own: 设置 › 备份, and the attachments of temporary reports (设置 › 用量和报告).
    // Not in a drill, and not on a trial instance: a copy must not write into the storage of the first one, or clean its files.
    const nightly = { dataDir: config.dataDir, mayRun: !drill && !instanceFlags.outboundDisabled }
    const failedJob = (job: 'backup' | 'github' | 'cleanup', { title, detail }: { title: string; detail: string }) => {
        v2App.kernel.db.transaction(() => v2App.kernel.inbox.put({ kind: 'fault', title, lineId: null, employeeId: null, dedupeKey: jobCard(job), payload: { ruleKey: job === 'cleanup' ? 'cleanup' : 'backup', target: job, detail } }))()
        void pushService.sendToNamespace('default', { title, body: detail, tag: jobCard(job), data: { type: 'backup', sessionId: '', url: `/me/settings?g=${job === 'cleanup' ? 'data' : 'backup'}` } }).catch((error: unknown) => console.error(`[${job}] push failed:`, error instanceof Error ? error.message : error))
    }
    const settledJob = (job: string) => void v2App.kernel.inbox.settle?.(jobCard(job))
    const backup = new BackupKeeper({ ...nightly, tell: (news) => failedJob(news.job, news), settled: settledJob })
    const cleanup = new CleanupKeeper({ ...nightly, db: store.database, tell: (news) => failedJob('cleanup', news), settled: () => settledJob('cleanup') })
    v2App.ticks.set('backup', (now) => backup.tick(now))
    v2App.ticks.set('cleanup', (now) => cleanup.tick(now))

    const notificationChannels: NotificationChannel[] = [
        new PushNotificationChannel(pushService, sseManager, visibilityTracker, config.publicUrl)
    ]

    // Initialize Telegram bot (optional)
    if (config.telegramEnabled && config.telegramBotToken && !instanceFlags.outboundDisabled) {
        happyBot = new HappyBot({
            syncEngine,
            botToken: config.telegramBotToken,
            publicUrl: config.publicUrl,
            store
        })
        // Only add to notification channels if notifications are enabled
        if (config.telegramNotification) {
            notificationChannels.push(happyBot)
        }
    }

    notificationHub = new NotificationHub(syncEngine, notificationChannels)

    // Scheduled-task results. A failure must reach the user: push, Telegram and the Feishu webhook all get it.
    syncEngine.setAlertNotifier(async (namespace, alert) => {
        // The report base is the address the user can open from outside; publicUrl may be a local one.
        const link = alert.url.startsWith('http') ? alert.url : `${reportPublicBaseUrlSettings.value.replace(/\/$/, '')}${alert.url}`
        const sends: Array<{ channel: string; send: Promise<string> }> = [{
            channel: 'push',
            send: pushService.sendToNamespace(namespace, {
                title: alert.title,
                body: alert.body,
                tag: `schedule:${alert.url}`,
                data: { type: 'schedule', sessionId: '', url: alert.url }
            }).then(() => 'sent')
        }]
        if (alert.everywhere) {
            const text = `${alert.title}\n${alert.body}\n${link}`
            if (happyBot) sends.push({ channel: 'telegram', send: happyBot.sendText(namespace, text).then(() => 'sent') })
            sends.push({
                channel: 'webhook',
                send: loadAlertWebhook(config.settingsFile).then(async (webhook) => {
                    if (instanceFlags.outboundDisabled) return 'skipped: MATEMIND_OUTBOUND_DISABLED'
                    if (!webhook) return 'skipped: no webhook configured'
                    await sendWebhookText(webhook, text)
                    return 'sent'
                })
            })
        }
        const results = await Promise.allSettled(sends.map((item) => item.send))
        // One line per channel, so a missing or repeated alert can be checked afterwards. Hub stdout is not kept.
        const lines = results.map((result, index) => JSON.stringify({
            at: new Date().toISOString(),
            runId: alert.runId,
            channel: sends[index]!.channel,
            title: alert.title,
            result: result.status === 'fulfilled' ? result.value : `failed: ${String(result.reason)}`
        })).join('\n')
        await mkdir(join(config.dataDir, 'logs'), { recursive: true })
            .then(() => appendFile(join(config.dataDir, 'logs', 'schedule-alerts.log'), `${lines}\n`))
            .catch((error: unknown) => console.error('[Schedules] alert log failed:', error))
    })

    // Start HTTP service first (before tunnel, so tunnel has something to forward to)
    webServer = await startWebServer({
        getSyncEngine: () => syncEngine,
        getSseManager: () => sseManager,
        getVisibilityTracker: () => visibilityTracker,
        jwtSecret,
        store,
        vapidPublicKey: vapidKeys.publicKey,
        reportsStorageDir: join(config.dataDir, 'reports'),
        reportPublicBaseUrl: reportPublicBaseUrlSettings,
        dataDir: config.dataDir,
        fallbackPublicUrl: config.publicUrl,
        socketEngine: socketServer.engine,
        corsOrigins,
        relayMode: relayFlag.enabled,
        officialWebUrl,
        v2: v2App,
        backup,
        cleanup
    })

    // Start the bot if configured
    if (happyBot) {
        await happyBot.start()
    }

    console.log('')
    console.log('[Web] Hub listening on :' + config.listenPort)
    console.log('[Web] Local:  http://localhost:' + config.listenPort)

    // Initialize tunnel AFTER web service is ready
    let tunnelUrl: string | null = null
    if (relayFlag.enabled) {
        tunnelManager = new TunnelManager({
            localPort: config.listenPort,
            enabled: true,
            apiDomain: relayApiDomain,
            authKey: process.env.MATEMIND_RELAY_AUTH || null,
            useRelay: process.env.MATEMIND_RELAY_FORCE_TCP === 'true' || process.env.MATEMIND_RELAY_FORCE_TCP === '1'
        })

        try {
            tunnelUrl = await tunnelManager.start()
        } catch (error) {
            console.error('[Tunnel] Failed to start:', error instanceof Error ? error.message : error)
            console.log('[Tunnel] Hub continuing without tunnel. Restart without --relay to disable.')
        }
    }

    if (tunnelUrl && tunnelManager) {
        const manager = tunnelManager
        const announceTunnelAccess = async () => {
            const tlsReady = await waitForTunnelTlsReady(tunnelUrl, manager)
            if (!tlsReady) {
                console.log('[Tunnel] Tunnel stopped before TLS was ready.')
                return
            }

            console.log('[Web] Public: ' + tunnelUrl)

            // Generate direct access link with hub and token
            const params = new URLSearchParams({
                hub: tunnelUrl,
                token: config.cliApiToken
            })
            const directAccessUrl = `${officialWebUrl}/?${params.toString()}`

            console.log('')
            console.log('Open in browser:')
            console.log(`  ${directAccessUrl}`)
            console.log('')
            console.log('or scan the QR code to open:')

            // Display QR code for easy mobile access
            try {
                const qrString = await QRCode.toString(directAccessUrl, {
                    type: 'terminal',
                    small: true,
                    margin: 1,
                    errorCorrectionLevel: 'L'
                })
                console.log('')
                console.log(qrString)
            } catch {
                // QR code generation failure should not affect main flow
            }
        }

        void announceTunnelAccess()
    }
    console.log('')
    console.log('Matemind Hub is ready!')

    // Handle shutdown
    const shutdown = async () => {
        console.log('\nShutting down...')
        stopV2Ticker()
        await tunnelManager?.stop()
        await happyBot?.stop()
        notificationHub?.stop()
        syncEngine?.stop()
        sseManager?.stop()
        webServer?.stop()
        store.writes.flush()
        process.exit(0)
    }

    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)

    // Keep process running
    await new Promise(() => {})
}

// `matemind hub backup …`, `matemind hub cleanup …`: the process of a job, not a hub (backup/job.ts, cleanup/job.ts).
const job = jobArgs(process.argv)
if (job) process.exit(await (job.job === 'backup' ? backupJob : cleanupJob)(job.args))

main().catch((error) => {
    console.error('Fatal error:', error)
    process.exit(1)
})
