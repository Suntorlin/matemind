import type { CoordinateSet, FacetTags, Maturity } from '@matemind/protocol/v2'
import { readsAsPermission } from './permission'
import { isGuard } from './start'
import { MEMORY_ORIGIN_RANK, type EmbeddingPort, type JudgeAnswer, type JudgePort, type MemoryOrigin, type MemoryWriteOutcome } from '@matemind/protocol/v2'

import { mostSimilar } from './adapters/similarity'
import { canAdopt, HANDS_OFF, holdsFromNowOn, isAbout, type Answer } from './answer'
import { buildQuestions, JUDGE, pickValues } from './judge'
import { SentenceSplitter, type ExtractorPort, type InboxPut, type MemoryInboxPort } from './ports'
import { deepestLayer, listFacets, listLayers, normalizeCoordinates, widenTo, type FacetRow, type LayerRow } from './registry'
import { namesOf, whyOwn } from './reach'
import { unescapeHtml } from './unescape'
import { isOneSentence } from './extractor'
import { cosineF32 } from './vector'
import type { MemoryV2Store, StoredEntry } from './store'

/** Facts written by agents expire unless seen again. */
export const AGENT_FACT_TTL_MS = 90 * 24 * 3600_000
/** A candidate is promoted once mentioned this many times in all (first mention + 2). */
export const CANDIDATE_PROMOTE_SUPPORT = 3
/** Obvious secret shapes, for the offline fallback. */
export const SECRET_PATTERN = /(sk-[a-z0-9-]{8,}|ghp_[a-z0-9]{8,}|xox[bp]-|-----BEGIN [A-Z ]*PRIVATE KEY)/i

export type WriteRequest = {
    text: string
    origin: MemoryOrigin
    /** The writing line's coordinates. Must include the root layer. */
    coordinates: CoordinateSet
    sourceRefs?: string[]
    maturityHint?: Maturity
    actor: string
    /** origin decision: how the user answered. Only a yes to what a memory says makes that memory hold (answer.ts). */
    answer?: Answer
    /** An employee's note with words of the user under it that were found among his messages (quoted.ts). */
    quoted?: true
    /** All the user wrote, when `text` is one sentence of it. */
    whole?: string
    /** When it was said or handed in; the memory has that day, also when it is read later. Default: now. */
    at?: number
}

export type PipelineDeps = {
    store: MemoryV2Store
    judge: JudgePort
    embedder?: EmbeddingPort | null
    extractor: ExtractorPort
    inbox: MemoryInboxPort
    /** The one project these words are about; null when they name none, or several. */
    projectIn?: (text: string, from: { employee: string; lineId: string | null }) => string | null
}

const USER_ORIGINS: ReadonlySet<MemoryOrigin> = new Set(['user_said', 'user_edit'])

/**
 * An agent's sentence that is no lasting memory whatever a judge says: a guess (「我猜」「没验证」) or a one-time
 * status line (「报告已更新。」). Returns the drop reason, else null.
 */
export function notAMemory(sentence: string): 'not_worth' | 'progress' | null {
    const t = sentence.trim()
    if (/我猜|没验证|未验证|待验证|不确定|\bI guess\b|\bnot verified\b|\bunverified\b/iu.test(t)) return 'not_worth' // a guess
    if (t.length <= 40 && /(已|已经)(更新|完成|提交|发送|发布|写好|做完|上线|部署|合并|推送)|写好了|做完了|^(done|updated|finished)\b/iu.test(t)) return 'progress'
    return null
}
/** A delivery that names its lesson: 「经验：」「教训是」「踩坑：」「Lesson:」. */
const LESSON = /(经验|教训|踩坑)(是|：|:)|\blessons?( learned)?:/iu
/** The words as they were meant. What the user typed is taken as it is. */
const asWritten = (r: WriteRequest): WriteRequest => (USER_ORIGINS.has(r.origin) ? r : { ...r, text: unescapeHtml(r.text) })

/**
 * Write pipeline. 0 material (sourceRefs point at it) → 1 extract → 2 dedupe and contradiction
 * → 3 coordinates and facets (questions from the registries) → 4 candidate → 5 active.
 * The origin decides how far a sentence goes on its own.
 */
export class MemoryPipeline {
    constructor(private deps: PipelineDeps) {}

    async write(asked: WriteRequest): Promise<MemoryWriteOutcome[]> {
        // Before the split: the ; of a mark would cut a sentence in two.
        const request = asWritten(asked)
        // Only an agent's material is gated: the user's words and the material the user gave are taken as before.
        const agent = request.origin === 'agent'
        // without a model that reads it, an agent's material (a delivered poem, a report body) was cut line by
        // line into 'experience' memories. No model judgment → write nothing longer than one sentence; never cut by line.
        // a short answer is no lesson either (「苹果、香蕉、橙子。」): what was handed in counts only when it says itself
        // that it is a lesson. What an employee writes down with memory_write comes in as before.
        const handedIn = request.sourceRefs?.some((r) => r.startsWith('delivery:')) && !LESSON.test(request.text)
        if (agent && !this.deps.extractor.model && (handedIn || !isOneSentence(request.text.trim()))) {
            this.deps.store.change(null, 'extract_skipped', 'system:memory', { reason: handedIn ? 'a delivery that names no lesson, and no model to judge it' : 'no model to read material longer than one sentence', origin: request.origin })
            return []
        }
        let sentences: string[]
        try {
            sentences = await this.deps.extractor.extract(request.text, { origin: request.origin })
        } catch (error) {
            this.deps.store.change(null, 'extract_fallback', 'system:memory', { error: error instanceof Error ? error.message.slice(0, 200) : String(error), kept: !agent })
            // Budget used up or the model failed: the user's words and material are split locally so they are not lost;
            // an agent's material is not (a line-by-line cut of a delivery is no memory).
            if (agent) return []
            sentences = await new SentenceSplitter().extract(request.text)
        }
        const outcomes: MemoryWriteOutcome[] = []
        for (const sentence of sentences) {
            const why = agent ? notAMemory(sentence) : null
            if (why) {
                outcomes.push(this.drop({ ...request, text: sentence }, why))
                continue
            }
            outcomes.push(await this.one({ ...request, text: sentence, whole: request.text }))
        }
        return outcomes
    }

    writeOne(request: WriteRequest): Promise<MemoryWriteOutcome> {
        return this.one(asWritten(request))
    }

    private async one(request: WriteRequest): Promise<MemoryWriteOutcome> {
        const { store } = this.deps
        const layers = listLayers(store.db)
        const facets = listFacets(store.db)
        const text = request.text.trim(), given = normalizeCoordinates(request.coordinates, layers)
        // What is about a project stands under the project, whoever wrote it down: who works on it next has it. Not
        // what keeps harm away: that stays with who has it now.
        const project = request.quoted || !given.employee || given.domain || isGuard(text) || readsAsPermission(text) ? null : this.deps.projectIn?.(text, { employee: given.employee, lineId: request.sourceRefs?.find((ref) => ref.startsWith('line:'))?.slice(5) ?? null }) ?? null
        const { employee: _, ...shared } = given, lineCoords = project ? { ...shared, domain: project } : given

        // 2. The most similar memories this line can see.
        const visible = store.listMatching({ line: { ...given, ...lineCoords }, statuses: ['active', 'candidate'] })
        const { similar, vector } = await this.similar(text, visible)

        const { answer } = request
        const questions = buildQuestions({ candidate: text, origin: request.origin, answered: !!answer, facets, layers, coordinates: lineCoords, similar })
        const answers = indexAnswers(await this.askOrFallback(questions))
        const yes = (id: string) => answers.get(id)?.yes ?? 0

        if (yes('secret') >= JUDGE.secret) return this.drop(request, 'secret')
        const keepMin = USER_ORIGINS.has(request.origin) ? JUDGE.userKeepMin : JUDGE.keepMin
        if (!request.quoted && yes('keep') < keepMin) return this.drop(request, 'not_worth')
        if (request.origin === 'decision' && yes('lasting') < JUDGE.lasting) return this.drop(request, 'progress')

        // 3. Coordinates: widen to the chosen layer when the judge is sure; otherwise keep the line's.
        const scope = answers.get('scope')
        const scopeTop = scope ? topOf(scope.probabilities) : null
        const wide = scopeTop && scopeTop[1] >= JUDGE.sure ? widenTo(lineCoords, scopeTop[0], layers) : lineCoords
        // What was said to an employee stays with that employee, unless the user clearly means everybody (reach.ts). The project the
        // line names is narrower than everybody: what the user said about it holds there.
        const toAll = Object.keys(wide).length === 1
        const own = lineCoords.employee && !wide.employee && (toAll || request.origin === 'agent') ? whyOwn(text, request.whole ?? text, request.origin !== 'agent' && request.actor === 'user', namesOf(store.db, store.namespace)) : null
        const coordinates = own || request.quoted ? lineCoords : wide

        const { facets: facetTags, shadow, maturity } = this.facetTags(facets, answers, request)

        // 2b. Same thing → merge. Contradiction → supersede or conflict.
        const rank = MEMORY_ORIGIN_RANK[request.origin]
        // An employee's note with his words under it stands beside what there was, each with its day: also when the judge takes them for the same
        // thing or for a contradiction, the older one may still say something that holds.
        for (const item of request.quoted ? [] : similar) {
            if (yes(`same:${item.id}`) >= JUDGE.same && (!answer || canAdopt(answer, item.text))) return this.merge(item.entry, request, rank)
        }
        let conflictWith: StoredEntry | null = null
        let replaces: StoredEntry | null = null
        const refused: StoredEntry[] = []
        // A no in their own words that names no rule changes no rule either.
        const passing = answer?.kind === 'refused' && !holdsFromNowOn(answer.said)
        for (const item of request.quoted ? [] : similar) {
            if (yes(`contra:${item.id}`) < JUDGE.contradicts) continue
            // What an agent proposed and the user just decided against: put away, not asked about once more.
            if (answer && item.entry.status === 'candidate' && item.entry.origin === 'agent') {
                if (isAbout(answer, item.text) && !HANDS_OFF.test(item.text)) refused.push(item.entry)
                continue
            }
            if (passing) continue
            if (rank > MEMORY_ORIGIN_RANK[item.entry.origin] && item.entry.status === 'active') {
                // What the user allows one employee is an exception to the rule of all the others, not its end.
                if (holdsWherever({ coordinates }, item.entry)) replaces = replaces ?? item.entry
            }
            else conflictWith = conflictWith ?? item.entry
        }

        // 4/5. Status by origin.
        let status: 'candidate' | 'active' = request.origin === 'agent' && maturity !== 'fact' ? 'candidate' : 'active'
        if (conflictWith || passing) status = 'candidate'
        const validTo = request.origin === 'agent' && maturity === 'fact' ? (request.at ?? store.now()) + AGENT_FACT_TTL_MS : null
        const tier = status === 'active' ? this.tierFor(coordinates, layers) : 'on_demand'

        const entry = store.insert({
            text, coordinates, facets: mergeTags(facetTags, shadow), maturity, origin: request.origin,
            sourceRefs: request.sourceRefs ?? [], status, tier, validTo, chainId: replaces?.chainId, createdAt: request.at
        }, request.actor)
        if (vector) store.setVector(entry.id, vector)
        // Scope widened past the line: it is on record, undo narrows it back.
        if (!request.quoted && Object.keys(coordinates).length < Object.keys(lineCoords).length) {
            const dropped = Object.keys(lineCoords).filter((layer) => !(layer in coordinates))
            store.change(entry.id, 'widen', request.actor, { text, from: lineCoords, to: coordinates, dropped },
                { op: 'retag', id: entry.id, coordinates: lineCoords, facets: mergeTags(facetTags, shadow), maturity })
        }
        // The judge would have let it hold for more: kept on record, so one that was meant for everybody can be found.
        if (own && !request.quoted) store.change(entry.id, 'kept_own', request.actor, { text, why: own, judge: scopeTop![0], sure: scopeTop![1], would: wide })
        store.bumpFacetHits(facetTags)
        for (const other of refused) {
            store.update(other.id, { status: 'archived' })
            store.change(other.id, 'not_adopted', request.actor, { text: other.text, by: entry.id, ...answered(request) }, { op: 'restore', id: other.id, status: other.status, tier: other.tier })
        }

        if (replaces) {
            store.update(replaces.id, { status: 'superseded', validTo: store.now() })
            store.addEdge(entry.id, replaces.id, 'supersedes')
            store.change(entry.id, 'supersede', request.actor, { replaced: replaces.id, text: replaces.text, ...answered(request) }, { op: 'unsupersede', newId: entry.id, oldId: replaces.id, oldStatus: replaces.status })
            return { action: 'superseded', id: entry.id, replaced: replaces.id }
        }
        if (conflictWith) {
            store.addEdge(entry.id, conflictWith.id, 'conflicts')
            // No card yet: MemoryService.checkConflicts looks again whether both can stand, and what is left goes on one card a week.
            return { action: 'conflict', id: entry.id, with: conflictWith.id }
        }
        return { action: 'created', id: entry.id, status }
    }

    /**
     * The judge failing (budget used up, API down) must not lose the write: answer offline instead —
     * keep unless it looks like a secret, no merge, no contradiction, the line's scope, fallback facets.
     * Agent notes then wait as candidates; the user's words stay active. A decision stays a decision record only:
     * whether a one-time choice holds from now on is the judge's call.
     */
    private async askOrFallback(questions: Parameters<JudgePort['ask']>[0]): Promise<JudgeAnswer[]> {
        try {
            return await this.deps.judge.ask(questions)
        } catch (error) {
            this.deps.store.change(null, 'judge_fallback', 'system:memory', { error: error instanceof Error ? error.message.slice(0, 200) : String(error) })
            return questions.map((question) => {
                if (question.type !== 'yes_no') return { id: question.id, probabilities: {} as Record<string, number> }
                const yes = question.id === 'secret' ? (SECRET_PATTERN.test(question.candidate) ? 1 : 0) : question.id === 'keep' ? 0.7 : 0
                return { id: question.id, probabilities: { yes, no: 1 - yes } }
            })
        }
    }

    private drop(request: WriteRequest, reason: 'not_worth' | 'secret' | 'progress'): MemoryWriteOutcome {
        // Never store the text of a secret, not even in the audit log.
        this.deps.store.change(null, 'drop', request.actor, { reason, origin: request.origin, text: reason === 'secret' ? null : request.text.slice(0, 200) })
        return { action: 'dropped', reason }
    }

    private merge(existing: StoredEntry, request: WriteRequest, rank: number): MemoryWriteOutcome {
        const { store } = this.deps
        const support = existing.support + 1
        const sourceRefs = [...new Set([...existing.sourceRefs, ...(request.sourceRefs ?? [])])]
        const promote = existing.status === 'candidate'
            && (support >= CANDIDATE_PROMOTE_SUPPORT || rank > MEMORY_ORIGIN_RANK.agent)
            && !store.edges(existing.id).some((edge) => edge.kind === 'conflicts')
        store.update(existing.id, { support, sourceRefs, lastSeenAt: Math.max(existing.lastSeenAt, request.at ?? store.now()), ...(promote ? { status: 'active' as const } : {}) })
        for (const ref of request.sourceRefs ?? []) store.addEdge(existing.id, ref, 'source')
        store.change(existing.id, promote ? 'merge_promote' : 'merge', request.actor, { text: request.text.slice(0, 200), origin: request.origin, ...answered(request) },
            { op: 'restore', id: existing.id, status: existing.status, support: existing.support })
        return { action: 'merged', into: existing.id }
    }

    private async similar(text: string, visible: StoredEntry[]): Promise<{ similar: Array<{ id: string; text: string; entry: StoredEntry }>; vector: Float32Array | null }> {
        let vector: Float32Array | null = null
        if (this.deps.embedder) {
            try {
                vector = (await this.deps.embedder.embed([text]))[0] ?? null
            } catch {
                vector = null
            }
        }
        let picked: StoredEntry[]
        if (vector) {
            const vectors = this.deps.store.vectors(visible.map((entry) => entry.id))
            picked = visible
                .map((entry) => ({ entry, score: vectors.has(entry.id) ? cosineF32(vector!, vectors.get(entry.id)!) : 0 }))
                .filter((item) => item.score >= 0.5)
                .sort((a, b) => b.score - a.score)
                .slice(0, 8)
                .map((item) => item.entry)
            // Entries without a vector still get the cheap text check.
            const missing = visible.filter((entry) => !vectors.has(entry.id))
            for (const entry of mostSimilar(text, missing, 8 - picked.length)) picked.push(entry)
        } else {
            picked = mostSimilar(text, visible, 8)
        }
        return { similar: picked.slice(0, 8).map((entry, index) => ({ id: `m${index}`, text: entry.text, entry })), vector }
    }

    private facetTags(facets: FacetRow[], answers: Map<string, ParsedAnswer>, request: WriteRequest): { facets: FacetTags; shadow: FacetTags; maturity: Maturity } {
        const out: FacetTags = {}
        const shadow: FacetTags = {}
        for (const facet of facets) {
            const answer = answers.get(`facet:${facet.key}`)
            const picked = answer ? pickValues(answer.probabilities, facet.mode) : []
            const statusOf = new Map(facet.values.map((value) => [value.value, value.status]))
            const active = picked.filter((item) => statusOf.get(item.value) === 'active')
            const trial = picked.filter((item) => statusOf.get(item.value) === 'trial')
            if (trial.length) shadow[facet.key] = trial
            if (active.length && active[0]!.confidence >= JUDGE.sure) {
                out[facet.key] = facet.mode === 'single' ? [active[0]!] : active
            } else if (facet.fallback && statusOf.get(facet.fallback) === 'active') {
                out[facet.key] = [{ value: facet.fallback, confidence: active[0]?.confidence ?? 0 }]
            }
        }
        let maturity = (out.maturity?.[0]?.value ?? request.maturityHint ?? 'experience') as Maturity
        if (request.maturityHint && !answers.has('facet:maturity')) maturity = request.maturityHint
        // A principle comes only from the user's words, a user decision, or a confirmed upgrade.
        if (maturity === 'principle' && request.origin === 'agent') maturity = 'experience'
        out.maturity = [{ value: maturity, confidence: out.maturity?.[0]?.confidence ?? 1 }]
        return { facets: out, shadow, maturity }
    }

    /** Resident while the block of the entry's deepest layer has room; on demand otherwise (never refuse). */
    private tierFor(coordinates: CoordinateSet, layers: LayerRow[]): 'resident' | 'on_demand' {
        const layer = deepestLayer(coordinates, layers)
        if (!layer) return 'on_demand'
        const resident = this.deps.store.listAtAddress(coordinates, ['active']).filter((entry) => entry.tier === 'resident').length
        return resident < layer.injectLimit ? 'resident' : 'on_demand'
    }
}

/** Kept with a change that an answer of the user made: what they said, and to which question, so it can be read later and taken back with the answer. */
const answered = ({ answer, sourceRefs }: WriteRequest) =>
    answer ? { said: answer.said.slice(0, 300), question: answer.question.slice(0, 200), source: sourceRefs?.find((ref) => /^(?:inbox|report_answer):/.test(ref)) ?? null } : {}

type ParsedAnswer = { yes: number; probabilities: Record<string, number> }

function indexAnswers(answers: JudgeAnswer[]): Map<string, ParsedAnswer> {
    const map = new Map<string, ParsedAnswer>()
    for (const answer of answers) map.set(answer.id, { yes: answer.probabilities.yes ?? 0, probabilities: answer.probabilities })
    return map
}

function topOf(probabilities: Record<string, number>): [string, number] | null {
    const ranked = Object.entries(probabilities).sort((a, b) => b[1] - a[1])
    return ranked[0] ?? null
}

/**
 * Does a hold wherever b holds? Only then may it take the place of b. Else both stand, a as the exception. What the user
 * allows one employee for one case must not take a rule away from everybody.
 */
export const holdsWherever = (a: { coordinates: CoordinateSet }, b: { coordinates: CoordinateSet }): boolean => Object.entries(a.coordinates).every(([layer, value]) => b.coordinates[layer] === value)

type Side = { id: string; text: string; coordinates?: CoordinateSet; origin?: string }
/** The user said, wrote or picked it. */
export const usersOwn = (entry: { origin?: string }): boolean => entry.origin === 'user_said' || entry.origin === 'user_edit' || entry.origin === 'decision'
/**
 * The old one is the user's, the new one an agent noted. One tap on 「每组都留新的」 could replace the user's own words by the
 * note of an agent. So the card says whose the old one is and does not recommend the new one.
 */
const overUser = ({ a, b }: { a: Side; b: Side }) => usersOwn(b) && !usersOwn(a)

/** The user's decision card for two memories that contradict each other. Answered through user_decision. */
export function conflictDecision(a: Side, b: Side, writerEmployee: string | null = null): InboxPut {
    const pair = [a.id, b.id].sort()
    return {
        kind: 'decision',
        title: '两条记忆说法相反，留哪条？',
        lineId: null,
        // Whose memory it is, for the card label: either side's employee, else the employee whose line wrote it.
        employeeId: a.coordinates?.employee ?? b.coordinates?.employee ?? writerEmployee,
        dedupeKey: `memory:conflict:${pair.join(':')}`,
        payload: {
            question: `新${overUser({ a, b }) ? '（员工记的）' : ''}：${a.text}\n旧${overUser({ a, b }) ? '（你定的）' : ''}：${b.text}`,
            options: [
                // Labels are the two memory texts in full (A = new, B = old): the memory page shows them side by side.
                { id: `keep:${a.id}`, label: a.text, ...(overUser({ a, b }) ? {} : { recommended: true }) },
                { id: `keep:${b.id}`, label: b.text, ...(overUser({ a, b }) ? { recommended: true } : {}) },
                { id: 'both', label: '两条都留（各有适用范围）' }
            ],
            source: `memory:conflict:${pair.join(':')}`
        }
    }
}

export type ConflictPair = { a: Side; b: Side }
/** The one card with every conflict that waits. */
export const CONFLICTS_KEY = 'memory:conflicts'
export const pairKey = (a: string, b: string): string => [a, b].sort().join(':')

/** New first in each pair: 「留新的」 is read from the order. */
export const conflictsSource = (pairs: ConflictPair[]): string => `${CONFLICTS_KEY}:${pairs.map(({ a, b }) => `${a.id}:${b.id}`).join(':')}`

/** Several pairs on one card: all new, all kept, or one by one. */
export function conflictsDecision(pairs: ConflictPair[]): InboxPut {
    const owners = new Set(pairs.map(({ a, b }) => a.coordinates?.employee ?? b.coordinates?.employee ?? null))
    return {
        kind: 'decision',
        title: `${pairs.length} 组记忆说法相反，怎么留？`,
        lineId: null,
        employeeId: owners.size === 1 ? [...owners][0]! : null,
        dedupeKey: CONFLICTS_KEY,
        payload: {
            question: [`${pairs.length} 组记忆说法相反，每组只能照一条做。怎么留？`, ...pairs.map(({ a, b }, i) => `${i + 1}. 新${overUser({ a, b }) ? '（员工记的）' : ''}：${a.text}\n   旧${overUser({ a, b }) ? '（你定的）' : ''}：${b.text}`)].join('\n'),
            options: [
                { id: 'new', label: '每组都留新的', ...(pairs.some(overUser) ? {} : { recommended: true }) },
                { id: 'both', label: '每组两条都留（各有适用范围）' },
                { id: 'apart', label: '一组一组定（拆成单独的卡）', ...(pairs.some(overUser) ? { recommended: true } : {}) }
            ],
            source: conflictsSource(pairs)
        }
    }
}

/** Union of two tag sets, facet by facet. */
export function mergeTags(a: FacetTags, b: FacetTags): FacetTags {
    const out: FacetTags = {}
    for (const source of [a, b]) {
        for (const [facet, values] of Object.entries(source)) out[facet] = [...(out[facet] ?? []), ...values.filter((value) => !(out[facet] ?? []).some((item) => item.value === value.value))]
    }
    return out
}
