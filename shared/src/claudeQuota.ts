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

/** The refusal is about the whole account, not about one model or the paid extra usage: no turn on it runs until the reset. */
export function isAccountWideRefusal(text: string): boolean {
    return /^(?:You['’]ve (?:hit|reached) your (?:weekly|session|5-hour|usage) limit\b|Claude AI usage limit reached|(?:5-hour|weekly|session) limit reached)/i.test(text.trim())
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const RESETS = /\bresets (?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* (\d{1,2})(?:,| at)? )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?: \(([A-Za-z_+\-0-9/]+)\))?/i
const DAY_MS = 24 * 60 * 60_000

/** Wall-clock time in a time zone → ms. An unknown zone, or none, is the one of this machine. */
function wallTime(y: number, month: number, day: number, hour: number, minute: number, timeZone: string | undefined): number {
    if (!timeZone) return new Date(y, month, day, hour, minute).getTime()
    const asUtc = Date.UTC(y, month, day, hour, minute)
    const offsetAt = (at: number) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)]))
        return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - Math.floor(at / 60_000) * 60_000
    }
    // Twice: the offset at the guess can be the one of the other side of a clock change.
    return asUtc - offsetAt(asUtc - offsetAt(asUtc))
}

/** When the quota is back, from the text of the refusal ("resets Dec 31 at 11am (Asia/Tokyo)", "resets 1:20pm"), in ms. Null: it does not say. */
export function claudeQuotaResetsAt(text: string, now: number = Date.now()): number | null {
    const m = RESETS.exec(text)
    if (!m) return null
    const hour = (Number(m[3]) % 12) + (m[5]!.toLowerCase() === 'pm' ? 12 : 0), minute = Number(m[4] ?? 0)
    let zone: string | undefined = m[6]
    try { if (zone) new Intl.DateTimeFormat('en-US', { timeZone: zone }) } catch { zone = undefined }
    const here = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now).map((x) => [x.type, Number(x.value)]))
    const year = here.year!
    if (!m[1]) {
        const today = wallTime(year, here.month! - 1, here.day!, hour, minute, zone)
        return today > now ? today : wallTime(year, here.month! - 1, here.day! + 1, hour, minute, zone)
    }
    const at = wallTime(year, MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]), hour, minute, zone)
    // It names no year: a day long past is one of next year ("resets Jan 2" on Dec 30).
    return at < now - 180 * DAY_MS ? wallTime(year + 1, MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]), hour, minute, zone) : at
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
