import { codexShellConfig } from '@/agent/sessionBin';
import type { EnhancedMode } from '../loop';
import type { CodexCliOverrides } from './codexCliOverrides';
import type { McpServersConfig } from './buildMatemindMcpBridge';
import { getCodexSystemPrompt } from './systemPrompt';
import { isPureContextModeEnabled } from '@/agent/utils/matemindAgentInstructions';
import { employeeFromEnv, readCompactKeep } from '@/agent/utils/employeeEnv';
import type {
    ApprovalPolicy,
    SandboxMode,
    SandboxPolicy,
    ThreadStartParams,
    TurnStartParams
} from '../appServerTypes';

function resolveApprovalPolicy(mode: EnhancedMode): ApprovalPolicy {
    switch (mode.permissionMode) {
        case 'default': return 'untrusted';
        case 'read-only': return 'never';
        case 'safe-yolo': return 'on-request';
        case 'yolo': return 'never';
        case 'auto-approve': return 'never';
        default: {
            throw new Error(`Unknown permission mode: ${mode.permissionMode}`);
        }
    }
}

function normalizeApprovalPolicy(value: CodexCliOverrides['approvalPolicy'] | ApprovalPolicy | undefined): ApprovalPolicy | undefined {
    // The app-server rejects the legacy 'on-failure'; keep asking on request
    // rather than silently turning approvals off.
    return value === 'on-failure' ? 'on-request' : value;
}

function resolveSandbox(mode: EnhancedMode): SandboxMode {
    switch (mode.permissionMode) {
        case 'default': return 'workspace-write';
        case 'read-only': return 'read-only';
        case 'safe-yolo': return 'workspace-write';
        case 'yolo': return 'danger-full-access';
        case 'auto-approve': return 'danger-full-access';
        default: {
            throw new Error(`Unknown permission mode: ${mode.permissionMode}`);
        }
    }
}

function resolveSandboxPolicy(mode: EnhancedMode): SandboxPolicy {
    switch (mode.permissionMode) {
        case 'default': return { type: 'workspaceWrite' };
        case 'read-only': return { type: 'readOnly' };
        case 'safe-yolo': return { type: 'workspaceWrite' };
        case 'yolo': return { type: 'dangerFullAccess' };
        case 'auto-approve': return { type: 'dangerFullAccess' };
        default: {
            throw new Error(`Unknown permission mode: ${mode.permissionMode}`);
        }
    }
}

function resolveSandboxPolicyOverride(value: CodexCliOverrides['sandbox'] | undefined): SandboxPolicy | undefined {
    switch (value) {
        case 'read-only':
            return { type: 'readOnly' };
        case 'workspace-write':
            return { type: 'workspaceWrite' };
        case 'danger-full-access':
            return { type: 'dangerFullAccess' };
        default:
            return undefined;
    }
}

function buildMcpServerConfig(mcpServers: McpServersConfig): Record<string, unknown> {
    const config: Record<string, unknown> = {};

    for (const [name, server] of Object.entries(mcpServers)) {
        config[`mcp_servers.${name}`] = {
            command: server.command,
            args: server.args
        };
    }

    return config;
}

export function buildThreadStartParams(args: {
    mode: EnhancedMode;
    mcpServers: McpServersConfig;
    cliOverrides?: CodexCliOverrides;
    baseInstructions?: string;
    developerInstructions?: string;
    cwd?: string;
}): ThreadStartParams {
    const approvalPolicy = resolveApprovalPolicy(args.mode);
    const sandbox = resolveSandbox(args.mode);
    const allowCliOverrides = args.mode.permissionMode === 'default';
    const cliOverrides = allowCliOverrides ? args.cliOverrides : undefined;
    const resolvedApprovalPolicy = normalizeApprovalPolicy(cliOverrides?.approvalPolicy) ?? approvalPolicy;
    const resolvedSandbox = cliOverrides?.sandbox ?? sandbox;

    const config = buildMcpServerConfig(args.mcpServers);
    const defaultBaseInstructions = isPureContextModeEnabled() ? '' : getCodexSystemPrompt();
    const baseInstructions = args.baseInstructions ?? defaultBaseInstructions;
    const resolvedDeveloperInstructions = args.developerInstructions
        ? `${baseInstructions}

${args.developerInstructions}`
        : baseInstructions;
    // An employee session tells Codex what every compaction must keep (Codex takes no per-compaction requirement).
    const employee = employeeFromEnv();
    const configWithInstructions = {
        ...config,
        ...codexShellConfig(),
        ...(resolvedDeveloperInstructions.trim() ? { developer_instructions: resolvedDeveloperInstructions } : {}),
        ...(employee ? { compact_prompt: `压缩后的摘要必须完整保留：${readCompactKeep(employee.dir)}` } : {})
    };

    const params: ThreadStartParams = {
        approvalPolicy: resolvedApprovalPolicy,
        sandbox: resolvedSandbox,
        ...(baseInstructions.trim() ? { baseInstructions } : {}),
        ...(resolvedDeveloperInstructions.trim() ? { developerInstructions: resolvedDeveloperInstructions } : {}),
        ...(Object.keys(configWithInstructions).length > 0 ? { config: configWithInstructions } : {})
    };

    const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
    if (cwd) {
        params.cwd = cwd;
    }

    if (args.mode.model) {
        params.model = args.mode.model;
    }
    if (args.mode.serviceTier) {
        params.serviceTier = args.mode.serviceTier;
    }

    return params;
}

export function buildTurnStartParams(args: {
    threadId: string;
    message: string;
    cwd?: string;
    mode?: EnhancedMode;
    cliOverrides?: CodexCliOverrides;
    overrides?: {
        approvalPolicy?: TurnStartParams['approvalPolicy'];
        sandboxPolicy?: TurnStartParams['sandboxPolicy'];
        model?: string;
        serviceTier?: TurnStartParams['serviceTier'];
        effort?: TurnStartParams['effort'];
        collaborationMode?: EnhancedMode['collaborationMode'];
    };
}): TurnStartParams {
    const params: TurnStartParams = {
        threadId: args.threadId,
        input: [{ type: 'text', text: args.message }]
    };

    const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
    if (cwd) {
        params.cwd = cwd;
    }

    const allowCliOverrides = args.mode?.permissionMode === 'default';
    const cliOverrides = allowCliOverrides ? args.cliOverrides : undefined;
    const approvalPolicy = args.overrides?.approvalPolicy
        ?? normalizeApprovalPolicy(cliOverrides?.approvalPolicy)
        ?? (args.mode ? resolveApprovalPolicy(args.mode) : undefined);
    if (approvalPolicy) {
        params.approvalPolicy = approvalPolicy;
    }

    const sandboxPolicy = args.overrides?.sandboxPolicy
        ?? resolveSandboxPolicyOverride(cliOverrides?.sandbox)
        ?? (args.mode ? resolveSandboxPolicy(args.mode) : undefined);
    if (sandboxPolicy) {
        params.sandboxPolicy = sandboxPolicy;
    }

    const collaborationMode = args.overrides?.collaborationMode ?? args.mode?.collaborationMode;
    const model = args.overrides?.model ?? args.mode?.model;
    const serviceTier = args.overrides?.serviceTier ?? args.mode?.serviceTier;
    const effort = args.overrides?.effort ?? args.mode?.effort;
    const collaborationSettings = (resolvedModel: string) => ({
        model: resolvedModel,
        reasoning_effort: effort ?? null,
        developer_instructions: null
    });
    if (collaborationMode === 'plan') {
        if (!model) {
            throw new Error('Collaboration mode requires model');
        }
        params.collaborationMode = { mode: 'plan', settings: collaborationSettings(model) };
    } else if (collaborationMode && model) {
        params.collaborationMode = {
            mode: 'default',
            settings: collaborationSettings(model)
        };
    } else if (model) {
        params.model = model;
    }
    if (serviceTier !== undefined) {
        params.serviceTier = serviceTier;
    }

    if (effort && !params.collaborationMode) {
        params.effort = effort;
    }

    return params;
}
