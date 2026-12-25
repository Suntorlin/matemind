import chalk from 'chalk'
import { authAndSetupMachineIfNeeded } from '@/ui/auth'
import { initializeToken } from '@/ui/tokenInit'
import { maybeAutoStartServer } from '@/utils/autoStartServer'
import type { CommandDefinition } from './types'
import type { CodexPermissionMode } from '@matemind/protocol/types'
import type { ReasoningEffort, ServiceTier } from '@/codex/appServerTypes'

export const codexCommand: CommandDefinition = {
    name: 'codex',
    requiresRuntimeAssets: true,
    run: async ({ commandArgs }) => {
        try {
            const { runCodex } = await import('@/codex/runCodex')

            const options: {
                startedBy?: 'runner' | 'terminal'
                codexArgs?: string[]
                permissionMode?: CodexPermissionMode
                resumeSessionId?: string
                model?: string
                effort?: ReasoningEffort
                serviceTier?: ServiceTier
            } = {}
            const unknownArgs: string[] = []

            for (let i = 0; i < commandArgs.length; i++) {
                const arg = commandArgs[i]
                if (i === 0 && arg === 'resume') {
                    const candidate = commandArgs[i + 1]
                    if (!candidate || candidate.startsWith('-')) {
                        throw new Error('resume requires a session id')
                    }
                    options.resumeSessionId = candidate
                    i += 1
                    continue
                }
                if (arg === '--started-by') {
                    options.startedBy = commandArgs[++i] as 'runner' | 'terminal'
                } else if (arg === '--auto-approve') {
                    options.permissionMode = 'auto-approve'
                } else if (arg === '--yolo' || arg === '--dangerously-bypass-approvals-and-sandbox') {
                    options.permissionMode = 'yolo'
                    unknownArgs.push(arg)
                } else if (arg === '--model') {
                    const model = commandArgs[++i]
                    if (!model) {
                        throw new Error('Missing --model value')
                    }
                    options.model = model
                    unknownArgs.push('--model', model)
                } else if (arg === '--effort' || arg === '--think-level') {
                    const effort = commandArgs[++i]
                    if (!effort) {
                        throw new Error('Missing --effort value')
                    }
                    if (!['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].includes(effort)) {
                        throw new Error('Invalid --effort value (expected auto, low, medium, high, xhigh, max, ultra, or persistent)')
                    }
                    options.effort = effort as ReasoningEffort
                } else if (arg === '--service-tier') {
                    const serviceTier = commandArgs[++i]
                    if (!serviceTier) {
                        throw new Error('Missing --service-tier value')
                    }
                    if (serviceTier !== 'fast' && serviceTier !== 'flex') {
                        throw new Error('Invalid --service-tier value (expected fast or flex)')
                    }
                    options.serviceTier = serviceTier
                    unknownArgs.push('--service-tier', serviceTier)
                } else {
                    unknownArgs.push(arg)
                }
            }
            if (unknownArgs.length > 0) {
                options.codexArgs = unknownArgs
            }

            await initializeToken()
            await maybeAutoStartServer()
            await authAndSetupMachineIfNeeded()
            await runCodex(options)
        } catch (error) {
            console.error(chalk.red('Error:'), error instanceof Error ? error.message : 'Unknown error')
            if (process.env.DEBUG) {
                console.error(error)
            }
            process.exit(1)
        }
    }
}
