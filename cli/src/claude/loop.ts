import { ApiSessionClient } from "@/api/apiSession"
import { MessageQueue2 } from "@/utils/MessageQueue2"
import { logger } from "@/ui/logger"
import { runLocalRemoteSession } from "@/agent/loopBase"
import { Session } from "./session"
import { claudeLocalLauncher } from "./claudeLocalLauncher"
import { claudeRemoteLauncher } from "./claudeRemoteLauncher"
import { ApiClient } from "@/lib"
import type { MessageRouteContext } from "@/api/types"
import type { ClaudePermissionMode } from "@matemind/protocol/types"
import { resolveClaudeModelSelection } from "./modelMode"
import type { ClaudeThinkEffort } from "./modelMode"

export type PermissionMode = ClaudePermissionMode;

export interface EnhancedMode {
    permissionMode: PermissionMode;
    model?: string;
    thinkEffort?: ClaudeThinkEffort;
    fallbackModel?: string;
    customSystemPrompt?: string;
    appendSystemPrompt?: string;
    allowedTools?: string[];
    disallowedTools?: string[];
    routeContext?: MessageRouteContext;
    /**
     * The session saw inbound (untrusted) content. Sticky: once set it stays for every later turn, because the
     * content stays in context. The permission layer then asks a human for every tool call, whatever was granted.
     */
    inboundTainted?: boolean;
}

interface LoopOptions {
    path: string
    model?: string
    permissionMode?: PermissionMode
    startingMode?: 'local' | 'remote'
    startedBy?: 'runner' | 'terminal'
    onModeChange: (mode: 'local' | 'remote') => void
    mcpServers: Record<string, any>
    session: ApiSessionClient
    api: ApiClient,
    claudeEnvVars?: Record<string, string>
    claudeArgs?: string[]
    messageQueue: MessageQueue2<EnhancedMode>
    allowedTools?: string[]
    onSessionReady?: (session: Session) => void
    hookSettingsPath: string
}

export async function loop(opts: LoopOptions) {

    if (process.env.MATEMIND_CLAUDE_ACCOUNT_HANDOFF === '1' && opts.startingMode !== 'remote') {
        throw new Error('账号接管实验版需要 --happy-starting-mode remote，不允许使用本地默认账号');
    }
    // Get log path for debug display
    const logPath = logger.logFilePath;
    const startedBy = opts.startedBy ?? 'terminal';
    const startingMode = opts.startingMode ?? 'local';
    const modelSelection = resolveClaudeModelSelection({
        model: opts.model,
        claudeArgs: opts.claudeArgs
    });
    const session = new Session({
        api: opts.api,
        client: opts.session,
        path: opts.path,
        sessionId: null,
        claudeEnvVars: opts.claudeEnvVars,
        claudeArgs: opts.claudeArgs,
        mcpServers: opts.mcpServers,
        logPath: logPath,
        messageQueue: opts.messageQueue,
        allowedTools: opts.allowedTools,
        onModeChange: opts.onModeChange,
        mode: startingMode,
        startedBy,
        startingMode,
        hookSettingsPath: opts.hookSettingsPath,
        permissionMode: opts.permissionMode ?? 'default',
        modelMode: modelSelection.mode
    });

    await runLocalRemoteSession({
        session,
        startingMode: opts.startingMode,
        logTag: 'loop',
        runLocal: claudeLocalLauncher,
        runRemote: claudeRemoteLauncher,
        onSessionReady: opts.onSessionReady
    });
}
