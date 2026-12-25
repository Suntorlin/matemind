/**
 * Claude Code answers a turn that the account's quota refuses with a synthetic assistant message (model
 * `<synthetic>`). The texts seen so far:
 * - "You've hit your weekly limit · resets Oct 31 at 4pm" (also session, Fable, monthly spend limit)
 * - "You've reached your Fable limit. Switch to another model, or manage usage credits at …"
 * - "You're out of usage credits. Switch to another model, or manage usage credits at …" (the extra-usage credits
 *   are spent too; it did not match before, so a session on it stopped instead of moving account)
 * A warning ("Approaching usage limit") is not a refusal and does not match.
 */
const QUOTA_REFUSAL = /^(?:You['’]ve (?:hit|reached) your\b.*\blimit\b|You['’]re out of (?:extra )?usage(?: credits)?\b|Credit balance is too low\b|Claude AI usage limit reached|(?:5-hour|weekly|session|Opus|Sonnet|Fable) limit reached)/i

export function isClaudeQuotaRefusal(text: string): boolean {
    return QUOTA_REFUSAL.test(text.trim())
}

/** The refusal text of a synthetic assistant message (`{ model, content }`), or null. */
export function claudeQuotaRefusal(message: unknown): string | null {
    if (!message || typeof message !== 'object') return null
    const { model, content } = message as { model?: unknown; content?: unknown }
    if (model !== '<synthetic>') return null
    const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
            ? content.map((block) => (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : '')).join('')
            : ''
    return isClaudeQuotaRefusal(text) ? text.trim() : null
}

/**
 * Claude Code answers a turn whose account login is gone with a synthetic assistant message, such as "Failed to
 * authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` …". Every later turn
 * on that account gets the same reply, so the session must move to another account or the user must log in again.
 */
const AUTH_FAILURE = /^(?:Failed to authenticate\b|OAuth token (?:has )?expired\b|Invalid API key\b|Please run \/login\b)/i

export function isClaudeAuthFailure(text: string): boolean {
    return AUTH_FAILURE.test(text.trim())
}

/** The login-failure text of a synthetic assistant message (`{ model, content }`), or null. */
export function claudeAuthFailure(message: unknown): string | null {
    const text = syntheticText(message)
    return text !== null && isClaudeAuthFailure(text) ? text.trim() : null
}

function syntheticText(message: unknown): string | null {
    if (!message || typeof message !== 'object') return null
    const { model, content } = message as { model?: unknown; content?: unknown }
    if (model !== '<synthetic>') return null
    return typeof content === 'string'
        ? content
        : Array.isArray(content)
            ? content.map((block) => (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : '')).join('')
            : ''
}
