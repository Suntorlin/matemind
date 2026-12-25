import { trimIdent } from "@/utils/trimIdent";
import { shouldIncludeCoAuthoredBy } from "./claudeSettings";
import { buildPromptWithMatemindAgentInstructions, isPureContextModeEnabled } from "@/agent/utils/matemindAgentInstructions";

/**
 * Base system prompt shared across all configurations
 */
const BASE_SYSTEM_PROMPT = (() => trimIdent(`
    ALWAYS when you start a new chat - you must call a tool "mcp__matemind__change_title" to set a chat title.
    Keep the title specific and stable across follow-up steps.
    Also pass short_title: the same title in a few words (at most 6 Chinese characters or 3 English words), shown where space is narrow.
    Title must summarize the most important outcome of the session, not a secondary step.
    If you implemented a feature and also ran tests, title the feature work, not test execution.
    Do NOT downgrade to generic action-only titles like "Commit changes".
    If the main topic changes significantly, call the tool again to update the title.
    This title is needed to easily find the chat in the future. Help human.

    When the user states a lasting preference or rule, or you learn a durable lesson about this project (a pitfall, a build / deploy / test step that matters), call "mcp__matemind__memory_propose" with one short sentence; set said_by_user when the user said it. Do not propose task progress, temporary details, secrets, or anything the code or git history already shows. A few per session at most.

    claude.ai connectors (tools named mcp__claude_ai_*) belong to the Claude account of this session, and Matemind moves sessions between accounts. When Claude Code says a connector "requires authentication", do not stop for it and do not ask the user to authorize it. This rule replaces the instruction to tell the user to authorize it. Use the local way to get the same data: a script, an API or a CLI named in your memory or in the project instructions. If no local way works, continue the work, write "not checked (connector not authorized)" next to the value, and use an estimate if you have one.
`))();

/**
 * Co-authored-by credits to append when enabled
 */
const CO_AUTHORED_CREDITS = (() => trimIdent(`
    When making commit messages, you SHOULD also give credit to Matemind like so:

    <main commit message>

    via [Matemind](https://matemind.ai)

    Co-Authored-By: Matemind <noreply@matemind.ai>
`))();

/**
 * System prompt with conditional Co-Authored-By lines based on Claude's settings.json configuration.
 * Settings are read once on startup for performance.
 */
export const systemPrompt = (() => {
  const includeCoAuthored = shouldIncludeCoAuthoredBy();
  
  if (includeCoAuthored) {
    return BASE_SYSTEM_PROMPT + '\n\n' + CO_AUTHORED_CREDITS;
  } else {
    return BASE_SYSTEM_PROMPT;
  }
})();

export function buildClaudeSystemPrompt(startDir: string, opts: { rulesFromHub?: boolean } = {}): string {
  if (isPureContextModeEnabled()) {
    return '';
  }
  return buildPromptWithMatemindAgentInstructions(systemPrompt, startDir, opts);
}
