/**
 * Attachments for compose and itemCreate: POST /api/v2/attachments (multipart, field "file") stores the
 * file on the hub, GET /api/v2/attachments/:id serves it. Files live in one folder with a JSON sidecar per
 * file (no table). The text that goes to a line names the file and its
 * hub path; sessions on another machine fetch it by URL.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { newId } from '../kernel/ids'

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

export interface StoredAttachment {
    id: string
    name: string
    mime: string
    size: number
    url: string
    path: string
    createdAt: number
}

export function attachmentsDir(): string {
    return process.env.MATEMIND_V2_ATTACHMENTS_DIR ?? join(process.env.MATEMIND_HOME ?? join(homedir(), '.matemind'), 'v2-attachments')
}

const safeName = (name: string) => basename(name).replace(/[^\w.\-一-鿿 ]+/g, '_').slice(0, 120) || 'file'
const validId = (id: string) => /^att_[a-z0-9]+$/.test(id)

export class AttachmentStore {
    constructor(private readonly dir = attachmentsDir()) {}

    async save(file: File, now: number): Promise<StoredAttachment> {
        if (file.size > MAX_ATTACHMENT_BYTES) throw new Error(`file over ${MAX_ATTACHMENT_BYTES} bytes`)
        mkdirSync(this.dir, { recursive: true })
        const id = newId('att', now).replace(/[^a-z0-9_]/g, '')
        const name = safeName(file.name)
        const path = join(this.dir, `${id}-${name}`)
        writeFileSync(path, Buffer.from(await file.arrayBuffer()))
        const meta: StoredAttachment = { id, name, mime: file.type || 'application/octet-stream', size: file.size, url: `/api/v2/attachments/${id}`, path, createdAt: now }
        writeFileSync(join(this.dir, `${id}.json`), JSON.stringify(meta))
        return meta
    }

    get(id: string): StoredAttachment | null {
        if (!validId(id)) return null
        const p = join(this.dir, `${id}.json`)
        if (!existsSync(p)) return null
        try {
            return JSON.parse(readFileSync(p, 'utf8')) as StoredAttachment
        } catch {
            return null
        }
    }

    /** The lines that tell a session where the files are. Unknown ids are named as missing. */
    describe(ids: string[]): string {
        if (ids.length === 0) return ''
        const rows = ids.map((id) => {
            const a = this.get(id)
            return a ? `- ${a.name} (${a.mime}, ${a.size} bytes): ${a.path} · ${a.url}` : `- ${id}: not found`
        })
        return `\n\nAttachments:\n${rows.join('\n')}`
    }
}
