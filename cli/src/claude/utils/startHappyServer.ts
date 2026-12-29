/**
 * Matemind MCP server
 * Provides Matemind CLI specific tools including chat session title management
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AddressInfo } from "node:net";
import { logger } from "@/ui/logger";
import { ApiSessionClient } from "@/api/apiSession";
import { randomUUID } from "node:crypto";
import { isLowSignalTitle, normalizeTitleCandidate } from "@/utils/titlePolicy";
import { configuration } from "@/configuration";
import { HubProtocolError, requestHubJson } from "@/api/hubHttp";
import { MATEMIND_TOOL_NAMES, matemindCapability, matemindServerInstructions } from "@matemind/protocol/matemindProtocol";
import { replaceMarkdownSection } from "@/mcp/reportMarkdown";
import { formatUploadFailures, readAssetFile, resolveLocalPath, uploadLocalMedia as uploadLocalMediaFiles, type PostAsset } from "@/mcp/reportAssets";
import { checkAiTone, formatAiToneNotice } from "@/agent/utils/aiTone";
import { isWritingRulesEnabled } from "@/agent/utils/matemindAgentInstructions";
import { MATEMIND_TOOL_TEXT, reportKitWarning, reportLayoutHints } from "@/mcp/matemindMcpTools";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MCP_V2_TOOLS } from "@matemind/protocol/v2";
import { V2_LINE_TOOLS, askUserV2Body, autoRequestId, cliInputSchema, describeAskUser, describeV2Result, shapeLineUpdate } from "@/mcp/v2LineTools";

type JsonObject = Record<string, unknown>;

/** v1 tool names removed in v2 (ARCHITECTURE §6). */
const V1_TOOLS_GONE = new Set(['log', 'find', 'get', 'stats', 'spawn', 'clone_end', 'task_escalate', 'scheduled_run_done', 'schedule_create', 'schedule_update', 'task_draft_submit', 'review_loop_worker_submit', 'review_loop_reviewer_submit', 'task_plan_submit', 'subtask_done', 'task_decision_answer', 'task_integrated', 'task_review_submit']);

export { mediaTypeOf } from "@/mcp/reportAssets";
import { NO_PUBLIC_SHARES, reportLine, shareLine } from "@/mcp/reportSummary";

function summarizeJson(payload: unknown): string {
    return JSON.stringify(payload, null, 2);
}

/** onReport: a report was made or changed; its public link, when it has one. */
export async function startHappyServer(client: ApiSessionClient, on: { onReport?: (url: string | null) => void } = {}) {
    const madeReport = (payload: JsonObject) => { const url = (payload.report as JsonObject | undefined)?.publicShareUrl; on.onReport?.(typeof url === 'string' ? url : null); };


    /** The page is read here, on the session's machine, so the hub never reads local paths. */
    const readHtmlPage = async (path: string | undefined): Promise<string | undefined> => {
        if (!path) return undefined;
        return await readFile(path, 'utf8');
    };

    // Report tools answer in a few lines: echoing the whole report (markdown, every asset, every share) back
    // into the agent's context cost tokens on every call and carried nothing the agent needs.
    const buildReportResult = (summary: string) => ({ content: [{ type: 'text' as const, text: summary }], isError: false })
    const postAsset: PostAsset = async (reportId, body) => await requestHubJson(`/api/reports/${encodeURIComponent(reportId)}/assets`, {
        method: 'POST',
        body: JSON.stringify(body)
    })
    // ![caption](/abs/path.png): the file is read here and sent as content, because the hub may run on another machine.
    const uploadLocalMedia = async (reportId: string, markdown: string | undefined) => {
        const result = await uploadLocalMediaFiles(reportId, markdown, postAsset)
        if (result.failed.length > 0) logger.debug('[report] local files not uploaded', result.failed)
        return result
    }
    /** Scans what the reader gets for AI tone; empty when clean or when the writing rules are off. */
    const aiToneNotice = (texts: Array<string | undefined>, reportId?: string): string => {
        if (!isWritingRulesEnabled()) return '';
        const text = texts.filter((part): part is string => typeof part === 'string' && part.length > 0).join('\n');
        return text ? formatAiToneNotice(checkAiTone(text), reportId) : '';
    };
    // section: replace one "## " part of the stored markdown instead of sending the whole report again.
    const replaceSection = async (reportId: string, section: string, markdown: string): Promise<string> => {
        const payload = await requestHubJson(`/api/reports/${encodeURIComponent(reportId)}`, { method: 'GET' })
        return replaceMarkdownSection(String((payload.report as JsonObject | undefined)?.markdown ?? ''), section, markdown)
    }

    const buildToolResult = (payload: JsonObject, summary: string) => ({
        content: [
            {
                type: "text" as const,
                text: `${summary}\n\n${summarizeJson(payload)}`
            }
        ],
        isError: false
    });

    /** What happens to a handoff report, in words the agent acts on. */
    const handoffLine = (payload: JsonObject): string => {
        const handoff = payload.handoff as JsonObject | null | undefined;
        if (!handoff) return '';
        if (handoff.enabled === false) return '\nHandoff: the notes export is off on this hub. Nothing is copied.';
        if (typeof handoff.problem === 'string' && handoff.problem) {
            const choices = Array.isArray(handoff.candidates) ? handoff.candidates.map(String).slice(0, 12).join('; ') : '';
            return `\nHandoff: ${handoff.problem} Set handoff.folder with report_update.${choices ? ` Choices: ${choices}` : ''}`;
        }
        const summary = handoff.summaryMissing ? ' Add handoff.summary (the one-line index entry).' : '';
        return `\nHandoff: after the session ends, Matemind copies this report to "${String(handoff.folder)}" and lists it in the notes index.${summary}`;
    };

    const toHandoffBody = (handoff: { folder?: string; summary?: string; short_title?: string } | undefined) => handoff
        ? { folder: handoff.folder, summary: handoff.summary, shortTitle: handoff.short_title }
        : undefined;

    // A refused Matemind protocol call carries its code and the next step; the agent reads both.
    const buildToolError = (label: string, error: unknown) => ({
        content: [
            {
                type: "text" as const,
                text: error instanceof HubProtocolError
                    ? `${label}: ${error.message}\nCode: ${error.code}\nNext: ${error.next}`
                    : `${label}: ${error instanceof Error ? error.message : String(error)}`
            }
        ],
        isError: true
    });

    const textResult = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: false });

    // Handler that sends title updates via the client
    const handler = async (title: string, shortTitle?: string) => {
        const normalizedTitle = normalizeTitleCandidate(title);
        // A short title is a few words; a long one is not short and is dropped, the title still changes.
        const short = shortTitle ? normalizeTitleCandidate(shortTitle) : '';
        const normalizedShort = short.length <= 40 ? short : '';
        const currentTitle = client.getCurrentSummaryText();
        const shouldSkipLowSignalUpdate = Boolean(
            currentTitle
            && !isLowSignalTitle(currentTitle)
            && isLowSignalTitle(normalizedTitle)
        );

        logger.debug('[matemindMCP] Changing title to:', normalizedTitle);

        if (!normalizedTitle) {
            return { success: false, error: 'Title cannot be empty.' };
        }
        if (shouldSkipLowSignalUpdate) {
            logger.debug('[matemindMCP] Skipping low-signal title update', {
                currentTitle,
                requestedTitle: normalizedTitle
            });
            return { success: true, skipped: true, title: currentTitle };
        }

        try {
            // Send title as a summary message, similar to title generator
            client.sendClaudeSessionMessage({
                type: 'summary',
                summary: normalizedTitle,
                ...(normalizedShort && normalizedShort !== normalizedTitle ? { short: normalizedShort } : {}),
                leafUuid: randomUUID()
            });
            
            return { success: true, skipped: false, title: normalizedTitle };
        } catch (error) {
            return { success: false, error: String(error) };
        }
    };

    //
    // Create the MCP server
    //

    // The instructions go into the agent's system prompt when it connects, also when the tool schemas load later.
    const mcp = new McpServer({
        name: "Matemind MCP",
        version: "1.0.0",
    }, { instructions: matemindServerInstructions() });

    type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError: boolean };
    const registered = new Map<string, RegisteredTool>();

    /**
     * A write that 小哈 must not do on a voice request. The hub decides (it reads the session's own messages), so a
     * prompt cannot talk the session past it. An older hub without the protocol routes lets the call through.
     */
    const confirmed = async (name: string): Promise<ToolResult | null> => {
        try {
            await requestHubJson('/api/protocol/guard', { method: 'POST', body: JSON.stringify({ sessionId: client.sessionId, tool: name }) });
            return null;
        } catch (error) {
            return error instanceof HubProtocolError ? buildToolError(`${name} not done`, error) : null;
        }
    };

    /** Registers one tool of the Matemind protocol registry: the title and the audience from the registry, the text here. */
    const tool = <A,>(name: string, handler: (args: A) => Promise<ToolResult>) => {
        const capability = matemindCapability(name);
        const text = MATEMIND_TOOL_TEXT[name];
        if (!capability || !text) throw new Error(`Matemind tool ${name} is not in the protocol registry`);
        const run = capability.risk === 'confirm'
            ? async (args: A) => (await confirmed(name)) ?? await handler(args)
            : handler;
        registered.set(name, mcp.registerTool<any, any>(name, { title: capability.title, description: text.description, inputSchema: text.inputSchema }, run as any));
    };

    /**
     * Shows only the tools of this session's role. It runs when the agent lists the tools (it connects after the first
     * message, when the hub knows the session's task or schedule). When the hub cannot tell, every tool stays.
     */
    const applyRole = async (): Promise<void> => {
        let allowed: Set<string> | null = null;
        try {
            const payload = await requestHubJson(`/api/protocol/whoami?brief=1&sessionId=${encodeURIComponent(client.sessionId)}`, { signal: AbortSignal.timeout(3000) });
            if (Array.isArray(payload.tools)) allowed = new Set(payload.tools.map(String));
        } catch (error) {
            logger.debug('[matemindMCP] role unknown, keeping every tool', error);
        }
        for (const [name, registeredTool] of registered) {
            // v2 line tools are not in the v1 role registry the hub answers with: they stay, the hub checks the line (task B).
            const show = !allowed || allowed.has(name) || (V2_LINE_TOOLS as readonly string[]).includes(name);
            if (show !== registeredTool.enabled) {
                if (show) registeredTool.enable();
                else registeredTool.disable();
            }
        }
    };

    // v2 line tools: forwarded to POST /api/v2/mcp/:tool with the line identity of this session.
    for (const name of V2_LINE_TOOLS) {
        registered.set(name, mcp.registerTool<any, any>(name, { title: name, description: MCP_V2_TOOLS[name].description, inputSchema: cliInputSchema(name) }, (async (args: Record<string, unknown>) => {
            const identity = client.lineIdentity();
            const withId = { ...(args ?? {}), request_id: (args?.request_id as string | undefined) ?? autoRequestId(name, args ?? {}, identity.roundId) };
            const body = name === 'whoami' ? {} : name === 'line_update' ? shapeLineUpdate(withId) : withId;
            if (!identity.lineId) {
                return { content: [{ type: 'text' as const, text: `${name} refused (forbidden): this session holds no work line yet.\nNext: wait for Matemind to bind it, or ask the user to open it as an item.` }], isError: true };
            }
            try {
                const res = await client.callV2Tool(name, body);
                const refused = res.status >= 400 || res.body.ok === false;
                return { content: [{ type: 'text' as const, text: describeV2Result(name, refused && res.body.ok !== false ? { ok: false, code: String(res.body.code ?? res.status), message: String(res.body.message ?? res.body.error ?? 'request failed') } : res.body) }], isError: refused };
            } catch (error) {
                return buildToolError(`${name} failed`, error);
            }
        }) as any));
    }

    tool('change_title', async (args: { title: string; short_title?: string }) => {
        const response = await handler(args.title, args.short_title);
        logger.debug('[matemindMCP] Response:', response);
        
        if (response.success) {
            const message = response.skipped
                ? `Kept existing chat title: "${response.title}".`
                : `Successfully changed chat title to: "${response.title ?? args.title}"`;
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: message,
                    },
                ],
                isError: false,
            };
        } else {
            return {
                content: [
                    {
                        type: 'text' as const,
                        text: `Failed to change chat title: ${response.error || 'Unknown error'}`,
                    },
                ],
                isError: true,
            };
        }
    });

    tool('report_create', async (args: {
        session_id?: string
        task_id?: string
        title?: string
        status?: string
        markdown?: string
        html_path?: string
        metadata?: unknown
        handoff?: { folder?: string; summary?: string; short_title?: string }
        share_expires_in_hours?: number
    }) => {
        try {
            const pageHtml = await readHtmlPage(args.html_path);
            const payload = await requestHubJson('/api/reports', {
                method: 'POST',
                body: JSON.stringify({
                    sessionId: args.session_id ?? client.sessionId,
                    taskId: args.task_id,
                    title: args.title,
                    status: args.status,
                    markdown: args.markdown,
                    html: pageHtml,
                    metadata: args.metadata,
                    handoff: toHandoffBody(args.handoff),
                    createShare: true,
                    shareExpiresInHours: args.share_expires_in_hours
                })
            });
            madeReport(payload);
            const report = payload.report as JsonObject | undefined;
            const reportId = typeof report?.id === 'string' ? report.id : null;
            const media = reportId ? await uploadLocalMedia(reportId, args.markdown) : { markdown: args.markdown, uploaded: 0, failed: [] };
            if (reportId && media.uploaded > 0) {
                await requestHubJson(`/api/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify({ markdown: media.markdown }) });
            }
            const summary = `Report created: ${reportId ?? ''}\n${reportLine(payload)}${media.uploaded ? `\nUploaded ${media.uploaded} local file(s) into the text.` : ''}${formatUploadFailures(media.failed)}`
                + handoffLine(payload) + reportKitWarning(pageHtml) + (pageHtml ? '' : reportLayoutHints(media.markdown))
                + aiToneNotice([args.title, args.markdown, pageHtml], reportId ?? undefined);
            return buildReportResult(summary);
        } catch (error) {
            return buildToolError('Failed to create report', error);
        }
    });

    tool('memory_propose', async (args: { text: string; said_by_user?: boolean }) => {
        try {
            const payload = await requestHubJson('/api/memories/propose', {
                method: 'POST',
                body: JSON.stringify({ text: args.text, said: args.said_by_user ?? false, sessionId: client.sessionId })
            });
            const result = payload.result as JsonObject | undefined;
            const message = typeof result?.message === 'string' ? result.message : 'Memory proposed.';
            return { content: [{ type: 'text' as const, text: message }], isError: false };
        } catch (error) {
            return buildToolError('Failed to propose memory', error);
        }
    });

    tool('memory_search', async (args: { query: string; limit?: number; tag?: string }) => {
        try {
            // The session id scopes the search: an employee session sees the shared pool plus its own memories only.
            const query = new URLSearchParams({ q: args.query, limit: String(args.limit ?? 8), sessionId: client.sessionId });
            if (args.tag) query.set('tag', args.tag);
            const payload = await requestHubJson(`/api/memories/search?${query.toString()}`);
            const hits = Array.isArray(payload.hits) ? payload.hits as JsonObject[] : [];
            const lines = hits.map((hit) => `- [${String(hit.level)} · ${hit.scope ? String(hit.scope) : 'global'} · ${String(hit.status)}] ${String(hit.text)}${Array.isArray(hit.tags) && hit.tags.length > 0 ? ` #${hit.tags.join(' #')}` : ''}`);
            return { content: [{ type: 'text' as const, text: lines.length > 0 ? lines.join('\n') : 'No matching memory.' }], isError: false };
        } catch (error) {
            return buildToolError('Failed to search memory', error);
        }
    });

    tool('ask_user', async (args: { task_id?: string; question: string; context?: string; options: Array<{ label: string; good?: string; cost?: string }>; recommended?: string; force?: boolean; force_reason?: string }) => {
        try {
            const identity = client.lineIdentity();
            if (identity.lineId) {
                const res = await client.callV2Tool('ask_user', askUserV2Body(args, identity.roundId));
                // An answer without the user is not an error: the agent goes on with what it says.
                return { content: [{ type: 'text' as const, text: describeAskUser(res.body) }], isError: res.status >= 400 && res.body.code !== 'conflict' };
            }
            if (args.task_id) {
                const payload = await requestHubJson(`/api/tasks/${encodeURIComponent(args.task_id)}/decisions`, {
                    method: 'POST',
                    body: JSON.stringify({ question: args.question, context: args.context, options: args.options, recommended: args.recommended, sessionId: client.sessionId })
                });
                return textResult(typeof payload.message === 'string' ? payload.message : 'Asked.');
            }
            const options = args.options.map((option) => [option.label, option.good && `+ ${option.good}`, option.cost && `- ${option.cost}`].filter(Boolean).join(' '));
            await requestHubJson('/api/protocol/ask_user', {
                method: 'POST',
                body: JSON.stringify({ sessionId: client.sessionId, question: args.question, options, recommended: args.recommended })
            });
            return textResult('The user got a notification. Now end your turn with the question and the options. The answer comes as the next user message.');
        } catch (error) {
            return buildToolError('Failed to ask the user', error);
        }
    });

    tool('report_update', async (args: {
        report_id: string
        task_id?: string
        title?: string
        status?: string
        markdown?: string
        section?: string
        html_path?: string
        metadata?: unknown
        handoff?: { folder?: string; summary?: string; short_title?: string }
    }) => {
        try {
            const pageHtml = args.html_path === '' ? '' : await readHtmlPage(args.html_path);
            const media = await uploadLocalMedia(args.report_id, args.markdown);
            const markdown = args.section && media.markdown !== undefined
                ? await replaceSection(args.report_id, args.section, media.markdown)
                : media.markdown;
            const payload = await requestHubJson(`/api/reports/${encodeURIComponent(args.report_id)}`, {
                method: 'PATCH',
                body: JSON.stringify({
                    taskId: args.task_id,
                    title: args.title,
                    status: args.status,
                    markdown,
                    html: pageHtml,
                    metadata: args.metadata,
                    handoff: toHandoffBody(args.handoff)
                })
            });
            madeReport(payload);
            return buildReportResult(`Report updated: ${args.report_id}${args.section ? ` (part "${args.section}")` : ''}\n${reportLine(payload)}${media.uploaded ? `\nUploaded ${media.uploaded} local file(s) into the text.` : ''}${formatUploadFailures(media.failed)}${handoffLine(payload)}${reportKitWarning(pageHtml)}${pageHtml ? '' : reportLayoutHints(markdown)}`
                // Only what this call wrote: with section, the one part, not the whole stored report.
                + aiToneNotice([args.title, args.markdown, pageHtml || undefined], args.report_id));
        } catch (error) {
            return buildToolError(`Failed to update report ${args.report_id}`, error);
        }
    });

    tool('handoff_folders', async () => {
        try {
            const payload = await requestHubJson(`/api/handoff/folders?sessionId=${encodeURIComponent(client.sessionId)}`);
            if (payload.enabled === false) {
                return { content: [{ type: 'text' as const, text: 'The notes export is off on this hub. Nothing is copied.' }], isError: false };
            }
            const folders = Array.isArray(payload.candidates) ? payload.candidates.map(String) : [];
            const text = folders.length > 0
                ? `Folders (relative to the notes root), most used first:\n${folders.map((folder) => `- ${folder}`).join('\n')}`
                : 'No folder found yet. Ask the user where handoffs of this project go.';
            return { content: [{ type: 'text' as const, text }], isError: false };
        } catch (error) {
            return buildToolError('Failed to list handoff folders', error);
        }
    });

    tool('report_add_asset', async (args: {
        report_id: string
        filename?: string
        mime_type?: string
        content_base64?: string
        content_data_url?: string
        source_path?: string
        caption?: string
    }) => {
        try {
            // source_path is read here and sent as content: the hub may run on another machine.
            const file = args.source_path ? await readAssetFile(resolveLocalPath(args.source_path), args.mime_type) : undefined;
            const payload = await postAsset(args.report_id, {
                filename: args.filename ?? file?.filename,
                mimeType: args.mime_type ?? file?.mimeType,
                content: file?.content ?? args.content_data_url ?? args.content_base64,
                caption: args.caption
            });
            const asset = payload.asset as JsonObject | undefined;
            return buildReportResult(`Asset added: ${String(asset?.markdownRef ?? '')} (${String(asset?.mimeType ?? '')})`);
        } catch (error) {
            return buildToolError(`Failed to add asset for report ${args.report_id}`, error);
        }
    });

    tool('report_create_share', async (args: { report_id: string; expires_in_hours?: number; created_by?: string }) => {
        try {
            const payload = await requestHubJson(`/api/reports/${encodeURIComponent(args.report_id)}/shares`, {
                method: 'POST',
                body: JSON.stringify({
                    expiresInHours: args.expires_in_hours,
                    createdBy: args.created_by
                })
            });
            // No public links on this instance: say so, and give no address (the agent would only curl a 404).
            const summary = shareLine(payload, args.report_id);
            if (summary === null) return buildReportResult(NO_PUBLIC_SHARES);
            return buildToolResult(payload, summary);
        } catch (error) {
            return buildToolError(`Failed to create share for report ${args.report_id}`, error);
        }
    });

    // v1 coordination tools (spawn, task_*, schedule_*, log, find, get, stats …) do not exist in v2; their
    // registry entries stay in the shared v1 protocol file until v1 is removed.
    const missing = MATEMIND_TOOL_NAMES.filter((name) => !registered.has(name) && !V1_TOOLS_GONE.has(name));
    if (missing.length > 0) logger.warn(`[matemindMCP] tools in the Matemind registry without a handler: ${missing.join(', ')}`);

    const transport = new StreamableHTTPServerTransport({
        // NOTE: Returning session id here will result in claude
        // sdk spawn to fail with `Invalid Request: Server already initialized`
        sessionIdGenerator: undefined
    });
    await mcp.connect(transport);

    //
    // Create the HTTP server
    //

    const server = createServer(async (req, res) => {
        try {
            // Read the body here to see a tools/list; the transport takes the parsed body instead of the stream.
            if (req.method === 'POST') {
                const chunks: Buffer[] = [];
                for await (const chunk of req) chunks.push(chunk as Buffer);
                const raw = Buffer.concat(chunks).toString('utf8');
                let body: unknown;
                try {
                    body = raw ? JSON.parse(raw) as unknown : undefined;
                } catch {
                    res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }));
                    return;
                }
                const messages = Array.isArray(body) ? body : [body];
                if (messages.some((message) => (message as { method?: unknown } | undefined)?.method === 'tools/list')) await applyRole();
                await transport.handleRequest(req, res, body);
                return;
            }
            await transport.handleRequest(req, res);
        } catch (error) {
            logger.debug("Error handling request:", error);
            if (!res.headersSent) {
                res.writeHead(500).end();
            }
        }
    });

    const baseUrl = await new Promise<URL>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address() as AddressInfo;
            resolve(new URL(`http://127.0.0.1:${addr.port}`));
        });
    });

    return {
        url: baseUrl.toString(),
        toolNames: [...registered.keys()],
        stop: () => {
            logger.debug('[matemindMCP] Stopping server');
            mcp.close();
            server.close();
        }
    }
}
