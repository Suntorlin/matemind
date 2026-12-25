import { trimIdent } from '@/utils/trimIdent';
import { buildPromptWithMatemindAgentInstructions, HUB_RULES_TAG, isPureContextModeEnabled } from '@/agent/utils/matemindAgentInstructions';

export const geminiSystemPrompt = trimIdent(`
    Keep durable memory in MEMORY.md.
    Update it when you discover stable user preferences, key decisions, known pitfalls, and persistent project facts.
`);

/** identity: who the hub says this session is, with its rules. Its memory is the hub's then, not a MEMORY.md. */
export function buildGeminiSystemPrompt(startDir: string, identity = ''): string {
    if (isPureContextModeEnabled()) {
        return identity;
    }
    const base = buildPromptWithMatemindAgentInstructions(identity ? '' : geminiSystemPrompt, startDir, { rulesFromHub: identity.includes(HUB_RULES_TAG) });
    return identity ? `${identity}\n\n${base}`.trim() : base;
}
