/**
 * Matemind MCP STDIO Bridge
 *
 * A STDIO MCP server for agents that only start local MCP processes (Codex, OpenCode, Gemini). It forwards
 * everything to the session's Matemind HTTP MCP server: the instructions, the tool list and each tool call. The HTTP
 * server decides which tools this session sees (Matemind protocol v1), so the bridge keeps no tool list of its own.
 *
 * Configure the target HTTP MCP URL via env var `MATEMIND_HTTP_MCP_URL` or
 * via CLI flag `--url <http://127.0.0.1:PORT>`.
 *
 * Note: This process must not print to stdout as it would break MCP STDIO.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

function parseArgs(argv: string[]): { url: string | null } {
  let url: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--url' && i + 1 < argv.length) {
      url = argv[i + 1];
      i++;
    }
  }
  return { url };
}

export async function runHappyMcpStdioBridge(argv: string[]): Promise<void> {
  try {
    // Resolve target HTTP MCP URL
    const { url: urlFromArgs } = parseArgs(argv);
    const baseUrl = urlFromArgs || process.env.MATEMIND_HTTP_MCP_URL || '';

    if (!baseUrl) {
      // Write to stderr; never stdout.
      process.stderr.write(
        '[matemind-mcp] Missing target URL. Set MATEMIND_HTTP_MCP_URL or pass --url <http://127.0.0.1:PORT>\n'
      );
      process.exit(2);
    }

    // Connect upstream first: the instructions are part of the initialize answer.
    const upstream = new Client({ name: 'matemind-stdio-bridge', version: '1.0.0' }, { capabilities: {} });
    await upstream.connect(new StreamableHTTPClientTransport(new URL(baseUrl)));

    const server = new Server(
      { name: 'Matemind MCP Bridge', version: '1.0.0' },
      { capabilities: { tools: {} }, instructions: upstream.getInstructions() }
    );

    server.setRequestHandler(ListToolsRequestSchema, async (request) => {
      return await upstream.listTools(request.params);
    });

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        return await upstream.callTool(request.params) as any;
      } catch (error) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Failed to call ${request.params.name}: ${error instanceof Error ? error.message : String(error)}`
            },
          ],
          isError: true,
        };
      }
    });

    // Start STDIO transport
    const stdio = new StdioServerTransport();
    await server.connect(stdio);
  } catch (err) {
    try {
      process.stderr.write(`[matemind-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    } finally {
      process.exit(1);
    }
  }
}
