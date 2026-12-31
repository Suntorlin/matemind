import type { Danger } from '../api/model'
import { Chip, Cut, Fold, KV, Links, P, Row, Section, TextButton, useEmployeeMap, useGo } from '../kit'

/**
 * 操作记录 in two parts, each newest first. What an employee did on a word the user gave before. It opens on the reason and the
 * way back. Under it the 危险命令 the monitor saw; a push or a release that nobody wrote a reason for says 没写依据.
 * Only a record: nothing here waits for the user.
 */
export function OpRecord(props: { list: Danger[]; /** The name of an item. Without it the page is one item, and its rows do not name it. */ titleOf?: (item: string | null) => string | undefined }) {
    const people = useEmployeeMap(), go = useGo(), { titleOf } = props, face = (d: Danger) => (titleOf ? { who: d.employeeId } : {}), nameOf = (d: Danger) => people.get(d.employeeId ?? '')?.name
    const done = props.list.filter((d) => d.record), ran = props.list.filter((d) => !d.record), missing = ran.filter((d) => d.unsaid).length
    const doneRow = (d: Danger) => {
        const name = nameOf(d), item = titleOf?.(d.item)
        return (
            <li key={d.id} className="m-oprec">
                <Fold {...face(d)} title={d.what} note={`依据：${d.record!.why}`} end={d.when}>
                    <KV items={[['依据', d.record!.why], ['退回', d.record!.back], ...(name ? [['谁做的', name] as [string, string]] : [])]} />
                    {titleOf && d.item ? <Links><TextButton onClick={() => go(P.item(d.item!))}>{item ? `打开「${item}」 ›` : '打开这件事 ›'}</TextButton></Links> : null}
                </Fold>
            </li>
        )
    }
    const ranRow = (d: Danger) => {
        // Every time of it: the count stands in the mark already.
        const name = nameOf(d), times = d.times && d.times !== d.unsaid ? `${d.times} 次，${d.when}` : d.when, mark = d.unsaid ? <Chip mark>{d.unsaid > 1 ? `${d.unsaid} 次没写依据` : '没写依据'}</Chip> : null
        return <Row key={d.id} small {...face(d)} title={d.what} note={titleOf ? titleOf(d.item) ?? (name ? `${name}的对话` : undefined) : undefined} end={<>{mark}{times}</>} to={titleOf && d.item ? P.item(d.item) : undefined} />
    }
    return (
        <>
            {done.length ? <Section title="没再问你、直接做的" note={done.length}><Cut items={done} label="没再问你、直接做的" unit="件">{doneRow}</Cut></Section> : null}
            {ran.length ? <Section title="危险命令" note={missing ? `最近 ${ran.length} 条，${missing} 条没写依据` : `最近 ${ran.length} 条，只作记录`}><Cut items={ran} label="危险命令" unit="条">{ranRow}</Cut></Section> : null}
        </>
    )
}
