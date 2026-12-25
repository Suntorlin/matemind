import { useCallback, useEffect, useRef, useState } from 'react'
import { prepareForUpload } from '@/lib/imageUploadCompression'
import type { Attachment } from '../api/model'
import { useSource } from '../api/hooks'
import { formatSize } from '../api/mock'
import { IconButton, TextButton } from './Controls'
import { IconX } from './Icons'
import { toast } from './Overlays'
import { plain, why } from './words'

export type Pending = {
    key: string; name: string; size: number; state: 'uploading' | 'ready' | 'failed'
    /** A small picture of an image, only for the eye. */ picture?: string
    att?: Attachment
    /** Why it did not go up, in the user's words. */ error?: string
    /** Set while it can be sent again. Absent: only taking it out helps. */ file?: File
}

/** What the hub takes (hub attachments.ts MAX_ATTACHMENT_BYTES). A picture is measured after it was made smaller. */
const MAX_BYTES = 25 * 1024 * 1024
/** A fault of the file itself: sending it again cannot help. */
class BadFile extends Error {}

async function ready(file: File): Promise<File> {
    if (!file.size) throw new BadFile('是空文件')
    // A folder looks like a file until it is read.
    if (typeof file.arrayBuffer === 'function') await file.slice(0, 1).arrayBuffer().catch(() => { throw new BadFile('读不出来，可能是文件夹') })
    const out = await prepareForUpload(file)
    if (out.size > MAX_BYTES) throw new BadFile(`太大，有 ${formatSize(out.size)}，最多 25 MB`)
    return out
}

type Kept = Pick<Pending, 'key' | 'name' | 'size' | 'att'>
/** Uploaded files stay with the draft on this device. One that was not up yet is remembered by name, so it is not missed. */
const read = (keep?: string): Pending[] => {
    if (!keep) return []
    try { return (JSON.parse(localStorage.getItem(keep) ?? '[]') as Kept[]).map((k) => (k.att ? { ...k, state: 'ready' } : { ...k, state: 'failed', error: '页面关过，要重新选' })) } catch { return [] }
}
const write = (keep: string | undefined, files: Pending[]) => {
    if (!keep) return
    try { if (files.length) localStorage.setItem(keep, JSON.stringify(files.map(({ key, name, size, att }): Kept => ({ key, name, size, att })))); else localStorage.removeItem(keep) } catch { /* no storage: they live as long as the page */ }
}
/** Puts uploaded files back with a draft (撤回). The box reads them with reload(). */
export const keepFiles = (keep: string, atts: Attachment[]) => {
    const had = read(keep)
    write(keep, [...had, ...atts.filter((a) => !had.some((f) => f.att?.id === a.id)).map((a): Pending => ({ key: a.id, name: a.name, size: a.size, state: 'ready', att: a }))])
}

/**
 * Files the user adds to a message. Each file uploads at once, so sending does not wait.
 * Sources: the clip button, drag and drop anywhere on the page, and paste. keep: they stay on this device under that name.
 */
export function useAttachments(keep?: string) {
    const source = useSource()
    const [files, setFiles] = useState<Pending[]>(() => read(keep))
    useEffect(() => write(keep, files), [keep, files])
    const put = useCallback((key: string, patch: Partial<Pending>) => setFiles((prev) => prev.map((p) => (p.key === key ? { ...p, ...patch } : p))), [])
    const upload = useCallback((key: string, file: File) => {
        ready(file).then((f) => source.upload([f])).then(
            ([att]) => put(key, { state: 'ready', att, file: undefined }),
            (e: unknown) => put(key, { state: 'failed', error: e instanceof BadFile ? e.message : why(e).replace(/^现在| right now$/, ''), file: e instanceof BadFile ? undefined : file }),
        )
    }, [source, put])
    const add = useCallback((list: FileList | File[]) => {
        const arr = Array.from(list)
        if (arr.length === 0) return
        const pend = arr.map((f, i): Pending => ({ key: `${Date.now()}-${i}-${f.name}`, name: f.name, size: f.size, state: 'uploading', picture: f.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(f) : undefined }))
        setFiles((prev) => [...prev, ...pend])
        arr.forEach((f, i) => upload(pend[i].key, f))
    }, [upload])
    const retry = (key: string) => {
        const file = files.find((f) => f.key === key)?.file
        if (!file) return
        put(key, { state: 'uploading', error: undefined })
        upload(key, file)
    }
    const free = (l: Pending[]) => l.forEach((p) => { if (p.picture) URL.revokeObjectURL(p.picture) })
    const drop = (keys: string[]) => {
        write(keep, read(keep).filter((p) => !keys.includes(p.key))) // also when the page has gone in the meantime
        setFiles((prev) => { free(prev.filter((p) => keys.includes(p.key))); return prev.filter((p) => !keys.includes(p.key)) })
    }
    const remove = (key: string) => drop([key])
    /** After sending: takes out the files that went, or all. */
    const clear = (keys = files.map((f) => f.key)) => drop(keys)
    const reload = useCallback(() => setFiles(read(keep)), [keep])
    const up = files.filter((f) => f.state === 'ready' && f.att).map((f) => f.att!)
    const uploading = files.some((f) => f.state === 'uploading')
    /** A file that is not up must not get lost in silence: says which one and why. True = do not send yet. */
    const held = (): boolean => {
        const bad = files.filter((f) => f.state === 'failed'), one = bad[0] ?? files.find((f) => f.state === 'uploading')
        if (!one) return false
        const name = `「${plain(one.name, 24)}」`, again = bad.filter((f) => f.file)
        if (!bad.length) toast(`${name}还在传，传完再发。字还在框里`)
        else toast(`${name}没传上：${one.error ?? '没连上'}${bad.length > 1 ? `，一共 ${bad.length} 个没传上` : ''}。还没发，字还在框里`,
            ...(again.length ? [{ label: '重传', run: () => again.forEach((f) => retry(f.key)) }] : []), { label: bad.length > 1 ? '都去掉' : '去掉', run: () => drop(bad.map((f) => f.key)) })
        return true
    }
    return { files, add, retry, remove, clear, reload, ready: up, uploading, held }
}

/** While mounted, files dropped anywhere on the page go to `onFiles`. Shows a full-page hint while dragging. */
export function useDropFiles(onFiles: (files: FileList) => void) {
    const [over, setOver] = useState<number | false>(false)
    const depth = useRef(0)
    useEffect(() => {
        const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
        const enter = (e: DragEvent) => { if (!hasFiles(e)) return; depth.current += 1; setOver(e.dataTransfer?.items.length ?? 1) }
        const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth.current = Math.max(0, depth.current - 1); if (depth.current === 0) setOver(false) }
        const overFn = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault() }
        const drop = (e: DragEvent) => {
            if (!hasFiles(e)) return
            e.preventDefault()
            depth.current = 0
            setOver(false)
            if (e.dataTransfer?.files.length) onFiles(e.dataTransfer.files)
        }
        window.addEventListener('dragenter', enter)
        window.addEventListener('dragleave', leave)
        window.addEventListener('dragover', overFn)
        window.addEventListener('drop', drop)
        return () => {
            window.removeEventListener('dragenter', enter)
            window.removeEventListener('dragleave', leave)
            window.removeEventListener('dragover', overFn)
            window.removeEventListener('drop', drop)
        }
    }, [onFiles])
    return over
}

/** The files that go with a message. A picture shows itself, without name or size; other files show both. A failed one says why, and can be sent again or taken out. */
export function AttachmentChips(props: { files: Pending[]; onRemove: (key: string) => void; onRetry: (key: string) => void }) {
    if (props.files.length === 0) return null
    return (
        <ul className="m-files" aria-label="附件">
            {props.files.map((f) => (
                <li key={f.key} className="m-file" data-bad={f.state === 'failed' || undefined}>
                    {f.picture ? <img src={f.picture} alt={f.name} title={f.name} /> : <span title={f.name}>{f.name}</span>}{f.picture && f.state === 'ready' ? null : <span className="m-note" role={f.state === 'failed' ? 'alert' : undefined}>{f.state === 'uploading' ? '在传' : f.state === 'failed' ? `没传上：${f.error ?? '没连上'}` : formatSize(f.size)}</span>}
                    {f.state === 'failed' && f.file ? <TextButton label={`重传 ${f.name}`} onClick={() => props.onRetry(f.key)}>重传</TextButton> : null}
                    <IconButton label={`去掉 ${f.name}`} onClick={() => props.onRemove(f.key)}><IconX /></IconButton>
                </li>
            ))}
        </ul>
    )
}
