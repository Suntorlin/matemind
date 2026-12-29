import type React from "react";
import { ManagedClaudeRemote } from './accounts/managedRemote';
import { isAccountRefusal } from './accounts/handoff';
import { SpentAccounts } from './accounts/spent';
import { loadAccounts } from './accounts/profiles';
import { configuration } from '@/configuration';
import { Session } from "./session";
import { claudeRemote } from "./claudeRemote";
import { PermissionHandler } from "./utils/permissionHandler";
import { Future } from "@/utils/future";
import { SDKAssistantMessage, SDKMessage, SDKUserMessage } from "./sdk";
import { formatClaudeMessageForInk } from "@/ui/messageFormatterInk";
import { logger } from "@/ui/logger";
import { fetchClaudeUsageLimits } from "./utils/claudeUsage";
import { SDKToLogConverter } from "./utils/sdkToLogConverter";
import { PLAN_FAKE_REJECT } from "./sdk/prompts";
import { EnhancedMode } from "./loop";
import { OutgoingMessageQueue } from "./utils/OutgoingMessageQueue";
import { parseTodoWritePlanUpdate } from "./utils/todoPlan";
import { extractRunningAgentFromTaskInput } from "./utils/runningAgentState";
import type { ClaudePermissionMode } from "@matemind/protocol/types";
import {
    RemoteLauncherBase,
    type RemoteLauncherDisplayContext,
    type RemoteLauncherExitReason
} from "@/modules/common/remote/RemoteLauncherBase";

interface PermissionsField {
    date: number;
    result: 'approved' | 'denied';
    mode?: ClaudePermissionMode;
    allowedTools?: string[];
}

class ClaudeRemoteLauncher extends RemoteLauncherBase {
    private readonly session: Session;
    private abortController: AbortController | null = null;
    private abortFuture: Future<void> | null = null;
    private permissionHandler: PermissionHandler | null = null;
    private handleSessionFound: ((sessionId: string) => void) | null = null;

    constructor(session: Session) {
        super(process.env.DEBUG ? session.logPath : undefined);
        this.session = session;
    }

    protected async createDisplay(context: RemoteLauncherDisplayContext): Promise<React.ReactElement> {
        // The default export: in the pack (scripts/build-bundle.ts) a CommonJS module has no other.
        const [react, { RemoteModeDisplay }] = await Promise.all([import('react'), import('@/ui/ink/RemoteModeDisplay')]);
        return react.default.createElement(RemoteModeDisplay, context);
    }

    private async abort(): Promise<void> {
        if (this.abortController && !this.abortController.signal.aborted) {
            this.abortController.abort();
        }
        await this.abortFuture?.promise;
    }

    private async handleAbortRequest(): Promise<void> {
        logger.debug('[remote]: doAbort');
        await this.abort();
    }

    private async handleSwitchRequest(): Promise<void> {
        if (process.env.MATEMIND_CLAUDE_ACCOUNT_HANDOFF === '1') {
            this.session.client.sendSessionEvent({ type: 'message', message: '账号接管实验版仅支持 remote 模式，禁止切回默认登录的本地模式' });
            return;
        }
        logger.debug('[remote]: doSwitch');
        await this.requestExit('switch', async () => {
            await this.abort();
        });
    }

    private async handleExitFromUi(): Promise<void> {
        logger.debug('[remote]: Exiting client via Ctrl-C');
        await this.requestExit('exit', async () => {
            await this.abort();
        });
    }

    private async handleSwitchFromUi(): Promise<void> {
        logger.debug('[remote]: Switching to local mode via double space');
        await this.handleSwitchRequest();
    }

    public async launch(): Promise<RemoteLauncherExitReason> {
        return this.start({
            onExit: () => this.handleExitFromUi(),
            onSwitchToLocal: () => this.handleSwitchFromUi()
        });
    }

    protected async runMainLoop(): Promise<void> {
        logger.debug('[claudeRemoteLauncher] Starting remote launcher');
        logger.debug(`[claudeRemoteLauncher] TTY available: ${this.hasTTY}`);

        const session = this.session;
        const messageBuffer = this.messageBuffer;
        let managed: ManagedClaudeRemote | null = null;
        if (process.env.MATEMIND_CLAUDE_ACCOUNT_HANDOFF === '1') {
            const config = await loadAccounts(configuration.happyHomeDir);
            const selected = process.env.MATEMIND_CLAUDE_ACCOUNT || config.initialAccount;
            if (!config.profiles.some(p => p.id === selected && p.enabled !== false)) throw new Error('所选账号不存在或已停用');
            managed = new ManagedClaudeRemote({ ...config, initialAccount: selected,
                autoSwitch: process.env.MATEMIND_CLAUDE_ACCOUNT_AUTO ? process.env.MATEMIND_CLAUDE_ACCOUNT_AUTO === '1' : config.autoSwitch },
                undefined, undefined, new SpentAccounts(configuration.happyHomeDir));
        }
        // rate_limit_event only carries one representative window; poll the oauth
        // usage API for the full set (weekly + model-scoped buckets like Fable).
        let lastUsagePoll = 0;
        const pollUsage = (minIntervalMs: number) => {
            const startedAt = Date.now();
            if (startedAt - lastUsagePoll < minIntervalMs) return;
            lastUsagePoll = startedAt;
            const configDir = managed ? managed.handoff.current.configDir : process.env.CLAUDE_CONFIG_DIR;
            void fetchClaudeUsageLimits(configDir).then((limits) => {
                if (limits && limits.length > 0) session.updateUsageLimits(limits);
            });
        };
        pollUsage(0);
        const usageTimer = setInterval(() => pollUsage(0), 5 * 60_000);

        const runRemote = (options: Parameters<typeof claudeRemote>[0]) => managed
            ? managed.run({ ...options, onAccountState: (state) => {
                session.client.updateMetadata(metadata => ({ ...metadata,
                    claudeAccount: state,
                    rateLimitSnapshot: metadata.claudeAccount?.id === state.id ? metadata.rateLimitSnapshot : undefined
                }));
                // Account identity (re)published, possibly clearing the snapshot
                // above on first verify or handoff — refresh for the active dir.
                lastUsagePoll = 0;
                pollUsage(0);
            },
            onTurnHeld: () => session.client.holdReady(),
            onTurnResumed: () => { session.client.releaseReady(); },
            onTurnRefused: ({ reason, resetsAt }) => {
                session.client.releaseReady();
                session.client.sendSessionEvent({ type: 'ready', outcome: 'failed', ...(reason === 'quota' ? { quota: { resetsAt } } : {}) });
            } }, () => session.thinking || !!session.getRunningAgent())
            : claudeRemote(options);

        // This hook comes before the refused turn itself. The result that follows says what becomes of the turn (managedRemote).
        if (managed) session.setStopFailureListener((failure) => { if (isAccountRefusal(failure)) session.client.holdReady(); });

        this.setupAbortHandlers(session.client.rpcHandlerManager, {
            onAbort: () => this.handleAbortRequest(),
            onSwitch: () => this.handleSwitchRequest()
        });

        const permissionHandler = new PermissionHandler(session);
        this.permissionHandler = permissionHandler;

        const messageQueue = new OutgoingMessageQueue(
            (logMessage) => session.client.sendClaudeSessionMessage(logMessage)
        );

        permissionHandler.setOnPermissionRequest((toolCallId: string) => {
            messageQueue.releaseToolCall(toolCallId);
        });

        const sdkToLogConverter = new SDKToLogConverter({
            sessionId: session.sessionId || 'unknown',
            cwd: session.path,
            version: process.env.npm_package_version
        }, permissionHandler.getResponses());

        const handleSessionFound = (sessionId: string) => {
            sdkToLogConverter.updateSessionId(sessionId);
        };
        this.handleSessionFound = handleSessionFound;
        session.addSessionFoundCallback(handleSessionFound);

        let planModeToolCalls = new Set<string>();
        let ongoingToolCalls = new Map<string, {
            parentToolCallId: string | null;
            name: string | null;
        }>();

        function onMessage(message: SDKMessage) {
            formatClaudeMessageForInk(message, messageBuffer);
            permissionHandler.onMessage(message);
            session.notifySdkMessage(message);

            if ((message as { type?: string }).type === 'rate_limit_event') {
                const info = (message as { rate_limit_info?: unknown }).rate_limit_info;
                if (info && typeof info === 'object') {
                    session.updateRateLimitSnapshot(info as Parameters<typeof session.updateRateLimitSnapshot>[0]);
                }
                pollUsage(60_000);
                return;
            }

            if (message.type === 'assistant') {
                let umessage = message as SDKAssistantMessage;
                if (umessage.message.content && Array.isArray(umessage.message.content)) {
                    for (let c of umessage.message.content) {
                        if (c.type === 'tool_use' && (c.name === 'exit_plan_mode' || c.name === 'ExitPlanMode')) {
                            logger.debug('[remote]: detected plan mode tool call ' + c.id!);
                            planModeToolCalls.add(c.id! as string);
                        }
                    }
                }
            }

            if (message.type === 'assistant') {
                let umessage = message as SDKAssistantMessage;
                if (umessage.message.content && Array.isArray(umessage.message.content)) {
                    for (let c of umessage.message.content) {
                        if (c.type === 'tool_use') {
                            logger.debug('[remote]: detected tool use ' + c.id! + ' parent: ' + umessage.parent_tool_use_id);
                            const rawToolName = typeof c.name === 'string' ? c.name.trim() : '';
                            ongoingToolCalls.set(c.id!, {
                                parentToolCallId: umessage.parent_tool_use_id ?? null,
                                name: rawToolName || null
                            });

                            const toolName = rawToolName.toLowerCase();
                            if (toolName === 'task') {
                                const runningAgent = extractRunningAgentFromTaskInput((c as { input?: unknown }).input, c.id!);
                                if (runningAgent) {
                                    session.setRunningAgent(c.id!, runningAgent);
                                }
                            }
                            if (toolName === 'todowrite') {
                                const planUpdate = parseTodoWritePlanUpdate((c as { input?: unknown }).input);
                                if (planUpdate) {
                                    session.client.sendCodexMessage({
                                        type: 'plan-update',
                                        ...planUpdate
                                    });
                                }
                            }
                        }
                    }
                }
            }
            if (message.type === 'user') {
                let umessage = message as SDKUserMessage;
                if (umessage.message.content && Array.isArray(umessage.message.content)) {
                    for (let c of umessage.message.content) {
                        if (c.type === 'tool_result' && c.tool_use_id) {
                            const ongoing = ongoingToolCalls.get(c.tool_use_id);
                            ongoingToolCalls.delete(c.tool_use_id);
                            if (ongoing?.name?.trim().toLowerCase() === 'task') {
                                session.setRunningAgent(c.tool_use_id, null);
                                if (!session.getRunningAgent() && !session.thinking && session.queue.size() === 0) {
                                    session.client.sendSessionEvent({ type: 'ready' });
                                }
                            }
                            messageQueue.releaseToolCall(c.tool_use_id);
                        }
                    }
                }
            }

            let msg = message;

            if (message.type === 'user') {
                let umessage = message as SDKUserMessage;
                if (umessage.message.content && Array.isArray(umessage.message.content)) {
                    msg = {
                        ...umessage,
                        message: {
                            ...umessage.message,
                            content: umessage.message.content.map((c) => {
                                if (c.type === 'tool_result' && c.tool_use_id && planModeToolCalls.has(c.tool_use_id!)) {
                                    if (c.content === PLAN_FAKE_REJECT) {
                                        logger.debug('[remote]: hack plan mode exit');
                                        logger.debugLargeJson('[remote]: hack plan mode exit', c);
                                        return {
                                            ...c,
                                            is_error: false,
                                            content: 'Plan approved',
                                            mode: c.mode
                                        };
                                    } else {
                                        return c;
                                    }
                                }
                                return c;
                            })
                        }
                    };
                }
            }

            const logMessage = sdkToLogConverter.convert(msg);
            if (logMessage) {
                if (logMessage.type === 'user' && logMessage.message?.content) {
                    const content = Array.isArray(logMessage.message.content)
                        ? logMessage.message.content
                        : [];

                    for (let i = 0; i < content.length; i++) {
                        const c = content[i];
                        if (c.type === 'tool_result' && c.tool_use_id) {
                            const responses = permissionHandler.getResponses();
                            const response = responses.get(c.tool_use_id);

                            if (response) {
                                const permissions: PermissionsField = {
                                    date: response.receivedAt || Date.now(),
                                    result: response.approved ? 'approved' : 'denied'
                                };

                                if (response.mode) {
                                    permissions.mode = response.mode;
                                }

                                if (response.allowTools && response.allowTools.length > 0) {
                                    permissions.allowedTools = response.allowTools;
                                }

                                content[i] = {
                                    ...c,
                                    permissions
                                };
                            }
                        }
                    }
                }

                if (logMessage.type === 'assistant' && message.type === 'assistant') {
                    const assistantMsg = message as SDKAssistantMessage;
                    const toolCallIds: string[] = [];

                    if (assistantMsg.message.content && Array.isArray(assistantMsg.message.content)) {
                        for (const block of assistantMsg.message.content) {
                            if (block.type === 'tool_use' && block.id) {
                                toolCallIds.push(block.id);
                            }
                        }
                    }

                    if (toolCallIds.length > 0) {
                        const isSidechain = assistantMsg.parent_tool_use_id !== undefined;

                        if (!isSidechain) {
                            messageQueue.enqueue(logMessage, {
                                delay: 250,
                                toolCallIds
                            });
                            return;
                        }
                    }
                }

                messageQueue.enqueue(logMessage);
            }

            if (message.type === 'assistant') {
                let umessage = message as SDKAssistantMessage;
                if (umessage.message.content && Array.isArray(umessage.message.content)) {
                    for (let c of umessage.message.content) {
                        if (c.type === 'tool_use' && c.name === 'Task' && c.input && typeof (c.input as any).prompt === 'string') {
                            const logMessage2 = sdkToLogConverter.convertSidechainUserMessage(c.id!, (c.input as any).prompt);
                            if (logMessage2) {
                                messageQueue.enqueue(logMessage2);
                            }
                        }
                    }
                }
            }
        }

        try {
            // Set when the queue head needs a fresh launch (isolated or new mode).
            // The head stays in the queue, so the user still sees, edits or
            // removes it while the running turn finishes; the next launch takes it.
            let takeHeadOnNextLaunch = false;

            let previousSessionId: string | null = null;
            while (!this.exitReason) {
                logger.debug('[remote]: launch');
                messageBuffer.addMessage('═'.repeat(40), 'status');

                const isNewSession = session.sessionId !== previousSessionId;
                if (isNewSession) {
                    messageBuffer.addMessage('Starting new Claude session...', 'status');
                    permissionHandler.reset();
                    sdkToLogConverter.resetParentChain();
                    logger.debug(`[remote]: New session detected (previous: ${previousSessionId}, current: ${session.sessionId})`);
                } else {
                    messageBuffer.addMessage('Continuing Claude session...', 'status');
                    logger.debug(`[remote]: Continuing existing session: ${session.sessionId}`);
                }

                previousSessionId = session.sessionId;
                const controller = new AbortController();
                this.abortController = controller;
                this.abortFuture = new Future<void>();
                let modeHash: string | null = null;
                let mode: EnhancedMode | null = null;
                try {
                    await runRemote({
                        sessionId: session.sessionId,
                        path: session.path,
                        allowedTools: session.allowedTools ?? [],
                        mcpServers: session.mcpServers,
                        hookSettingsPath: session.hookSettingsPath,
                        canCallTool: permissionHandler.handleToolCall,
                        isAborted: (toolCallId: string) => {
                            return permissionHandler.isAborted(toolCallId);
                        },
                        nextMessage: async (signal?: AbortSignal) => {
                            const waitSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;

                            if (!takeHeadOnNextLaunch) {
                                const head = await session.queue.waitForHead(waitSignal);
                                if (!head) {
                                    return null;
                                }
                                if ((modeHash && head.modeHash !== modeHash) || head.isolate) {
                                    logger.debug('[remote]: mode has changed, relaunching for the queued message');
                                    takeHeadOnNextLaunch = true;
                                    return null;
                                }
                            }

                            let msg = await session.queue.waitForMessagesAndGetAsString(waitSignal);

                            if (msg) {
                                takeHeadOnNextLaunch = false;
                                modeHash = msg.hash;
                                mode = msg.mode;
                                permissionHandler.handleModeChange(mode.permissionMode);
                                if (msg.deferUserMessageUntilDequeue) {
                                    session.client.sendUserMessage(
                                        msg.message,
                                        msg.mode.routeContext ? { routeContext: msg.mode.routeContext } : undefined
                                    );
                                }
                                return {
                                    message: msg.message,
                                    mode: msg.mode,
                                    deferUserMessageUntilDequeue: msg.deferUserMessageUntilDequeue
                                };
                            }

                            return null;
                        },
                        onSessionFound: (sessionId) => {
                            session.onSessionFound(sessionId);
                        },
                        onThinkingChange: session.onThinkingChange,
                        claudeEnvVars: session.claudeEnvVars,
                        claudeArgs: session.claudeArgs,
                        onMessage,
                        onCompletionEvent: (message: string) => {
                            logger.debug(`[remote]: Completion event: ${message}`);
                            session.client.sendSessionEvent({ type: 'message', message });
                        },
                        onSessionReset: () => {
                            logger.debug('[remote]: Session reset');
                            session.clearSessionId();
                        },
                        onReady: () => {
                            if (session.queue.size() === 0 && !session.getRunningAgent()) {
                                session.client.sendSessionEvent({ type: 'ready' });
                            }
                        },
                        signal: controller.signal,
                    });

                    session.consumeOneTimeFlags();

                    if (!this.exitReason && controller.signal.aborted) {
                        session.client.sendSessionEvent({ type: 'message', message: 'Aborted by user' });
                    }
                } catch (e) {
                    logger.debug('[remote]: launch error', e);
                    if (managed) throw e; // Fail closed: no blind replay after an uncertain handoff.
                    if (!this.exitReason) {
                        session.client.sendSessionEvent({ type: 'message', message: 'Process exited unexpectedly' });
                        continue;
                    }
                } finally {
                    logger.debug('[remote]: launch finally');

                    for (let [toolCallId, { parentToolCallId }] of ongoingToolCalls) {
                        const converted = sdkToLogConverter.generateInterruptedToolResult(toolCallId, parentToolCallId);
                        if (converted) {
                            logger.debug('[remote]: terminating tool call ' + toolCallId + ' parent: ' + parentToolCallId);
                            session.client.sendClaudeSessionMessage(converted);
                        }
                    }
                    ongoingToolCalls.clear();
                    session.clearRunningAgents();
                    // A killed Claude process (stop, relaunch) sends no PostToolUse or
                    // SessionEnd hook, so its tool keys would keep the session busy forever.
                    session.clearAuxiliaryActivity();

                    logger.debug('[remote]: flushing message queue');
                    await messageQueue.flush();
                    messageQueue.destroy();
                    logger.debug('[remote]: message queue flushed');

                    this.abortController = null;
                    this.abortFuture?.resolve(undefined);
                    this.abortFuture = null;
                    logger.debug('[remote]: launch done');
                    // Broken off between two accounts: nobody else will end the round. Words still in the queue are its work: they go next.
                    if (session.client.releaseReady() && (controller.signal.aborted || session.queue.size() === 0)) session.client.sendSessionEvent({ type: 'ready', outcome: controller.signal.aborted ? 'aborted' : 'failed' });
                    if (controller.signal.aborted) session.client.settleStoppedRound();
                    permissionHandler.reset();
                    modeHash = null;
                    mode = null;
                }
            }
        } finally {
            clearInterval(usageTimer);
            session.setStopFailureListener(null);
            if (this.permissionHandler) {
                this.permissionHandler.reset();
                this.permissionHandler.dispose();
                this.permissionHandler = null;
            }
        }
    }

    protected async cleanup(): Promise<void> {
        this.clearAbortHandlers(this.session.client.rpcHandlerManager);

        if (this.handleSessionFound) {
            this.session.removeSessionFoundCallback(this.handleSessionFound);
            this.handleSessionFound = null;
        }

        if (this.permissionHandler) {
            this.permissionHandler.reset();
            this.permissionHandler.dispose();
            this.permissionHandler = null;
        }

        if (this.abortFuture) {
            this.abortFuture.resolve(undefined);
        }
    }
}

export async function claudeRemoteLauncher(session: Session): Promise<'switch' | 'exit'> {
    const launcher = new ClaudeRemoteLauncher(session);
    return launcher.launch();
}
