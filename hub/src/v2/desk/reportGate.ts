/**
 * The check of ask_user for the choices in reports. They are the larger part of all questions. Same rules, same judge (gate.ts decide). A report is out already, so there is nobody to refuse:
 * what the check holds is put away like 不用定了, with the reason on record, and the employee gets a note of Matemind with what to do and on what ground.
 * 找回 opens it for good.
 *
 * When: once, as soon as it stands there, in the quarter of an hour in which a new question is kept from the user (fresh.ts). One that is with the user
 * from the start, for they are in that item, is looked at in its first minute only: nothing goes away under their hands.
 * What costs money, deletes, goes out, is pushed, gives access or touches data in production goes to the user, always: not even 「不用再问」 (gate.ts 0)
 * puts it away here, for nobody asked whether it may.
 *
 * Cost: one call of the judge for a question without a lock, none for the others. It comes out of the budget of the day that the memory has; when that is used up the user is asked.
 */
import type { Ask } from '@matemind/protocol/v2'
import type { V2Kernel } from '../kernel/ports'
import type { AskGate, Asker, Checked } from './gate'
import { alwaysAsk } from './locks'
import { termsOf } from './plain'
import type { Gone } from './stale'

export const REPORT_GATE = { everyMs: 2_000, atOnce: 5, shownMs: 60_000, remember: 5_000 } as const

export interface ReportGatePorts {
    open(): Ask[]
    /** Since when it stands there in these words, and whether the user has it on the list. since 0: from before anybody wrote that down. */
    came(ask: Ask): { since: number; shown: boolean }
    /** Puts it away and leaves the note for its employee, both or neither. False: the user opened it again, or it is settled. */
    sendBack(ask: Ask, gone: Gone, note: string): boolean
    flush(): Promise<void>
}

/** What the employee reads. The rest of the report stands. */
export const noteFor = (ask: Pick<Ask, 'title' | 'question'>, message: string, next: string | undefined): string =>
    [`报告《${ask.title}》里的选择题「${ask.question.split('\n')[0]!.slice(0, 120)}」没有给用户，已经从他的待办收起。报告不用为这个再改。`, message, next].filter(Boolean).join('\n')

export class ReportGate {
    private busy = false
    private notBefore = 0
    /** Looked at, by id: the id is a hash of the words, so other words are looked at anew. */
    private readonly seen = new Set<string>()

    constructor(private readonly kernel: V2Kernel, private readonly gate: Pick<AskGate, 'mode' | 'decide' | 'holds' | 'keep' | 'log'>, private readonly asks: ReportGatePorts) {}

    async tick(now: number): Promise<void> {
        if (this.gate.mode === 'off' || this.busy || now < this.notBefore) return
        this.busy = true
        this.notBefore = now + REPORT_GATE.everyMs
        try {
            const fresh = this.asks.open().filter((a) => a.id.startsWith('report:') && a.lineId && a.options.length > 0 && !this.seen.has(a.id) && this.due(a, now)).slice(0, REPORT_GATE.atOnce)
            let went = false
            for (const ask of fresh) {
                this.seen.add(ask.id)
                if (this.seen.size > REPORT_GATE.remember) this.seen.delete(this.seen.values().next().value!)
                went = (await this.look(ask)) || went
            }
            if (went) await this.asks.flush()
        } finally { this.busy = false }
    }

    private due(ask: Ask, now: number): boolean {
        const { since, shown } = this.asks.came(ask)
        return since > 0 && (!shown || now - since < REPORT_GATE.shownMs)
    }

    private async look(ask: Ask): Promise<boolean> {
        const at: Asker = { lineId: ask.lineId!, employeeId: ask.employeeId, report: { id: ask.reportId!, title: ask.title, lock: ask.lock !== null } }
        if (at.report!.lock || alwaysAsk(ask.question, [...ask.options.map((o) => o.label), ...termsOf({ why: ask.why, notes: ask.options.map((o) => o.note), about: ask.detail ?? ask.background })])) { this.gate.log('asked', 'lock', at); return false }
        const checked = await this.gate.decide(at, { question: ask.question, options: ask.options.map((o) => ({ id: o.id, label: o.label, recommended: o.recommended })) })
        const { verdict, ms, note } = checked
        if (verdict && !this.gate.holds(verdict)) { this.gate.keep('shadow', verdict, ask.question, at, `shadow:${ask.id}`, { ms, note }); return false }
        const held = !!verdict && this.sendBack(ask, verdict)
        this.gate.log(held ? 'held' : 'asked', held ? verdict.reason : checked.cause, at, { ms, note })
        return held
    }

    private sendBack(ask: Ask, v: NonNullable<Checked['verdict']>): boolean {
        // The judge took its time: a minute may have passed, and the user may have it by now.
        const at = this.asks.open().find((a) => a.id === ask.id)
        return !!at && this.due(at, this.kernel.clock.now()) && this.asks.sendBack(at, { why: v.how, ref: v.ref ?? '', key: 'own', probability: v.probability }, noteFor(at, v.reply.message, v.reply.next))
    }
}
