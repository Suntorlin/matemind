/**
 * The check before an employee may ask the user (ask_user). In order:
 *   0) the user said they do not want to hear of this kind of thing → back, with their words (ruled). Nobody acts on it either.
 *   a) the question touches money, publishing, deleting or access  → ask the user. What does is a word list (locks.ts), read before the judge.
 *   b) the employee can look the answer up                          → back to the employee (found)
 *   c) the user ruled on it before                                  → back, with that rule (ruled)
 *   d) a kind of question the user always answers the same way      → back, with how often they did (habits.ts, ruled)
 *   otherwise                                                       → ask the user
 * Two steps are left out on purpose, because they were wrong too often: to let a release go ahead on what the user had said in the item,
 * and to go ahead with the recommended option because it can be undone. What the user said
 * before comes back to the employee with the card and picks the option on it (guesses.ts asked); who has their go-ahead for the same
 * step does not ask at all (identity/startPrompt.ts BEFORE_ASKING). Old rows keep the reason 'undoable'.
 * 0 holds in shadow mode too: the user said so. So does d: it is what the user did each time.
 * The questions in reports take the same way (reportGate.ts, through decide): there nobody waits for the answer, so nothing is refused.
 * The judge (Jev) answers closed yes/no questions; it writes no text. No key, a timeout, a used-up budget,
 * an error or a probability under the bar all mean: ask the user. An employee that disagrees calls again
 * with force and a reason; that always gets through and is counted.
 */
import type { Actor, HeldAsk, JudgeAnswer, JudgeQuestion, Refusal } from '@matemind/protocol/v2'
import type { AskGatePort, V2Kernel } from '../kernel/ports'
import { newId } from '../kernel/ids'
import { parseOption } from './decide'
import { askedWithinADay, habitOf, kindOf, offered } from './habits'
import { alwaysAsk, lockOf } from './locks'
import type { DeskPorts, Ruling } from './ports'
import { questionKey, refusal } from './util'

export type GateMode = 'on' | 'shadow' | 'off'
type Input = Parameters<AskGatePort['check']>[1]
type Reason = HeldAsk['reason']
export type Verdict = { reason: Reason; how: string; reply: Refusal; ref: string | null; probability: number | null; own?: boolean }
export type Asker = { lineId: string; employeeId: string | null; /** The question stands in this report: its title, and the lock its whole options have, with the remarks. */ report?: { id: string; title: string; lock: boolean } }
/** What the check says of a question. cause: why it goes to the user, when there is no verdict. */
export type Checked = { verdict: Verdict | null; cause: 'lock' | 'unsure' | 'judge_failed'; ms: number; note?: string }

/** Holding a question back needs a sure judge; the risk question needs only a doubt to send it to the user. */
export const GATE = { sure: 0.85, risk: 0.25, shared: 1, sharedLocked: 5, timeoutMs: 6_000 } as const

/** MATEMIND_ASK_GATE: on, shadow (default: writes what it would hold, asks anyway), off. Shadow until the thresholds are checked against the real judge. */
export function gateMode(env: Record<string, string | undefined> = process.env): GateMode {
    const value = env.MATEMIND_ASK_GATE?.trim().toLowerCase()
    return value === 'off' || value === 'on' ? value : 'shadow'
}

const ABOUT = '`candidate` is a question an AI agent wants to ask its user, with the options it offers. '
const RISK = `${ABOUT}Could any option spend money or credits, send or publish something outside, merge or deploy, delete or overwrite something, or give somebody access?`
const FORCE = '如果确实只有用户能答，再调一次 ask_user，带 force=true 和 force_reason（写清为什么必须问）。'
type Said = Ruling & { out: string }
type Judge = (questions: JudgeQuestion[]) => Promise<Map<string, number>>
const yesNo = (id: string, candidate: string, instructions: string): JudgeQuestion => ({ id, type: 'yes_no', candidate, instructions })
/** What the judge said, for the record: 「stop:0=0.03 risk=0.01 ruled:2=0.41」. */
const noteOf = (seen: readonly JudgeAnswer[]) => seen.map((a) => `${a.id.replace(/^gate:/, '')}=${(a.probabilities.yes ?? 0).toFixed(2)}`).join(' ').slice(0, 500) || undefined
const short = (text: string, max = 80) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

export class AskGate implements Pick<AskGatePort, 'check'> {
    constructor(private readonly kernel: V2Kernel, private readonly ports: DeskPorts, readonly mode: GateMode, private readonly timeoutMs: number = GATE.timeoutMs,
        /** The line and what is above it, up to its item. Empty: the dialogue of an employee, which is about many things. */
        private readonly itemOf: (lineId: string) => string[] = () => []) {}

    async check(caller: Actor, input: Input): Promise<Refusal | null> {
        if (this.mode === 'off' || caller.kind !== 'line') return null
        const { db, namespace } = this.kernel
        const at: Asker = { lineId: caller.lineId as string, employeeId: this.employeeOf(caller.lineId) }
        if (input.force) {
            if (!input.force_reason?.trim()) return refusal('invalid_input', '强制问用户要写理由。', '带上 force_reason，写清为什么只有用户能答。')
            this.log('asked', 'force', at, { forceReason: input.force_reason.trim() })
            return null
        }
        // A retry of the same call gets the same answer and is not judged (or counted) again.
        const dedupe = `${caller.lineId}:${input.request_id}`
        const before = db.query("SELECT reply FROM held_asks WHERE namespace = ? AND dedupe_key = ? AND mode = 'held'").get(namespace, dedupe) as { reply: string } | null
        if (before) return JSON.parse(before.reply) as Refusal
        const { verdict, cause, ms, note } = await this.decide(at, input)
        if (!verdict) {
            this.log('asked', cause, at, { ms, note })
            return null
        }
        // Shadow mode tries out what the system works out by itself, not what the user asked for (own).
        const mode = this.holds(verdict) ? 'held' : 'shadow'
        this.keep(mode, verdict, input.question, at, dedupe, { ms, note })
        return mode === 'held' ? verdict.reply : null
    }

    /** Writes down what the check held, or in shadow mode would have held. */
    keep(mode: 'held' | 'shadow', verdict: Verdict, question: string, at: Asker, dedupe: string, x: { ms: number; note?: string }): void {
        const { db, namespace, clock } = this.kernel, id = newId('ha', clock.now())
        db.transaction(() => {
            db.query('INSERT OR IGNORE INTO held_asks (id, namespace, mode, reason, question, how, reply, ref, probability, employee_id, line_id, dedupe_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                .run(id, namespace, mode, verdict.reason, question, verdict.how, JSON.stringify(verdict.reply), verdict.ref, verdict.probability, at.employeeId, at.lineId, dedupe, clock.now())
            this.log(mode === 'held' ? 'held' : 'asked', mode === 'held' ? verdict.reason : 'shadow', at, { ...x, heldId: id })
        })()
    }

    /** Does a verdict count, or is it only written down? */
    holds(verdict: Verdict): boolean { return this.mode === 'on' || (this.mode === 'shadow' && !!verdict.own) }

    /** The check itself. Writes nothing. */
    async decide(at: Asker, input: Pick<Input, 'question' | 'options'>): Promise<Checked> {
        const labels = input.options.map((o) => o.label), lock = !!at.report?.lock || lockOf(input.question, labels) !== null
        const always = alwaysAsk(input.question, labels)
        // Where a judge alone may not say 「do not ask」, the words must share something too.
        const stops = this.sayable(this.ports.memory.stops(at.lineId, input.question, lock || always ? GATE.sharedLocked : GATE.shared))
        // A locked question goes to the user, unless they do not want to hear of it. Nothing written about that: no judge, no wait.
        if (lock && !stops.length) return { verdict: null, cause: 'lock', ms: 0 }

        const started = performance.now(), seen: JudgeAnswer[] = []
        const judge: Judge = async (questions) => {
            const answers = questions.length ? await this.kernel.judge.ask(questions) : []
            seen.push(...answers)
            return new Map(answers.map((a) => [a.id, a.probabilities.yes ?? 0]))
        }
        let verdict: Verdict | null
        let failed = false
        try {
            verdict = await this.withTimeout((async () => (await this.stopped(at, input, stops, judge)) ?? (lock ? null : await this.judge(at, input, judge)))())
        } catch {
            verdict = null
            failed = true
        }
        return { verdict, cause: failed ? 'judge_failed' : lock ? 'lock' : 'unsure', ms: Math.round(performance.now() - started), note: noteOf(seen) }
    }

    /** The question as the judge reads it, or null when it must not leave the machine: then the user is asked. */
    private candidate(input: Pick<Input, 'question' | 'options'>, title?: string): { text: string; recommended: string | null; labels: string[] } | null {
        const parsed = input.options.map((o) => ({ option: parseOption(o.label), marked: o.recommended }))
        const text = this.ports.masked([...(title ? [`(asked in the report 《${title}》)`] : []), input.question, ...parsed.map((p) => `- ${p.option.raw}${p.marked && !p.option.recommended ? '（推荐）' : ''}`)].join('\n').slice(0, 4000))
        return text === null ? null : { text, recommended: parsed.find((p) => p.marked ?? p.option.recommended)?.option.label ?? null, labels: parsed.map((p) => p.option.label) }
    }

    /** The user's words that may leave the machine, as they may leave it. ref and the words for the employee stay whole. */
    private sayable(rulings: Ruling[]): Said[] {
        return rulings.flatMap((r) => { const out = this.ports.masked(r.text.slice(0, 1500)); return out === null ? [] : [{ ...r, out }] })
    }

    /** 0) The user does not want to hear of this kind of thing. Nothing is approved by it, so no word list stands above it. */
    private async stopped(at: Asker, input: Pick<Input, 'question' | 'options'>, stops: Said[], judge: Judge): Promise<Verdict | null> {
        const c = stops.length ? this.candidate(input, at.report?.title) : null
        if (!c) return null
        const yes = await judge(stops.map((r, i) => yesNo(`gate:stop:${i}`, c.text, `${ABOUT}The user said this before: «${r.out}». Is \`candidate\` about that same kind of thing, so that by these words the user does not want to be asked about it? Not when it is only near it, and not when the words were about that one case alone.`)))
        const best = stops.map((r, i) => ({ r, p: yes.get(`gate:stop:${i}`) ?? 0 })).sort((a, b) => b.p - a.p)[0]!
        if (best.p < GATE.sure) return null
        return {
            reason: 'ruled', how: `你说过不用再问这类事：${short(best.r.text, 200)}`, ref: best.r.ref, probability: best.p, own: true,
            reply: refusal('conflict', `没有问用户：用户说过，这类事不用再问他。原话：「${short(best.r.text, 400)}」（${best.r.ref}）`,
                `这不是同意任何选项：不要按推荐的做，也不要换个说法、换个人，或写进报告再问。这一条已经留了记录，用户查得到。这次要是有他说这话时还不知道的新情况（例如新的安全或法律风险，或涉及未成年人），再调一次 ask_user，带 force=true 和 force_reason，写清新在哪里。`),
        }
    }

    private async judge(at: Asker, input: Pick<Input, 'question' | 'options'>, judge: Judge): Promise<Verdict | null> {
        const c = this.candidate(input, at.report?.title)
        if (!c) return null
        const { text: candidate, recommended } = c
        const ask = (id: string, instructions: string): JudgeQuestion => yesNo(id, candidate, instructions)

        // 「以后别问我」 on exactly this question with these options. The user decided it, so it holds in shadow mode
        // too. The lock was checked above; the judge still looks for a risk the words do not show.
        const muted = at.employeeId ? this.ports.memory.muted(at.employeeId, questionKey(input.question, c.labels)) : null
        if (muted && recommended) {
            const risk = await judge([ask('gate:risk', RISK)])
            return (risk.get('gate:risk') ?? 0) >= GATE.risk ? null : { ...this.ruled(muted, recommended, null), own: true }
        }

        const rulings = await this.ports.memory.rulings(at.lineId, input.question).catch(() => [] as Ruling[])
        const yes = await judge([
            ask('gate:risk', RISK),
            ask('gate:found', `${ABOUT}Is this a question of fact that the agent can settle alone by reading code, files, documents, logs or data, or by a harmless test? A matter of taste, priority, scope or plan is not.`),
            ...rulings.map((r, i) => ask(`gate:ruled:${i}`, `${ABOUT}Does this earlier rule or decision of the user clearly settle the same question in the same situation, so that asking again adds nothing: «${r.text}»? A one-time decision about something else does not.`)),
        ])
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
        return this.habit(at, input)
    }

    /** d) No question for the judge: the kind is read from the words, and it said already that there is no risk in it. */
    private habit(at: Asker, input: Pick<Input, 'question' | 'options'>): Verdict | null {
        const now = this.kernel.clock.now(), { labels, recommended } = offered(input.options)
        if (!kindOf(input.question, labels)) return null
        const h = habitOf(input.question, labels, recommended, this.ports.memory.decided(), now, askedWithinADay(this.kernel, this.itemOf(at.lineId), now, at.report?.id ?? null))
        return h && {
            reason: 'ruled', how: h.how, ref: h.ref, probability: null, own: true,
            reply: refusal('conflict', `没有问用户：这类题他一向这么定。依据：${h.because}`,
                `按你推荐的「${short(h.option)}」一次做完，不要停在中间再问。做成能看的成品，再给他看一次，并在交付里写一句「我替你定的：…」。做的时候碰到花钱、删除、推送、对外发送、给权限或动生产数据，那一步照旧先问。${FORCE}`),
        }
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

    /** force_reason holds the reason of a forced question; on every other row, what the judge said (note), to be checked against what the user then answered. */
    log(outcome: 'asked' | 'held', cause: string, at: { lineId: string; employeeId: string | null }, x: { forceReason?: string; note?: string; heldId?: string; ms?: number } = {}): void {
        const now = this.kernel.clock.now()
        this.kernel.db.query('INSERT INTO ask_gate_log (id, namespace, outcome, cause, force_reason, employee_id, line_id, held_id, judge_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(newId('ag', now), this.kernel.namespace, outcome, cause, x.forceReason ?? x.note ?? null, at.employeeId, at.lineId, x.heldId ?? null, x.ms ?? 0, now)
    }
}

/** Questions that did not reach the user, newest first. Shadow rows did reach them, so they are not here. answered: also the ones the user answered in the dialogue (asks.ts answerSaid). */
export function listHeld(kernel: V2Kernel, since = 0, until = Number.MAX_SAFE_INTEGER, limit = 200, answered = false): HeldAsk[] {
    return kernel.db
        .query("SELECT id, question, how, reason, employee_id AS employeeId, created_at AS at FROM held_asks WHERE namespace = ? AND mode = 'held' AND created_at >= ? AND created_at <= ? AND (? OR dedupe_key NOT LIKE 'said:%') ORDER BY created_at DESC, id DESC LIMIT ?")
        .all(kernel.namespace, since, until, answered, limit) as HeldAsk[]
}

/**
 * The same with the item each belongs to, for its page: there the user sees why something was not asked. Null: the dialogue of an employee.
 * askId: a question that stood on their card and went by itself, while it is away: there it can be brought back.
 */
export function heldWithItem(kernel: V2Kernel, since = 0): (HeldAsk & { itemId: string | null; askId?: string })[] {
    const away = kernel.db.query(`SELECT m.ask_id AS id FROM held_asks h JOIN ask_marks m ON m.namespace = h.namespace AND m.ask_id = substr(h.dedupe_key, instr(h.dedupe_key, ':') + 1) AND m.closed_at = h.created_at
        WHERE h.id = ? AND substr(h.dedupe_key, 1, instr(h.dedupe_key, ':')) IN ('repeat:','done:','dropped:','closed:','moot:','again:','own:')`)
    const lineOf = kernel.db.query('SELECT line_id AS id FROM held_asks WHERE id = ?'), up = kernel.db.query('SELECT l.kind, l.parent_id AS up, p.kind AS above FROM work_lines l LEFT JOIN work_lines p ON p.id = l.parent_id WHERE l.id = ?')
    return listHeld(kernel, since, undefined, undefined, true).map((h) => {
        let id = (lineOf.get(h.id) as { id: string | null } | null)?.id ?? null
        for (let depth = 0; id && depth < 32; depth++) {
            const at = up.get(id) as { kind: string; up: string | null; above: string | null } | null
            if (!at || at.kind === 'main' || at.kind === 'key') { id = null; break }
            if (!at.up || at.above === 'main' || at.above === 'key') break
            id = at.up
        }
        const gone = away.get(h.id) as { id: string } | null
        return { ...h, itemId: id, ...(gone ? { askId: gone.id } : {}) }
    })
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
