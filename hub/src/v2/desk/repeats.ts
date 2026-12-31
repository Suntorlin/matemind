/**
 * The same question in another report, often by another employee in other words (「新首页什么时候上线？」 answered, then
 * 「首页什么时候合进 main？」). older.ts compares words and cannot see this, so the judge picks: which earlier question is it?
 *   the user closed that one    this one is closed too, with a mark like his own: its employee is told, 撤回 opens it for good.
 *                               Nothing is approved by it, so money and publishing need no exception.
 *                               Only what the user closed counts: a question closed here is no ground for the next one.
 *                               The words must say so as well (older.ts sameDecision). If not, it just stands there.
 *   the user picked an answer   it stays, with what they picked beside it. Nobody answers for the user.
 *   the user wrote own words    nothing: that mostly asked for another round.
 * Verdicts live in memory. After a restart they are asked again; closed marks are on record.
 */
import type { Ask, JudgeQuestion, SaidBefore } from '@matemind/protocol/v2'
import { changesOf } from '../kernel/changes'
import type { V2Kernel } from '../kernel/ports'
import type { DeskPorts } from './ports'

export const REPEATS = { sure: 0.9, days: 3, compare: 8, atOnce: 5, everyMs: 5_000, retryMs: 60_000 } as const
export interface Before { reportId: string; key: string; question: string; title: string; answer: string; closed: boolean; at: number }

/** Words that tell a subject: Latin words, numbers and pairs of Chinese characters. */
function terms(text: string): Set<string> {
    const out = new Set<string>(text.toLowerCase().match(/[a-z0-9#$.-]{2,}/g) ?? [])
    for (const run of text.match(/[㐀-鿿]+/g) ?? []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
    return out
}

export class Repeats {
    private readonly found = new Map<string, { seen: string; hit: (Before & { p: number }) | null }>()
    private busy = false
    private notBefore = 0

    constructor(private readonly kernel: V2Kernel, private readonly ports: Pick<DeskPorts, 'safe'>, private readonly asks: { open(): Ask[]; before(since: number): Before[]; closeAs(ask: Ask, before: Before, probability: number): void }) {}

    /** What the user picked for the same question elsewhere. */
    said(askId: string): SaidBefore | null {
        changesOf(this.kernel.db).reads('desk.repeats')
        const hit = this.found.get(askId)?.hit
        return hit && !hit.closed ? { reportId: hit.reportId, title: hit.title, answer: hit.answer, picked: true, at: hit.at } : null
    }

    /** An answer that shows what was found is made anew when that changes. */
    private keep(id: string, found: { seen: string; hit: (Before & { p: number }) | null } | null): void {
        const news = !!this.found.get(id)?.hit || !!found?.hit
        if (found) this.found.set(id, found)
        else this.found.delete(id)
        if (news) changesOf(this.kernel.db).wrote('desk.repeats')
    }

    async tick(now: number): Promise<void> {
        if (this.busy || now < this.notBefore) return
        this.busy = true
        this.notBefore = now + REPEATS.everyMs
        try {
            // A question of ask_user holds up its employee, so it is never closed here; it is not compared either.
            const open = this.asks.open().filter((a) => a.id.startsWith('report:'))
            const ids = new Set(open.map((a) => a.id))
            for (const id of this.found.keys()) if (!ids.has(id)) this.keep(id, null)
            if (!open.length) return
            const all = this.asks.before(now - REPEATS.days * 86_400_000)
            const seen = all.map((b) => `${b.reportId}:${b.key}:${b.at}`).sort().join()
            for (const ask of open.filter((a) => this.found.get(a.id)?.seen !== seen).slice(0, REPEATS.atOnce)) {
                const hit = await this.compare(ask, all)
                this.keep(ask.id, { seen, hit })
                if (hit?.closed) this.asks.closeAs(ask, hit, hit.p)
            }
        } catch {
            this.notBefore = now + REPEATS.retryMs // no judge, no budget, or a frozen instance: the question just stays
        } finally {
            this.busy = false
        }
    }

    private async compare(ask: Ask, all: Before[]): Promise<(Before & { p: number }) | null> {
        const candidate = this.ports.safe(`Report: ${ask.title}\nQuestion: ${ask.question}\n${ask.options.map((o) => `- ${o.label}`).join('\n')}`.slice(0, 4000))
        if (!candidate) return null
        const mine = terms(`${ask.question} ${ask.title} ${ask.options.map((o) => o.label).join(' ')}`)
        const rows = all.filter((b) => b.reportId !== ask.reportId).map((b) => ({ b, words: terms(`${b.question} ${b.title} ${b.answer}`) }))
        const df = new Map<string, number>()
        for (const r of rows) for (const w of r.words) df.set(w, (df.get(w) ?? 0) + 1)
        const near = rows.map((r) => ({ ...r, score: [...r.words].reduce((n, w) => n + (mine.has(w) ? Math.log(1 + rows.length / df.get(w)!) : 0), 0) }))
            .filter((r) => r.score > 0).sort((a, b) => b.score - a.score || b.b.at - a.b.at).slice(0, REPEATS.compare)
            .flatMap(({ b }) => { const words = this.ports.safe(`The user was asked 「${b.question}」 (report 《${b.title}》)${b.closed ? ' and closed it.' : ` and answered 「${b.answer.slice(0, 200)}」.`}`); return words ? [{ b, words }] : [] })
        if (!near.length) return null
        const options: Record<string, { covers: string }> = { none: { covers: 'None of them. It is a next step, a later stage, a new version or round, or about another thing.' } }
        near.forEach((n, i) => { options[`e${i}`] = { covers: n.words } })
        const question: JudgeQuestion = { id: 'repeat', type: 'choice', candidate, options, instructions: '`candidate` is a question an AI agent wants to ask its user. Which earlier question asked the user for the same decision about the same thing, even in other words, by another agent, or with other options?' }
        const [answer] = await this.kernel.judge.ask([question])
        const best = Object.entries(answer?.probabilities ?? {}).sort((a, b) => b[1] - a[1])[0]
        const was = best && best[1] >= REPEATS.sure ? near[Number(/^e(\d+)$/.exec(best[0])?.[1] ?? -1)]?.b : undefined
        return was ? { ...was, p: best![1] } : null
    }
}
