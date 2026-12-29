/**
 * CLI-side MCP tool registry for v2. Tools come from MCP_V2_TOOLS (shared contract); each
 * tool forwards to POST /api/v2/mcp/:tool with the session's line identity headers.
 *
 */
import { MCP_V2_TOOLS, type McpV2ToolName } from '@matemind/protocol/v2/mcp'

/** Headers every v2 MCP call carries so the hub can check the binding version (stale_binding). */
export interface LineIdentityHeaders {
    'x-matemind-line': string
    'x-matemind-session': string
    'x-matemind-binding-version': string
}

export type ToolCaller = (tool: McpV2ToolName, input: unknown, identity: LineIdentityHeaders) => Promise<unknown>

export function listV2Tools(): { name: McpV2ToolName; description: string }[] {
    return (Object.keys(MCP_V2_TOOLS) as McpV2ToolName[]).map((name) => ({ name, description: MCP_V2_TOOLS[name].description }))
}

export function validateToolInput(tool: McpV2ToolName, input: unknown) {
    return MCP_V2_TOOLS[tool].input.safeParse(input)
}
