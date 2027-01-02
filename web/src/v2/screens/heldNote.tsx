import { inTwo } from '@/i18n/runtime'
import { useItems, usePauseItem } from '../api/hooks'
import { Button, plain, spaced, toast, useEmployeeName, orAgain, why } from '../kit'

/**
 * What the user decides goes to an item that stands still: nobody reads it until the item is let go. Said where they decide, with
 * the way out beside it. Ten decisions lay two days in one such item and nothing said so.
 */
export function HeldNote(props: { line: string | null | undefined; /** With its title, where it stands among others. */ named?: boolean }) {
    const item = (useItems().data?.items ?? []).find((i) => i.id === props.line), name = useEmployeeName(item?.employeeId), pause = usePauseItem()
    if (!item?.paused || item.side === 'done') return null
    const free = () => pause.mutateAsync([item.id, false]).then(() => toast(spaced(`放开了，${name}现在就去看`)), (e: unknown) => toast(`没放开：${why(e)}`, ...orAgain(e, '再试', free)))
    return (
        <div className="m-heldnote">
            <p className="m-note">{spaced(`${props.named ? `「${plain(item.title, 20)}」` : inTwo('这件事', 'This item')}暂停着，你定的${name}还看不到，放开后才会照着做。`)}</p>
            <Button small onClick={() => void free()} busy={pause.isPending}>放开</Button>
        </div>
    )
}
