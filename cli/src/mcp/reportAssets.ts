/**
 * Report files are read on the session's machine and sent to the hub as base64 content.
 * The hub can run on another machine, so it must never read a local path of the session.
 */

import { readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { localMediaLinks } from '@/mcp/reportMarkdown'

type JsonObject = Record<string, unknown>

/** The same limit as the hub (MAX_ASSET_BYTES). A larger file fails here, before the upload. */
export const MAX_ASSET_BYTES = 20 * 1024 * 1024

const MEDIA_TYPES: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4'
}

/** The media type of a local file by its extension, so a video plays in the report instead of being a download. */
export function mediaTypeOf(path: string): string | undefined {
    return MEDIA_TYPES[path.split('.').pop()?.toLowerCase() ?? '']
}

/** file:///x, ~/x or /x as an absolute path on this machine. */
export function resolveLocalPath(rawPath: string): string {
    if (rawPath.startsWith('file://')) return decodeURIComponent(rawPath.slice(7))
    if (rawPath.startsWith('~/')) return join(homedir(), rawPath.slice(2))
    return rawPath
}

export type AssetUpload = { filename: string; mimeType?: string; content: string }

/** Reads a local file into an upload body. Throws a short reason when the file is missing, not a file or too large. */
export async function readAssetFile(path: string, mimeType?: string): Promise<AssetUpload> {
    let size: number
    try {
        const info = await stat(path)
        if (!info.isFile()) throw new Error('not a file')
        size = info.size
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code
        if (code === 'ENOENT') throw new Error('file not found on this machine')
        throw error instanceof Error ? error : new Error(String(error))
    }
    if (size > MAX_ASSET_BYTES) {
        throw new Error(`file is ${(size / 1024 / 1024).toFixed(1)}MB, the limit is ${MAX_ASSET_BYTES / 1024 / 1024}MB`)
    }
    const bytes = await readFile(path)
    return { filename: basename(path), mimeType: mimeType ?? mediaTypeOf(path), content: bytes.toString('base64') }
}

/** Sends one asset body to the hub; returns the hub payload. Injected so tests run without a hub. */
export type PostAsset = (reportId: string, body: JsonObject) => Promise<JsonObject>

export type UploadFailure = { path: string; reason: string }

/** ![caption](/abs/path.png) or (file:///...) or (~/...): upload each file and put asset://<id> in its place. */
export async function uploadLocalMedia(
    reportId: string,
    markdown: string | undefined,
    post: PostAsset
): Promise<{ markdown: string | undefined; uploaded: number; failed: UploadFailure[] }> {
    if (!markdown) return { markdown, uploaded: 0, failed: [] }
    let next = markdown
    let uploaded = 0
    const failed: UploadFailure[] = []
    const done = new Map<string, string>()
    for (const { whole, caption, path: rawPath } of localMediaLinks(markdown)) {
        const path = resolveLocalPath(rawPath)
        try {
            let ref = done.get(path)
            if (!ref) {
                const file = await readAssetFile(path)
                const payload = await post(reportId, { ...file, caption: caption || undefined })
                const got = (payload.asset as JsonObject | undefined)?.markdownRef
                if (typeof got !== 'string') throw new Error('the hub returned no asset reference')
                ref = got
                done.set(path, ref)
                uploaded += 1
            }
            const finalRef = ref
            next = next.replace(whole, () => `![${caption}](${finalRef})`)
        } catch (error) {
            // The link stays a plain path; the report itself is already saved. The agent sees the reason.
            if (!failed.some((item) => item.path === rawPath)) {
                failed.push({ path: rawPath, reason: error instanceof Error ? error.message : String(error) })
            }
        }
    }
    return { markdown: next, uploaded, failed }
}

/** One line for the tool result; empty when every file went up. */
export function formatUploadFailures(failed: UploadFailure[]): string {
    if (failed.length === 0) return ''
    return `\nNot uploaded: ${failed.length} file(s): ${failed.map((item) => `${item.path} (${item.reason})`).join('; ')}. These links stay as plain paths and show as broken images. Fix the path or the file, then call report_update.`
}
