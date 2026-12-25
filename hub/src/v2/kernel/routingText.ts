/**
 * Who a group message addresses is read from its text without code and quotations (sessions that explained
 * the count rule, quoting the all-members mention, made the group fan out again and again
 *).  Used by the lines context (chatSay)
 * and the group service.
 */

/** ``` blocks (also one left open) and `inline code`. */
function withoutCode(text: string): string {
    return text.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ')
}

/** > quote lines, 「…」『…』“…” and "…" on one line. An @ in a quotation is cited, not addressed. */
function withoutQuotes(text: string): string {
    return text.replace(/^[ \t]*>.*$/gm, ' ').replace(/「[^」\n]*」|『[^』\n]*』|“[^”\n]*”|"[^"\n]*"/g, ' ')
}

/** The text a message is routed by: code and quotations never address anyone. */
export function routingText(text: string): string {
    return withoutQuotes(withoutCode(text))
}

const ALL = /\B@all\b/gi

/**
 * What an employee writes into a group (a line, or a session through the v1 group service): the whole group only
 * when the message starts with the all-members mention. One in the middle of a sentence (a rule being explained) is
 * taken out. Named mentions route wherever they stand, outside code and quotations.
 */
export function employeeRoutingText(text: string): string {
    const routing = routingText(text)
    return /^\s*@all\b/i.test(routing) ? routing : routing.replace(ALL, ' ')
}

/** Does the routed text address everybody? */
export function addressesAll(routing: string): boolean {
    return /\B@all\b/i.test(routing)
}
