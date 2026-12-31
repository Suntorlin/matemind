/**
 * One message is one thing for one employee. Cutting it
 * into several was wrong too often. The sentences are still read, to tell what the message is (work, a
 * question, a rule, thanks) and who fits it; the user and the employee never see them: the words go out as they were written.
 * MATEMIND_V2_SPLIT_WORK=1 brings the split back (route.ts, keep.ts, together.ts).
 */
import { History } from './history'
import { isRemark } from './keep'
import { byJudge, calledFor, guess, hear, judgeQuestions, KINDS, LIMITS, namedEmployee, routeEach, finish, SETTLED, top, withoutNames, within, workOf, type Matcher, type PlanEmployee, type PlannedPart, type PlanOptions, type PlanResult, type Target } from './route'
import { isCourtesy, type Classified, type SegmentKind } from './split'
import { contentLength, shorten, tidy } from './text'

/** Off unless switched on. Read once, at the start of the hub. */
export const splitsWork = (): boolean => process.env.MATEMIND_V2_SPLIT_WORK === '1'

/** What the message is as a whole. Work anywhere in it = work; a question beside a rule too, as 小哈 only answers. */
function kindOf(m: Matcher, segments: string[], kinds: readonly Classified[], theirs: boolean): PlannedPart['kind'] {
    const { employees } = m.ctx, asks = kinds.some((k) => k.kind === 'question'), rules = kinds.some((k) => k.kind === 'rule')
    // A remark beside a question (「（只是试试）」) is no work of its own.
    if (kinds.some((k, i) => k.kind === 'do' && !(asks && isRemark(segments[i]!)))) return 'do'
    if (asks && rules) return 'do'
    // Statements. Beside a question or a rule only one that is surely somebody's is work; alone it is, as nothing may get lost.
    const said = segments.filter((_, i) => kinds[i]!.kind === 'context')
    if (asks || rules) return said.some((t) => contentLength(t) >= 6 && m.owner(t)) ? 'do' : asks ? 'question' : 'rule'
    const thanks = (t: string) => isCourtesy(withoutNames(t, employees))
    return said.some((t) => contentLength(t) >= 6) || (theirs && !segments.every(thanks)) ? 'do' : 'ack'
}

/** How it begins, in the words of the user: without the praise, the links and the 「别让 A 弄了，给 B」 in front. */
function titleOf(segments: string[], kinds: readonly Classified[], employees: readonly PlanEmployee[]): string {
    const from = kinds.findIndex((k, i) => k.kind !== 'ack' || contentLength(segments[i]!) > 12), words = segments.slice(Math.max(from, 0)).join('').slice(0, 1000), bare = words.replace(/^(?:\s*https?:\/\/[^\s，。；！？]+)+/, '')
    return tidy(shorten(tidy(workOf(contentLength(bare) >= 4 ? bare : words, employees)), 40).replace(/[，,。\s]*(?:然后|另外|还有|对了|就是)$/, ''))
}

export async function planWhole(text: string, m: Matcher, picked: string | null, opts: PlanOptions): Promise<PlanResult> {
    const { ctx } = m, { segments, kinds } = hear(text, m, picked)
    const theirs = !!picked || !!namedEmployee(text, ctx.employees)
    /** Who fits, by the rules: every sentence of work by itself, then one for all of them. Questions and statements count only when there is no work. */
    const rules = (): Target => {
        const works = kinds.some((k) => k.kind === 'do')
        const each = kinds.map((k): SegmentKind => (!works && (k.kind === 'question' || k.kind === 'context') ? 'do' : k.kind))
        const all = [...routeEach(m, segments, each, picked).values()]
        return all.length ? m.together(text, all, null) : m.route(text, picked, null)
    }
    let kind = kindOf(m, segments, kinds, theirs), judged = false, target = kind === 'do' ? rules() : null

    if (opts.judge) {
        // What a sentence is matters only while none of them is surely work.
        const unsure = kinds.some((k, i) => k.kind === 'do' && k.sure && !isRemark(segments[i]!)) ? [] : kinds.flatMap((k, i) => (k.sure || contentLength(segments[i]!) < 2 ? [] : [i]))
        const settled = (t: Target) => SETTLED.has(t.basis) || (t.basis === 'supervisor' && t.sure)
        const who = !picked && (target ? !settled(target) : unsure.length > 0)
        const questions = judgeQuestions(m, new History(ctx.given ?? []), segments, unsure, who ? [0] : [], false)
        const answers = questions.length ? await within(opts.judgeMs ?? 1800, () => opts.judge!.ask(questions)) : null
        if (answers) {
            const byId = new Map(answers.map((a) => [a.id, a]))
            for (const i of unsure) { const k = top(byId.get(`kind:${i}`)); if (k && k in KINDS) { kinds[i] = { kind: k as SegmentKind, sure: true }; judged = true } }
            kind = kindOf(m, segments, kinds, theirs)
            target = kind === 'do' ? rules() : null
            const best = guess(byId.get('who:all')), open = best?.choice.startsWith('line:') ? m.line(best.choice.slice(5)) : null
            // Of several sentences, and not sure of the open item: a new one, so that nothing lands in the wrong dialogue.
            if (best && open && segments.length > 1 && best.p < LIMITS.judgeDoubt) best.choice = `employee:${open.employeeId}`
            if (target && best && !settled(target)) { judged = true; target = byJudge(m, best, target, text) }
        }
    }

    const line = target?.lineId ? m.line(target.lineId) : null
    // A rule is kept in these words (run.ts keepRule), so without the 「这版不错」 beside it.
    const rule = kind === 'rule' ? tidy(segments.filter((_, i) => kinds[i]!.kind !== 'ack').join('')) : null
    const part: Omit<PlannedPart, 'id'> = {
        kind, title: rule ? shorten(rule, 60) : titleOf(segments, kinds, ctx.employees), points: [], segments: [0], words: rule ?? text.trim(),
        employeeId: target ? target.employeeId : kind === 'question' ? m.overseer?.id ?? null : null,
        reason: target ? target.reason : kind === 'question' ? (m.overseer ? '小哈来答' : '还没有小哈，没人能答') : kind === 'rule' ? '记成规矩，大家都照做' : '不用做什么',
        lineId: target?.lineId ?? null, ...(line ? { lineTitle: calledFor(line.title) } : {}), basis: !target ? null : target.basis === 'inherit' ? 'supervisor' : target.basis,
    }
    return { segments: [text], parts: finish([part], text, m, picked, opts.newId), whole: true, judged }
}
