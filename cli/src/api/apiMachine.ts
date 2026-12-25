/**
 * WebSocket client for machine/runner communication with matemind-hub
 */

import { io, type Socket } from 'socket.io-client'
import { stat } from 'node:fs/promises'
import { readPool, savePool, checkPoolAccount } from '@/claude/accounts/registry'
import { ClaudeAccountSelectionSchema, MachineProbeRequestSchema } from '@matemind/protocol/schemas'
import { logger } from '@/ui/logger'
import { configuration } from '@/configuration'
import type { Update, UpdateMachineBody } from '@matemind/protocol'
import type { MachineLoad } from '@matemind/protocol/schemas'
import {
    activateCodexCredential,
    deleteCodexCredential,
    exportCurrentCodexCredentials,
    getCodexCredentialState,
    importCodexCredentials,
    saveCurrentCodexCredentials
} from '@/codex/credentials'
import type { RunnerState, Machine, MachineMetadata } from './types'
import { RunnerStateSchema, MachineMetadataSchema } from './types'
import { backoff } from '@/utils/time'
import { RpcHandlerManager } from './rpc/RpcHandlerManager'
import { registerCommonHandlers } from '../modules/common/registerCommonHandlers'
import type { SpawnSessionOptions, SpawnSessionResult } from '../modules/common/rpcTypes'
import { applyVersionedAck } from './versionedUpdate'
import { maybeAutoStartServer } from '@/utils/autoStartServer'
import { readMachineLoad } from './machineLoad'
import { probeMachine } from '@/modules/machineProbe/probe'
import { registerEmployeeFsHandlers } from '@/modules/employees/employeeFsHandlers'

const LOCAL_HUB_RECOVERY_MIN_INTERVAL_MS = 10_000

interface ServerToRunnerEvents {
    update: (data: Update) => void
    'rpc-request': (data: { method: string; params: string }, callback: (response: string) => void) => void
    error: (data: { message: string }) => void
}

interface RunnerToServerEvents {
    'machine-alive': (data: { machineId: string; time: number; load?: MachineLoad }) => void
    'machine-update-metadata': (data: { machineId: string; metadata: unknown; expectedVersion: number }, cb: (answer: {
        result: 'error'
    } | {
        result: 'version-mismatch'
        version: number
        metadata: unknown | null
    } | {
        result: 'success'
        version: number
        metadata: unknown | null
    }) => void) => void
    'machine-update-state': (data: { machineId: string; runnerState: unknown | null; expectedVersion: number }, cb: (answer: {
        result: 'error'
    } | {
        result: 'version-mismatch'
        version: number
        runnerState: unknown | null
    } | {
        result: 'success'
        version: number
        runnerState: unknown | null
    }) => void) => void
    'rpc-register': (data: { method: string }) => void
    'rpc-unregister': (data: { method: string }) => void
}

type MachineRpcHandlers = {
    spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>
    stopSession: (sessionId: string) => boolean
    requestShutdown: () => void
    /** v2 reconnect check: the sessions this runner tracks now (hub ids). */
    listSessions?: () => { sessionId: string; pid: number }[]
}

interface PathExistsRequest {
    paths: string[]
}

interface PathExistsResponse {
    exists: Record<string, boolean>
}

export class ApiMachineClient {
    private socket!: Socket<ServerToRunnerEvents, RunnerToServerEvents>
    private keepAliveInterval: NodeJS.Timeout | null = null
    private rpcHandlerManager: RpcHandlerManager
    private isRecoveringLocalHub = false
    private lastLocalHubRecoveryAttemptAt = 0

    constructor(
        private readonly token: string,
        private readonly machine: Machine
    ) {
        this.rpcHandlerManager = new RpcHandlerManager({
            scopePrefix: this.machine.id,
            logger: (msg, data) => logger.debug(msg, data)
        })

        registerCommonHandlers(this.rpcHandlerManager, process.cwd())
        registerEmployeeFsHandlers(this.rpcHandlerManager)
        this.rpcHandlerManager.registerHandler('claude-accounts-get', () => readPool(configuration.happyHomeDir))
        this.rpcHandlerManager.registerHandler('claude-accounts-save', (input: unknown) => savePool(configuration.happyHomeDir, input))
        this.rpcHandlerManager.registerHandler('claude-accounts-check', (input: unknown) => checkPoolAccount(configuration.happyHomeDir, input))

        this.rpcHandlerManager.registerHandler<PathExistsRequest, PathExistsResponse>('path-exists', async (params) => {
            const rawPaths = Array.isArray(params?.paths) ? params.paths : []
            const uniquePaths = Array.from(new Set(rawPaths.filter((path): path is string => typeof path === 'string')))
            const exists: Record<string, boolean> = {}

            await Promise.all(uniquePaths.map(async (path) => {
                const trimmed = path.trim()
                if (!trimmed) return
                try {
                    const stats = await stat(trimmed)
                    exists[trimmed] = stats.isDirectory()
                } catch {
                    exists[trimmed] = false
                }
            }))

            return { exists }
        })

        this.rpcHandlerManager.registerHandler('machine-probe', async (params: unknown) => {
            const request = MachineProbeRequestSchema.safeParse(params)
            if (!request.success) throw new Error('Invalid machine-probe request')
            return await probeMachine(request.data)
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-status', async () => {
            return await getCodexCredentialState()
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-export-current', async () => {
            return await exportCurrentCodexCredentials()
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-import', async (params: any) => {
            if (typeof params?.content !== 'string' || !params.content.trim()) {
                throw new Error('Credential content is required')
            }
            return await importCodexCredentials(params.content, typeof params?.name === 'string' ? params.name : undefined)
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-save-current', async (params: any) => {
            return await saveCurrentCodexCredentials(typeof params?.name === 'string' ? params.name : undefined)
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-activate', async (params: any) => {
            if (typeof params?.profileId !== 'string' || !params.profileId.trim()) {
                throw new Error('profileId is required')
            }
            return await activateCodexCredential(params.profileId)
        })

        this.rpcHandlerManager.registerHandler('codex-credentials-delete', async (params: any) => {
            if (typeof params?.profileId !== 'string' || !params.profileId.trim()) {
                throw new Error('profileId is required')
            }
            return await deleteCodexCredential(params.profileId)
        })
    }

    setRPCHandlers({ spawnSession, stopSession, requestShutdown, listSessions }: MachineRpcHandlers): void {
        // v2 lines: after a runner reconnect the hub asks which sessions this runner still runs (snapshot check).
        if (listSessions) this.rpcHandlerManager.registerHandler('list-sessions', () => ({ sessions: listSessions() }))
        this.rpcHandlerManager.registerHandler('spawn-happy-session', async (params: any) => {
            const {
                directory,
                sessionId,
                resumeSessionId,
                sourceClaudeAccountId,
                resumeWhen,
                machineId,
                approvedNewDirectoryCreation,
                agent,
                model,
                thinkEffort,
                serviceTier,
                yolo,
                token,
                sessionType,
                worktreeName,
                employee
            } = params || {}

            if (!directory) {
                throw new Error('Directory is required')
            }

            const claudeAccount = params.claudeAccount === undefined ? undefined : ClaudeAccountSelectionSchema.parse(params.claudeAccount)
            const result = await spawnSession({
                claudeAccount,
                directory,
                sessionId,
                resumeSessionId,
                sourceClaudeAccountId,
                resumeWhen,
                machineId,
                approvedNewDirectoryCreation,
                agent,
                model,
                thinkEffort,
                serviceTier,
                yolo,
                token,
                sessionType,
                worktreeName,
                employee
            })

            switch (result.type) {
                case 'success':
                    return { type: 'success', sessionId: result.sessionId }
                case 'requestToApproveDirectoryCreation':
                    return { type: 'requestToApproveDirectoryCreation', directory: result.directory }
                case 'error':
                    return { type: 'error', errorMessage: result.errorMessage }
            }
        })

        this.rpcHandlerManager.registerHandler('stop-session', (params: any) => {
            const { sessionId } = params || {}
            if (!sessionId) {
                throw new Error('Session ID is required')
            }

            const success = stopSession(sessionId)
            if (!success) {
                throw new Error('Session not found or failed to stop')
            }

            return { message: 'Session stopped' }
        })

        this.rpcHandlerManager.registerHandler('stop-runner', () => {
            setTimeout(() => requestShutdown(), 100)
            return { message: 'Runner stop request acknowledged' }
        })
    }

    async updateMachineMetadata(handler: (metadata: MachineMetadata | null) => MachineMetadata): Promise<void> {
        await backoff(async () => {
            const updated = handler(this.machine.metadata)

            const answer = await this.socket.emitWithAck('machine-update-metadata', {
                machineId: this.machine.id,
                metadata: updated,
                expectedVersion: this.machine.metadataVersion
            }) as unknown

            applyVersionedAck(answer, {
                valueKey: 'metadata',
                parseValue: (value) => {
                    const parsed = MachineMetadataSchema.safeParse(value)
                    return parsed.success ? parsed.data : null
                },
                applyValue: (value) => {
                    this.machine.metadata = value
                },
                applyVersion: (version) => {
                    this.machine.metadataVersion = version
                },
                logInvalidValue: (context, version) => {
                    const suffix = context === 'success' ? 'ack' : 'version-mismatch ack'
                    logger.debug(`[API MACHINE] Ignoring invalid metadata value from ${suffix}`, { version })
                },
                invalidResponseMessage: 'Invalid machine-update-metadata response',
                errorMessage: 'Machine metadata update failed',
                versionMismatchMessage: 'Metadata version mismatch'
            })
        })
    }

    async updateRunnerState(handler: (state: RunnerState | null) => RunnerState): Promise<void> {
        await backoff(async () => {
            const updated = handler(this.machine.runnerState)

            const answer = await this.socket.emitWithAck('machine-update-state', {
                machineId: this.machine.id,
                runnerState: updated,
                expectedVersion: this.machine.runnerStateVersion
            }) as unknown

            applyVersionedAck(answer, {
                valueKey: 'runnerState',
                parseValue: (value) => {
                    const parsed = RunnerStateSchema.safeParse(value)
                    return parsed.success ? parsed.data : null
                },
                applyValue: (value) => {
                    this.machine.runnerState = value
                },
                applyVersion: (version) => {
                    this.machine.runnerStateVersion = version
                },
                logInvalidValue: (context, version) => {
                    const suffix = context === 'success' ? 'ack' : 'version-mismatch ack'
                    logger.debug(`[API MACHINE] Ignoring invalid runnerState value from ${suffix}`, { version })
                },
                invalidResponseMessage: 'Invalid machine-update-state response',
                errorMessage: 'Machine state update failed',
                versionMismatchMessage: 'Runner state version mismatch'
            })
        })
    }

    connect(): void {
        this.socket = io(`${configuration.apiUrl}/cli`, {
            transports: ['websocket'],
            auth: {
                token: this.token,
                clientType: 'machine-scoped' as const,
                machineId: this.machine.id
            },
            path: '/socket.io/',
            extraHeaders: configuration.hubAccessHeaders,
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 5000
        })

        this.socket.on('connect', () => {
            logger.debug('[API MACHINE] Connected to bot')
            this.rpcHandlerManager.onSocketConnect(this.socket)
            this.updateRunnerState((state) => ({
                ...(state ?? {}),
                status: 'running',
                pid: process.pid,
                httpPort: this.machine.runnerState?.httpPort,
                startedAt: Date.now()
            })).catch((error) => {
                logger.debug('[API MACHINE] Failed to update runner state on connect', error)
            })
            this.startKeepAlive()
        })

        this.socket.on('disconnect', () => {
            logger.debug('[API MACHINE] Disconnected from bot')
            this.rpcHandlerManager.onSocketDisconnect()
            this.stopKeepAlive()
            this.tryRecoverLocalHub('disconnect')
        })

        this.socket.on('rpc-request', async (data: { method: string; params: string }, callback: (response: string) => void) => {
            callback(await this.rpcHandlerManager.handleRequest(data))
        })

        this.socket.on('update', (data: Update) => {
            if (data.body.t !== 'update-machine') {
                return
            }

            const update = data.body as UpdateMachineBody
            if (update.machineId !== this.machine.id) {
                return
            }

            if (update.metadata) {
                const parsed = MachineMetadataSchema.safeParse(update.metadata.value)
                if (parsed.success) {
                    this.machine.metadata = parsed.data
                } else {
                    logger.debug('[API MACHINE] Ignoring invalid metadata update', { version: update.metadata.version })
                }
                this.machine.metadataVersion = update.metadata.version
            }

            if (update.runnerState) {
                const next = update.runnerState.value
                if (next == null) {
                    this.machine.runnerState = null
                } else {
                    const parsed = RunnerStateSchema.safeParse(next)
                    if (parsed.success) {
                        this.machine.runnerState = parsed.data
                    } else {
                        logger.debug('[API MACHINE] Ignoring invalid runnerState update', { version: update.runnerState.version })
                    }
                }
                this.machine.runnerStateVersion = update.runnerState.version
            }
        })

        this.socket.on('connect_error', (error) => {
            logger.debug(`[API MACHINE] Connection error: ${error.message}`)
            this.tryRecoverLocalHub(`connect_error:${error.message}`)
        })

        this.socket.on('error', (payload) => {
            logger.debug('[API MACHINE] Socket error:', payload)
        })
    }

    private tryRecoverLocalHub(reason: string): void {
        if (this.isRecoveringLocalHub) {
            return
        }

        const now = Date.now()
        if (now - this.lastLocalHubRecoveryAttemptAt < LOCAL_HUB_RECOVERY_MIN_INTERVAL_MS) {
            return
        }

        this.isRecoveringLocalHub = true
        this.lastLocalHubRecoveryAttemptAt = now

        // Only local/default setups pass maybeAutoStartServer pre-checks.
        void maybeAutoStartServer()
            .catch((error) => {
                logger.debug(`[API MACHINE] Local hub recovery failed (${reason})`, error)
            })
            .finally(() => {
                this.isRecoveringLocalHub = false
            })
    }

    private startKeepAlive(): void {
        this.stopKeepAlive()
        const beat = () => void readMachineLoad()
            .catch(() => undefined)
            .then((load) => this.socket.emit('machine-alive', { machineId: this.machine.id, time: Date.now(), ...(load ? { load } : {}) }))
        // The first beat goes out now, so the web sees the load as soon as the runner connects.
        beat()
        this.keepAliveInterval = setInterval(beat, 20_000)
    }

    private stopKeepAlive(): void {
        if (this.keepAliveInterval) {
            clearInterval(this.keepAliveInterval)
            this.keepAliveInterval = null
        }
    }

    shutdown(): void {
        this.stopKeepAlive()
        if (this.socket) {
            this.socket.close()
        }
    }
}
