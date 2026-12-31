/**
 * The user's desk: what they must decide (asks), one sentence or many turned into work (plan),
 * the morning handover, and the life of a memory. HTTP contract for the v2 pages.
 * Decided in the Matemind PRD, second version.
 */
import { z } from 'zod'

import { GoneAskSchema, SaidBeforeSchema } from './core'
import { RunWithSchema } from './line'

/** The user's own words in answer to a decision go to the employee whole: long enough for a plan, not a pasted file. */
export const ANSWER_NOTE_MAX = 4000

const Ok = z.object({ ok: z.literal(true) })

/** Things the user always decides alone. Never answered by a rule, a deadline or 「以后别问我」. */
export const ASK_LOCKS = ['money', 'publish', 'delete', 'access'] as const

/** One question to the user. From ask_user (inbox) or from a ```decide block in a delivered report. */
export const AskSchema = z.object({
    id: z.string(), // 'inbox:<inboxItemId>' or 'report:<reportId>:<hash of question and options>'. Opaque: never build one
    question: z.string(),
    why: z.string().nullable(), // why the recommended option, one or two sentences
    options: z.array(z.object({
        id: z.string(), label: z.string(), recommended: z.boolean(),
        /** What it is good for and what it costs, in the words of its employee. name: the label without that remark. */
        note: z.string().optional(), name: z.string().optional(),
    })),
    /** What it is about and why it is asked, from the report or from ask_user (desk/card.ts). '' = nothing stands there. Absent = an older hub, or a card of the memory: then `why` says it. */
    background: z.string().optional(),
    /** All of it, word for word, when `background` is only a part: two sentences the user can read, and every one a yes depends on. */
    detail: z.string().optional(),
    /** Pictures of the report the question is about. src: as the report has it, 「asset://<id>」. */
    pictures: z.array(z.object({ src: z.string(), alt: z.string() })).optional(),
    employeeId: z.string().nullable(),
    lineId: z.string().nullable(),
    reportId: z.string().nullable(),
    title: z.string(), // the item or the report it belongs to
    lock: z.enum(ASK_LOCKS).nullable(),
    createdAt: z.number().int(),
    /** 可能过时: a newer report of the same employee asks something alike. Only said, nothing is decided by it. */
    maybeOld: z.object({ reportId: z.string(), title: z.string() }).optional(),
    /** Older reports that asked the same. Their question went into this one: whatever happens to it holds for them. */
    older: z.array(z.object({ id: z.string(), reportId: z.string(), title: z.string() })).optional(),
    /** The user answered the same question in another report of this item. Only said: this one is still open. */
    said: SaidBeforeSchema.optional(),
    /** The user said something in its item after it was asked, and it is still open. Only said. */
    replied: z.object({ at: z.number().int() }).optional(),
    /** Its employee read an answer in those words: this option is picked beforehand, one press decides. quote: the words, as the user wrote them. */
    guess: z.object({ optionId: z.string(), quote: z.string(), at: z.number().int() }).optional(),
    snoozedUntil: z.number().int().optional(), // only in askList.later and askOfItem: put off, so it is not asked now
})
export type Ask = z.infer<typeof AskSchema>

/** Why a question a page still shows is not in askList any more. answer: in words, with answered. gone: with gone. */
export const AskStateSchema = z.object({ id: z.string(), state: z.enum(['open', 'answered', 'closed', 'later', 'gone']), answer: z.string().optional(), gone: GoneAskSchema.optional() })
export type AskState = z.infer<typeof AskStateSchema>

/** A question of one item or one report, open or not. Also those of reports that came from the old system, which are not in askList. */
export const ItemAskSchema = AskSchema.extend({
    answer: z.string().nullable(), // what the user chose, in words. null = open
    old: z.boolean(), // from a report of the old system: the user may have settled it there
})
export type ItemAsk = z.infer<typeof ItemAskSchema>

/** The longest name of an item. */
export const ITEM_TITLE_MAX = 200
/** 挂起 with no end: the user takes it back out themself. */
export const SNOOZE_FOREVER = Date.UTC(9999, 0, 1)
/** What the user did with an item on their own list. It never touches the work: a closed or paused item is a state of its line. */
export const ItemMarkSchema = z.object({
    lineId: z.string(), pinnedAt: z.number().int().nullable(), archivedAt: z.number().int().nullable(),
    snoozedUntil: z.number().int().nullable(), // 挂起: off the list until this time, then back on it by itself. Stays set after that time, so the list can say that it came back
    seenAt: z.number().int().optional(), // 知道了: what it gave up to this time is read. Something newer brings it back
})
export type ItemMark = z.infer<typeof ItemMarkSchema>

/** A question an employee did not bring to the user, and why it did not have to. */
export const HeldAskSchema = z.object({
    id: z.string(),
    question: z.string(),
    how: z.string(), // what it did instead, in one line
    reason: z.enum(['found', 'ruled', 'undoable']), // looked it up · the user ruled on it before · can be undone, so it went ahead
    employeeId: z.string().nullable(),
    at: z.number().int(),
})
export type HeldAsk = z.infer<typeof HeldAskSchema>

/**
 * do: work for one employee (points = the small things in it). rule: 「以后都…」, kept as a memory.
 * question: 小哈 answers. ack: praise or small talk, nothing to do.
 */
export const PlanPartSchema = z.object({
    id: z.string(),
    kind: z.enum(['do', 'rule', 'question', 'ack']),
    title: z.string(),
    points: z.array(z.string()),
    employeeId: z.string().nullable(),
    reason: z.string(), // why this employee, in one short line
    lineId: z.string().nullable(), // continues this item instead of opening a new one
    lineTitle: z.string().optional(), // what that item is called, short enough to say. Only with a lineId
    segments: z.array(z.number().int()), // which sentences it came from
    /** Older items that may matter for this one. Only shown: nothing of them goes along until the user picks one. */
    related: z.array(z.object({ lineId: z.string(), title: z.string() })).optional(),
    /** Items of `related` the user picked: their conclusion goes along at the start. */
    carry: z.array(z.string()).optional(),
    /** what it runs with, from the words (「用 Opus，多想一会」) or picked on the page. */
    with: RunWithSchema.optional(),
    /**
     * a finished item of the last 30 days that the words seem to go on with. The user is asked, it is
     * never taken by itself. To go on with it: lineId = past.lineId, employeeId = past.employeeId; composeRun reopens it.
     */
    past: z.object({ lineId: z.string(), title: z.string(), employeeId: z.string(), closedAt: z.number().int() }).optional(),
})
export type PlanPart = z.infer<typeof PlanPartSchema>
/** Parts of one goal, for different employees. They become one group of items; each is told of the other half at its start. */
export const PlanGroupSchema = z.object({ title: z.string().min(1).max(200), partIds: z.array(z.string()).min(2) })
export type PlanGroup = z.infer<typeof PlanGroupSchema>
export const PlanSchema = z.object({ segments: z.array(z.string()), parts: z.array(PlanPartSchema), groups: z.array(PlanGroupSchema).optional(), /** The message was not cut: one thing for one employee, all of it. Absent = it was read as several, MATEMIND_V2_SPLIT_WORK=1. */ whole: z.literal(true).optional() })

/**
 * 父事项: a group of items that belong to one goal. It is no line: it starts nothing, and pause, machine and owner stay with
 * the items. An item is in one group at most. Its state is read from its members.
 */
export const ItemGroupSchema = z.object({
    id: z.string(),
    title: z.string(),
    lineIds: z.array(z.string()), // without the summary, in the order they were added
    summaryLineId: z.string().nullable(), // the item in which 主管 sums it up, once all members handed in
    createdAt: z.number().int(),
    closedAt: z.number().int().nullable(),
    /** the members whose part is there (over, handed in, or answered and quiet). All of them = it is summed up. */
    inLineIds: z.array(z.string()).optional(),
})
export type ItemGroup = z.infer<typeof ItemGroupSchema>
/**
 * What Matemind adds under the user's words when it hands an item out: the group, the other half, what an older item came to.
 * The page cuts it off the user's words and says in one line that it went along.
 */
export const BACKGROUND_MARK = '\n\n【背景】\n'
export type Plan = z.infer<typeof PlanSchema>

export const HandoverSchema = z.object({
    id: z.string(), // the day, YYYY-MM-DD
    at: z.number().int(),
    lead: z.string(), // two or three sentences, the result first
    done: z.number().int(),
    unfinished: z.number().int(),
    costUsd: z.number().nullable(), // null = not measured; never an estimate
    items: z.array(z.object({ lineId: z.string().nullable(), reportId: z.string().nullable(), title: z.string(), note: z.string(), employeeId: z.string().nullable(), state: z.enum(['done', 'stuck', 'wait']), /** So many runs of one schedule in one line, when more than one. */ runs: z.number().int().optional() })),
    held: z.array(HeldAskSchema),
    redone: z.array(z.object({ employeeId: z.string().nullable(), text: z.string() })),
})
export type Handover = z.infer<typeof HandoverSchema>

/** 候选 → 生效 → 停用, and what the nightly pass changed. */
export const MemoryStagesSchema = z.object({
    candidate: z.number().int(),
    active: z.number().int(),
    stopped: z.number().int(), // superseded + archived
    nightly: z.array(z.object({ id: z.string(), memoryId: z.string().nullable(), kind: z.enum(['new', 'merged', 'promoted', 'replaced', 'expired']), text: z.string(), note: z.string(), at: z.number().int(), undoable: z.boolean() })),
})
export type MemoryStages = z.infer<typeof MemoryStagesSchema>

/**
 * 任务总览: how the whole team stands, read in one call. Every number is a count of rows, none is an estimate.
 *   asks       things to decide, as on 收件箱: a report with several questions is one
 *   running    items in 在做 (ItemStandingSchema). An item is what 事项 lists; what an employee sent out by itself is not one (ItemSummarySchema.helper), and counts only in stuck and given, when it needs the user and no item stands for it
 *   held       items handed over and not finished that a hold stops, their own or one above them
 *   noted      items only written down or moved over: nobody was given them yet. 事项 calls them 先记下
 *   stuck      items in 卡住了, and open alerts (HANG_RULES) of dialogues of employees and of items that never started. An item that also asks is in asks only
 *   given      items in 交给你看的. Absent = none
 *   delivered  things handed over (deliveries, status ok) in the 7 days, by the time they were handed over
 *   added      items by the day they were opened
 * Up to movedAt the rows come from the old system. Its deliveries all came over; of its items only the
 * unfinished ones did, so `added` is too low on those days. It cannot be counted from what is here.
 */
export const OverviewSchema = z.object({
    at: z.number().int(),
    movedAt: z.number().int().nullable(), // time of the last row that came from the old system; null = nothing did
    oldest: z.object({ id: z.string(), question: z.string(), employeeId: z.string().nullable(), createdAt: z.number().int() }).nullable(), // the ask that waits longest
    days: z.array(z.object({ start: z.number().int(), added: z.number().int(), delivered: z.number().int() })), // 7 local days, today last
    // Only who has something to count. null = nobody was named
    employees: z.array(z.object({ employeeId: z.string().nullable(), asks: z.number().int(), running: z.number().int(), held: z.number().int(), noted: z.number().int(), stuck: z.number().int(), given: z.number().int().optional(), delivered: z.number().int(), memories: z.number().int(), lastAt: z.number().int().nullable() })),
})
export type Overview = z.infer<typeof OverviewSchema>

export const DESK_ROUTES = {
    askList: { method: 'GET', path: '/asks', response: z.object({ items: z.array(AskSchema), /** 先放着: they come back into items by themselves. */ later: z.array(AskSchema).optional() }) },
    // For a page that still shows questions which left the list: what became of each. ids, comma separated
    askStates: { method: 'GET', path: '/asks/state', query: z.object({ ids: z.string().min(1).max(20_000) }), response: z.object({ items: z.array(AskStateSchema) }) },
    // The user takes back words no session has read yet. Refused with invalid_transition when one has
    // requestId makes a repeat return the stored result (absent: take-back:<id>)
    messageTakeBack: { method: 'POST', path: '/messages/:id/take-back', body: z.object({ requestId: z.string().min(1).max(200).optional() }).default({}), response: Ok },
    // Questions of the reports an item handed over, and of `reports` (ids, comma separated). Oldest report first
    askOfItem: { method: 'GET', path: '/items/:lineId/asks', query: z.object({ reports: z.string().max(4000).optional() }), response: z.object({ items: z.array(ItemAskSchema) }) },
    itemMarks: { method: 'GET', path: '/item-marks', response: z.object({ items: z.array(ItemMarkSchema) }) },
    // pinned: a time = pinned since then. 撤回 of 取消置顶 sends the old time, so the thing comes back to its old place.
    itemMark: { method: 'POST', path: '/item-marks', body: z.object({ lineIds: z.array(z.string().min(1)).min(1).max(500), pinned: z.union([z.boolean(), z.number().int().positive()]).optional(), archived: z.boolean().optional(), snoozedUntil: z.number().int().positive().nullable().optional(), /** 知道了, up to this time (standing.resultAt). null = not read. */ seen: z.number().int().nonnegative().nullable().optional() }), response: z.object({ items: z.array(ItemMarkSchema) }) },
    // optionId, or a note in the user's own words, or both. The answer goes to the line that asked
    askAnswer: { method: 'POST', path: '/asks/:id/answer', body: z.object({ optionId: z.string().optional(), /** at most ANSWER_NOTE_MAX characters; the whole of it goes to the employee. */ note: z.string().max(ANSWER_NOTE_MAX).optional(), /** The user said that these words decide, although they read like a question. */ decided: z.literal(true).optional(), requestId: z.string().min(1) }), response: z.object({
        ok: z.literal(true),
        // A memory card answered in words only: kept as a note, and the question is still open
        stillOpen: z.literal(true).optional(),
        // The words ask and decide nothing (asksBack.ts): they went to the employee as a question, and this one is still open. With stillOpen
        asked: z.literal(true).optional(),
    }) },
    askReopen: { method: 'POST', path: '/asks/:id/reopen', body: z.object({ requestId: z.string().min(1) }), response: Ok },
    // What the user does with questions other than answer them, one or all of a report. It wakes nobody.
    //   close  不用定了: no answer. Its employee reads that with the next thing it gets
    //   later  先放着 until `until`
    //   open   back on the list, from close, from later, or out of the newer question it went into
    // changed: those it did something to. It never fails over a question that needs nothing any more:
    // gone: not there any more, its employee took it out of the report. Counts as put away; nothing is written, so it is asked again when it comes back
    // decided: answered meanwhile (close and later). The answer stands
    askMark: { method: 'POST', path: '/ask-marks', body: z.intersection(z.object({ ids: z.array(z.string().min(1)).min(1).max(200), requestId: z.string().min(1) }), z.discriminatedUnion('op', [
        z.object({ op: z.literal('close') }),
        z.object({ op: z.literal('later'), until: z.number().int().positive() }),
        z.object({ op: z.literal('open') }),
    ])), response: z.object({ ok: z.literal(true), changed: z.array(z.string()), gone: z.array(GoneAskSchema).optional(), decided: z.array(z.string()).optional() }) },
    // 以后别问我: takes the recommended option now and keeps a rule for this employee. Refused when lock is set
    askMute: { method: 'POST', path: '/asks/:id/mute', body: z.object({ requestId: z.string().min(1) }), response: z.object({ ok: z.literal(true), memoryId: z.string(), rule: z.string() }) },
    askHeld: { method: 'GET', path: '/asks/held', query: z.object({ since: z.coerce.number().int().optional() }), response: z.object({ items: z.array(HeldAskSchema) }) },
    composePlan: { method: 'POST', path: '/compose/plan', body: z.object({ text: z.string().min(1).max(20_000), employeeId: z.string().nullable().default(null) }), response: PlanSchema },
    // Starts the plan as the user left it. Nothing starts before this call
    composeRun: { method: 'POST', path: '/compose/run', body: z.object({ parts: z.array(PlanPartSchema).min(1), groups: z.array(PlanGroupSchema).default([]), attachmentIds: z.array(z.string()).default([]), requestId: z.string().min(1) }), response: z.object({
        ok: z.literal(true),
        // note: what the user should know about this one, e.g. 已经建好，员工还暂停着，放开后开工. Absent = it just runs
        // merged: the rule went into one the user already had, and memoryId is that old one. 撤回 must not stop it
        // messageId: the words went into an item that was open before. 撤回 takes back these words and leaves the item
        started: z.array(z.object({ partId: z.string(), lineId: z.string().nullable(), memoryId: z.string().nullable(), note: z.string().optional(), merged: z.boolean().optional(), messageId: z.string().optional() })),
        // Parts that did not start, when others did. All of them failed = a Refusal instead
        failed: z.array(z.object({ partId: z.string(), message: z.string() })).optional(),
        groups: z.array(ItemGroupSchema).optional(), // made by this start
    }) },
    // 父事项. Open ones, and those closed in the last 30 days
    groupList: { method: 'GET', path: '/item-groups', response: z.object({ items: z.array(ItemGroupSchema) }) },
    // The user joins items that are there already. Refused (conflict) when one is in another group
    groupCreate: { method: 'POST', path: '/item-groups', body: z.object({ title: z.string().min(1).max(200), lineIds: z.array(z.string()).min(2), /** 撤回 of 拆开: the summary it had. */ summaryLineId: z.string().optional(), requestId: z.string().min(1) }), response: z.object({ ok: z.literal(true), group: ItemGroupSchema }) },
    // remove, dissolve: the items stay as they are, only the tie goes. close: closes the members and the summary too. summarize: 主管 writes the
    // summary now, also when not all are in, or once more. group null = it is gone (dissolved, or one member was left)
    groupUpdate: { method: 'POST', path: '/item-groups/:id', body: z.intersection(z.object({ requestId: z.string().min(1) }), z.discriminatedUnion('op', [
        z.object({ op: z.literal('rename'), title: z.string().min(1).max(200) }),
        z.object({ op: z.literal('add'), lineIds: z.array(z.string()).min(1) }),
        z.object({ op: z.literal('remove'), lineIds: z.array(z.string()).min(1) }),
        z.object({ op: z.literal('dissolve') }),
        z.object({ op: z.literal('close') }),
        z.object({ op: z.literal('summarize') }),
    ])), response: z.object({ ok: z.literal(true), group: ItemGroupSchema.nullable() }) },
    handoverGet: { method: 'GET', path: '/handover', response: z.object({ handover: HandoverSchema.nullable() }) },
    memoryStages: { method: 'GET', path: '/memory/stages', response: MemoryStagesSchema },
    overviewGet: { method: 'GET', path: '/overview', response: OverviewSchema },
} as const
