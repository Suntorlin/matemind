/**
 * Invariant checker (plan §1). Reads only the 3 ledgers, the runner's view and the hub's drill snapshot.
 *  no-loss:     every (msg, recipient) ends with a result in the result ledger, or an exec `end` for one-way
 *               messages, or is whitelisted as uncertain AND the sender got an uncertain notice.
 *  no-dup:      exec `start` ≤ 1 and `side_effect` ≤ 1 per (msg, recipient); results ≤ 1 per kind.
 *  consistent:  after the grace period: no active round, no open spawn, no unpaused open queue item,
 *               bindings ↔ alive runner sessions match both ways, uncertain rounds only when whitelisted.
 */
import type { Ledgers, ResultEntry } from './ledger'

export interface Check {
    name: string
    ok: boolean
    detail?: string
}
export interface InvariantSpec {
    /** (msg) that may end uncertain; sender must have a notice_uncertain for each. */
    uncertain?: string[]
    /** (msg) that may legitimately stay open (e.g. still paused at the end). */
    stillOpen?: string[]
    /**
     * (msg) that legitimately runs more than once, e.g. a schedule prompt that fires once per slot.
     * The no-dup check skips them; the scenario must check its own per-occurrence count.
     */
    repeatable?: string[]
    /** Skip consistency checks that need the hub snapshot (hub not reachable). */
    skipConsistency?: boolean
}

const key = (m: string, r: string) => `${m}→${r}`
function countBy<T>(xs: T[], f: (x: T) => string) {
    const m = new Map<string, number>()
    for (const x of xs) m.set(f(x), (m.get(f(x)) ?? 0) + 1)
    return m
}

export function checkInvariants(ledgers: Ledgers, hub: any | null, runner: any, spec: InvariantSpec = {}): Check[] {
    const sends = ledgers.readSend()
    const execs = ledgers.readExec()
    const results = ledgers.readResult()
    const unc = new Set(spec.uncertain ?? [])
    const open = new Set(spec.stillOpen ?? [])
    const checks: Check[] = []

    // ---------- no-loss
    const lost: string[] = []
    for (const s of sends) {
        if (open.has(s.msg)) continue
        const res = results.filter((r) => r.msg === s.msg && (r.recipient === s.recipient || r.recipient === '?'))
        const ended = execs.some((e) => e.msg === s.msg && e.recipient === s.recipient && e.ev === 'end')
        const gotResult = res.some((r) => r.kind === 'result' || r.kind === 'late_result')
        const gotUncertain = res.some((r) => r.kind === 'notice_uncertain')
        const fine = s.expect === 'result' ? gotResult : ended
        if (fine) continue
        if (unc.has(s.msg) && gotUncertain) continue
        lost.push(`${key(s.msg, s.recipient)} expect=${s.expect} ended=${ended} results=[${res.map((r) => r.kind).join(',')}]`)
    }
    checks.push({ name: '不丢', ok: lost.length === 0, detail: lost.join('; ') || undefined })

    // ---------- no-dup
    const dup: string[] = []
    const rep = new Set(spec.repeatable ?? [])
    for (const ev of ['start', 'side_effect'] as const) {
        for (const [k, n] of countBy(
            execs.filter((e) => e.ev === ev && !rep.has(e.msg)),
            (e) => key(e.msg, e.recipient),
        ))
            if (n > 1) dup.push(`${ev} ${k} ×${n}`)
    }
    for (const e of execs.filter((e) => e.ev === 'overlap')) dup.push(`会话 ${e.sessionId} 同时收到第二轮 ${e.roundId}（${e.msg}）`)
    for (const [k, n] of countBy(results, (r: ResultEntry) => `${r.kind} ${key(r.msg, r.recipient)}`)) if (n > 1) dup.push(`${k} ×${n}`)
    checks.push({ name: '不重复', ok: dup.length === 0, detail: dup.join('; ') || undefined })

    // ---------- eventual consistency
    if (!spec.skipConsistency && hub) {
        const bad: string[] = []
        if (hub.activeRounds?.length) bad.push(`活动轮次 ${hub.activeRounds.length} 个: ${hub.activeRounds.map((r: any) => `${r.id}:${r.status}`).join(',')}`)
        if (hub.openSpawns?.length) bad.push(`未完成的起会话 ${hub.openSpawns.length} 个`)
        const stuck = (hub.openQueue ?? []).filter((q: any) => !q.paused && ![...open].some((m) => q.text?.includes(`[m:${m}]`)))
        if (stuck.length) bad.push(`卡住的投递 ${stuck.length} 条: ${stuck.map((q: any) => `${q.kind}/${q.status}`).join(',')}`)
        const uncRounds = hub.uncertainRounds ?? []
        if (uncRounds.length && unc.size === 0) bad.push(`意外的 uncertain 轮次 ${uncRounds.length} 个`)
        const alive = new Set(
            Object.values<any>(runner.sessions ?? {})
                .filter((s) => s.alive && !s.archived)
                .map((s) => s.id),
        )
        const boundSessions = new Set<string>()
        for (const b of hub.bindings ?? []) {
            boundSessions.add(b.session_id)
            if (!alive.has(b.session_id)) bad.push(`绑定指向已不在的会话 ${b.session_id}`)
        }
        for (const sid of alive) if (!boundSessions.has(sid)) bad.push(`孤儿会话 ${sid}`)
        checks.push({ name: '最终一致', ok: bad.length === 0, detail: bad.join('; ') || undefined })
    }

    // ---------- L10 (AD-35): every line has an owner; a child line's owner is its root's owner
    if (!spec.skipConsistency && hub && Array.isArray(hub.owners)) {
        const bad: string[] = []
        for (const o of hub.owners as { id: string; kind: string; parent_id: string | null; employee_id: string | null; root_employee_id: string | null }[]) {
            if (!o.employee_id) bad.push(`${o.kind} ${o.id.slice(0, 8)} 没有 owner`)
            else if (o.parent_id && o.employee_id !== o.root_employee_id) bad.push(`${o.kind} ${o.id.slice(0, 8)} 的 owner ${o.employee_id} ≠ 根线 ${o.root_employee_id}`)
        }
        checks.push({ name: 'L10 每条线有 owner', ok: bad.length === 0, detail: bad.slice(0, 8).join('; ') + (bad.length > 8 ? ` …共 ${bad.length} 条` : '') || undefined })
    }
    return checks
}
