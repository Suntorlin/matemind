import { useMemo } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { itemOfAsk, type Ask } from './desk'
import { useAsks, useOpenItems, useSource, v2Keys } from './hooks'

/** One thing to decide: a report with all its questions, or a single question that came without a report. */
export type Matter = { id: string; title: string; reportId: string | null; lineId: string | null; employeeId: string | null; asks: Ask[]; createdAt: number; /** Set = one item with all its questions, the newest first. title is the name of the item then, reportId the report of the newest question. */ itemId?: string }

/**
 * One item is one matter, however many reports asked in it. items: the names of the items by their line; a question of
 * something else (the dialogue of an employee, no item at all) goes with its report. Matters keep the order of the hub.
 */
export function mattersOf(asks: Ask[], items?: Map<string, string>): Matter[] {
    const out: Matter[] = [], byReport = new Map<string, Matter>(), byItem = new Map<string, Matter>()
    for (const a of asks) {
        const item = itemOfAsk(a), name = item ? items?.get(item) : undefined
        if (name !== undefined) {
            const was = byItem.get(item!)
            if (was) { was.asks.push(a); continue }
            const m: Matter = { id: `item:${item}`, title: name, reportId: a.reportId, lineId: item, employeeId: a.employeeId, asks: [a], createdAt: a.createdAt, itemId: item! }
            out.push(m); byItem.set(item!, m)
            continue
        }
        const at = a.reportId ? byReport.get(a.reportId) : undefined
        if (at) { at.asks.push(a); continue }
        const m: Matter = { id: a.reportId ? `report:${a.reportId}` : a.id, title: a.title, reportId: a.reportId, lineId: a.lineId, employeeId: a.employeeId, asks: [a], createdAt: a.createdAt }
        out.push(m)
        if (a.reportId) byReport.set(a.reportId, m)
    }
    // Of one time: the order of the report they stand in.
    for (const m of byItem.values()) { m.asks = m.asks.map((a, n) => ({ a, n })).sort((x, y) => y.a.createdAt - x.a.createdAt || x.n - y.n).map((x) => x.a); const top = m.asks[0]!; m.reportId = m.asks.find((a) => a.reportId)?.reportId ?? null; m.createdAt = top.createdAt; m.employeeId = top.employeeId }
    return out
}

/** The open items by name, without the dialogues of employees: those are about many things. Undefined: not known yet. */
export function useItemNames(): Map<string, string> | undefined {
    const items = useOpenItems(), open = items.data, known = !!open || items.isError || !!items.errorUpdateCount
    return useMemo(() => (known ? new Map((open ?? []).filter((i) => !i.resident).map((i) => [i.id, i.title])) : undefined), [open, known])
}

/** useAsks, one entry a matter. */
export function useMatters() {
    const q = useAsks(), names = useItemNames()
    // Not before the items are known: 过一遍 keeps the order it opens with, and must not keep one card a report. Without them the reports have to do.
    const data = useMemo(() => (q.data && names ? mattersOf(q.data, names) : undefined), [q.data, names])
    return { data, isPending: q.isPending, isError: q.isError, error: q.error, errorUpdateCount: q.errorUpdateCount, refetch: q.refetch }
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
