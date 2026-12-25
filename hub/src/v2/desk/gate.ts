/**
 * The check before an employee may ask the user (ask_user). In order:
 *   a) the question touches money, publishing, deleting or access  → ask the user
 *   b) the employee can look the answer up                          → back to the employee (found)
 *   c) the user ruled on it before                                  → back, with that rule (ruled)
 *   d) the recommended option can be undone at low cost             → back: go ahead with it (undoable)
 *   otherwise                                                       → ask the user
 * The judge (Jev) answers closed yes/no questions; it writes no text. No key, a timeout, a used-up budget,
 * an error or a probability under the bar all mean: ask the user. An employee that disagrees calls again
 * with force and a reason; that always gets through and is counted.
 */
import type { Actor, HeldAsk, JudgeQuestion, Refusal } from '@matemind/protocol/v2'
import type { AskGatePort, V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { parseOption } from './decide'
import { lockOf } from './locks'
import type { DeskPorts, Ruling } from './ports'
import { questionKey, refusal } from './util'

export type GateMode = 'on' | 'shadow' | 'off'
type Input = Parameters<AskGatePort['check']>[1]
type Reason = HeldAsk['reason']
type Verdict = { reason: Reason; how: string; reply: Refusal; ref: string | null; probability: number | null; own?: boolean }

/** Holding a question back needs a sure judge; the risk question needs only a doubt to send it to the user. */
export const GATE = { sure: 0.85, risk: 0.25, timeoutMs: 6_000 } as const

/** MATEMIND_ASK_GATE: on, shadow (default: writes what it would hold, asks anyway), off. Shadow until the thresholds are checked against the real judge. */
export function gateMode(env: Record<string, string | undefined> = process.env): GateMode {
    const value = env.MATEMIND_ASK_GATE?.trim().toLowerCase()
    return value === 'off' || value === 'on' ? value : 'shadow'
}

const ABOUT = '`candidate` is a question an AI agent wants to ask its user, with the options it offers. '
const RISK = `${ABOUT}Could any option spend money or credits, send or publish something outside, merge or deploy, delete or overwrite something, or give somebody access?`
const FORCE = '如果确实只有用户能答，再调一次 ask_user，带 force=true 和 force_reason（写清为什么必须问）。'
const short = (text: string, max = 80) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

export class AskGate implements Pick<AskGatePort, 'check'> {
    constructor(private readonly kernel: V2Kernel, private readonly ports: DeskPorts, readonly mode: GateMode, private readonly timeoutMs: number = GATE.timeoutMs) {}

    async check(caller: Actor, input: Input): Promise<Refusal | null> {
        if (this.mode === 'off' || caller.kind !== 'line') return null
        const { db, namespace } = this.kernel
        const at = { lineId: caller.lineId as string, employeeId: this.employeeOf(caller.lineId) }
        if (input.force) {
            if (!input.force_reason?.trim()) return refusal('invalid_input', '强制问用户要写理由。', '带上 force_reason，写清为什么只有用户能答。')
            this.log('asked', 'force', at, { forceReason: input.force_reason.trim() })
            return null
        }
        // A retry of the same call gets the same answer and is not judged (or counted) again.
        const dedupe = `${caller.lineId}:${input.request_id}`
        const seen = db.query("SELECT reply FROM held_asks WHERE namespace = ? AND dedupe_key = ? AND mode = 'held'").get(namespace, dedupe) as { reply: string } | null
        if (seen) return JSON.parse(seen.reply) as Refusal
        if (lockOf(input.question, input.options.map((o) => o.label))) {
            this.log('asked', 'lock', at)
            return null
        }

        const started = performance.now()
        let verdict: Verdict | null
        let failed = false
        try {
            verdict = await this.withTimeout(this.judge(at, input))
        } catch {
            verdict = null
            failed = true
        }
        const ms = Math.round(performance.now() - started)
        if (!verdict) {
            this.log('asked', failed ? 'judge_failed' : 'unsure', at, { ms })
            return null
        }
        // Shadow mode tries out what the system works out by itself, not what the user asked for (own).
        const mode = this.mode === 'shadow' && !verdict.own ? 'shadow' : 'held'
        const id = newId('ha', this.kernel.clock.now())
        db.transaction(() => {
            db.query('INSERT OR IGNORE INTO held_asks (id, namespace, mode, reason, question, how, reply, ref, probability, employee_id, line_id, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                .run(id, namespace, mode, verdict.reason, input.question, verdict.how, JSON.stringify(verdict.reply), verdict.ref, verdict.probability, at.employeeId, at.lineId, dedupe, this.kernel.clock.now())
            this.log(mode === 'held' ? 'held' : 'asked', mode === 'held' ? verdict.reason : 'shadow', at, { ms, heldId: id })
        })()
        return mode === 'held' ? verdict.reply : null
    }

    private async judge(at: { lineId: string; employeeId: string | null }, input: Input): Promise<Verdict | null> {
        const parsed = input.options.map((o) => ({ option: parseOption(o.label), marked: o.recommended }))
        const recommended = parsed.find((p) => p.marked ?? p.option.recommended)?.option.label ?? null

        const candidate = [input.question, ...parsed.map((p) => `- ${p.option.raw}${p.marked && !p.option.recommended ? '（推荐）' : ''}`)].join('\n').slice(0, 4000)
        const ask = (id: string, instructions: string): JudgeQuestion => ({ id, type: 'yes_no', candidate, instructions })

        // 「以后别问我」 on exactly this question with these options. The user decided it, so it holds in shadow mode
        // too. The lock was checked above; the judge still looks for a risk the words do not show.
        const muted = at.employeeId ? this.ports.memory.muted(at.employeeId, questionKey(input.question, parsed.map((p) => p.option.label))) : null
        if (muted && recommended) {
            const [risk] = await this.kernel.judge.ask([ask('gate:risk', RISK)])
            return (risk?.probabilities.yes ?? 0) >= GATE.risk ? null : { ...this.ruled(muted, recommended, null), own: true }
        }

        const rulings = await this.ports.memory.rulings(at.lineId, input.question).catch(() => [] as Ruling[])
        const answers = await this.kernel.judge.ask([
            ask('gate:risk', RISK),
            ask('gate:found', `${ABOUT}Is this a question of fact that the agent can settle alone by reading code, files, documents, logs or data, or by a harmless test? A matter of taste, priority, scope or plan is not.`),
            ...rulings.map((r, i) => ask(`gate:ruled:${i}`, `${ABOUT}Does this earlier rule or decision of the user clearly settle the same question in the same situation, so that asking again adds nothing: «${r.text}»? A one-time decision about something else does not.`)),
            ...(recommended ? [ask('gate:undoable', `${ABOUT}If the agent goes ahead with the option marked 推荐 and the user dislikes it, can it be undone in minutes, with nothing lost, nobody else affected and little work wasted?`)] : []),
        ])
        const yes = new Map(answers.map((a) => [a.id, a.probabilities.yes ?? 0]))
        const p = (id: string) => yes.get(id) ?? 0
        if (p('gate:risk') >= GATE.risk) return null

        if (p('gate:found') >= GATE.sure) {
            return {
                reason: 'found', how: '让它自己查清楚再往下做', ref: null, probability: p('gate:found'),
                reply: refusal('conflict', '没有问用户：这个问题你自己查得到。', `先查代码、文件、记录或数据，再试一次，查到就按结果继续，并在交付里写一句依据。${FORCE}`),
            }
        }
        const best = rulings.map((r, i) => ({ r, p: p(`gate:ruled:${i}`) })).sort((a, b) => b.p - a.p)[0]
        if (best && best.p >= GATE.sure) return this.ruled(best.r, recommended, best.p)
        if (recommended && p('gate:undoable') >= GATE.sure) {
            return {
                reason: 'undoable', how: `能退回，先按推荐的做：${short(recommended)}`, ref: null, probability: p('gate:undoable'),
                reply: refusal('conflict', '没有问用户：这件能退回，代价也小。', `按你推荐的「${short(recommended)}」做，并在交付里写明选了什么、怎么退回。${FORCE}`),
            }
        }
        return null
    }

    private ruled(rule: Ruling, recommended: string | null, probability: number | null): Verdict {
        const then = recommended ? `照这条做；它没有写到的地方按你推荐的「${short(recommended)}」做` : '照这条做'
        return {
            reason: 'ruled', how: `照以前定过的做：${short(rule.text)}`, ref: rule.ref, probability,
            reply: refusal('conflict', `没有问用户：用户以前定过。原话：「${short(rule.text, 300)}」（${rule.ref}）`, `${then}，做完在交付里告诉用户。${FORCE}`),
        }
    }

    private withTimeout<T>(work: Promise<T>): Promise<T> {
        let timer: ReturnType<typeof setTimeout>
        return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('ask gate timeout')), this.timeoutMs) })]).finally(() => clearTimeout(timer))
    }

    private employeeOf(lineId: string): string | null {
        return (this.kernel.db.query('SELECT employee_id FROM line_specs WHERE line_id = ?').get(lineId) as { employee_id: string | null } | null)?.employee_id ?? null
    }

    private log(outcome: 'asked' | 'held', cause: string, at: { lineId: string; employeeId: string | null }, x: { forceReason?: string; heldId?: string; ms?: number } = {}): void {
        const now = this.kernel.clock.now()
        this.kernel.db.query('INSERT INTO ask_gate_log (id, namespace, outcome, cause, force_reason, employee_id, line_id, held_id, judge_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(newId('ag', now), this.kernel.namespace, outcome, cause, x.forceReason ?? null, at.employeeId, at.lineId, x.heldId ?? null, x.ms ?? 0, now)
    }
}

/** Questions that did not reach the user, newest first. Shadow rows did reach them, so they are not here. */
export function listHeld(kernel: V2Kernel, since = 0, until = Number.MAX_SAFE_INTEGER, limit = 200): HeldAsk[] {
    return kernel.db
        .query("SELECT id, question, how, reason, employee_id AS employeeId, created_at AS at FROM held_asks WHERE namespace = ? AND mode = 'held' AND created_at >= ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT ?")
        .all(kernel.namespace, since, until, limit) as HeldAsk[]
}

export interface GateStats {
    mode: GateMode
    checked: number
    held: number
    forced: number
    /** forced / (held + forced): how often an employee insists. null = nothing was held or forced. */
    forcedShare: number | null
    causes: Record<string, number>
    /** Shadow mode: what it would have held, by reason. */
    shadow: Record<string, number>
    forcedReasons: { employeeId: string | null; lineId: string | null; reason: string; at: number }[]
}

export function gateStats(kernel: V2Kernel, mode: GateMode, since = 0): GateStats {
    const { db, namespace } = kernel
    const causes = Object.fromEntries((db.query('SELECT cause, COUNT(*) AS n FROM ask_gate_log WHERE namespace = ? AND created_at >= ? GROUP BY cause').all(namespace, since) as { cause: string; n: number }[]).map((r) => [r.cause, r.n]))
    const shadow = Object.fromEntries((db.query("SELECT reason, COUNT(*) AS n FROM held_asks WHERE namespace = ? AND mode = 'shadow' AND created_at >= ? GROUP BY reason").all(namespace, since) as { reason: string; n: number }[]).map((r) => [r.reason, r.n]))
    const held = (causes.found ?? 0) + (causes.ruled ?? 0) + (causes.undoable ?? 0)
    const forced = causes.force ?? 0
    return {
        mode, held, forced, causes, shadow,
        checked: Object.values(causes).reduce((a, b) => a + b, 0),
        forcedShare: held + forced > 0 ? forced / (held + forced) : null,
        forcedReasons: db.query("SELECT employee_id AS employeeId, line_id AS lineId, force_reason AS reason, created_at AS at FROM ask_gate_log WHERE namespace = ? AND cause = 'force' AND created_at >= ? ORDER BY created_at DESC LIMIT 50").all(namespace, since) as GateStats['forcedReasons'],
    }
}
