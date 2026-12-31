import type { Ask, Handover, HeldAsk, ItemAsk, ItemGroup, MemoryStages, Overview, Plan, PlanGroup, PlanPart } from '@matemind/protocol/v2'
import type { Attachment } from './model'

/** The item a question belongs to, also when a helper under it asked. The hub sends it beside the contract. */
export const itemOfAsk = (a: Ask): string | null => (a as { itemId?: string }).itemId ?? a.lineId
/** It waits for the user now: not answered, not closed, not put off. */
export const isAsked = (a: ItemAsk): boolean => a.answer === null && !a.snoozedUntil
export type { Ask, Handover, HeldAsk, ItemAsk, ItemGroup, MemoryStages, Overview, Plan, PlanGroup, PlanPart }
/** note: what the user should know about it (已经建好，员工还暂停着). merged: the rule was there before, so 撤回 must not touch it. messageId: the words went into an item that was open before; 撤回 takes these words back. */
/** pinned: a time = pinned since then, so 撤回 puts it back in its old place. */
export type ItemMarks = { pinned?: boolean | number; archived?: boolean; snoozedUntil?: number | null; /** 知道了, up to this time. null = not read. */ seen?: number | null }
/** What the user does with questions other than answer them. open: takes either back. */
export type AskMark = { op: 'close' } | { op: 'later'; until: number } | { op: 'open' }
/** Why a question is not there any more: who changed what and when. said: what the user answered to the same question in another report. */
export type Lost = { why: string; said?: string }
/** open: it is still asked (it went into another one, or this list is old). lost: with gone, and with closed when it went by itself. */
export type AskFate = { id: string; state: 'open' | 'answered' | 'closed' | 'later' | 'gone'; answer?: string; lost?: Lost }
/** The questions the mark had nothing to do for. gone: not there any more; why: who changed what and when, '' = not known. decided: answered meanwhile, the answer stands. */
export type Marked = { gone: { id: string; why: string }[]; decided: string[] }
export type StartedPart = { partId: string; lineId: string | null; memoryId: string | null; note?: string; merged?: boolean; messageId?: string }
export type FailedPart = { partId: string; message: string }
/** Some parts may start and others not. When none starts, runPlan rejects. */
/** groups: the things it made out of several parts. */
export type PlanRun = { started: StartedPart[]; failed: FailedPart[]; groups?: ItemGroup[] }
/** remove, dissolve: only the tie goes. close: its items close too. summarize: 主管 sums it up now, or once more. */
export type GroupChange = { op: 'rename'; title: string } | { op: 'add' | 'remove'; lineIds: string[] } | { op: 'dissolve' | 'close' | 'summarize' }

/** 要你定的、拆单分派、交班、记忆的阶段. Implemented by hub.ts and deskMock.ts. requestId: the same id = the same operation, tried again. */
export interface DeskSource {
    asks(): Promise<Ask[]>
    /** Every question of one item, and of these reports; answered ones and those of the old system too. */
    asksOfItem(itemId: string, reports: string[]): Promise<ItemAsk[]>
    /** 置顶 and 挂起 of items. archived: only false, to let go of a mark from when there was 归档. */
    markItems(ids: string[], mark: ItemMarks): Promise<void>
    /** An option, the user's own words, or both. stillOpen: the words were kept, but the question still needs an option. asked: they only asked, and went to the employee. decided: they are meant as a decision all the same. */
    answerAsk(id: string, answer: { optionId?: string; note?: string; decided?: true }, requestId?: string): Promise<{ stillOpen?: true; asked?: true } | void>
    reopenAsk(id: string): Promise<void>
    /** What became of questions a page still shows and asks() has no more. */
    askStates(ids: string[]): Promise<AskFate[]>
    /** 先放着: not in asks() until their time. */
    asksLater(): Promise<Ask[]>
    /** One question or all of a report, in one go. It wakes nobody. A question that needs nothing any more is no failure: see Marked. */
    markAsks(ids: string[], mark: AskMark, requestId?: string): Promise<Marked>
    /** 以后别问我. Returns the rule that was kept. */
    muteAsk(id: string, requestId?: string): Promise<{ memoryId: string; rule: string }>
    /** Nothing starts here: it only says who would do what. employeeId = the user named someone. */
    plan(text: string, employeeId: string | null): Promise<Plan>
    /** groups: which of these parts are one thing. */
    runPlan(parts: PlanPart[], attachments: Attachment[], requestId?: string, groups?: PlanGroup[]): Promise<PlanRun>
    /** Items that are one thing together. null = this hub cannot do that yet. Every item says which one it is in (Item.group). */
    groups(): Promise<ItemGroup[] | null>
    /** summaryLineId: the summary it had before 拆开. Refused (conflict) when one of them is in another one already. */
    createGroup(title: string, itemIds: string[], requestId?: string, summaryLineId?: string): Promise<ItemGroup>
    /** null = it is gone: taken apart, or only one item was left. */
    updateGroup(id: string, change: GroupChange, requestId?: string): Promise<ItemGroup | null>
    handover(): Promise<Handover | null>
    memoryStages(): Promise<MemoryStages>
    /** 任务总览. What each number counts: OverviewSchema. */
    overview(): Promise<Overview>
}
