import { useRef } from 'react'
import { useDispatch, useStopWork, useTakeBackMessage } from '../api/hooks'
import type { Attachment } from '../api/model'
import { P, plain, toast, useEmployeeMap, useGo, orAgain, why } from '../kit'

/** An employee has read the words already, so they cannot be taken back. */
export const isRead = (e: unknown) => (e as { code?: string } | null)?.code === 'invalid_transition'

/** What the old item is told when its employee has read words that were not meant for it. It was stopped, so its own work goes on. */
export const notHere = (text: string) => `刚才那句不算这件的：「${plain(text, 60)}」。我另开了一件，这边别做它。这件原来有没做完的就接着做，都做完了回一句「好」就行。`

/** The files of a sent message, to go along once more. */
export const filesOf = (files: { name: string; url?: string }[] = []): Attachment[] => files.flatMap((f) => { const id = /\/(att_[a-z0-9]+)$/.exec(f.url ?? '')?.[1]; return id ? [{ id, name: f.name, size: 0, ref: f.url! }] : [] })

/** The words are out of the item they went to: not read = taken back; read = the employee stops and is told. read says which one it was. */
export function useDisown() {
    const takeBack = useTakeBackMessage(), stop = useStopWork(), tell = useDispatch()
    return {
        out: async (messageId: string): Promise<'back' | 'read'> => { try { await takeBack.mutateAsync([messageId]); return 'back' } catch (e) { if (isRead(e)) return 'read'; throw e } },
        /** After the new item is there: a failure here must not lose the words. */
        told: async (lineId: string, employeeId: string, text: string) => { await stop.mutateAsync([lineId]).catch(() => undefined); await tell.mutateAsync([{ itemId: lineId, employeeId, text: notHere(text), attachments: [] }]) },
    }
}

/** 另开一件, of something said in an item or to an employee: the words become an item of their own, with the same employee. */
export function useApart() {
    const { out, told } = useDisown(), give = useDispatch(), go = useGo(), now = useEmployeeMap(), people = useRef(now)
    people.current = now // the list may arrive while this is on its way
    const run = async (m: { id: string; waiting?: boolean; text: string; files?: { name: string; url?: string }[] }, at: { lineId: string; employeeId: string }): Promise<boolean> => {
        const who = () => people.current.get(at.employeeId)?.name ?? '他', again = (e: unknown) => orAgain(e, '再试', () => void run(m, at))
        let how: 'back' | 'read' = 'read'
        try { if (m.waiting) how = await out(m.id) } catch (e) { toast(`没另开：${why(e)}`, ...again(e)); return false }
        let id: string
        try { id = (await give.mutateAsync([{ text: m.text, employeeId: at.employeeId, attachments: filesOf(m.files) }])).itemId }
        catch (e) { toast(`没另开：${why(e)}`, ...orAgain(e, '再试', () => void run({ ...m, waiting: how === 'read' ? m.waiting : false }, at))); return false }
        const see = { label: '去看', run: () => go(P.item(id)) }
        if (how === 'back') { toast(`另开了一件，还是给${who()}`, see); return true }
        try { await told(at.lineId, at.employeeId, m.text); toast(`另开了一件，还是给${who()}。也告诉他了，那句不算这件的`, see) }
        catch (e) { toast(`另开了一件，但没能告诉${who()}那句不算这件的：${why(e)}`, see) }
        return true
    }
    return { run, busy: give.isPending }
}
