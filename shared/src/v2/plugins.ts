/**
 * Plugins of the work line. A plugin adds one way of working to the sessions of an employee; each employee has its own
 * choice. The hub decides what holds for a line (hub/src/v2/plugins); the CLI knows no plugin by name: it gets the
 * limits below with every round and keeps them. So a change counts from the next words on, without a new session.
 */
import { z } from 'zod'

/** Tools that a session of this line does not get. Names as Claude Code calls them. */
export const ToolLimitSchema = z.object({
    /** Never. */
    deny: z.array(z.string()),
    /** Told to the agent when a tool of `deny` is refused: what to do in its place. */
    denyReason: z.string(),
    /** Work of its own is fine for this long in one round; then these are refused too. */
    after: z.object({
        ms: z.number().int().positive(),
        deny: z.array(z.string()),
        /** A command that asks for more time than this would outlive the limit: refused from the start. */
        maxCommandMs: z.number().int().positive(),
        reason: z.string(),
    }).optional(),
})
export type ToolLimit = z.infer<typeof ToolLimitSchema>

/** What the plugins of a line ask of its session. Goes with every round (message meta `linePlugins`), set by the hub only. */
export const LinePluginsMetaSchema = z.object({
    /** Changes when what the session was told at its start no longer holds. */
    key: z.string(),
    limits: z.array(ToolLimitSchema),
    /** Put before the next words once per process and key: old turns in which it worked another way do not win. */
    remind: z.array(z.string()),
    /** Codex and Gemini have no way to refuse single tools by time: they get read-only in its place. */
    readOnly: z.boolean(),
})
export type LinePluginsMeta = z.infer<typeof LinePluginsMetaSchema>

/** One plugin as the settings of an employee show it. */
export const EmployeePluginSchema = z.object({
    id: z.string(),
    name: z.string(),
    what: z.string(),
    on: z.boolean(),
    /** Ways it can work, the first is the default. Empty: it has only one. */
    levels: z.array(z.object({ value: z.string(), label: z.string(), what: z.string() })),
    level: z.string().nullable(),
})
export type EmployeePlugin = z.infer<typeof EmployeePluginSchema>
