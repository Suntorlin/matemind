import type { Database } from 'bun:sqlite'

import type { CoordinateSet, EmbeddingPort, FacetTags, JudgePort, JudgeQuestion, MemoryHit, MemorySearchInput, MemoryStatus, MemoryWriteOutcome } from '@matemind/protocol/v2'

import type { Reach } from './quoted'
import { listDomains } from './tree'
import { answerText, readAnswer, worthKeeping, type Answer } from './answer'
import { buildMemoryPack, type StatePackMemory } from './inject'
import { mergeRules, sameRule, type RulesFile } from './rules'
import { JUDGE } from './judge'
import { usedDomainKeys } from './tree'
import { conflictDecision, CONFLICTS_KEY, conflictsDecision, conflictsSource, holdsWherever, mergeTags, MemoryPipeline, pairKey, usersOwn, type WriteRequest } from './pipeline'
import { isOneSentence } from './extractor'
import { SentenceSplitter, type ExtractorPort, type InboxPut, type MemoryInboxPort, type ReportPort } from './ports'
import { listFacets, listLayers, normalizeCoordinates, type FacetRow } from './registry'
import type { AtHand } from './projects'
import { asRead, standingOf } from './permission'
import { aboutOf, relatedTo } from './related'
import { rulesNews, type RuleNews } from './news'
import { publicEntry, searchMemories } from './search'
import { hasProjects, hasRelated, isLean, leanStart, LOOK_UP, lookUpProjects, NO_CONFIG, type StartConfig } from './start'
import { newId } from '../kernel/ids'
import { addressKey, MemoryV2Store, type MemoryChange, type StoredEntry, type UndoOp } from './store'

export type MemoryServiceDeps = {
    db: Database
    namespace: string
    now: () => number
    judge: JudgePort
    embedder?: EmbeddingPort | null
    extractor?: ExtractorPort
    inbox: MemoryInboxPort
    reports?: ReportPort | null
    /** Read at every start. */
    startConfig?: () => StartConfig
    /** The projects of an employee (projects.ts). null: nobody knows. */
    projects?: (employee: string, about?: string) => AtHand | null
    /** The projects a text of the user is about, anybody's. */
    projectsIn?: (text: string) => string[]
    /** The same for a note that is written down: among all projects on the list, also one that has no memory yet, and no path counts as a name. */
    projectsNamed?: (text: string, from: { employee: string; lineId: string | null }) => string[]
    /** The name of a project as a person says it. */
    projectName?: (key: string) => string
}

/** Experience with this much support or use is offered to the user as a principle. */
export const PRINCIPLE_AT = 5
/** Most memories the judge is asked about at one delivery. */
const JUDGED = 30

/** The memory context's one entry point for the line scheduler, the MCP tools and the memory page API. */
export class MemoryService {
    readonly store: MemoryV2Store
    readonly pipeline: MemoryPipeline
    readonly inbox: MemoryInboxPort
    readonly reports: ReportPort | null
    private judge: JudgePort
    private readonly model: boolean
    private embedder: EmbeddingPort | null
    private readonly startConfig: () => StartConfig
    private readonly projects: (employee: string, about?: string) => AtHand | null
    private readonly projectsIn: (text: string) => string[]
    private readonly projectName: (key: string) => string

    constructor(deps: MemoryServiceDeps) {
        this.startConfig = deps.startConfig ?? (() => NO_CONFIG)
        this.projects = deps.projects ?? (() => null)
        this.projectsIn = deps.projectsIn ?? (() => [])
        this.projectName = deps.projectName ?? ((key) => key)
        this.store = new MemoryV2Store(deps.db, deps.namespace, deps.now)
        this.judge = deps.judge
        this.model = deps.extractor?.model === true
        this.embedder = deps.embedder ?? null
        this.inbox = deps.inbox
        this.reports = deps.reports ?? null
        this.pipeline = new MemoryPipeline({
            store: this.store, judge: deps.judge, embedder: this.embedder,
            extractor: deps.extractor ?? new SentenceSplitter(), inbox: deps.inbox,
            projectIn: (text, from) => { const named = deps.projectsNamed?.(text, from) ?? []; return named.length === 1 ? named[0]! : null }
        })
    }

    /** A model reads what goes in. Without one the text is only cut into sentences. */
    get reads(): boolean {
        return this.model
    }

    /** A question to the judge that decides nothing by itself (did the user say this?). */
    ask: JudgePort['ask'] = (questions) => this.judge.ask(questions)

    // ---- write ----

    write(request: WriteRequest): Promise<MemoryWriteOutcome[]> {
        return this.pipeline.write(request)
    }

    /** The user's material: published as a "资料" report first, then every sentence goes through the pipeline. */
    async ingestMaterial(input: { title: string; text: string; coordinates: CoordinateSet; actor?: string }): Promise<{ reportId: string | null; outcomes: MemoryWriteOutcome[] }> {
        let reportId: string | null = null
        if (this.reports) {
            const report = await this.reports.create({
                title: `资料：${input.title}`,
                markdown: `> 你给的资料原文。记忆从这里提炼，每条记忆都链回这份资料。\n\n${input.text}`,
                metadata: { kind: 'material', coordinates: input.coordinates }
            })
            reportId = report.id
        }
        const outcomes = await this.pipeline.write({
            text: input.text, origin: 'material', coordinates: input.coordinates,
            sourceRefs: reportId ? [`report:${reportId}`] : [], actor: input.actor ?? 'user'
        })
        return { reportId, outcomes }
    }

    /**
     * A decision is raw material (decision_records). It becomes a memory only when the judge says it holds
     * from now on (lasting >= 0.6, asked by the pipeline for origin=decision); that memory gets a source
     * edge to decision:<id>. A one-time choice stays a record only, and so does an answer that is neither an option nor
     * a plain yes or no (answer.ts): null then, and no judge is asked. note: what the user wrote beside the option.
     */
    async recordDecision(input: { question: string; options: string[]; choice: string; note?: string | null; decidedBy: 'user' | 'employee' | 'rule'; coordinates: CoordinateSet; sourceRef?: string | null; actor?: string }): Promise<{ decisionId: string; outcome: MemoryWriteOutcome | null }> {
        const at = this.store.now()
        const decisionId = newId('dec', at)
        this.store.db.query('INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, source_ref, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(decisionId, this.store.namespace, input.question, JSON.stringify(input.options), input.choice, input.decidedBy, JSON.stringify(input.coordinates), input.sourceRef ?? null, at)
        const outcome = await this.writeAnswer(readAnswer(input), {
            coordinates: input.coordinates, sourceRefs: [`decision:${decisionId}`, ...(input.sourceRef ? [input.sourceRef] : [])], actor: input.actor ?? input.decidedBy
        })
        return { decisionId, outcome }
    }

    /** What the user answered, as a memory: what they picked or agreed to, or their own words when these hold from now on. Null: nothing to keep. */
    /** The projects on the list. What only some memory has where the project should stand (「主管」) is none. */
    projectList(): { key: string; label: string; aliases: string[] }[] {
        const listed = new Set((this.store.db.query('SELECT name FROM domains WHERE namespace = ?').all(this.store.namespace) as { name: string }[]).map((row) => row.name))
        return listDomains(this).filter(({ key }) => listed.has(key))
    }

    /** The one project a note is about: the one it names, else the only one at hand for this employee and this thing (about). None, or several: null. */
    projectOf(coordinates: CoordinateSet, about: string, name: string | null): string | null {
        const all = this.projectList(), low = (text: string) => text.toLowerCase()
        if (name) return all.find((one) => [one.key, one.label, ...one.aliases].some((word) => low(word) === low(name)))?.key ?? null
        const here = (coordinates.domain ? [coordinates.domain] : coordinates.employee ? this.projects(coordinates.employee, about)?.carry ?? [] : []).filter((key) => all.some((one) => one.key === key))
        return here.length === 1 ? here[0]! : null
    }

    /** What an employee noted with the user's words under it, found among his messages (quoted.ts): kept as it is written, and it holds at once. */
    async writeQuoted(request: Pick<WriteRequest, 'text' | 'coordinates' | 'sourceRefs' | 'actor'>, reach: Reach): Promise<MemoryWriteOutcome> {
        const outcome = await this.pipeline.writeOne({ ...request, origin: 'user_said', quoted: true })
        // Not carried to the others yet. On record, so it can be.
        if (reach === 'all' && 'id' in outcome) this.store.change(outcome.id, 'kept_own', request.actor, { text: request.text, why: 'meant for everybody', would: 'all' })
        return outcome
    }

    async writeAnswer(answer: Answer, request: Pick<WriteRequest, 'coordinates' | 'sourceRefs' | 'actor'>): Promise<MemoryWriteOutcome | null> {
        if (!worthKeeping(answer)) return null
        return this.pipeline.writeOne({ ...request, text: answerText(answer), origin: 'decision', answer })
    }

    /** A user-made, undirected link between two memories: one edge, from the smaller id. */
    relate(a: string, b: string, actor = 'user'): boolean {
        if (a === b || !this.store.get(a) || !this.store.get(b)) return false
        const [from, to] = [a, b].sort() as [string, string]
        this.store.addEdge(from, to, 'related')
        this.store.change(from, 'relate', actor, { with: to })
        return true
    }

    // ---- read ----

    /** `statuses`: default active. `book: false`: the user only looks, so no recall is written. */
    search(input: MemorySearchInput & { statuses?: MemoryStatus[]; book?: boolean; anyDomain?: boolean }, line: { id: string | null; coordinates: CoordinateSet | null }): Promise<MemoryHit[]> {
        return searchMemories({ store: this.store, embedder: this.embedder }, { ...input, lineCoordinates: line.coordinates, lineId: line.id })
    }

    /** Browse without a query: entries at exactly the `scope` address (every address when empty), newest first. */
    list(input: { scope?: string; facet?: string; statuses?: MemoryStatus[]; limit: number }): { entries: StoredEntry[]; total: number } {
        const layers = listLayers(this.store.db)
        const coords = input.scope && input.scope !== 'all' ? normalizeCoordinates(parseScope(input.scope), layers) : null
        const all = this.store.listMatching({ line: coords, statuses: input.statuses ?? ['active', 'candidate'], facet: input.facet ?? null })
        const exact = coords && Object.keys(coords).length ? all.filter((entry) => addressKey(entry.coordinates) === addressKey(coords)) : all
        return { entries: exact.slice(0, input.limit), total: exact.length }
    }

    /** For the line scheduler: the memory part of the state pack. */
    statePack(input: { lineId: string | null; coordinates: CoordinateSet; query?: string | null; budget?: number; maxChars?: number; preview?: boolean; rulesOnly?: boolean; relatedLimit?: number; inFile?: (head: string) => boolean; about?: string }): Promise<StatePackMemory> {
        return buildMemoryPack({ store: this.store, embedder: this.embedder }, input.rulesOnly ? { config: this.startConfig(), projects: input.coordinates.employee ? this.projects(input.coordinates.employee, input.about)?.carry ?? null : null, ...input } : input)
    }

    /** What a session of this line starts with: its standing rules, each said once, and how many memories it can look up. */
    async startRules(input: { lineId: string | null; coordinates: CoordinateSet; preview?: boolean; /** What the thing is about (aboutOf): a project it names has its rules here too. */ about?: string }, file: RulesFile | null): Promise<{ markdown: string; count: number; more: number; leftOut: number; fromFile: string[]; rest: StoredEntry[] }> {
        const ruled = (file?.text ?? '').split('\n').map((line) => line.replace(/^\s*[-*]\s+/, ''))
        const pack = await this.statePack({ ...input, rulesOnly: true, relatedLimit: 0, inFile: (head) => ruled.some((rule) => sameRule(rule, head)) })
        const config = this.startConfig(), { employee } = input.coordinates
        const carried = this.store.getMany(pack.blocks.flatMap((block) => block.entries.map((entry) => entry.id))).map((entry) => this.noted(entry, config))
        // One that waits for the user's word must not take the place of a rule in the file either.
        const known = this.store.listMatching({ line: input.coordinates, statuses: ['active', 'archived'] }).filter((entry) => entry.status !== 'active' || !this.isHint(entry, config))
        const { markdown, count, fromFile, rest: carriedAlone } = mergeRules(file, carried, known)
        const rest = employee && !input.coordinates.domain && hasProjects(config, employee) ? this.projects(employee, input.about)?.rest ?? [] : []
        const note = isLean(config, employee) ? [rest.length ? lookUpProjects(rest.map(this.projectName)) : '', pack.more ? LOOK_UP : ''].filter(Boolean).join('\n') : pack.leftOut ? `另有 ${pack.leftOut} 条没带上，用 memory_search 搜。` : ''
        return { markdown: note ? `${markdown}\n\n${note}` : markdown, count, more: pack.more, leftOut: pack.leftOut, fromFile, rest: carriedAlone }
    }

    /** What a session that has `had`, since `since`, must hear before the night (news.ts). Books no use. */
    async startNews(input: { lineId: string | null; coordinates: CoordinateSet; about?: string; had: string; since: number }, file: RulesFile | null): Promise<RuleNews> {
        const { fromFile, rest } = await this.startRules({ lineId: input.lineId, coordinates: input.coordinates, about: input.about, preview: true }, file)
        const config = this.startConfig()
        return rulesNews({
            store: this.store, fromFile, carried: rest, file, had: input.had, since: input.since,
            known: this.store.listMatching({ line: input.coordinates, statuses: ['active', 'archived', 'superseded'] }),
            withheld: (entry) => config.hold.has(entry.id) || this.isHint(entry, config)
        })
    }

    /** With the words of the user it rests on, and a remark on it, if there are any. */
    private noted(entry: StoredEntry, config: StartConfig): StoredEntry {
        const note = config.notes.get(entry.id), text = asRead(entry.text, standingOf(this.store, entry, config))
        return note || text !== entry.text ? { ...entry, text: note ? `${text}（${note}）` : text } : entry
    }

    /** start-memory.json as it is now. Read it once for many notes. */
    settings(): StartConfig {
        return this.startConfig()
    }

    /** Reads as a permission, and no word of the user is behind it (permission.ts). */
    isHint(entry: Pick<StoredEntry, 'id' | 'text' | 'origin' | 'pinned' | 'coordinates'>, config: StartConfig): boolean {
        return standingOf(this.store, entry, config) === 'hint'
    }

    /** The text as an employee reads it: marked as a hint, or with the words of the user behind it. */
    readable(entry: Pick<StoredEntry, 'id' | 'text' | 'origin' | 'pinned' | 'coordinates'>, config: StartConfig): string {
        return asRead(entry.text, standingOf(this.store, entry, config))
    }

    /** The rules of the user about these projects, each said once, as a lean start has them. */
    projectRules(coordinates: CoordinateSet, projects: readonly string[]): StoredEntry[] {
        const config = this.startConfig(), { employee } = coordinates
        if (!projects.length || !employee) return []
        const under = projects.flatMap((domain) => this.store.listMatching({ line: { ...coordinates, domain }, statuses: ['active'] }).filter((entry) => entry.coordinates.domain === domain && (entry.origin !== 'agent' || entry.pinned || config.also.has(entry.id))))
        const kept = this.store.listMatching({ line: coordinates, statuses: ['active'] }).filter((entry) => { const only = config.only.get(entry.id); return !!only?.project && projects.includes(only.project) })
        // A rule another one stands for: that one is in the rules file or among these. Asked of a project alone, the file counts as there.
        return leanStart([...under, ...kept].filter((entry) => !this.isHint(entry, config)), config, employee, () => true, projects).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((entry) => this.noted(entry, config))
    }

    /** The rules of the projects a query names. */
    rulesNamed(coordinates: CoordinateSet, query: string): StoredEntry[] {
        return this.projectRules(coordinates, this.projectsIn(query))
    }

    /**
     * The user turned to another project in the middle of a dialogue: its rules, for the round that carries those words, each once in a
     * dialogue. The same round has the same ones, also when it is sent again. What the start of this session brought is there already;
     * a session taken up again may still read its first rules, so what was booked since then does not count.
     */
    roundRules(line: { id: string; coordinates: CoordinateSet }, roundId: string, words: string): StoredEntry[] {
        const { employee } = line.coordinates, { db } = this.store
        if (!employee || line.coordinates.domain || !words.trim() || !hasProjects(this.startConfig(), employee)) return []
        const rules = this.projectRules(line.coordinates, this.projectsIn(words))
        if (!rules.length) return []
        const at = db.query("SELECT memory_id FROM memory_recalls WHERE line_id = ? AND mode = 'hook' AND query = ?").all(line.id, `round:${roundId}`) as { memory_id: string }[]
        if (at.length) return rules.filter((entry) => at.some((row) => row.memory_id === entry.id))
        const bound = db.query('SELECT session_id, bound_at FROM line_bindings WHERE line_id = ? AND unbound_at IS NULL').get(line.id) as { session_id: string } | null
        const first = bound ? (db.query('SELECT min(bound_at) AS at FROM line_bindings WHERE line_id = ? AND session_id = ?').get(line.id, bound.session_id) as { at: number }).at : 0
        const before = bound ? (db.query('SELECT max(unbound_at) AS at FROM line_bindings WHERE line_id = ? AND session_id <> ?').get(line.id, bound.session_id) as { at: number | null }).at ?? 0 : 0
        const had = new Set((db.query(`SELECT DISTINCT memory_id FROM memory_recalls WHERE line_id = ?1 AND ((mode = 'hook' AND created_at >= ?2) OR (mode = 'inject' AND created_at >= ?3 AND created_at <= ?2 + 60000))`).all(line.id, first, before) as { memory_id: string }[]).map((row) => row.memory_id))
        const fresh = rules.filter((entry) => !had.has(entry.id))
        fresh.forEach((entry, index) => this.store.recall(entry.id, line.id, 'hook', `round:${roundId}`, index + 1))
        return fresh
    }

    /**
     * Notes about the thing at hand, for the first message of its session. Never one that already came with the rules, never one that waits
     * (hold) or that another stands for, and only what an employee wrote: the user's words are rules.
     */
    async startRelated(input: { lineId: string | null; coordinates: CoordinateSet; title: string | null; brief: string | null; /** As for startRules. */ projects?: string; preview?: boolean }): Promise<StoredEntry[]> {
        const { employee } = input.coordinates, config = this.startConfig()
        if (!employee || !hasRelated(config, employee)) return []
        const about = aboutOf(input.title, input.brief)
        if (!about) return []
        const carried = new Set((await this.statePack({ lineId: input.lineId, coordinates: input.coordinates, preview: true, rulesOnly: true, relatedLimit: 0, about: input.projects ?? about })).blocks.flatMap((block) => block.entries.map((entry) => entry.id as string)))
        const own = this.store.listMatching({ line: input.coordinates, statuses: ['active'] })
        const ofProjects = input.coordinates.domain ? [] : (this.projects(employee, input.projects ?? about)?.carry ?? []).flatMap((domain) => this.store.listMatching({ line: { ...input.coordinates, domain }, statuses: ['active'] }).filter((entry) => entry.coordinates.domain === domain))
        const found = relatedTo(about, [...own, ...ofProjects].filter((entry) => entry.origin === 'agent' && !carried.has(entry.id) && !config.hold.has(entry.id) && !config.replaced.has(entry.id) && !this.isHint(entry, config)), employee)
        if (!input.preview) found.forEach((entry, index) => this.store.recall(entry.id, input.lineId, 'inject', about.slice(0, 200), index + 1))
        return found.map((entry) => this.noted(entry, config))
    }

    get(id: string): StoredEntry | null {
        return this.store.get(id)
    }

    versions(id: string) {
        return this.store.versionChain(id).map(publicEntry)
    }

    /**
     * The memory book: one chapter per address (coordinate set) with resident / total counts,
     * ordered by the registry (root first), plus the number of open decisions.
     */
    book() {
        const layers = listLayers(this.store.db)
        const order = new Map(layers.map((layer, index) => [layer.key, index]))
        const chapters = new Map<string, { coordinates: CoordinateSet; resident: number; total: number }>()
        for (const entry of this.store.listMatching({ line: null, statuses: ['active'] })) {
            const key = addressKey(entry.coordinates)
            const chapter = chapters.get(key) ?? { coordinates: entry.coordinates, resident: 0, total: 0 }
            chapter.total += 1
            if (entry.tier === 'resident' || entry.pinned) chapter.resident += 1
            chapters.set(key, chapter)
        }
        const labelOf = new Map(layers.map((layer) => [layer.key, layer.label]))
        const sorted = [...chapters.values()].sort((a, b) => depth(a.coordinates, order) - depth(b.coordinates, order) || b.total - a.total)
        this.postDecisions()
        return {
            chapters: sorted.map((chapter) => {
                const ordered = Object.entries(chapter.coordinates).sort(([a], [b]) => (order.get(a) ?? 99) - (order.get(b) ?? 99))
                return {
                    coordinate: ordered.map(([layer, value]) => `@${layer}:${value}`).join(','),
                    label: ordered.map(([layer, value]) => layer === layers[0]?.key ? labelOf.get(layer)! : `${labelOf.get(layer) ?? layer}:${value}`).join(' / '),
                    resident: chapter.resident,
                    total: chapter.total,
                    summary: null
                }
            }),
            pendingDecisions: this.pendingInboxDecisions()
        }
    }

    registries() {
        return { layers: listLayers(this.store.db, true), facets: listFacets(this.store.db, true) }
    }

    /** The 5 kinds of decisions waiting for the user, computed from the data (domain changes come with the weekly clustering). */
    decisions() {
        const conflicts = this.store.openConflicts().filter(({ fromId, toRef }) => { const a = this.store.get(fromId), b = this.store.get(toRef); return !!a && !!b && this.forUser(a, b) })
        const promote = this.store.listMatching({ line: null, statuses: ['active'] })
            .filter((entry) => entry.maturity === 'experience' && (entry.support >= PRINCIPLE_AT || entry.usedCount >= PRINCIPLE_AT))
        const { layers, facets } = this.registries()
        const facetValues = facets.flatMap((facet) => facet.values.filter((value) => value.status === 'trial').map((value) => ({ facet: facet.key, value })))
        const newLayers = layers.filter((layer) => layer.status === 'trial')
        return { conflicts, promote, facetValues, domainChanges: [] as unknown[], newLayers }
    }

    /**
     * Put every decision the data shows into the inbox (the only gate, ARCHITECTURE §3.6). dedupeKey =
     * source, so an open card is counted, not repeated. A card the user answered or dismissed in the last
     * 7 days is not asked again (for example "later" on a trial facet value). Returns how many were put.
     * Conflicts are not here: they are looked at again first (checkConflicts) and asked at most once a week (postConflicts).
     * No card for 「升为原则？」. Nothing waits for it: a lesson works as a lesson, no rule is made without the
     * user, and 「置顶」 on the memory page makes every start carry it. The morning report says how many are used a lot.
     */
    postDecisions(): number {
        const decisions = this.decisions()
        const cards: InboxPut[] = [
            ...decisions.facetValues.map((item) => facetValueDecision(item.facet, item.value)),
            ...decisions.newLayers.map((layer) => newLayerDecision(layer))
        ]
        let put = 0
        for (const card of cards) {
            // Already open: leave it alone (a put would raise its count on every pass, with no new evidence).
            if (card.dedupeKey && (this.openCard(card.dedupeKey) || this.recentlyClosed(card.dedupeKey))) continue
            this.inbox.put(card)
            put += 1
        }
        return put
    }

    /** Pairs the judge found to exclude each other. A restart only asks it again. */
    private readonly exclusive = new Set<string>()
    private checking = false

    /**
     * A second look at every conflict nobody was asked about yet: can both memories stand? (Ask only when they exclude
     * each other.) The question of the write pipeline, 「does it contradict」, says yes to any two notes about near things: most
     * are an exception, a later step or another subject. Both stand: the conflict is taken off, on
     * record and with an undo. No answer, or a doubt: it stays a conflict, and the user is asked. Returns how many now stand side by side.
     */
    async checkConflicts(): Promise<number> {
        if (this.checking) return 0
        this.checking = true
        let kept = 0
        try {
            // userSaysNow counts from the first run of this code.
            this.store.db.query('INSERT OR IGNORE INTO event_cursors (consumer, cursor, updated_at) VALUES (?, ?, ?)').run(NEWER_SINCE, this.store.now(), this.store.now())
            for (const { a, b } of this.unasked().filter(({ a, b }) => !this.exclusive.has(pairKey(a.id, b.id)) && !this.partedByUser(a.id, b.id)).slice(0, CONFLICTS.checkAtOnce)) {
                const [answer] = await this.judge.ask([exclusiveQuestion(a.text, b.text)])
                const excludes = answer?.probabilities.excludes
                if (agentsOwn(a, b)) {
                    if (excludes === undefined) continue
                    if (excludes >= CONFLICTS.newerFrom && this.newerCovers(a, b)) this.replaceOlder(a, b, excludes, 'agent_newer')
                    else if (this.standTogether(a.id, b.id, excludes)) kept += 1
                    continue
                }
                if (excludes !== undefined && excludes >= CONFLICTS.newerFrom && this.userSaysNow(a, b)) { this.replaceOlder(a, b, excludes); continue }
                if (excludes === undefined || excludes >= CONFLICTS.askFrom) { this.exclusive.add(pairKey(a.id, b.id)); continue }
                if (this.standTogether(a.id, b.id, excludes)) kept += 1
            }
        } catch { /* no judge, no budget: they stay conflicts, and postConflicts asks */ } finally { this.checking = false }
        return kept
    }

    /**
     * The user said the new one themselves, and later than the old one: then it holds, and there is nothing to ask. origin user_said is not the claim of an agent: memory_write
     * checks it against their messages and choices (tools.ts userSaid). An old memory of several sentences says more than what is
     * replaced, so that one is asked about, and so is an old one that holds for more than the new one does: what the user told one
     * employee must not take a rule away from all the others. Only memories written since this rule is there.
     */
    private userSaysNow(a: StoredEntry, b: StoredEntry): boolean {
        const since = (this.store.db.query('SELECT cursor FROM event_cursors WHERE consumer = ?').get(NEWER_SINCE) as { cursor: number }).cursor
        return a.origin === 'user_said' && a.createdAt >= since && this.newerCovers(a, b) && !this.partedByUser(a.id, b.id)
    }

    /** a is later than b, holds wherever b holds, and b says one thing only: nothing else goes with it. */
    private newerCovers(a: StoredEntry, b: StoredEntry): boolean {
        return a.createdAt > b.createdAt && !b.pinned && holdsWherever(a, b) && isOneSentence(b.text.trim())
    }

    /** agent_newer: a note of an agent takes the place of another one and stands where that stood; it gets no surer by it. */
    private replaceOlder(a: StoredEntry, b: StoredEntry, excludes: number, action: 'user_newer' | 'agent_newer' = 'user_newer'): void {
        this.store.removeEdge(a.id, b.id, 'conflicts')
        this.store.update(a.id, { status: action === 'user_newer' ? 'active' : b.status })
        this.store.update(b.id, { status: 'superseded', validTo: this.store.now() })
        this.store.addEdge(a.id, b.id, 'supersedes')
        this.store.change(a.id, action, 'system:memory', { text: a.text, other: b.id, otherText: b.text, excludes, from: a.sourceRefs }, { op: 'reconflict', a: a.id, b: b.id, aStatus: a.status, bStatus: b.status })
    }

    /** The user took back that both stand (from the morning report): then they decide it, not the judge again. */
    private partedByUser(a: string, b: string): boolean {
        return !!this.store.db.query("SELECT 1 FROM memory_changes WHERE namespace = ? AND memory_id = ? AND action IN ('conflict_stands','user_newer','agent_newer') AND undone_at IS NOT NULL AND json_extract(detail, '$.other') = ? LIMIT 1").get(this.store.namespace, a, b)
    }

    /** Two notes of agents are not: nobody but them wrote either, and checkConflicts settles them. One that the user took back is theirs to decide. */
    private forUser(a: StoredEntry, b: StoredEntry): boolean {
        return !agentsOwn(a, b) || this.partedByUser(a.id, b.id)
    }

    /** Conflicts without a card: not open now, not answered or put away in the last 7 days. */
    private unasked(): { a: StoredEntry; b: StoredEntry }[] {
        const cards = this.conflictCards()
        return this.store.openConflicts().flatMap(({ fromId, toRef }) => {
            const a = this.store.get(fromId), b = this.store.get(toRef)
            return a && b && !cards.has(pairKey(a.id, b.id)) ? [{ a, b }] : []
        })
    }

    /** The pairs on a card of their own that is open, and those on any card the user closed in the last 7 days. */
    private conflictCards(): Set<string> {
        const out = new Set<string>()
        try {
            const rows = this.store.db.query(`SELECT json_extract(payload, '$.source') AS source, status FROM inbox_items WHERE namespace = ?1 AND kind = 'decision' AND json_valid(payload)
                AND json_extract(payload, '$.source') LIKE 'memory:conflict%' AND (status IN ('open','seen') OR updated_at >= ?2)`).all(this.store.namespace, this.store.now() - 7 * 24 * 3600_000) as { source: string; status: string }[]
            for (const { source, status } of rows) {
                const open = status === 'open' || status === 'seen'
                if (!source.startsWith(`${CONFLICTS_KEY}:`)) out.add(source.split(':').slice(2).sort().join(':'))
                // The open card takes the new ones in, so its own pairs are asked again with them.
                else if (!open) for (const [x, y] of pairsOf(source)) out.add(pairKey(x, y))
            }
        } catch { /* no inbox: nothing was asked */ }
        return out
    }

    /** The last card about conflicts, open or not, is not a week old. */
    private askedThisWeek(): boolean {
        return !!this.store.db.query("SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key LIKE 'memory:conflict%' AND created_at > ? LIMIT 1").get(this.store.namespace, this.store.now() - CONFLICTS.everyMs)
    }

    /**
     * What is left goes on one card, at most once a week; until then the pairs wait and the older memory of each holds. An open
     * card takes the new pairs in.
     */
    postConflicts(): number {
        const pairs = this.unasked().filter(({ a, b }) => this.forUser(a, b)).slice(0, CONFLICTS.onOneCard)
        const open = this.store.db.query("SELECT json_extract(payload, '$.source') AS source FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open','seen')").get(this.store.namespace, CONFLICTS_KEY) as { source: string } | null
        if (!pairs.length) {
            // Settled on the memory page, or by newer versions: nothing on it is left to decide.
            if (open) this.inbox.settle?.(CONFLICTS_KEY)
            return 0
        }
        const source = conflictsSource(pairs)
        if (open ? open.source === source : this.askedThisWeek()) return 0
        // One pair keeps the plain card, but not beside an open card.
        this.inbox.put(pairs.length === 1 && !open ? conflictDecision(pairs[0]!.a, pairs[0]!.b, this.writerOf(pairs[0]!.a.id)) : conflictsDecision(pairs))
        return pairs.length
    }

    /** The employee whose line wrote a memory that now holds for more than them. */
    private writerOf(id: string): string | null {
        return (this.store.db.query("SELECT json_extract(detail, '$.from.employee') AS e FROM memory_changes WHERE namespace = ? AND memory_id = ? AND action = 'widen' LIMIT 1").get(this.store.namespace, id) as { e: string | null } | null)?.e ?? null
    }

    /** Both stay as they would be without the conflict: what an agent noted waits as a candidate, as any note of an agent. */
    private standTogether(a: string, b: string, excludes: number): boolean {
        const first = this.store.get(a), second = this.store.get(b)
        if (!first || !second) return false
        this.store.removeEdge(a, b, 'conflicts')
        const natural = first.origin === 'agent' && first.maturity !== 'fact' ? first.status : 'active'
        if (first.status !== natural) this.store.update(a, { status: natural })
        this.store.change(a, 'conflict_stands', 'system:memory', { text: first.text, other: b, otherText: second.text, excludes }, { op: 'reconflict', a, b, aStatus: first.status, bStatus: second.status })
        return true
    }

    /** Open memory decision cards in the inbox (read-only on inbox_items, AD-21). This is what the page shows. */
    pendingInboxDecisions(): number {
        try {
            const row = this.store.db.query(`SELECT COUNT(*) AS n FROM inbox_items WHERE namespace = ? AND kind = 'decision' AND status IN ('open', 'seen')
                AND json_extract(payload, '$.source') LIKE 'memory:%'`).get(this.store.namespace) as { n: number }
            return row.n
        } catch {
            return 0
        }
    }

    private openCard(dedupeKey: string): boolean {
        try {
            return Boolean(this.store.db.query("SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('open', 'seen') LIMIT 1").get(this.store.namespace, dedupeKey))
        } catch {
            return false
        }
    }

    private recentlyClosed(dedupeKey: string): boolean {
        try {
            return Boolean(this.store.db.query("SELECT 1 FROM inbox_items WHERE namespace = ? AND dedupe_key = ? AND status IN ('done', 'dismissed') AND updated_at >= ? LIMIT 1")
                .get(this.store.namespace, dedupeKey, this.store.now() - 7 * 24 * 3600_000))
        } catch {
            return false
        }
    }

    // ---- change (every change is a memory_changes row with an undo) ----

    /** Editing the text makes a new version in the same chain, from the user; the old one is superseded. */
    editText(id: string, text: string, actor = 'user'): StoredEntry | null {
        const old = this.store.get(id)
        if (!old || old.status === 'superseded') return null
        const next = this.store.insert({
            text: text.trim(), coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity, origin: 'user_edit',
            sourceRefs: old.sourceRefs, status: old.status === 'archived' ? 'active' : old.status, tier: old.tier, pinned: old.pinned,
            chainId: old.chainId, support: old.support
        }, actor)
        this.store.update(old.id, { status: 'superseded', validTo: this.store.now() })
        this.store.addEdge(next.id, old.id, 'supersedes')
        this.store.change(next.id, 'edit', actor, { from: old.text, to: next.text }, { op: 'unsupersede', newId: next.id, oldId: old.id, oldStatus: old.status })
        return this.store.get(next.id)
    }

    retag(id: string, patch: { coordinates?: CoordinateSet; facets?: FacetTags }, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        const coordinates = patch.coordinates ? normalizeCoordinates(patch.coordinates, listLayers(this.store.db)) : old.coordinates
        const facets = { ...mergeTags(old.facets, old.shadowFacets), ...(patch.facets ?? {}) }
        this.store.retag(id, coordinates, facets)
        const maturity = facets.maturity?.[0]?.value
        if (maturity && maturity !== old.maturity) this.store.update(id, { maturity: maturity as StoredEntry['maturity'] })
        this.store.change(id, 'retag', actor, { coordinates, facets }, { op: 'retag', id, coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity })
        return true
    }

    setPinned(id: string, pinned: boolean, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        this.store.update(id, { pinned, ...(pinned ? { tier: 'resident' as const } : {}) })
        this.store.change(id, pinned ? 'pin' : 'unpin', actor, null, { op: 'restore', id, status: old.status, pinned: old.pinned, tier: old.tier })
        return true
    }

    /** reason: why, in words. Kept with the change. */
    setStatus(id: string, status: 'active' | 'archived', actor = 'user', reason: string | null = null): boolean {
        const old = this.store.get(id)
        if (!old || old.status === status || old.status === 'superseded') return false
        this.store.update(id, { status, ...(status === 'active' ? { lastSeenAt: this.store.now() } : {}) })
        this.store.change(id, status === 'archived' ? 'archive' : 'activate', actor, { text: old.text, ...(reason ? { reason } : {}) }, { op: 'restore', id, status: old.status, tier: old.tier })
        return true
    }

    /** The user upgrades an experience to a principle (one of the 5 decisions). */
    promoteToPrinciple(id: string, actor = 'user'): boolean {
        const old = this.store.get(id)
        if (!old) return false
        const facets = { ...mergeTags(old.facets, old.shadowFacets), maturity: [{ value: 'principle', confidence: 1 }] }
        this.store.retag(id, old.coordinates, facets)
        this.store.update(id, { maturity: 'principle', status: 'active' })
        this.store.change(id, 'promote_principle', actor, { text: old.text }, { op: 'retag', id, coordinates: old.coordinates, facets: mergeTags(old.facets, old.shadowFacets), maturity: old.maturity })
        return true
    }

    /** The user settles a conflict: `keepId` stays active and supersedes the other; or both stay. Both stay too when the kept one holds for fewer than the other. */
    resolveConflict(keepId: string, a: string, b: string, actor = 'user'): boolean {
        const first = this.store.get(a)
        const second = this.store.get(b)
        if (!first || !second) return false
        this.store.removeEdge(a, b, 'conflicts')
        this.store.removeEdge(b, a, 'conflicts')
        const undo: UndoOp = { op: 'reconflict', a, b, aStatus: first.status, bStatus: second.status }
        if (keepId === 'both' || !(keepId === a ? holdsWherever(first, second) : holdsWherever(second, first))) {
            this.store.update(a, { status: 'active' })
            this.store.update(b, { status: 'active' })
            this.store.change(a, 'resolve_conflict', actor, { kept: 'both', other: b }, undo)
            return true
        }
        const dropId = keepId === a ? b : a
        this.store.update(keepId, { status: 'active' })
        this.store.update(dropId, { status: 'superseded', validTo: this.store.now() })
        this.store.addEdge(keepId, dropId, 'supersedes')
        this.store.change(keepId, 'resolve_conflict', actor, { kept: keepId, dropped: dropId }, undo)
        return true
    }

    /**
     * Rename a domain for display (the memory page edits it in place). `key` is the domain key or an alias.
     * Logged with an undo. Returns null when no such domain exists.
     */
    setDomainLabel(key: string, label: string, actor = 'user'): { key: string; label: string; aliases: string[] } | null {
        const rows = this.store.db.query("SELECT name, label, aliases FROM domains WHERE namespace = ? AND status != 'retired'").all(this.store.namespace) as Array<{ name: string; label: string | null; aliases: string }>
        let row = rows.find((item) => item.name === key) ?? rows.find((item) => (JSON.parse(item.aliases || '[]') as string[]).includes(key))
        if (!row) {
            // A key used in coordinates but never registered (e.g. a line opened with @domain:agent): register it now.
            if (!usedDomainKeys(this).includes(key)) return null
            const at = this.store.now()
            this.store.db.query("INSERT INTO domains (id, namespace, name, aliases, status, created_at, updated_at) VALUES (?, ?, ?, '[]', 'active', ?, ?)").run(`dom-${key}`, this.store.namespace, key, at, at)
            row = { name: key, label: null, aliases: '[]' }
        }
        const next = label.trim()
        this.store.db.query('UPDATE domains SET label = ?, updated_at = ? WHERE namespace = ? AND name = ?').run(next, this.store.now(), this.store.namespace, row.name)
        this.store.change(null, 'domain_label', actor, { name: row.name, from: row.label, to: next }, { op: 'domain_label', name: row.name, label: row.label })
        return { key: row.name, label: next, aliases: JSON.parse(row.aliases || '[]') as string[] }
    }

    /** Undo the newest undoable change of a memory (memoryUndo route). */
    undoLast(memoryId: string, actor = 'user'): boolean {
        return this.undoLastShowing(memoryId, actor) !== null
    }

    /**
     * Undo the newest change and return the id the page should show next: undoing an edit brings back
     * the previous version, so that id is returned; otherwise the same id. null = nothing to undo.
     */
    undoLastShowing(memoryId: string, actor = 'user'): string | null {
        const change = this.store.lastUndoable(memoryId)
        if (!change || !this.undo(change.id, actor)) return null
        return change.undo?.op === 'unsupersede' && change.undo.newId === memoryId ? change.undo.oldId : memoryId
    }

    /** Undo one change (from the morning report or the page). */
    undo(changeId: string, actor = 'user'): boolean {
        const change = this.store.getChange(changeId)
        if (!change || change.undoneAt || !change.undo) return false
        applyUndo(this.store, change.undo)
        this.store.markUndone(changeId)
        this.store.change(change.memoryId, 'undo', actor, { changeId, action: change.action })
        return true
    }

    changesSince(since: number): MemoryChange[] {
        return this.store.changesSince(since)
    }

    /** Embed active and candidate entries that have no vector yet (migrated rows, offline writes). Returns how many. */
    async backfillEmbeddings(batch = 64): Promise<number> {
        if (!this.embedder) return 0
        const rows = this.store.db.query("SELECT id, text FROM memory_entries WHERE namespace = ? AND embedding IS NULL AND status IN ('active','candidate') ORDER BY updated_at DESC LIMIT ?")
            .all(this.store.namespace, batch) as Array<{ id: string; text: string }>
        if (rows.length === 0) return 0
        const vectors = await this.embedder.embed(rows.map((row) => row.text))
        if (vectors.length === 0) return 0 // offline embedder: nothing to do
        rows.forEach((row, index) => { if (vectors[index]) this.store.setVector(row.id, vectors[index]!) })
        return rows.length
    }

    // ---- feedback ----

    /**
     * At delivery: which injected or found memories shaped the result. With `usedIds` the caller says it;
     * otherwise the judge is asked one yes/no per recalled memory (one request, JUDGED at most). A candidate used once is promoted.
     * What the agent looked up goes first: the rules every session starts with are 30 and more, and they would take all the
     * places. What nobody judged stays open (used IS NULL): it is not 「not used」.
     */
    async markUsed(lineId: string, input: { usedIds?: string[]; resultText?: string }): Promise<string[]> {
        const recalls = this.store.recallsOfLine(lineId), recalledIds = [...new Set(recalls.map((recall) => recall.memoryId))]
        let used: string[] = [], judged: string[] = []
        if (input.usedIds) {
            used = input.usedIds.filter((id) => recalledIds.includes(id))
            judged = recalledIds
        } else if (input.resultText && recalledIds.length > 0) {
            const found = new Set(recalls.filter((recall) => recall.mode !== 'inject').map((recall) => recall.memoryId)), open = new Set(recalls.filter((recall) => recall.used === null).map((recall) => recall.memoryId))
            // Of those looked up, first what no delivery judged yet. A stable sort: the rest keeps the order in which it was recalled.
            const rank = (id: string) => (found.has(id) ? 0 : 2) + (open.has(id) ? 0 : 1)
            const entries = this.store.getMany([...recalledIds].sort((a, b) => rank(a) - rank(b))).slice(0, JUDGED)
            const answers = await this.judge.ask(entries.map((entry) => ({
                id: entry.id, type: 'yes_no' as const, candidate: input.resultText!.slice(0, 4000),
                instructions: `\`candidate\` is the result an agent delivered. Did this memory visibly shape the result: «${entry.text}»?`
            })))
            used = answers.filter((answer) => (answer.probabilities.yes ?? 0) >= JUDGE.sure).map((answer) => answer.id)
            judged = answers.filter((answer) => answer.probabilities.yes !== undefined).map((answer) => answer.id)
        }
        const now = this.store.now()
        for (const id of judged) this.store.markRecallUsed(lineId, id, used.includes(id))
        for (const id of used) {
            const entry = this.store.get(id)
            if (!entry) continue
            // Two memories that contradict each other wait for the user, also when one of them was used.
            const promote = entry.status === 'candidate' && !this.store.edges(id).some((edge) => edge.kind === 'conflicts')
            this.store.update(id, { usedCount: entry.usedCount + 1, lastUsedAt: now, ...(promote ? { status: 'active' as const } : {}) })
            if (promote) this.store.change(id, 'promote_used', 'system:memory', { lineId, text: entry.text }, { op: 'restore', id, status: 'candidate' })
        }
        return used
    }

    /**
     * Apply the user's answer to one of the memory decision cards. Returns false when the card is not ours or the
     * choice is none of its options. Every change carries `actor` and an undo, so undoDecision can take it back.
     */
    applyDecision(source: string, choice: string, actor = 'user'): boolean {
        const [scope, kind, ...rest] = source.split(':')
        if (scope !== 'memory') return false
        if (kind === 'conflict' && rest.length === 2) {
            const [a, b] = rest as [string, string]
            if (choice === 'both') return this.resolveConflict('both', a, b, actor)
            const keep = choice.startsWith('keep:') ? choice.slice(5) : null
            return keep === a || keep === b ? this.resolveConflict(keep, a, b, actor) : false
        }
        if (kind === 'conflicts' && rest.length >= 2 && rest.length % 2 === 0) {
            const waiting = new Set(this.store.openConflicts().map((c) => pairKey(c.fromId, c.toRef)))
            // Settled in the meantime, on the memory page or by a newer version: nothing to do for that pair.
            const pairs = pairsOf(source).filter(([x, y]) => waiting.has(pairKey(x, y)))
            // Cards of single pairs, from 「一组一组定」 that was taken back: the pair is settled here.
            if (choice !== 'apart') for (const [x, y] of pairs) this.inbox.settle?.(`memory:conflict:${pairKey(x, y)}`)
            if (choice === 'new' || choice === 'both') return pairs.map(([x, y]) => this.resolveConflict(choice === 'new' ? x : 'both', x, y, actor)).every(Boolean)
            if (choice !== 'apart') return false
            for (const [x, y] of pairs) {
                const a = this.store.get(x), b = this.store.get(y)
                if (a && b) this.inbox.put(conflictDecision(a, b, this.writerOf(a.id)))
            }
            return true
        }
        if (kind === 'promote' && rest.length === 1) {
            if (choice === 'promote') return this.promoteToPrinciple(rest[0]!, actor)
            const entry = choice === 'keep' ? this.store.get(rest[0]!) : null
            if (!entry) return false
            this.store.update(entry.id, { support: 1 })
            this.store.change(entry.id, 'keep_experience', actor, { text: entry.text }, { op: 'restore', id: entry.id, status: entry.status, support: entry.support })
            return true
        }
        const status = choice === 'accept' ? 'active' : choice === 'drop' ? 'retired' : null
        if (kind === 'layer' && rest.length === 1) return status ? this.setRegistry('layer', rest[0]!, null, status, actor) : choice === 'later'
        if (kind === 'facet_value' && rest.length >= 2) return status ? this.setRegistry('facet_value', rest[0]!, rest.slice(1).join(':'), status, actor) : choice === 'later'
        return false
    }

    private setRegistry(table: 'layer' | 'facet_value', key: string, value: string | null, status: string, actor: string): boolean {
        const before = registryStatus(this.store, table, key, value)
        if (before === null) return false
        const undo: UndoOp = { op: 'registry', table, key, value, status: before }
        applyUndo(this.store, { ...undo, status })
        this.store.change(null, 'registry', actor, { table, key, value, status }, undo)
        return true
    }

    /**
     * Take back everything one decision changed, newest first. 'changed' = something was edited, merged or replaced
     * since, so putting the old state back would lose that; nothing is touched then.
     */
    undoDecision(actor: string): 'done' | 'changed' {
        const rows = this.store.db.query('SELECT id FROM memory_changes WHERE namespace = ? AND actor = ? AND undo IS NOT NULL AND undone_at IS NULL ORDER BY rowid DESC').all(this.store.namespace, actor) as Array<{ id: string }>
        const changes = rows.map((row) => this.store.getChange(row.id)!)
        if (!changes.every((change) => this.stillStands(change))) return 'changed'
        for (const change of changes) this.undo(change.id)
        return 'done'
    }

    /**
     * The user took an answer back: a memory that held because of it is a candidate again, one it put away is back, and one it replaced
     * holds again. Newest first; what was changed since stays.
     */
    undoAnswer(sourceRef: string): void {
        const rows = this.store.db.query("SELECT id FROM memory_changes WHERE namespace = ? AND action IN ('merge_promote','not_adopted','supersede') AND undo IS NOT NULL AND undone_at IS NULL AND json_extract(detail, '$.source') = ? ORDER BY rowid DESC").all(this.store.namespace, sourceRef) as { id: string }[]
        for (const change of rows.map((row) => this.store.getChange(row.id)!)) {
            const want = change.action === 'not_adopted' ? 'archived' : 'active'
            if (this.store.get(change.memoryId!)?.status === want) this.undo(change.id)
        }
    }

    private stillStands(change: MemoryChange): boolean {
        const status = (id: string) => this.store.get(id)?.status
        const op = change.undo!
        switch (op.op) {
            case 'reconflict': {
                const { kept, dropped } = change.detail as { kept: string; dropped?: string }
                return kept === 'both' ? status(op.a) === 'active' && status(op.b) === 'active' : status(kept) === 'active' && status(dropped!) === 'superseded'
            }
            case 'registry': return registryStatus(this.store, op.table, op.key, op.value) === (change.detail as { status: string }).status
            case 'retag': return status(op.id) === 'active' && this.store.get(op.id)!.maturity === 'principle'
            default: return !change.memoryId || status(change.memoryId) === 'active'
        }
    }
}

const NEWER_SINCE = 'memory.userNewer'
/** Two lessons or facts that agents wrote. A principle is a rule, whoever wrote it, and what is pinned was pinned by the user. */
const agentsOwn = (a: StoredEntry, b: StoredEntry) => [a, b].every((e) => !usersOwn(e) && e.maturity !== 'principle' && !e.pinned)
/** newerFrom: as sure as this before the user's own newer words replace the older ones without a question. askFrom: from this probability on that two memories exclude each other, the user is asked. Low: a doubt is a question. */
export const CONFLICTS = { askFrom: 0.4, newerFrom: 0.8, checkAtOnce: 5, onOneCard: 8, everyMs: 7 * 24 * 3600_000 } as const

/** memory:conflicts:<new>:<old>:<new>:<old>… */
export function pairsOf(source: string): [string, string][] {
    const ids = source.slice(CONFLICTS_KEY.length + 1).split(':')
    return Array.from({ length: Math.floor(ids.length / 2) }, (_, i) => [ids[2 * i]!, ids[2 * i + 1]!])
}

export function exclusiveQuestion(newer: string, older: string): JudgeQuestion {
    return {
        id: 'exclusive', type: 'choice', candidate: `NEW: ${newer}\nOLD: ${older}`,
        instructions: '`candidate` holds two notes from the long-term memory of one developer and the AI agents that work for them. An agent will read both. Can both stand side by side?',
        options: {
            excludes: { covers: 'No. They say opposite things about the same matter in the same situation: an order against the opposite order, or a fact against the opposite fact. Who follows one breaks the other, and the words do not tell when each holds.' },
            scoped: { covers: 'Yes. One is an exception, a special case, a later stage, or for one project, page, product or person, while the other is the general rule. The words tell when each holds.' },
            different: { covers: 'Yes. They are about different matters, or about different sides of one matter. Who follows one can follow the other too.' }
        }
    }
}

function registryStatus(store: MemoryV2Store, table: 'layer' | 'facet_value', key: string, value: string | null): string | null {
    const row = table === 'layer'
        ? store.db.query('SELECT status FROM address_layers WHERE key = ?').get(key)
        : store.db.query('SELECT status FROM facet_values WHERE facet_key = ? AND value = ?').get(key, value)
    return (row as { status: string } | null)?.status ?? null
}

export function applyUndo(store: MemoryV2Store, op: UndoOp): void {
    switch (op.op) {
        case 'archive':
            store.update(op.id, { status: 'archived' })
            return
        case 'restore':
            store.update(op.id, {
                status: op.status,
                ...(op.tier ? { tier: op.tier } : {}),
                ...(op.pinned !== undefined ? { pinned: op.pinned } : {}),
                ...(op.support !== undefined ? { support: op.support } : {}),
                ...(op.validTo !== undefined ? { validTo: op.validTo } : {}),
                ...(op.sourceRefs ? { sourceRefs: op.sourceRefs } : {})
            })
            return
        case 'unsupersede':
            store.update(op.newId, { status: 'archived' })
            store.update(op.oldId, { status: op.oldStatus === 'superseded' ? 'active' : op.oldStatus, validTo: null })
            store.removeEdge(op.newId, op.oldId, 'supersedes')
            return
        case 'retag':
            store.retag(op.id, op.coordinates, op.facets)
            store.update(op.id, { maturity: op.maturity })
            return
        case 'unmerge':
            store.update(op.id, { support: op.support, sourceRefs: op.sourceRefs })
            store.update(op.mergedId, { status: 'active', validTo: null })
            store.removeEdge(op.id, op.mergedId, 'supersedes')
            return
        case 'domain_label':
            store.db.query('UPDATE domains SET label = ?, updated_at = ? WHERE namespace = ? AND name = ?').run(op.label, store.now(), store.namespace, op.name)
            return
        case 'registry':
            if (op.table === 'layer') store.db.query('UPDATE address_layers SET status = ? WHERE key = ?').run(op.status, op.key)
            else store.db.query('UPDATE facet_values SET status = ? WHERE facet_key = ? AND value = ?').run(op.status, op.key, op.value)
            return
        case 'reconflict':
            store.update(op.a, { status: op.aStatus, validTo: null })
            store.update(op.b, { status: op.bStatus, validTo: null })
            store.removeEdge(op.a, op.b, 'supersedes')
            store.removeEdge(op.b, op.a, 'supersedes')
            store.addEdge(op.a, op.b, 'conflicts')
            return
    }
}

export function promoteDecision(entry: StoredEntry): InboxPut {
    return {
        kind: 'decision', title: '这条经验要升为原则吗？', lineId: null, employeeId: entry.coordinates.employee ?? null,
        dedupeKey: `memory:promote:${entry.id}`,
        payload: {
            question: `${entry.text}\n（被提到 ${entry.support} 次，被用上 ${entry.usedCount} 次）`,
            options: [{ id: 'promote', label: '升为原则', recommended: true }, { id: 'keep', label: '保持经验' }],
            source: `memory:promote:${entry.id}`
        }
    }
}

export function newLayerDecision(layer: { key: string; label: string; parent: string | null }): InboxPut {
    return {
        kind: 'decision', title: `新地址层「${layer.label}」试用中，转正吗？`, lineId: null, employeeId: null,
        dedupeKey: `memory:layer:${layer.key}`,
        payload: {
            question: `地址层 ${layer.key}（${layer.label}），上一层是 ${layer.parent ?? '无'}。转正后开工注入会按它分块。`,
            options: [{ id: 'accept', label: '转正' }, { id: 'drop', label: '丢弃' }, { id: 'later', label: '再试用一阵' }],
            source: `memory:layer:${layer.key}`
        }
    }
}

export function facetValueDecision(facet: string, value: FacetRow['values'][number]): InboxPut {
    return {
        kind: 'decision', title: `新分面值「${value.label}」试用中，转正吗？`, lineId: null, employeeId: null,
        dedupeKey: `memory:facet_value:${facet}:${value.value}`,
        payload: {
            question: `${facet}:${value.value} — ${value.covers}（已命中 ${value.hits} 条）`,
            options: [{ id: 'accept', label: '转正', recommended: value.hits >= 5 }, { id: 'drop', label: '丢弃' }, { id: 'later', label: '再试用一阵' }],
            source: `memory:facet_value:${facet}:${value.value}`
        }
    }
}

export function parseScope(scope: string): CoordinateSet {
    const coords: CoordinateSet = {}
    for (const part of scope.split(',')) {
        const m = /^@([a-z][a-z0-9_]{0,31}):(.+)$/.exec(part.trim())
        if (m) coords[m[1]!] = m[2]!
    }
    return coords
}

function depth(coords: CoordinateSet, order: Map<string, number>): number {
    return Math.max(-1, ...Object.keys(coords).map((key) => order.get(key) ?? 99)) * 100 + Object.keys(coords).length
}
