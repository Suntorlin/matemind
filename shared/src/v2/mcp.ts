/**
 * MCP tool signatures (v2). The CLI registers tools from MCP_V2_TOOLS; the hub handles
 * them at POST /cli/v2/mcp/:tool (CLI bearer auth). Every write tool takes request_id (idempotency).
 * v1 tool names do not exist in v2; the mapping is in docs/v2/ARCHITECTURE.md §11
 * and hub/src/v2/migrate/toolNames.ts.
 * See docs/v2/ARCHITECTURE.md §6.
 */
import { z } from 'zod'
import { CoordinateSetSchema } from './coordinates'
import { DeliveryKindSchema } from './delivery'
import { LineKindSchema, PlacementSchema } from './line'
import { MEMORY_ORIGINS, MemorySearchInputSchema } from './memory'

const requestId = z.string().min(1).max(128).describe('Idempotency key. Same value = same result, no second effect.')

export const LineOpenInput = z.object({
    kind: LineKindSchema.describe('clone | task | subtask | review | ask | tell | run | key …'),
    title: z.string().min(1).max(200),
    brief: z.string().min(1).describe('Everything the new line needs. It sees no other context.'),
    goal: z.string().optional(),
    acceptance: z.string().optional(),
    assignee: z.string().optional().describe('For ask/tell: "employee/<id>" or "line/<id>".'),
    parent: z.string().optional().describe('Default: the caller line.'),
    placement: PlacementSchema.partial().optional(),
    coordinates: CoordinateSetSchema.optional().describe('Added to the coordinates inherited from the parent.'),
    deadline_minutes: z.number().int().positive().max(10080).optional(),
    linked_ask: z.string().optional().describe('For a long job opened under your own main line to answer an ask.'),
    request_id: requestId,
})
export const LineOpenOutput = z.object({ line_id: z.string(), status: z.string(), session_id: z.string().nullable() })

export const LineUpdateInput = z.discriminatedUnion('op', [
    z.object({ op: z.literal('pause'), line_id: z.string(), reason: z.string(), force: z.boolean().default(false), until_minutes: z.number().int().positive().optional(), request_id: requestId }),
    z.object({ op: z.literal('resume'), line_id: z.string(), hold_id: z.string().optional(), request_id: requestId }),
    z.object({ op: z.literal('close'), line_id: z.string(), cascade: z.boolean().default(false), note: z.string().optional(), request_id: requestId }),
    z.object({ op: z.literal('block'), line_id: z.string(), reason: z.string(), request_id: requestId }),
    z.object({ op: z.literal('hand_over'), line_id: z.string(), to: z.string(), note: z.string().min(1).max(2000), request_id: requestId }),
    z.object({ op: z.literal('unblock'), line_id: z.string(), request_id: requestId }),
    z.object({
        op: z.literal('set'),
        line_id: z.string(),
        title: z.string().optional(),
        goal: z.string().optional(),
        acceptance: z.string().optional(),
        deadline_minutes: z.number().int().positive().optional(),
        request_id: requestId,
    }),
    z.object({ op: z.literal('accept'), line_id: z.string(), delivery_id: z.string(), request_id: requestId }),
    // delivery_id left out = the newest hand-in of the line. accept keeps it: nothing is taken unseen.
    z.object({ op: z.literal('rework'), line_id: z.string(), delivery_id: z.string().optional(), note: z.string(), request_id: requestId }),
])
export const LineUpdateOutput = z.object({ line_id: z.string(), status: z.string(), paused: z.boolean(), hold_id: z.string().optional(), next: z.string().optional() })

export const LineDeliverInput = z.object({
    line_id: z.string().optional().describe('Default: the caller line. Required when one round carries several lines.'),
    kind: DeliveryKindSchema.default('result'),
    text: z.string().min(1),
    status: z.enum(['ok', 'failed', 'partial']).default('ok'),
    report_id: z.string().optional(),
    links: z.array(z.string()).default([]),
    verdict: z.enum(['pass', 'rework']).optional().describe('Review lines only.'),
    request_id: requestId,
})
export const LineDeliverOutput = z.object({ delivery_id: z.string(), to: z.string() })

export const SendInput = z.object({
    to: z.string().describe('user | xiaoha | parent | line/<id> | employee/<id> | group/<id>'),
    kind: z.enum(['tell', 'ask', 'result']).default('tell'),
    text: z.string().min(1).max(20000),
    thread: z.string().optional().describe('For kind=result: the thread of the ask.'),
    deadline_minutes: z.number().int().positive().max(1440).optional(),
    request_id: requestId,
})
export const SendOutput = z.object({ thread: z.string(), queue_ids: z.array(z.string()), line_id: z.string().nullable() })

export const AskUserInput = z.object({
    question: z.string().min(1),
    options: z.array(z.object({ id: z.string(), label: z.string(), recommended: z.boolean().optional() })).min(2).max(6),
    force: z.boolean().optional().describe('Ask the user although Matemind answered that you need not. Needs force_reason.'),
    force_reason: z.string().max(500).optional().describe('With force: why only the user can answer this.'),
    request_id: requestId,
})
export const AskUserOutput = z.object({ inbox_item_id: z.string() })

/** The user answered an open question in their own words, in the dialogue. Clear words settle it (desk/guesses.ts); else it is marked, and the user still presses the option. */
export const AskAnsweredInput = z.object({
    ask: z.string().min(1).max(40).describe('The code of the question, as it stands under the words of the user.'),
    option: z.number().int().positive().describe('The number of the option they took.'),
    quote: z.string().min(1).max(500).describe('The words that say so, copied from the message of the user as they are.'),
    request_id: requestId,
})
export const AskAnsweredOutput = z.object({ ok: z.literal(true), question: z.string(), option: z.string() })

/** The turn is over and the thing is not: somebody other than the user has to do something first. The item stands under 在做 until then. */
export const WaitingOnInput = z.object({
    who: z.string().min(1).max(40).describe('Whom or what you wait for: the name of a colleague, "上线", "CI", a company. Never the user.'),
    what: z.string().min(1).max(80).describe('What has to come from them, in a few words the user understands.'),
    minutes: z.number().int().positive().max(4320).default(720).describe('When it should have come. After that the item goes back to the user, with these words.'),
    request_id: requestId,
})
export const WaitingOnOutput = z.object({ ok: z.literal(true), who: z.string(), until: z.number().int() })

export const MemorySearchToolInput = MemorySearchInputSchema
export const MemorySearchToolOutput = z.object({
    hits: z.array(z.object({ id: z.string(), text: z.string(), coordinates: z.string(), maturity: z.string(), score: z.number() })),
    more: z.number().int(),
})

export const MemoryWriteToolInput = z.object({
    text: z.string().min(1).max(2000),
    origin: z.enum(MEMORY_ORIGINS).default('agent'),
    scope: z.string().optional().describe('"@layer:value,…". Default: the caller line coordinates.'),
    source: z.array(z.string()).default([]),
    request_id: requestId,
})
export const MemoryWriteToolOutput = z.object({ action: z.string(), id: z.string().nullable() })

export const FindInput = z.object({
    kind: z.enum(['item', 'line', 'employee', 'machine', 'report', 'schedule']).describe('item = a thing somebody works on, with its state and latest conclusion'),
    query: z.string().max(200).optional(),
    /** kind=item: whose. */
    employee: z.string().max(200).optional().describe('kind=item: an employee id or name, or "all". Left out: your own'),
    limit: z.number().int().min(1).max(100).default(30),
})
export const FindOutput = z.object({ items: z.array(z.object({ ref: z.string(), title: z.string(), state: z.string().nullable(), who: z.string().optional(), conclusion: z.string().nullable().optional(), at: z.number().int().optional() })), more: z.number().int().optional() })
export const GetInput = z.object({ ref: z.string().describe('line/<id> (an item is a line), employee/<id>, machine/<id>, report/<id>, schedule/<id>') })
export const GetOutput = z.object({ ref: z.string(), detail: z.record(z.string(), z.unknown()) })

/** Run log of an employee line, plus issue open/close. Memory goes through memory_write. */
export const LogInput = z.object({
    kind: z.enum(['goal', 'done', 'decision', 'todo', 'note', 'issue_open', 'issue_close']),
    text: z.string().min(1).max(2000),
    ref: z.string().max(500).optional(),
    request_id: requestId,
})
export const LogOutput = z.object({ ok: z.literal(true), issue_id: z.string().optional() })

/** Schedules of the caller's own employee (owner = the employee of the calling line). New ones start disabled. */
export const ScheduleCreateToolInput = z.object({
    cron: z.string().min(1).describe('5-field cron, for example "0 9 * * 1-5".'),
    prompt: z.string().min(1).max(8000).describe('What the run does. It sees no other context.'),
    name: z.string().min(1).max(120).optional(),
    timezone: z.string().optional().describe("IANA name. Absent = your employee's timezone, else Asia/Shanghai."),
    mode: z.enum(['isolated', 'main']).default('isolated').describe('isolated: a new line each run; main: a round on the main line'),
    enabled: z.boolean().default(false).describe('New schedules start off; the user or you turn them on.'),
    report: z.boolean().optional().describe('true: each result goes to the inbox of the user. false: it stays in the runs of the schedule. Use false for a check that mostly finds nothing. A failure, and a result whose first line begins with 要用户处理：, always reach the user. Absent = true.'),
    request_id: requestId,
})
/** At least one of enabled, cron, prompt, report (checked by the hub: tool schemas stay plain objects for the CLI). */
export const ScheduleUpdateToolInput = z.object({
    schedule_id: z.string().min(1),
    enabled: z.boolean().optional(),
    cron: z.string().min(1).optional(),
    prompt: z.string().min(1).max(8000).optional(),
    report: z.boolean().optional().describe('true: each result goes to the inbox of the user. false: it stays in the runs of the schedule. Use false for a check that mostly finds nothing. A failure, and a result whose first line begins with 要用户处理：, always reach the user. What the user chose on the web page cannot be changed here.'),
    request_id: requestId,
})
export const ScheduleToolOutput = z.object({ ok: z.literal(true), schedule_id: z.string(), enabled: z.boolean(), timezone: z.string(), next_run_at: z.number().nullable() })

/** Reports of your own line, or of a line of your employee (same rule as v1). */
export const ReportShareRevokeInput = z.object({
    report_id: z.string().min(1).max(255),
    token: z.string().min(1).max(255).optional().describe('The token of one link: the part after /share/r/.'),
    all_except_latest: z.boolean().optional().describe('true: revoke every open link of the report except the newest one.'),
    request_id: requestId,
})
export const ReportShareRevokeOutput = z.object({ ok: z.literal(true), revoked: z.array(z.string()), kept: z.string().nullable() })
export const ReportAssetDeleteInput = z.object({
    report_id: z.string().min(1).max(255),
    asset_id: z.string().min(1).max(255).describe('The id in asset://<id>.'),
    reason: z.string().min(1).max(500).describe('Why, in a few words, for example "copyright: original clip".'),
    request_id: requestId,
})
export const ReportAssetDeleteOutput = z.object({ ok: z.literal(true), asset_id: z.string(), file_name: z.string() })

export const WhoamiOutput = z.object({
    line_id: z.string(),
    kind: z.string(),
    employee: z.string().nullable(),
    coordinates: z.string(),
    tools: z.array(z.string()),
})

export interface McpToolDef {
    name: string
    description: string
    input: z.ZodTypeAny
    output: z.ZodTypeAny
    write: boolean
}

export const MCP_V2_TOOLS = {
    whoami: { name: 'whoami', description: 'Show your line, employee, coordinates and tools.', input: z.object({}), output: WhoamiOutput, write: false },
    line_open: { name: 'line_open', description: 'Open a new work line (clone, task, ask …) under your line.', input: LineOpenInput, output: LineOpenOutput, write: true },
    line_update: { name: 'line_update', description: 'Pause, resume, close, block or edit a line, or hand your whole item over to the employee it belongs to.', input: LineUpdateInput, output: LineUpdateOutput, write: true },
    line_deliver: { name: 'line_deliver', description: 'Hand your result back to the upstream of your line.', input: LineDeliverInput, output: LineDeliverOutput, write: true },
    send: { name: 'send', description: 'Message a line, an employee, a group, the user or xiaoha.', input: SendInput, output: SendOutput, write: true },
    ask_user: { name: 'ask_user', description: 'Ask the user to decide. Matemind checks first: a question you can look up, or that the user ruled on before, comes back to you with the next step.', input: AskUserInput, output: AskUserOutput, write: true },
    ask_answered: { name: 'ask_answered', description: 'Mark that the user just answered one of your open questions in the dialogue. When their words are clear, Matemind settles the question with that option, as if they had pressed it, and tells you so; else the option is only picked for them on the card and the question stays open. Only when their words clearly answer that one question.', input: AskAnsweredInput, output: AskAnsweredOutput, write: true },
    waiting_on: { name: 'waiting_on', description: 'Your turn ends, but the item is not done: a colleague, a release or somebody outside has to do something first. Say whom you wait for, last thing in the turn. The item then stands under 在做 for the user, not under 交给你看的. The next message in this item ends it; mark it again if you still wait. Not when the user has something to read or to decide now.', input: WaitingOnInput, output: WaitingOnOutput, write: true },
    memory_search: { name: 'memory_search', description: 'Search memory inside your line coordinates.', input: MemorySearchToolInput, output: MemorySearchToolOutput, write: false },
    find: { name: 'find', description: 'List items, lines, employees, machines, reports or schedules. Asked what you or a colleague work on, or how far something is: call this first with kind=item. It lists the open items and those closed in the last days, with state and latest conclusion, also those the user started without you. You are not told about them otherwise.', input: FindInput, output: FindOutput, write: false },
    get: { name: 'get', description: 'Show one thing by ref. For an item (line/<id>): state, latest conclusion, last delivery, its reports, and what the user decided, in one call. To know more, send an ask to that line.', input: GetInput, output: GetOutput, write: false },
    log: { name: 'log', description: 'Write one line to your run log, or open/close an issue.', input: LogInput, output: LogOutput, write: true },
    memory_write: { name: 'memory_write', description: 'Write one lasting fact or rule. One sentence, one thing.', input: MemoryWriteToolInput, output: MemoryWriteToolOutput, write: true },
    schedule_create: { name: 'schedule_create', description: 'Create a schedule for your own employee. It starts off unless enabled=true; nothing fires while the instance pauses schedules.', input: ScheduleCreateToolInput, output: ScheduleToolOutput, write: true },
    schedule_update: { name: 'schedule_update', description: "Turn on or off, or change the cron, the prompt or the reporting of one of your employee's schedules.", input: ScheduleUpdateToolInput, output: ScheduleToolOutput, write: true },
    report_share_revoke: { name: 'report_share_revoke', description: 'Revoke public share links of a report your line or your employee wrote. Give token for one link, or all_except_latest=true. A revoked link answers 404 for the page and every file.', input: ReportShareRevokeInput, output: ReportShareRevokeOutput, write: true },
    report_asset_delete: { name: 'report_asset_delete', description: 'Delete a file of a report your line or your employee wrote, for good. Take it out of the text with report_update first; a file the text still uses is refused. The hub keeps an audit row.', input: ReportAssetDeleteInput, output: ReportAssetDeleteOutput, write: true },
} as const satisfies Record<string, McpToolDef>

export type McpV2ToolName = keyof typeof MCP_V2_TOOLS
/** Mounted twice: /cli/v2/mcp/:tool (CLI bearer) and /api/v2/mcp/:tool (web auth; the CLI's requestHubJson uses it). */
export const MCP_V2_HTTP_PATH = '/api/v2/mcp/:tool'
export const MCP_V2_CLI_PATH = '/cli/v2/mcp/:tool'
