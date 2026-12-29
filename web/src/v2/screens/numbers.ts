import { inTwo } from '@/i18n/runtime'
import { useMemo } from 'react'
import { useOverview } from '../api/hooks'
import { IconAsk, IconDone, IconFile, IconMemory, IconNote, IconPause, IconRun, IconStuck, type StatOf } from '../kit'

/** The counts of every employee, as on 任务总览: one source, so the wall, a person's page and the overview agree. */
export function useNumbers(): (id: string) => StatOf[] {
    const list = useOverview().data?.employees
    return useMemo(() => {
        const by = new Map((list ?? []).map((e) => [e.employeeId, e]))
        return (id) => {
            const n = by.get(id)
            return n ? [
                { icon: IconAsk, n: n.asks, label: '要你定', tone: 'wait' }, { icon: IconStuck, n: n.stuck, label: '卡住', tone: 'wait' }, { icon: IconRun, n: n.running, label: '在做' }, { icon: IconPause, n: n.held, label: inTwo('暂停', 'Paused') }, { icon: IconNote, n: n.noted, label: '先记下' }, { icon: IconFile, n: n.given ?? 0, label: '交给你看的' },
                { icon: IconDone, n: n.delivered, label: '近 7 天交付' }, { icon: IconMemory, n: n.memories, label: '记忆' },
            ] : []
        }
    }, [list])
}
