/**
 * Pictures in the HTML page of a report. In the row `data:image/png;base64,<text>` becomes `data:image/png;matemind-blob,sha256:<hash>`.
 * Whoever reads the page gets it back letter for letter, so the share link, the app and an update see no difference.
 */
import { bytesOf, MIN_BLOB_BASE64, type BlobStore } from './blobStore'

const MARK = ';base64,'
const HEAD = /data:[\w.+-]+\/[\w.+-]+(?:;[\w-]+=[\w.-]+)*$/i
const REF = /;matemind-blob,sha256:([0-9a-f]{64})/g

const isBase64 = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 43 || c === 47

export function storePage(html: string, blobs: BlobStore, opts: { durable?: boolean; strict?: boolean } = {}): string {
    const out: string[] = []
    let done = 0
    // By hand and not with one expression: a picture of some MB in it makes a regular expression slow or fail.
    for (let at = html.indexOf(MARK); at >= 0; at = html.indexOf(MARK, at + MARK.length)) {
        const from = at + MARK.length
        let to = from
        while (to < html.length && isBase64(html.charCodeAt(to))) to += 1
        while (to < html.length && html.charCodeAt(to) === 61) to += 1
        if (to - from < MIN_BLOB_BASE64 || !HEAD.test(html.slice(Math.max(0, at - 200), at))) continue
        const bytes = bytesOf(html.slice(from, to))
        if (!bytes) continue
        try {
            out.push(html.slice(done, at), `;matemind-blob,sha256:${blobs.put(bytes, opts)}`)
            done = to
        } catch (error) {
            if (opts.strict) throw error
            console.error('[blobs] a picture stays in its page:', error instanceof Error ? error.message : error)
        }
    }
    return done ? out.join('') + html.slice(done) : html
}

/** A picture whose file is gone stays a reference: the page opens, with a gap there. strict: throws instead. */
export function restorePage(html: string, blobs: BlobStore | null, opts: { strict?: boolean } = {}): string {
    if (!blobs || !html.includes(';matemind-blob,sha256:')) return html
    return html.replace(REF, (ref, hash: string) => {
        const bytes = blobs.read(hash)
        if (!bytes && opts.strict) throw new Error(`blob ${hash} is missing`)
        return bytes ? `${MARK}${bytes.toString('base64')}` : ref
    })
}
