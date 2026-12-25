import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { visibleWorkTasks } from '@matemind/protocol'
import { useEmployees } from '@/hooks/queries/useEmployees'
import { useGroups } from '@/hooks/queries/useGroups'
import { useSessions } from '@/hooks/queries/useSessions'
import { useTasks } from '@/hooks/queries/useTasks'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { oldSession, useOpenAddress } from '@/v2/oldAddresses'
import { buildWorkbench } from './workItems'
import { needEvents, type ProactiveView } from './proactive'
import type { Xiaoha } from './xiaoha'

const EMPTY: ProactiveView = { quiet: 0 }
const noop = () => () => {}

/**
 * 主动开口的数据：和工作台同一份查询（会话、员工、任务、任务组），同一个 buildWorkbench，取「需要你」。
 * 四份数据都到齐才交给 Proactive，免得半截数据把旧事当成新事。
 * `blocked`：待命气泡正显示用户的话，新事项等它收起再报。
 */
export function useProactive(xiaoha: Xiaoha | null, blocked: boolean) {
    const { api } = useAppContext()
    const { t } = useTranslation()
    const openAddress = useOpenAddress()
    const ready = Boolean(api && xiaoha)
    const sessions = useSessions(ready ? api : null)
    const employees = useEmployees(ready ? api : null)
    const tasks = useTasks(ready ? api : null)
    const groups = useGroups(ready ? api : null)
    const loaded = ready && !sessions.isLoading && !employees.isLoading && !tasks.isLoading && !groups.isLoading
        && !sessions.error && !employees.error && !groups.error
    // Ages and the 2-minute bubble timeout move on a slow clock.
    const [tick, setTick] = useState(0)
    useEffect(() => {
        const timer = window.setInterval(() => setTick(n => n + 1), 30_000)
        return () => window.clearInterval(timer)
    }, [])
    const events = useMemo(() => {
        if (!loaded) return null
        const visible = visibleWorkTasks(tasks.tasks, groups.groups)
        return needEvents(buildWorkbench({ sessions: sessions.sessions, employees: employees.employees, tasks: visible, now: Date.now() }).items, t)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loaded, sessions.sessions, employees.employees, tasks.tasks, groups.groups, t, tick])
    const proactive = xiaoha?.proactive
    useEffect(() => {
        if (proactive && events) proactive.update(events, blocked)
    }, [proactive, events, blocked])
    const view = useSyncExternalStore(proactive?.subscribe ?? noop, proactive?.snapshot ?? (() => EMPTY), () => EMPTY)
    const open = () => {
        const target = proactive?.open()
        if (target) void openAddress(target.sessionId ? oldSession(target.sessionId) : '/')
    }
    return { view, open, later: () => proactive?.later(), readAloud: () => proactive?.readAloud(), dismiss: () => proactive?.dismiss(), seeQuiet: () => proactive?.seeQuiet() }
}

/** The 免打扰 switch, for the talk face. */
export function useDnd(xiaoha: Xiaoha | null): [boolean, (on: boolean) => void] {
    const store = xiaoha?.proactive.store
    useSyncExternalStore(store?.subscribe ?? noop, store?.snapshot ?? (() => 0), () => 0)
    return [Boolean(store?.dnd), on => xiaoha?.proactive.setDnd(on)]
}
