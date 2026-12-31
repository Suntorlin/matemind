/**
 * Rule engine. Evaluates event-triggered rules (guards) on new events and clock-triggered
 * rules (patrols, watches) on their interval, then applies one action per hit.
 *
 * Order per hit (R2–R5):
 * 1. Skip when the target line is paused (R5) or the (rule, target) pair is in cooldown (R4).
 * 2. In one transaction: rule_hit event, monitor_rule_daily counts, cooldown, and the action's
 *    rows (inbox item, issue, outbox row for remind or pause).
 * 3. Heal only after commit (R2). Before healing, check monitor_heal_counts: the 6th heal of the
 *    same (rule, target) on one day escalates to an issue and stops healing that day (R3).
 *    Each heal writes a heal event with ok; a failed heal goes to the inbox when the outlet is inbox
 *    or the rule is a heal rule that could not fix it ("换不了才进收件箱").
 *
 * Event-triggered rules read the stream with their own cursor (monitor.guard) on each tick.
 * The kernel has no post-commit hook; with a tick of a few seconds this keeps guards fast.
 */
import { HEAL_ESCALATE_PER_DAY, RULE_ACTIONS, type Rule, type RuleAction, type RuleHit, type StoredEvent } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import { dayOf } from '../events/day'
import { readCursor, writeCursor } from '../events/fold'
import { loadRules } from './rules'
import { enqueue } from './heals'
import { STUCK_GROUP } from './stuck'
import { RUN_WATCHDOG, TOLD } from './runs'
import { newId } from '../kernel/ids'
import { tellInbox } from '../kernel/sqlPorts'

export const GUARD_CONSUMER = 'monitor.guard'

/**
 * The inbox item a rule writes for a target. Rules that watch the same problem share one item by setting the
 * same params.inboxGroup (guard.auth_failed and guard.auth_sweep: one item per account, count +1 on repeats).
 */
export function inboxGroup(rule: Rule): string {
    const g = rule.params.inboxGroup
    return typeof g === 'string' && /^[a-z0-9_.]+$/.test(g) ? g : rule.key
}
export function inboxKey(rule: Rule, target: string): string {
    return `rule:${inboxGroup(rule)}:${target}`
}
/** The card of a hit. A hit may name something wider than its target (evidence.card): the runs of one schedule share one card. */
const cardOf = (rule: Rule, hit: RuleHit): string => inboxKey(rule, typeof hit.evidence?.card === 'string' ? hit.evidence.card : hit.target)
/** How long an acted-on episode is remembered. A silent stretch longer than this gets one more reminder. */
export const EPISODE_TTL_MS = 7 * 86_400_000
const COOLDOWN_SWEEP_MS = 3_600_000

export type HitOutcome = 'skipped_paused' | 'skipped_cooldown' | 'acted' | 'healed' | 'heal_failed' | 'escalated'

export class RuleEngine {
    private readonly lastClockRun = new Map<string, number>()
    /** The open targets each clock rule saw last: rules that share a card close it only when none of them sees it. */
    private readonly lastSeen = new Map<string, Set<string>>()
    private lastCooldownSweep = 0

    constructor(private readonly kernel: V2Kernel) {}

    rules(): Rule[] {
        return loadRules(this.kernel.db).rules.filter((r) => r.enabled)
    }

    /** One tick: guards on new events, then due clock rules. */
    async tick(now: number): Promise<{ events: number; hits: number }> {
        if (now - this.lastCooldownSweep >= COOLDOWN_SWEEP_MS) {
            this.lastCooldownSweep = now
            this.kernel.db.query('DELETE FROM monitor_cooldowns WHERE until_at <= ?').run(now)
        }
        const rules = this.rules()
        let hits = 0
        const eventRules = rules.filter((r): r is Extract<Rule, { trigger: 'event' }> => r.trigger === 'event')
        let processed = 0
        for (;;) {
            const cursor = readCursor(this.kernel.db, GUARD_CONSUMER)
            const batch = this.kernel.events.readAfter(cursor, 500)
            if (batch.length === 0) break
            for (const e of batch) {
                for (const rule of eventRules) {
                    if (!(rule.onEvents as string[]).includes(e.type)) continue
                    hits += await this.evaluate(rule, now, e)
                }
            }
            processed += batch.length
            writeCursor(this.kernel.db, GUARD_CONSUMER, batch[batch.length - 1]!.id, now)
            if (batch.length < 500) break
        }
        for (const rule of rules) {
            if (rule.trigger !== 'clock') continue
            const last = this.lastClockRun.get(rule.key)
            if (last !== undefined && now - last < rule.everyMs) continue
            this.lastClockRun.set(rule.key, now)
            hits += await this.evaluate(rule, now)
        }
        return { events: processed, hits }
    }

    /** Run one rule's predicate and act on each hit. Returns the number of hits acted on. */
    async evaluate(rule: Rule, now: number, event?: StoredEvent): Promise<number> {
        const predicate = this.kernel.predicates.find(rule.predicate)
        if (!predicate) return 0
        let hits: RuleHit[]
        try {
            hits = await predicate({ now, params: rule.params, event })
        } catch {
            return 0
        }
        let acted = 0
        for (const hit of hits) {
            const outcome = await this.applyHit(rule, hit, now)
            if (outcome !== 'skipped_paused' && outcome !== 'skipped_cooldown') acted++
        }
        if (rule.trigger === 'clock') this.lastSeen.set(rule.key, new Set(hits.map((h) => cardOf(rule, h))))
        if (rule.trigger === 'clock' && rule.params.autoResolve !== false) { this.resolveGone(rule, now); this.followStuck(rule, hits); this.followRuns(rule, hits, now) }
        return acted
    }

    /**
     * A clock rule sees the whole state each run, so a target it no longer hits is fixed: its open inbox fault is
     * marked done (e.g. a machine back online after a runner restart). Event rules never auto-resolve.
     * Opt out per rule with params.autoResolve = false.
     */
    private resolveGone(rule: Rule, now: number): number {
        const seen = this.rules().filter((r) => r.trigger === 'clock' && inboxGroup(r) === inboxGroup(rule)).map((r) => this.lastSeen.get(r.key))
        // After a start one of them has not looked yet: wait for it.
        if (seen.some((x) => !x)) return 0
        const live = new Set(seen.flatMap((x) => [...x!]))
        const open = this.kernel.db
            .query("SELECT id, dedupe_key, json_extract(payload, '$.target') AS target FROM inbox_items WHERE namespace = ? AND kind = 'fault' AND status IN ('open','seen') AND (dedupe_key LIKE ? OR dedupe_key LIKE ?)")
            // The second: cards from before this rule shared one. No rule sees them any more, so they close.
            .all(this.kernel.namespace, `rule:${inboxGroup(rule)}:%`, `rule:${rule.key}:%`) as { id: string; dedupe_key: string; target: string }[]
        const gone = open.filter((r) => !live.has(r.dedupe_key))
        if (gone.length === 0) return 0
        const done = this.kernel.db.query("UPDATE inbox_items SET status = 'done', updated_at = ? WHERE id = ?")
        const forget = this.kernel.db.query('DELETE FROM monitor_cooldowns WHERE rule_key = ? AND target IN (?, ?)')
        this.kernel.db.transaction(() => {
            for (const r of gone) {
                done.run(now, r.id)
                tellInbox(this.kernel.events, r.id)
                // Closed by itself, not by the user: a run that came up late and then runs too long is told again.
                if (rule.predicate === RUN_WATCHDOG) forget.run(rule.key, r.target, `${r.target}@${TOLD}`)
            }
        })()
        return gone.length
    }

    /** The card says how long it is by now, not how long it was when it came. Not a new hit: no count, no new time,
     *  and no event: it is another number every minute for every hung line, and the pages read such a card once a minute anyway. */
    private followStuck(rule: Rule, hits: RuleHit[]): void {
        if (inboxGroup(rule) !== STUCK_GROUP) return
        // It goes on again: when it hangs once more, that is told at once and not after the 6 hours. The same hang stays told once (its episode).
        this.kernel.db.query("DELETE FROM monitor_cooldowns WHERE rule_key = ? AND instr(target, '@') = 0 AND target NOT IN (SELECT value FROM json_each(?))").run(rule.key, JSON.stringify(hits.map((h) => h.target)))
        const set = this.kernel.db.query("UPDATE inbox_items SET title = ?1 WHERE namespace = ?2 AND dedupe_key = ?3 AND status IN ('open','seen') AND title <> ?1")
        for (const h of hits) set.run(h.summary.slice(0, 120), this.kernel.namespace, inboxKey(rule, h.target))
    }

    /** The card of a schedule speaks of its newest bad run, and opens that one. Not a new hit: no count, no new time. */
    private followRuns(rule: Rule, hits: RuleHit[], now: number): void {
        if (rule.predicate !== RUN_WATCHDOG) return
        const set = this.kernel.db.query(`UPDATE inbox_items SET title = ?1, line_id = ?2, employee_id = COALESCE(?3, employee_id), payload = json_set(payload, '$.target', ?4, '$.detail', ?5)
            WHERE namespace = ?6 AND dedupe_key = ?7 AND status IN ('open','seen') AND (title <> ?1 OR line_id IS NOT ?2 OR json_extract(payload, '$.target') <> ?4) RETURNING id`)
        // A run the user put away stays away for as long as it is the newest bad one, also past the TTL (a monthly schedule).
        const keep = this.kernel.db.query('UPDATE monitor_cooldowns SET until_at = ? WHERE rule_key = ? AND target = ? AND until_at < ?')
        for (const h of hits) {
            const changed = set.all(h.summary.slice(0, 120), h.lineId, this.employeeOfHit(h), h.target, (typeof h.evidence?.help === 'string' ? h.evidence.help : h.summary).slice(0, 1000), this.kernel.namespace, cardOf(rule, h)) as { id: string }[]
            for (const { id } of changed) tellInbox(this.kernel.events, id)
            keep.run(now + EPISODE_TTL_MS, rule.key, `${h.target}@${TOLD}`, now + EPISODE_TTL_MS / 2)
        }
    }

    async applyHit(rule: Rule, hit: RuleHit, now: number): Promise<HitOutcome> {
        const db = this.kernel.db
        if (hit.lineId && this.isPaused(hit.lineId)) return 'skipped_paused'
        // A hit acts once per episode (e.g. one silent stretch of a line), whatever the cooldown. A heal without an
        // episode of its own heals its target once ("once"): when the same problem hits again, the heal did not help,
        // so it goes to the inbox once and is not retried (chaos M2).
        const episode = hit.evidence?.episode
        const episodeKey = typeof episode === 'string' && episode ? `${hit.target}@${episode}` : rule.action === 'heal' ? `${hit.target}@once` : null
        const active = (key: string) => {
            const cd = db.query('SELECT until_at FROM monitor_cooldowns WHERE rule_key = ? AND target = ?').get(rule.key, key) as { until_at: number } | null
            return !!cd && cd.until_at > now
        }
        if (active(hit.target)) return 'skipped_cooldown'
        if (episodeKey && active(episodeKey)) {
            if (rule.action !== 'heal' || active(`${episodeKey}#unresolved`)) return 'skipped_cooldown'
            db.transaction(() => {
                db.query('INSERT OR REPLACE INTO monitor_cooldowns (rule_key, target, until_at) VALUES (?, ?, ?)').run(rule.key, `${episodeKey}#unresolved`, now + EPISODE_TTL_MS)
                this.kernel.events.append({ type: 'rule_hit', lineId: hit.lineId, data: { ruleKey: rule.key, target: hit.target.slice(0, 120), outlet: 'inbox' }, actor: `rule:${rule.key}`, at: now })
                this.bumpDaily(rule.key, dayOf(now), { hits: 1, alerts: 1 }, now)
                this.fault(rule, hit, `系统试过一次，没解决：${hit.summary}`)
            })()
            return 'escalated'
        }

        const override = hit.evidence?.action
        const action: RuleAction = typeof override === 'string' && (RULE_ACTIONS as readonly string[]).includes(override) ? (override as RuleAction) : rule.action
        const day = dayOf(now)
        let healDue = false

        db.transaction(() => {
            this.kernel.events.append({ type: 'rule_hit', lineId: hit.lineId, data: { ruleKey: rule.key, target: hit.target.slice(0, 120), outlet: rule.outlet }, actor: `rule:${rule.key}`, at: now })
            this.bumpDaily(rule.key, day, { hits: 1 }, now)
            const setCooldown = (key: string, until: number) =>
                db.query('INSERT INTO monitor_cooldowns (rule_key, target, until_at) VALUES (?, ?, ?) ON CONFLICT(rule_key, target) DO UPDATE SET until_at = excluded.until_at').run(rule.key, key, until)
            if (rule.cooldownMs > 0) setCooldown(hit.target, now + rule.cooldownMs)
            if (episodeKey) setCooldown(episodeKey, now + EPISODE_TTL_MS)
            switch (action) {
                case 'remind':
                    if (hit.lineId) enqueue(this.kernel.outbox, { topic: 'line.remind', payload: { lineId: hit.lineId, ruleKey: rule.key, text: typeof hit.evidence?.toAgent === 'string' ? hit.evidence.toAgent : hit.summary } })
                    break
                case 'alert':
                    if (rule.outlet === 'inbox') this.fault(rule, hit, hit.summary)
                    this.bumpDaily(rule.key, day, { alerts: 1 }, now)
                    break
                case 'pause':
                    if (hit.lineId) enqueue(this.kernel.outbox, { topic: 'line.pause', payload: { lineId: hit.lineId, reason: hit.summary, by: `rule:${rule.key}`, target: hit.target } })
                    if (rule.outlet === 'inbox') this.fault(rule, hit, `已暂停：${hit.summary}`)
                    this.bumpDaily(rule.key, day, { alerts: 1 }, now)
                    break
                case 'escalate':
                    this.openIssue(rule, hit, now)
                    if (rule.outlet === 'inbox') this.fault(rule, hit, hit.summary)
                    this.bumpDaily(rule.key, day, { escalations: 1 }, now)
                    break
                case 'heal': {
                    const row = db.query('SELECT heals, escalated_at FROM monitor_heal_counts WHERE namespace = ? AND day = ? AND rule_key = ? AND target = ?').get(this.kernel.namespace, day, rule.key, hit.target) as { heals: number; escalated_at: number | null } | null
                    if ((row?.heals ?? 0) >= HEAL_ESCALATE_PER_DAY) {
                        if (!row?.escalated_at) {
                            db.query('UPDATE monitor_heal_counts SET escalated_at = ? WHERE namespace = ? AND day = ? AND rule_key = ? AND target = ?').run(now, this.kernel.namespace, day, rule.key, hit.target)
                            this.openIssue(rule, hit, now, `系统今天试了 ${HEAL_ESCALATE_PER_DAY} 次还没好：${hit.summary}`)
                            this.bumpDaily(rule.key, day, { escalations: 1 }, now)
                        }
                        this.fault(rule, hit, `系统今天试了 ${row?.heals} 次还没好，先不试了：${hit.summary}`)
                        this.bumpDaily(rule.key, day, { alerts: 1 }, now)
                    } else {
                        healDue = true
                    }
                    break
                }
                default: {
                    const never: never = action
                    throw new Error(`unknown action ${String(never)}`)
                }
            }
        })()

        if (action !== 'heal') return 'acted'
        if (!healDue) return 'escalated'
        return this.runHeal(rule, hit, now, day)
    }

    private async runHeal(rule: Rule, hit: RuleHit, now: number, day: string): Promise<HitOutcome> {
        const heal = rule.heal ? this.kernel.heals.find(rule.heal) : undefined
        let ok = false
        let note = ''
        if (!heal) note = `heal not registered: ${rule.heal}`
        else {
            try {
                const r = await heal(hit, rule.params)
                ok = r.ok
                note = r.note ?? ''
            } catch (err) {
                note = err instanceof Error ? err.message : String(err)
            }
        }
        const db = this.kernel.db
        db.transaction(() => {
            this.kernel.events.append({ type: 'heal', lineId: hit.lineId, data: { ruleKey: rule.key, action: rule.heal ?? '', target: hit.target.slice(0, 120), ok }, actor: `rule:${rule.key}`, at: now })
            db.query(
                `INSERT INTO monitor_heal_counts (namespace, day, rule_key, target, heals) VALUES (?, ?, ?, ?, 1)
                 ON CONFLICT(namespace, day, rule_key, target) DO UPDATE SET heals = heals + 1`,
            ).run(this.kernel.namespace, day, rule.key, hit.target)
            this.bumpDaily(rule.key, day, ok ? { heals: 1 } : { heal_failed: 1 }, now)
            if (!ok) {
                this.fault(rule, hit, `系统想修，没修成：${hit.summary}${note ? `；${note}` : ''}`)
                this.bumpDaily(rule.key, day, { alerts: 1 }, now)
            }
        })()
        return ok ? 'healed' : 'heal_failed'
    }

    private isPaused(lineId: string): boolean {
        return !!this.kernel.db.query('SELECT 1 FROM line_pause_holds WHERE line_id = ? AND released_at IS NULL LIMIT 1').get(lineId)
    }

    private isOver(lineId: string): boolean {
        return !!this.kernel.db.query("SELECT 1 FROM work_lines WHERE id = ? AND status IN ('closed','failed')").get(lineId)
    }

    private bumpDaily(ruleKey: string, day: string, inc: Partial<Record<'hits' | 'heals' | 'heal_failed' | 'alerts' | 'escalations', number>>, now: number): void {
        const cols = Object.keys(inc) as (keyof typeof inc)[]
        const sets = cols.map((c) => `${c} = ${c} + excluded.${c}`).join(', ')
        this.kernel.db
            .query(
                `INSERT INTO monitor_rule_daily (namespace, day, rule_key, ${cols.join(', ')}, last_hit_at) VALUES (?, ?, ?, ${cols.map(() => '?').join(', ')}, ?)
                 ON CONFLICT(namespace, day, rule_key) DO UPDATE SET ${sets}${inc.hits ? ', last_hit_at = excluded.last_hit_at' : ''}`,
            )
            .run(this.kernel.namespace, day, ruleKey, ...cols.map((c) => inc[c]!), now)
    }

    private fault(rule: Rule, hit: RuleHit, detail: string): void {
        this.kernel.inbox.put({
            kind: 'fault',
            title: hit.summary.slice(0, 120),
            lineId: hit.lineId,
            employeeId: this.employeeOfHit(hit),
            dedupeKey: cardOf(rule, hit),
            payload: { ruleKey: rule.key, target: hit.target, detail: (typeof hit.evidence?.help === 'string' ? hit.evidence.help : detail).slice(0, 1000) },
        })
        // Events are read a moment after they happen: what a line did just before it was closed is kept, but leaves no open card on a closed thing.
        if (/^(?:event|release|approval):/.test(hit.target) && hit.lineId && this.isOver(hit.lineId)) this.kernel.inbox.settle?.(cardOf(rule, hit))
    }

    /** The hit may know its employee without a line (an issue of an employee); else the line's employee. */
    private employeeOfHit(hit: RuleHit): string | null {
        return (typeof hit.evidence?.employeeId === 'string' && hit.evidence.employeeId) || this.employeeOf(hit.lineId)
    }

    private employeeOf(lineId: string | null): string | null {
        if (!lineId) return null
        const row = this.kernel.db.query('SELECT employee_id FROM line_specs WHERE line_id = ?').get(lineId) as { employee_id: string | null } | null
        return row?.employee_id ?? null
    }

    /** One open issue per (rule, target); a repeat raises its count. */
    private openIssue(rule: Rule, hit: RuleHit, now: number, text = hit.summary): void {
        const db = this.kernel.db
        const source = `rule:${rule.key}:${hit.target}`
        const open = db.query("SELECT id FROM issues WHERE namespace = ? AND source = ? AND status = 'open'").get(this.kernel.namespace, source) as { id: string } | null
        if (open) {
            db.query('UPDATE issues SET count = count + 1, updated_at = ? WHERE id = ?').run(now, open.id)
            return
        }
        const id = newId('is', now)
        db.query("INSERT INTO issues (id, namespace, employee_id, text, count, status, source, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 'open', ?, ?, ?)").run(
            id,
            this.kernel.namespace,
            this.employeeOf(hit.lineId),
            text.slice(0, 120),
            source,
            now,
            now,
        )
    }
}
