import { useMemo } from 'react'
import { useItem, useReportsHere } from '../api/hooks'
import { ReportTabs, stamp, type ReportTab } from '../kit'

/** Every report of one item, also those of its helpers, the oldest first, each once: one that was handed in again stands at its newest time. A deleted one is not there. */
export function useItemReports(item: string | null | undefined): ReportTab[] {
    const all = useItem(item ?? '', { enabled: !!item }).data?.deliveries
    const at = useMemo(() => { const by = new Map<string, number>(); for (const d of (item && all) || []) if (d.reportId) by.set(d.reportId, Math.max(by.get(d.reportId) ?? 0, d.at ?? 0)); return by }, [item, all])
    // A hand-in has its own words; the name of the report is with the report.
    const here = useReportsHere([...at.keys()]).data
    return useMemo(() => (here ?? []).flatMap((r) => { const t = Math.max(...r.refs.map((k) => at.get(k) ?? -1)); return t < 0 ? [] : [{ id: r.id, title: r.title, when: t ? stamp(t) : r.when, at: t }] }).sort((a, b) => a.at - b.at), [here, at])
}

/** 这件事的报告, on top of a report. Nothing with only one, or on a report of no item. */
export function ItemReports(props: { item: string | null | undefined; current: string; onPick: (id: string) => void }) {
    return <ReportTabs list={useItemReports(props.item)} current={props.current} onPick={props.onPick} />
}
