/**
 * Which reports a turn delivered. A reply often names an older report again ("性能报告：<old link>"); that link
 * is a plain link, not the turn's report. A named report counts for the turn when the turn's own report tool
 * results created or updated it, or when it was created while the turn ran (a clone made it and the session
 * passed the link on). An update time alone cannot tell: a later update of the same report moves it.
 */

/** A report share link anywhere in a text: .../share/r/<token>. */
const REPORT_LINK = /\/share\/r\/([A-Za-z0-9_-]{16,})/g
/** The first line of a report_create or report_update result names the report id. */
const REPORT_TOOL_RESULT = /Report (?:created|updated): ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g

export type TurnForReports = {
    id: string
    turnIndex: number
    status: 'open' | 'closed'
    userSeq: number | null
    agentStartSeq: number | null
    agentEndSeq: number | null
    assistantPreview: string | null
    createdAt: number
    updatedAt: number
}

export type TurnReportSources = {
    /** Messages of the session with seq in [fromSeq, toSeq] that may hold a report tool result. */
    toolResults: (fromSeq: number, toSeq: number) => Array<{ seq: number; content: string }>
    /** The report a share token opens, or null when the token is unknown. */
    reportOfToken: (token: string) => { id: string; createdAt: number } | null
}

/** The report tokens a text names, in order, without repeats. */
export function reportTokensNamed(text: string | null | undefined): string[] {
    const found: string[] = []
    for (const match of (text ?? '').matchAll(REPORT_LINK)) {
        const token = match[1]!
        if (!found.includes(token)) found.push(token)
    }
    return found
}

/** The report ids that report tool results in a message name. */
export function reportIdsInToolResults(content: string): string[] {
    const found: string[] = []
    for (const match of content.matchAll(REPORT_TOOL_RESULT)) {
        const id = match[1]!
        if (!found.includes(id)) found.push(id)
    }
    return found
}

/**
 * For each turn, the tokens its reply names that are its own reports, in the reply's order. `turns` is a run of
 * neighbouring turns, so each one's messages end where the next one's begin; `only` limits the work to some of them.
 */
export function ownReportTokens(turns: TurnForReports[], sources: TurnReportSources, only?: Set<string>): Map<string, string[]> {
    const result = new Map<string, string[]>()
    const wanted = (turn: TurnForReports) => !only || only.has(turn.id)
    const named = new Map(turns.filter(wanted).map((turn) => [turn.id, reportTokensNamed(turn.assistantPreview)]))
    const ordered = [...turns].sort((a, b) => a.turnIndex - b.turnIndex)
    for (const [id, tokens] of named) if (tokens.length === 0) result.set(id, [])
    if (![...named.values()].some((tokens) => tokens.length > 0)) return result

    const startSeq = (turn: TurnForReports) => turn.userSeq ?? turn.agentStartSeq ?? Number.MAX_SAFE_INTEGER
    // A turn's messages end where the next turn's begin; the newest turn on the page may still be running.
    const seqWindows = ordered.map((turn, index) => {
        const next = ordered[index + 1]
        const from = startSeq(turn)
        const to = next ? startSeq(next) - 1 : turn.status === 'open' ? Number.MAX_SAFE_INTEGER : (turn.agentEndSeq ?? Number.MAX_SAFE_INTEGER)
        return { turn, from, to }
    })
    // Read only the messages of turns that name a report and still need an answer.
    const asked = seqWindows.filter((w) => (named.get(w.turn.id) ?? []).length > 0)
    const fromSeq = Math.min(...asked.map((w) => w.from))
    const toSeq = Math.max(...asked.map((w) => w.to))
    const touched = new Map<string, Set<string>>()
    for (const row of fromSeq <= toSeq ? sources.toolResults(fromSeq, toSeq) : []) {
        const window = asked.find((w) => row.seq >= w.from && row.seq <= w.to)
        if (!window) continue
        const ids = touched.get(window.turn.id) ?? new Set<string>()
        for (const id of reportIdsInToolResults(row.content)) ids.add(id)
        touched.set(window.turn.id, ids)
    }

    ordered.forEach((turn, index) => {
        if (!(named.get(turn.id) ?? []).length) return
        const next = ordered[index + 1]
        const until = next ? next.createdAt : turn.status === 'open' ? Number.POSITIVE_INFINITY : turn.updatedAt
        const own = (named.get(turn.id) ?? []).filter((token) => {
            const report = sources.reportOfToken(token)
            if (!report) return false
            if (touched.get(turn.id)?.has(report.id)) return true
            return report.createdAt >= turn.createdAt && report.createdAt <= until
        })
        result.set(turn.id, own)
    })
    return result
}
