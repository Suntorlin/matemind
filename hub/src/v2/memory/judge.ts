import type { CoordinateSet, EmbeddingPort, JudgeAnswer, JudgePort, JudgeQuestion } from '@matemind/protocol/v2'

import { askJev, yesProbability, type JevQuestion } from './adapters/jev'
import { embedTexts, EMBED_MODEL } from './adapters/embed'
import { assertPaidAllowed } from './adapters/paidGuard'
import type { FacetRow, LayerRow } from './registry'
import type { MemoryV2Store } from './store'

/** Thresholds. SURE: below it a facet falls back and the scope keeps every coordinate. */
export const JUDGE = { keepMin: 0.6, userKeepMin: 0.3, secret: 0.5, lasting: 0.6, sure: 0.6, same: 0.8, contradicts: 0.8, multiMin: 0.25 } as const

export class BudgetError extends Error {}

/** Refuses paid calls once the namespace spent `capUsd` since `sinceMs` (a function: a start that moves, such as today's midnight). Every call is booked in mem_spend. */
export class SpendLedger {
    constructor(private store: MemoryV2Store, readonly capUsd: number, readonly sinceMs: number | (() => number) = 0) {}
    spent(): number {
        return this.store.spentSince(typeof this.sinceMs === 'function' ? this.sinceMs() : this.sinceMs)
    }
    check(): void {
        if (this.spent() >= this.capUsd) throw new BudgetError(`memory API budget of $${this.capUsd} used up`)
    }
    book(kind: string, costUsd: number, latencyMs: number): void {
        this.store.spend(kind, costUsd, latencyMs)
    }
}

/** JudgePort over Jev: one request per candidate, every question about that candidate in it. */
export class JevJudge implements JudgePort {
    constructor(private apiKey: string, private ledger: SpendLedger, private fetchFn?: typeof fetch) {}

    async ask(questions: JudgeQuestion[]): Promise<JudgeAnswer[]> {
        assertPaidAllowed('jev 判官')
        const byCandidate = new Map<string, JudgeQuestion[]>()
        for (const question of questions) {
            const list = byCandidate.get(question.candidate) ?? []
            list.push(question)
            byCandidate.set(question.candidate, list)
        }
        const answers: JudgeAnswer[] = []
        for (const [candidate, list] of byCandidate) {
            this.ledger.check()
            const jevQuestions: Record<string, JevQuestion> = {}
            for (const question of list) {
                jevQuestions[question.id] = question.type === 'yes_no'
                    ? { type: 'noul', instructions: question.instructions }
                    : { type: 'choice', instructions: question.instructions, criteria: question.options }
            }
            const result = await askJev({ apiKey: this.apiKey, state: { candidate }, questions: jevQuestions, fetchFn: this.fetchFn })
            this.ledger.book('jev', result.costUsd, result.latencyMs)
            for (const question of list) {
                const answer = result.answers[question.id]
                if (question.type === 'yes_no') {
                    const yes = yesProbability(answer)
                    answers.push({ id: question.id, probabilities: { yes, no: 1 - yes } })
                } else {
                    answers.push({ id: question.id, probabilities: answer && answer.type === 'choice' ? answer.probabilities : {} })
                }
            }
        }
        return answers
    }
}

/** EmbeddingPort over OpenRouter text-embedding-3-small, booked in the same ledger. */
export class OpenRouterEmbedder implements EmbeddingPort {
    readonly model = EMBED_MODEL
    constructor(private apiKey: string, private ledger: SpendLedger, private fetchFn?: typeof fetch) {}
    async embed(texts: string[]): Promise<Float32Array[]> {
        assertPaidAllowed('embeddings')
        if (texts.length === 0) return []
        this.ledger.check()
        const started = Date.now()
        const result = await embedTexts({ apiKey: this.apiKey, texts, fetchFn: this.fetchFn })
        this.ledger.book('embed', result.costUsd, Date.now() - started)
        return result.vectors.map((vector) => Float32Array.from(vector))
    }
}

export type JudgeContext = {
    candidate: string
    origin: string
    /** The candidate is a question of an agent with the answer of the user under it. */
    answered?: boolean
    facets: FacetRow[]
    layers: LayerRow[]
    /** The writing line's coordinates; scope options come from the layers set here. */
    coordinates: CoordinateSet
    similar: Array<{ id: string; text: string }>
}

/**
 * The questions for one candidate, generated from the registries: one per facet (active and trial
 * values), one for scope over the layers the line carries, and a same / contradicts pair per similar memory.
 */
export function buildQuestions(ctx: JudgeContext): JudgeQuestion[] {
    const c = ctx.candidate
    const out: JudgeQuestion[] = [
        { id: 'keep', type: 'yes_no', candidate: c, instructions: '`candidate` is a note for the long-term memory of one developer and their AI agents. Does it state a lasting fact, lesson, rule or preference that should still matter in future, unrelated work? Task progress, one-time status, small talk or what the code already shows do not count.' },
        { id: 'secret', type: 'yes_no', candidate: c, instructions: 'Does `candidate` contain the actual value of a secret, such as a password, API key, access token or private key? Saying that a key exists, or where it is stored, does not count.' }
    ]
    if (ctx.origin === 'decision') {
        out.push({ id: 'lasting', type: 'yes_no', candidate: c, instructions: '`candidate` comes from a decision the user made. Is it a rule for all future cases ("from now on, always this way"), not a one-time choice for one situation?' })
    }
    for (const facet of ctx.facets) {
        const options: Record<string, { covers: string; example?: string }> = {}
        for (const value of facet.values) options[value.value] = { covers: value.covers, ...(value.example ? { example: value.example } : {}) }
        if (Object.keys(options).length < 2) continue
        out.push({ id: `facet:${facet.key}`, type: 'choice', candidate: c, instructions: facet.question, options, multi: facet.mode === 'multi' })
    }
    const scopeOptions = scopeChoices(ctx.coordinates, ctx.layers)
    if (Object.keys(scopeOptions).length >= 2) {
        out.push({ id: 'scope', type: 'choice', candidate: c, instructions: 'Where does `candidate` hold? Pick the widest place where it is still true, but no wider.', options: scopeOptions })
    }
    ctx.similar.forEach((item) => {
        if (ctx.answered) {
            out.push({ id: `same:${item.id}`, type: 'yes_no', candidate: c, instructions: `\`candidate\` is a question an agent asked the user, and the answer of the user. Only the answer is their word. By this answer, did the user say yes to all that this existing memory says: «${item.text}»? No when only the question says it, or when they picked something else, limited it, put it off or refused.` })
            out.push({ id: `contra:${item.id}`, type: 'yes_no', candidate: c, instructions: `\`candidate\` is a question an agent asked the user, and the answer of the user. Only the answer is their word. Does this answer refuse or contradict this existing memory, so that both cannot be followed at the same time: «${item.text}»?` })
            return
        }
        out.push({ id: `same:${item.id}`, type: 'yes_no', candidate: c, instructions: `Does \`candidate\` say the same thing as this existing memory, maybe in other words or another language: «${item.text}»?` })
        out.push({ id: `contra:${item.id}`, type: 'yes_no', candidate: c, instructions: `Does \`candidate\` contradict this existing memory, so that both cannot be followed at the same time: «${item.text}»?` })
    })
    return out
}

/** One option per layer the line carries, described from the registry label and the value. */
export function scopeChoices(coords: CoordinateSet, layers: LayerRow[]): Record<string, { covers: string }> {
    const options: Record<string, { covers: string }> = {}
    for (const layer of layers) {
        const value = coords[layer.key]
        if (!value) continue
        options[layer.key] = layer.parent === null
            ? { covers: `All the user's work, everywhere (${layer.label}).` }
            : { covers: `Only work in ${layer.label} "${value}" and what is inside it.` }
    }
    return options
}

/** Pick the facet values from a choice answer: single → top; multi → every value at or above multiMin (top always). */
export function pickValues(probabilities: Record<string, number>, mode: 'single' | 'multi'): Array<{ value: string; confidence: number }> {
    const ranked = Object.entries(probabilities).sort((a, b) => b[1] - a[1])
    if (ranked.length === 0) return []
    if (mode === 'single') return [{ value: ranked[0]![0], confidence: ranked[0]![1] }]
    return ranked.filter(([, p], index) => index === 0 || p >= JUDGE.multiMin).map(([value, confidence]) => ({ value, confidence }))
}

/** A scripted judge for tests and the offline fallback: answers come from a function. */
export class ScriptedJudge implements JudgePort {
    calls = 0
    constructor(private answer: (question: JudgeQuestion) => Record<string, number>) {}
    async ask(questions: JudgeQuestion[]): Promise<JudgeAnswer[]> {
        this.calls += 1
        return questions.map((question) => ({ id: question.id, probabilities: this.answer(question) }))
    }
}
