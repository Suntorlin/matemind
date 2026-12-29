import {
    AgentStateSchema,
    AttachmentMetadataSchema,
    MetadataSchema,
    ModelModeSchema,
    PermissionModeSchema,
    TodosSchema
} from '@matemind/protocol/schemas'
import type { ModelMode, PermissionMode } from '@matemind/protocol/types'
import { z } from 'zod'
// The parts, not the v2 index: the index builds every hub schema (about 20 MB per process).
import { InjectRoundSchema } from '@matemind/protocol/v2/line'
import { LinePluginsMetaSchema } from '@matemind/protocol/v2/plugins'
import { UsageSchema } from '@/claude/types'

export type Usage = z.infer<typeof UsageSchema>

export type {
    AgentState,
    AgentStateRunningAgent,
    AttachmentMetadata,
    ClaudePermissionMode,
    CodexPermissionMode,
    Metadata,
    Session,
    TeamMember,
    TeamState,
    TeamTask
} from '@matemind/protocol/types'
export type SessionPermissionMode = PermissionMode
export type SessionModelMode = ModelMode

export { AgentStateSchema, AttachmentMetadataSchema, MetadataSchema }

export const MachineMetadataSchema = z.object({
    host: z.string(),
    platform: z.string(),
    happyCliVersion: z.string(),
    displayName: z.string().optional(),
    homeDir: z.string(),
    happyHomeDir: z.string(),
    happyLibDir: z.string(),
    role: z.enum(['always-on', 'portable']).optional(),
    env: z.record(z.string(), z.string()).optional(),
    fingerprint: z.string().optional(),
    /** What it can run, with a login: 'claude,codex,gemini'. */
    agents: z.string().optional()
})

export type MachineMetadata = z.infer<typeof MachineMetadataSchema>

export const RunnerStateSchema = z.object({
    status: z.union([z.enum(['running', 'shutting-down']), z.string()]),
    pid: z.number().optional(),
    httpPort: z.number().optional(),
    startedAt: z.number().optional(),
    shutdownRequestedAt: z.number().optional(),
    shutdownSource: z.union([z.enum(['mobile-app', 'cli', 'os-signal', 'unknown']), z.string()]).optional(),
    lastSpawnError: z.object({
        message: z.string(),
        pid: z.number().optional(),
        exitCode: z.number().nullable().optional(),
        signal: z.string().nullable().optional(),
        at: z.number()
    }).nullable().optional()
})

export type RunnerState = z.infer<typeof RunnerStateSchema>

export type Machine = {
    id: string
    seq: number
    createdAt: number
    updatedAt: number
    active: boolean
    activeAt: number
    metadata: MachineMetadata | null
    metadataVersion: number
    runnerState: RunnerState | null
    runnerStateVersion: number
}

export const CliMessagesResponseSchema = z.object({
    messages: z.array(z.object({
        id: z.string(),
        seq: z.number(),
        createdAt: z.number(),
        localId: z.string().nullable().optional(),
        content: z.unknown()
    }))
})

export type CliMessagesResponse = z.infer<typeof CliMessagesResponseSchema>

export const CreateSessionResponseSchema = z.object({
    session: z.object({
        id: z.string(),
        namespace: z.string(),
        seq: z.number(),
        createdAt: z.number(),
        updatedAt: z.number(),
        active: z.boolean(),
        activeAt: z.number(),
        metadata: z.unknown().nullable(),
        metadataVersion: z.number(),
        agentState: z.unknown().nullable(),
        agentStateVersion: z.number(),
        thinking: z.boolean(),
        thinkingAt: z.number(),
        todos: TodosSchema.optional(),
        permissionMode: PermissionModeSchema.optional(),
        modelMode: ModelModeSchema.optional()
    })
})

export type CreateSessionResponse = z.infer<typeof CreateSessionResponseSchema>

export const CreateMachineResponseSchema = z.object({
    machine: z.object({
        id: z.string(),
        seq: z.number(),
        createdAt: z.number(),
        updatedAt: z.number(),
        active: z.boolean(),
        activeAt: z.number(),
        metadata: z.unknown().nullable(),
        metadataVersion: z.number(),
        runnerState: z.unknown().nullable(),
        runnerStateVersion: z.number()
    })
})

export type CreateMachineResponse = z.infer<typeof CreateMachineResponseSchema>

export const MessageRouteContextSchema = z.object({
    groupId: z.string(),
    taskId: z.string().optional(),
    traceId: z.string().optional(),
    source: z.string(),
    targetSessionIds: z.array(z.string()).optional(),
    /** The group tasks of all messages that went into this one turn, when the queue merged several. */
    mergedTaskIds: z.array(z.string()).optional()
})

export type MessageRouteContext = z.infer<typeof MessageRouteContextSchema>

export const MessageMetaSchema = z.object({
    sentFrom: z.string().optional(),
    /** Who made it when it is no words of the user, e.g. status-pack: the start context of a v2 line. */
    source: z.string().optional(),
    /** The message carries inbound (external, untrusted) content; the session stays tainted from then on. */
    inbound: z.boolean().optional(),
    fallbackModel: z.string().nullable().optional(),
    customSystemPrompt: z.string().nullable().optional(),
    appendSystemPrompt: z.string().nullable().optional(),
    allowedTools: z.array(z.string()).nullable().optional(),
    disallowedTools: z.array(z.string()).nullable().optional(),
    routeContext: MessageRouteContextSchema.optional(),
    /** v2 injection protocol: the round this message carries (roundId, binding version, items). */
    round: InjectRoundSchema.optional(),
    /** What the plugins of the work line ask of this session (cli/src/v2/plugins). Set by the hub only. */
    linePlugins: LinePluginsMetaSchema.optional().catch(undefined)
})

export type MessageMeta = z.infer<typeof MessageMetaSchema>

export const UserMessageSchema = z.object({
    role: z.literal('user'),
    content: z.object({
        type: z.literal('text'),
        text: z.string(),
        attachments: z.array(AttachmentMetadataSchema).optional()
    }),
    localKey: z.string().optional(),
    meta: MessageMetaSchema.optional()
})

export type UserMessage = z.infer<typeof UserMessageSchema>

export const AgentMessageSchema = z.object({
    role: z.literal('agent'),
    content: z.object({
        type: z.literal('output'),
        data: z.unknown()
    }),
    meta: MessageMetaSchema.optional()
})

export type AgentMessage = z.infer<typeof AgentMessageSchema>

export const MessageContentSchema = z.union([UserMessageSchema, AgentMessageSchema])

export type MessageContent = z.infer<typeof MessageContentSchema>
