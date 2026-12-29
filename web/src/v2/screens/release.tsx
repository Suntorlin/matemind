import { useReleaseWork } from '../api/hooks'
import { Button, TextButton, orAgain, spaced, toast, useEmployeeName, why } from '../kit'

/**
 * 放开它: for one whose session hangs, so that a stop does not reach it.
 * begin: it was handed out and nobody began, so there is nothing to let go. The same call starts it (hub scheduler.release).
 */
export function Release(props: { line: string; who: string | null; begin?: boolean; /** In a line of text. */ plain?: boolean }) {
    const release = useReleaseWork(), name = useEmployeeName(props.who)
    const free = () => void release.mutateAsync([props.line]).then(() => toast(spaced(props.begin ? `叫${props.who ? name : '它'}开工了` : `放开了，${props.who ? name : '它'}重新打开，接着做等着的事`)), (e: unknown) => toast(`${props.begin ? '没开工' : '没放开'}：${why(e)}`, ...orAgain(e, '再试', free)))
    const word = props.begin ? '让他开工' : '放开它'
    return props.plain ? <TextButton onClick={free} disabled={release.isPending}>{word}</TextButton> : <Button small onClick={free} busy={release.isPending}>{word}</Button>
}
