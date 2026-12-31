import type { EmployeePlugin, RunWith } from '@matemind/protocol/v2'
import type {
    Attachment,
    Conversation,
    Danger, NotAsked,
    DispatchInput,
    DispatchResult,
    Employee,
    EmployeeConfig, EmployeeSetup,
    EmployeeDetail,
    GalleryCell,
    HomeData,
    StaffChange,
    IdentityFile,
    Leaving, LeavingWork, NewEmployee, StaffMachine,
    Item,
    ItemDetail,
    MeOverview,
    MemoryEntry,
    MemoryPatch,
    MemoryOverview,
    MemorySearchResult,
    RecentEvent,
    Report,
    Runtime,
    Schedule,
    ScheduleChange,
    ScheduleDraft,
    ScheduleOverview,
    ScheduleRun,
    ScheduleWas,
    SettingsData,
} from './model'
import type { DeskSource, Lost } from './desk'

/**
 * Everything the v2 pages read and write. Two implementations:
 * - mock: in-memory demo data, so every page and flow works without a hub.
 * - hub: the v2 hub HTTP API.
 * Pages never call fetch themselves.
 * requestId: the same id = the same operation, tried again (hooks.ts useWrite keeps it until it succeeds).
 */
export type MemoryFilter = { scope?: string; facet?: string; archived?: boolean; /** 候选 / 生效 / 停用. Default 生效. */ stage?: 'candidate' | 'active' | 'stopped'; /** false = only looking for something to open: the hub does not count the hits as used. */ track?: false }

export interface DataSource extends DeskSource {
    readonly kind: 'mock' | 'hub'

    home(): Promise<HomeData>
    items(): Promise<{ summary: string; items: Item[]; doneCount: number }>
    /** The ones that are not over: what 收件箱 shows, without the long list of what is done. */
    openItems(): Promise<Item[]>
    item(id: string): Promise<ItemDetail>
    employees(): Promise<Employee[]>
    employee(id: string): Promise<EmployeeDetail>
    conversation(id: string): Promise<Conversation>
    /** Reads the next older part of a dialogue (Conversation.earlier). conversation() has it from then on. */
    earlier(id: string): Promise<void>
    /** Which of these reports (ids or share tokens) are here. Each once, newest first, with the names it was asked by. */
    reportsHere(refs: string[]): Promise<{ id: string; title: string; when: string; at: number; refs: string[] }[]>
    /** A file that went with a message, by its address (Turn.files). */
    attachment(url: string): Promise<Blob>
    report(id: string): Promise<Report>
    /** A picture or a file of a report, read with the user's login (a private report has no public address). */
    reportAsset(reportId: string, assetId: string): Promise<Blob>
    gallery(): Promise<GalleryCell[]>
    schedules(): Promise<ScheduleOverview>
    memory(): Promise<MemoryOverview>
    /** filter.scope: a coordinate set (「@user:default,@domain:acme」); filter.facet: 「key:value」; archived: deleted ones. */
    memorySearch(query: string, filter?: MemoryFilter): Promise<MemorySearchResult>
    memoryEntry(id: string): Promise<MemoryEntry>
    runtime(): Promise<Runtime>
    /** The item a Matemind session works on or worked on last. Null: none that is known. */
    itemOfSession(sessionId: string): Promise<string | null>
    /** The newest events, newest first (at most `limit`). */
    recentEvents(limit?: number): Promise<RecentEvent[]>
    me(): Promise<MeOverview>
    settings(): Promise<SettingsData>

    /** Give the team a thing to do. Opens an item and a conversation. */
    dispatch(input: DispatchInput, requestId?: string): Promise<DispatchResult>
    /** Write a thing down only. Nothing starts. */
    note(title: string, requestId?: string): Promise<Item>
    /** Reply in a conversation. One that is over opens again. When it cannot, the words open a new item, and the answer is the id of that item. */
    reply(conversationId: string, text: string, attachments: Attachment[], requestId?: string): Promise<string | void>
    /** Takes back words that wait (Turn.waiting). Refused when they were read in the meantime. */
    takeBackMessage(id: string): Promise<void>
    /** Upload files. They are filed as material. */
    upload(files: File[]): Promise<Attachment[]>
    /** Answer a decision anywhere (inbox, item, conversation, report, memory). */
    decide(decisionId: string, optionId: string): Promise<void>
    undoDecision(decisionId: string): Promise<void>
    /** 操作记录: 危险命令 that were run and what was done on the user's word, newest first, also those put away and those of closed items. itemId: of this item and its helpers only. */
    dangers(itemId?: string): Promise<Danger[]>
    /** Questions of this item that did not come to the user, newest first, with the reason. */
    notAsked(itemId: string): Promise<NotAsked[]>
    /** 知道了: take a system issue out of the inbox. undoDecision(id) puts it back. */
    dismissInbox(id: string): Promise<void>
    closeItem(itemId: string): Promise<void>
    /** A thing that is over goes on in its own dialogue. Nothing starts by it: the next words do. */
    reopenItem(itemId: string, requestId?: string): Promise<void>
    /** Undo of 记下: the thing is gone, not closed. Refused when something was done with it since. */
    discardNote(itemId: string): Promise<void>
    /** Undo of handing an item over: back to its owner before. hold: what it stood still for before (draft, migrated); null = it was handed over already, so it goes on as it was. */
    takeBackItem(itemId: string, employeeId: string | null, hold: string | null): Promise<void>
    /** Pause or resume an item and everything under it. until: it goes on by itself at that time. */
    /** 停下: breaks off what he does now. He goes on with the next words. */
    stopWork(lineId: string): Promise<void>
    /** 放开它: his session hangs and a stop does not reach it. It ends, and a new one takes the conversation up. */
    releaseWork(lineId: string): Promise<void>
    pauseItem(itemId: string, paused: boolean, until?: number): Promise<void>
    /** The stop that belongs to 挂起: on until that time (or with no end), or off. Other reasons to stand still stay. */
    snoozeWork(itemId: string, until: number | null | undefined): Promise<void>
    renameItem(itemId: string, title: string): Promise<void>
    /** The models to pick from by id, and what work without a choice runs on now. */
    modelList(): Promise<{ items: { id: string; old?: boolean }[]; default: string | null; /** Which machines have Codex and Gemini. */ machines?: Record<string, string[]> }>
    /** null = as its employee is set. Work that runs is not broken off: the next words of the user start with it. */
    setRun(itemId: string, w: RunWith): Promise<void>
    /** Change text, address, facets or pin in one call. Returns the new version (it may have a new id). */
    editMemory(id: string, patch: MemoryPatch): Promise<MemoryEntry>
    revertMemory(id: string): Promise<MemoryEntry>
    archiveMemory(id: string): Promise<void>
    /** was: what stood there when the user began. Something else there now: conflict, and nothing is written. */
    setEmployeeRole(employeeId: string, role: string, was?: string): Promise<void>
    /** Keep the user's order or one pin of the staff. */
    arrangeStaff(change: StaffChange): Promise<void>
    /** Every machine, the default one first. */
    staffMachines(): Promise<StaffMachine[]>
    createEmployee(input: NewEmployee, requestId?: string): Promise<{ id: string; mainConversationId: string | null }>
    leaving(id: string): Promise<Leaving>
    /** name: as the user typed it. */
    removeEmployee(id: string, name: string, work: LeavingWork, requestId?: string): Promise<{ handed: number; closed: number }>
    employeeConfig(id: string): Promise<EmployeeConfig>
    /** Plugins of the work line: what there is, and what this employee has on. */
    employeePlugins(id: string): Promise<EmployeePlugin[]>
    setEmployeePlugin(id: string, plugin: string, patch: { on?: boolean; level?: string }): Promise<EmployeePlugin[]>
    /** unchecked: its machine did not say whether the new folder is there. back: 撤回, the old values go back without that check. */
    setEmployeeSetup(id: string, patch: EmployeeSetup, back?: boolean): Promise<{ unchecked: true } | void>
    /** was: the text the edit started from. Refused when the file changed since, so nobody's work is written over. */
    saveIdentity(id: string, file: IdentityFile, text: string, was: string): Promise<void>
    /** Change any part of a schedule. Returns it as it is now, with its next run. */
    editSchedule(id: string, change: ScheduleChange, was?: ScheduleWas): Promise<Schedule>
    /** Out of the list; its runs and what they made stay. restoreSchedule takes it back. */
    deleteSchedule(id: string): Promise<void>
    restoreSchedule(id: string): Promise<Schedule>
    /** The newest runs first. */
    scheduleRuns(id: string): Promise<ScheduleRun[]>
    /** Whose clock a new schedule of this employee is on. */
    employeeTimezone(id: string): Promise<string>
    rerunSchedule(id: string, requestId?: string): Promise<void>
    draftSchedule(text: string): Promise<ScheduleDraft>
    createSchedule(draft: ScheduleDraft, requestId?: string): Promise<Schedule>
}

export class SourceError extends Error {
    constructor(message: string, readonly code: string = 'unavailable', /** not_found of a question: what became of it. */ readonly lost?: Lost) {
        super(message)
    }
}

/** The server was silent for as long as we wait (hub.ts), also when it was asked again. */
export class NoAnswer extends SourceError {}

/** Something the server does not have: always with its name. Who removed it, and when, is said only where that is on record. */
export const noSuch = (what: string) => `服务器上没有${what}，可能已经删掉了`

/** now: how long the text is, when the page counted it. */
export const tooLong = (max: number, now?: number) => `太长了，最多 ${max.toLocaleString('en')} 个字${now ? `，现在 ${now.toLocaleString('en')} 个` : ''}`
