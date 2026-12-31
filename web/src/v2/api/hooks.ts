import { createContext, useContext, useEffect } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import type { EmployeePlugin, RunWith } from '@matemind/protocol/v2'
import type { MemoryFilter, DataSource } from './source'
import type { AskMark, GroupChange, ItemMarks, PlanGroup, PlanPart } from './desk'
import { isHeard, isPushed, tellTabs, useHeard, usePushed, watchSession } from './pushed'
import { arrangeStaff, type Attachment, type Conversation, type DispatchInput, type Employee, type MemoryPatch, type Schedule, type ScheduleChange, type ScheduleDraft, type ScheduleOverview, type ScheduleWas, type StaffChange, type LeavingWork, type NewEmployee, type IdentityFile, type EmployeeConfig, type EmployeeSetup } from './model'

export const SourceContext = createContext<DataSource | null>(null)

export function useSource(): DataSource {
    const s = useContext(SourceContext)
    if (!s) throw new Error('v2 DataSource is missing. Wrap the page in <SourceContext.Provider>.')
    return s
}

const K = {
    all: ['v2'] as const,
    home: ['v2', 'home'] as const,
    items: ['v2', 'items'] as const,
    open: ['v2', 'open'] as const,
    item: (id: string) => ['v2', 'item', id] as const,
    employees: ['v2', 'employees'] as const,
    employee: (id: string) => ['v2', 'employee', id] as const,
    conversation: (id: string) => ['v2', 'conversation', id] as const,
    report: (id: string) => ['v2', 'report', id] as const,
    gallery: ['v2', 'gallery'] as const,
    schedules: ['v2', 'schedules'] as const,
    memory: ['v2', 'memory'] as const,
    memorySearch: (q: string, f: MemoryFilter = {}) => ['v2', 'memorySearch', q, f.scope ?? '', f.facet ?? '', f.archived ? 1 : 0, f.stage ?? '', f.track === false ? 0 : 1] as const,
    memoryEntry: (id: string) => ['v2', 'memoryEntry', id] as const,
    runtime: ['v2', 'runtime'] as const,
    me: ['v2', 'me'] as const,
    settings: ['v2', 'settings'] as const,
}
export const v2Keys = K

/**
 * While the event stream is up (live.tsx), nothing polls the hub: a view is made again when a hint says so, and once a minute
 * from what is here already, so 「3 分钟前」 stays right (reads.ts). Without the stream the pages poll as before.
 */
const MINUTE = 60_000
const useEvery = (ms: number) => ({ refetchInterval: usePushed() ? MINUTE : ms, staleTime: 5_000 })
const useLiveQ = () => useEvery(15_000), useInboxQ = () => useEvery(MINUTE)
/** Not read from what is here (reads.ts): with the stream its hints are enough. */
const useAsked = () => { const on = usePushed(); return { refetchInterval: on ? 5 * MINUTE : 15_000, staleTime: 5_000 } }

export const useHome = () => { const s = useSource(); return useQuery({ queryKey: K.home, queryFn: () => s.home(), ...useInboxQ() }) }
export const useItems = (o: { enabled?: boolean } = {}) => { const s = useSource(); return useQuery({ queryKey: K.items, queryFn: () => s.items(), enabled: o.enabled ?? true, ...useLiveQ() }) }
export const useOpenItems = () => { const s = useSource(); return useQuery({ queryKey: K.open, queryFn: () => s.openItems(), ...useLiveQ() }) }
export const useItem = (id: string, o: { enabled?: boolean } = {}) => { const s = useSource(); return useQuery({ queryKey: K.item(id), queryFn: () => s.item(id), enabled: o.enabled ?? true, ...useLiveQ() }) }
/** states: the page shows what they do now, so a change of it is read at once. Most pages only need their names and faces. */
export const useEmployees = (o: { states?: boolean } = {}) => { const s = useSource(); return useQuery({ queryKey: K.employees, queryFn: () => s.employees(), staleTime: 30_000, meta: { states: !!o.states } }) }
export const useEmployee = (id: string) => { const s = useSource(); return useQuery({ queryKey: K.employee(id), queryFn: () => s.employee(id), ...useLiveQ() }) }
export const useEmployeeConfig = (id: string) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'employeeConfig', id], queryFn: () => s.employeeConfig(id), staleTime: 60_000 }) }
export const useStaffMachines = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'staffMachines'], queryFn: () => s.staffMachines(), refetchInterval: 15_000, staleTime: 5_000 }) }
/** Always read again: it is what the user decides on. */
export const useLeaving = (id: string) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'leaving', id], queryFn: () => s.leaving(id), refetchInterval: 15_000, staleTime: 5_000, gcTime: 0 }) }
export const useConversation = (id: string) => {
    const s = useSource()
    usePushed(); useHeard() // up or down: the interval is taken anew
    const q = useQuery({
        queryKey: K.conversation(id),
        queryFn: () => s.conversation(id),
        // While the employee writes: its session tells of each part (pushed.ts watchSession), and this is the net under it. Until the hub sends that, poll fast.
        refetchInterval: (q) => { const busy = isWorking(q.state.data); return busy ? (isPushed() && isHeard(q.state.data?.sessionId) ? 30_000 : 1_000) : isPushed() ? MINUTE : 10_000 },
    })
    const session = isWorking(q.data) ? q.data!.sessionId : null
    useEffect(() => (session ? watchSession(session) : undefined), [session])
    return q
}
const isWorking = (c: Conversation | undefined) => !!c && (!!c.busy || c.turns.some((t) => t.role === 'agent' && t.thinking))
export const useReport = (id: string, o: { enabled?: boolean } = {}) => { const s = useSource(); return useQuery({ queryKey: K.report(id), queryFn: () => s.report(id), enabled: o.enabled ?? true }) }
/** Several reports at once (an item's deliveries), each cached as useReport would. */
export const useReports = (ids: string[]) => { const s = useSource(); return useQueries({ queries: ids.map((id) => ({ queryKey: K.report(id), queryFn: () => s.report(id) })) }) }
/** Which of these reports are here (ids or share tokens). */
export const useReportsHere = (refs: string[]) => { const s = useSource(), key = [...refs].sort().join(); return useQuery({ queryKey: ['v2', 'reportsHere', key], queryFn: () => s.reportsHere(refs), enabled: refs.length > 0, staleTime: 30_000, placeholderData: (was) => was }) }
/** The next older part of a dialogue. Reading only: nothing else changes with it. */
export const useEarlier = (id: string) => { const s = useSource(), qc = useQueryClient(); return useMutation({ mutationFn: async () => { await s.earlier(id); await qc.invalidateQueries({ queryKey: K.conversation(id) }) } }) }
export const useSchedules = () => { const s = useSource(); return useQuery({ queryKey: K.schedules, queryFn: () => s.schedules(), ...useLiveQ() }) }
export const useMemory = () => { const s = useSource(); return useQuery({ queryKey: K.memory, queryFn: () => s.memory() }) }
export const useMemorySearch = (q: string, f: MemoryFilter = {}) => { const s = useSource(); return useQuery({ queryKey: K.memorySearch(q, f), queryFn: () => s.memorySearch(q, f), enabled: q.trim().length > 0 || !!f.scope || !!f.facet || !!f.archived || !!f.stage }) }
export const useMemoryEntry = (id: string | null) => { const s = useSource(); return useQuery({ queryKey: K.memoryEntry(id ?? ''), queryFn: () => s.memoryEntry(id!), enabled: !!id }) }
export const useRuntime = () => { const s = useSource(); return useQuery({ queryKey: K.runtime, queryFn: () => s.runtime(), ...useLiveQ() }) }
/** 「最近动静」 for 运行情况: { items } newest first, polled. */
export const useOpsEvents = (limit = 30) => {
    const s = useSource()
    return useQuery({ queryKey: ['v2', 'runtime', 'events', limit], queryFn: async () => ({ items: await s.recentEvents(limit) }), ...useLiveQ() })
}
/** 操作记录. null = not for this page. */
export const useDangers = (itemId?: string | null) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'runtime', 'dangers', itemId ?? ''], queryFn: () => s.dangers(itemId ?? undefined), enabled: itemId !== null, ...useInboxQ() }) }
/** Questions of an item that did not come to the user. null = not for this page. */
export const useNotAsked = (itemId: string | null) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'asks', 'notAsked', itemId ?? ''], queryFn: () => s.notAsked(itemId!), enabled: itemId !== null, ...useInboxQ() }) }
export const useMe = () => { const s = useSource(); return useQuery({ queryKey: K.me, queryFn: () => s.me() }) }
export const useSettingsData = () => { const s = useSource(); return useQuery({ queryKey: K.settings, queryFn: () => s.settings() }) }

/* ------------------------------------------------------------------ desk */
export const useAsks = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'asks'], queryFn: () => s.asks(), ...useInboxQ() }) }
export const useAsksLater = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'asksLater'], queryFn: () => s.asksLater(), ...useInboxQ() }) }
/** Not kept: what became of a question can change, and an old answer would settle it wrongly. */
export const useAskStates = (ids: string[]) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'askStates', ids.join()], queryFn: () => s.askStates(ids), enabled: ids.length > 0, staleTime: 0, gcTime: 0 }) }
/** Every question of one item and of these reports. No item (a report page): '-'. */
export const useAsksOfItem = (itemId: string, reports: string[]) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'asksOfItem', itemId, reports.join()], queryFn: () => s.asksOfItem(itemId, reports), placeholderData: (was) => was, ...useInboxQ() }) }
export const useHandover = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'handover'], queryFn: () => s.handover(), staleTime: 60_000 }) }
export const useOverview = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'overview'], queryFn: () => s.overview(), ...useAsked() }) }
export const useMemoryStages = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'memory', 'stages'], queryFn: () => s.memoryStages(), staleTime: 30_000 }) }

/**
 * Ids of writes that did not succeed yet. A write that failed on the way may have reached the hub, so the same write
 * tried again (same hook, same arguments, also from a page opened again) goes out with the same id and starts nothing
 * twice. A success ends it: the same words said once more are a new write. Only for writes that make something new;
 * pause, close and undo set a state, and an old id could answer 「done」 for a state that was changed back since.
 */
const KEEP_MS = 30 * 60_000
const unsettled = new WeakMap<DataSource, Map<string, { id: string; at: number }>>()
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2)}`)

/** Every write touches several views; refresh all v2 views after it. */
function useWrite<A extends unknown[], R>(name: string, fn: (s: DataSource, requestId: string, ...args: A) => Promise<R>, offline: 'fail' | 'wait' = 'fail') {
    const s = useSource()
    const qc = useQueryClient()
    return useMutation({
        // Without a network a write fails at once and the page says so. wait: it goes out when the network is back, and the page says that it waits.
        networkMode: offline === 'wait' ? 'online' : 'always',
        mutationFn: async (args: A) => {
            const open = unsettled.get(s) ?? new Map<string, { id: string; at: number }>()
            unsettled.set(s, open)
            const key = `${name} ${JSON.stringify(args)}`, before = open.get(key)
            const id = before && Date.now() - before.at < KEEP_MS ? before.id : newId()
            open.set(key, { id, at: Date.now() })
            const r = await fn(s, id, ...args)
            open.delete(key)
            return r
        },
        // Not awaited: the page says 成功 or 失败 at once, not after every view has loaded again.
        onSettled: () => { void qc.invalidateQueries({ queryKey: K.all }); tellTabs() },
    })
}

export const useDispatch = () => useWrite('dispatch', (s, rid, input: DispatchInput) => s.dispatch(input, rid))
export const useNote = () => useWrite('note', (s, rid, title: string) => s.note(title, rid))
export const useReply = () => useWrite('reply', (s, rid, id: string, text: string, files: Attachment[]) => s.reply(id, text, files, rid))
export const useTakeBackMessage = () => useWrite('takeBackMessage', (s, _, id: string) => s.takeBackMessage(id))
export const useDecide = () => useWrite('decide', (s, _, decisionId: string, optionId: string) => s.decide(decisionId, optionId))
export const useUndoDecision = () => useWrite('undoDecision', (s, _, decisionId: string) => s.undoDecision(decisionId))
export const useDismissInbox = () => useWrite('dismissInbox', (s, _, id: string) => s.dismissInbox(id))
export const useReopenItem = () => useWrite('reopenItem', (s, rid, id: string) => s.reopenItem(id, rid))
export const useCloseItem = () => useWrite('closeItem', (s, _, id: string) => s.closeItem(id))
export const useDiscardNote = () => useWrite('discardNote', (s, _, id: string) => s.discardNote(id))
export const useTakeBackItem = () => useWrite('takeBackItem', (s, _, id: string, employeeId: string | null, hold: string | null) => s.takeBackItem(id, employeeId, hold))
export const useStopWork = () => useWrite('stopWork', (s, _, id: string) => s.stopWork(id))
export const useReleaseWork = () => useWrite('releaseWork', (s, _, id: string) => s.releaseWork(id))
export const usePauseItem = () => useWrite('pauseItem', (s, _, id: string, paused: boolean, until?: number) => (until === undefined ? s.pauseItem(id, paused) : s.pauseItem(id, paused, until)))
/** until: a time, undefined = no end, null = let go. */
export const useSnoozeWork = () => useWrite('snoozeWork', (s, _, id: string, until: number | null | undefined) => s.snoozeWork(id, until))
/** Changes a few times a year, and when a session runs on a new one. */
export const useModelList = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'models'], queryFn: () => s.modelList(), staleTime: 10 * 60_000, retry: false }) }
export const useSetRun = () => useWrite('setRun', (s, _, id: string, w: RunWith) => s.setRun(id, w))
export const useRenameItem = () => useWrite('renameItem', (s, _, id: string, title: string) => s.renameItem(id, title))
export const useMarkItems = () => useWrite('markItems', (s, _, ids: string[], mark: ItemMarks) => s.markItems(ids, mark))
/** Change text, address, facets or pin. onSuccess gets the new version: jump to its id. */
export const useEditMemory = () => useWrite('editMemory', (s, _, id: string, patch: MemoryPatch) => s.editMemory(id, patch))
export const useRevertMemory = () => useWrite('revertMemory', (s, _, id: string) => s.revertMemory(id))
export const useArchiveMemory = () => useWrite('archiveMemory', (s, _, id: string) => s.archiveMemory(id))
export const useSetRole = () => useWrite('setEmployeeRole', (s, _, id: string, role: string, was?: string) => (was === undefined ? s.setEmployeeRole(id, role) : s.setEmployeeRole(id, role, was)))
export const useCreateEmployee = () => useWrite('createEmployee', (s, rid, input: NewEmployee) => s.createEmployee(input, rid))
export const useRemoveEmployee = () => useWrite('removeEmployee', (s, rid, id: string, name: string, work: LeavingWork) => s.removeEmployee(id, name, work, rid))
/** Every list of employees follows as soon as it is saved. */
export const useArrangeStaff = () => {
    const qc = useQueryClient()
    return useWrite('arrangeStaff', async (s, _, change: StaffChange) => {
        await s.arrangeStaff(change)
        qc.setQueryData<Employee[]>(K.employees, (list) => (list ? arrangeStaff(list, change) : list))
    })
}
export const useEmployeePlugins = (id: string) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'employeePlugins', id], queryFn: () => s.employeePlugins(id), staleTime: 60_000 }) }
export const useSetEmployeePlugin = () => {
    const qc = useQueryClient()
    return useWrite('setEmployeePlugin', async (s, _, id: string, plugin: string, patch: { on?: boolean; level?: string }) => {
        qc.setQueryData<EmployeePlugin[]>(['v2', 'employeePlugins', id], await s.setEmployeePlugin(id, plugin, patch))
    })
}
export const useSetEmployeeSetup = () => {
    const qc = useQueryClient()
    return useWrite('setEmployeeSetup', async (s, _, id: string, patch: EmployeeSetup, back?: boolean) => {
        const r = await s.setEmployeeSetup(id, patch, back)
        qc.setQueryData<EmployeeConfig>(['v2', 'employeeConfig', id], (c) => (c ? { ...c, ...patch } : c))
        return r
    })
}
/** The saved text shows at once; the refresh of every view then reads it back from the hub. */
export const useSaveIdentity = () => {
    const qc = useQueryClient()
    return useWrite('saveIdentity', async (s, _, id: string, file: IdentityFile, text: string, was: string) => {
        await s.saveIdentity(id, file, text, was)
        qc.setQueryData<EmployeeConfig>(['v2', 'employeeConfig', id], (c) => (c ? { ...c, files: { ...c.files, [file]: text } } : c))
    })
}
export const useScheduleRuns = (id: string) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'schedules', id, 'runs'], queryFn: () => s.scheduleRuns(id), ...useAsked() }) }
export const useEmployeeTimezone = (id: string | null) => { const s = useSource(); return useQuery({ queryKey: ['v2', 'employeeTimezone', id ?? ''], queryFn: () => s.employeeTimezone(id!), enabled: !!id, staleTime: 60_000 }) }
/** The list on the page follows at once; the refresh of every view then reads it back from the hub. */
function useScheduleList() {
    const qc = useQueryClient()
    return (f: (list: Schedule[]) => Schedule[]) => { qc.setQueryData<ScheduleOverview>(K.schedules, (o) => (o ? { ...o, schedules: f(o.schedules) } : o)) }
}
export const useEditSchedule = () => {
    const put = useScheduleList()
    return useWrite('editSchedule', async (s, _, id: string, change: ScheduleChange, was: ScheduleWas) => { const now = await s.editSchedule(id, change, was); put((l) => l.map((x) => (x.id === id ? now : x))); return now })
}
export const useDeleteSchedule = () => {
    const put = useScheduleList()
    return useWrite('deleteSchedule', async (s, _, id: string) => { await s.deleteSchedule(id); put((l) => l.filter((x) => x.id !== id)) })
}
export const useRestoreSchedule = () => {
    const put = useScheduleList()
    return useWrite('restoreSchedule', async (s, _, id: string) => { const now = await s.restoreSchedule(id); put((l) => [...l.filter((x) => x.id !== id), now]); return now })
}
export const useRerunSchedule = () => useWrite('rerunSchedule', (s, rid, id: string) => s.rerunSchedule(id, rid))
export const useCreateSchedule = () => useWrite('createSchedule', (s, rid, draft: ScheduleDraft) => s.createSchedule(draft, rid))

export const useAnswerAsk = () => useWrite('answerAsk', (s, rid, id: string, answer: { optionId?: string; note?: string; decided?: true }) => s.answerAsk(id, answer, rid))
export const useReopenAsk = () => useWrite('reopenAsk', (s, _, id: string) => s.reopenAsk(id))
export const useMarkAsks = () => useWrite('markAsks', (s, _, ids: string[], mark: AskMark) => s.markAsks(ids, mark))
export const useMuteAsk = () => useWrite('muteAsk', (s, rid, id: string) => s.muteAsk(id, rid))
export const useRunPlan = () => useWrite('runPlan', (s, rid, parts: PlanPart[], files: Attachment[], groups?: PlanGroup[]) => (groups ? s.runPlan(parts, files, rid, groups) : s.runPlan(parts, files, rid)), 'wait')
/** null = the hub cannot do it yet. Which one an item is in stands on the item (Item.group). */
export const useGroups = () => { const s = useSource(); return useQuery({ queryKey: ['v2', 'groups'], queryFn: () => s.groups(), staleTime: 30_000 }) }
export const useCreateGroup = () => useWrite('createGroup', (s, rid, title: string, ids: string[], summary?: string | null) => (summary ? s.createGroup(title, ids, rid, summary) : s.createGroup(title, ids, rid)))
/** Only a summary makes something new, so only that one keeps its id for a retry. */
export const useUpdateGroup = () => useWrite('updateGroup', (s, rid, id: string, change: GroupChange) => (change.op === 'summarize' ? s.updateGroup(id, change, rid) : s.updateGroup(id, change)))
/** Reading only: planning starts nothing, so it does not refresh the pages. */
export const usePlan = () => { const s = useSource(); return useMutation({ mutationFn: (a: { text: string; employeeId: string | null }) => s.plan(a.text, a.employeeId) }) }

export type Q<T> = UseQueryResult<T>
