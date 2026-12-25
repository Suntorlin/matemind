import { useMemo } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import type { Ask } from './desk'
import { useAsks, useSource, v2Keys } from './hooks'

/** One thing to decide: a report with all its questions, or a single question that came without a report. */
export type Matter = { id: string; title: string; reportId: string | null; lineId: string | null; employeeId: string | null; asks: Ask[]; createdAt: number }

/** The questions of one report become one matter. Matters and questions keep the order of the hub. */
export function mattersOf(asks: Ask[]): Matter[] {
    const out: Matter[] = [], byReport = new Map<string, Matter>()
    for (const a of asks) {
        const at = a.reportId ? byReport.get(a.reportId) : undefined
        if (at) { at.asks.push(a); continue }
        const m: Matter = { id: a.reportId ? `report:${a.reportId}` : a.id, title: a.title, reportId: a.reportId, lineId: a.lineId, employeeId: a.employeeId, asks: [a], createdAt: a.createdAt }
        out.push(m)
        if (a.reportId) byReport.set(a.reportId, m)
    }
    return out
}

/** useAsks, one entry a matter. */
export function useMatters() {
    const q = useAsks()
    const data = useMemo(() => (q.data ? mattersOf(q.data) : undefined), [q.data])
    return { data, isPending: q.isPending, isError: q.isError, error: q.error, refetch: q.refetch }
}

/** How a matter reads on one line: its question, or its title and how many questions. */
export const matterLine = (m: Matter) => (m.asks.length === 1 ? m.asks[0]!.question : `${m.title}，${m.asks.length} 个问题`)

/** 「全部按推荐」 takes these: a question with a recommendation that is no money, publishing, deleting or access. */
export const byAdvice = (asks: Ask[]) => asks.filter((a) => !a.lock && a.options.some((o) => o.recommended))

/**
 * Minutes for a list, from what there is to do: skimming each report (3 times as fast as reading it, at most 5 minutes)
 * and a third of a minute a question. Null while a length is not known yet: no guess on screen.
 */
export function minutesOf(list: Matter[], readMinutes: (reportId: string) => number | undefined): number | null {
    let sum = 0
    for (const m of list) {
        const read = m.reportId ? readMinutes(m.reportId) : 0
        if (read === undefined) return null
        sum += Math.min(5, read / 3) + m.asks.length / 3
    }
    return sum > 10 ? Math.round(sum / 5) * 5 : Math.max(1, Math.round(sum))
}

/** The minutes of a list. It reads the reports once, which also makes 过一遍 open without a wait. */
export function useMinutes(list: Matter[]): number | null {
    const s = useSource(), qc = useQueryClient()
    const ids = [...new Set(list.flatMap((m) => (m.reportId ? [m.reportId] : [])))]
    const got = useQueries({
        queries: ids.map((id) => ({
            // Not under the v2 key: an answer refreshes every view, and the length of a report does not change with it.
            queryKey: ['v2-length', id], staleTime: Infinity, retry: 0,
            queryFn: async () => { const r = await s.report(id); qc.setQueryData(v2Keys.report(id), r); return r.readMinutes },
        })),
    })
    // A report that cannot be read costs no reading.
    const known = new Map(ids.map((id, i) => [id, got[i]!.isError ? 0 : got[i]!.data]))
    return minutesOf(list, (id) => known.get(id))
}
