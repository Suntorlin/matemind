/**
 * Pictures of tool results on their way to a page. One can be 600 KB, so a list of messages goes out without them: the block
 * has data '', omittedBytes and url. The page asks for the url, with its login like any other call, when it shows the picture.
 */
import { omitMedia, type FoundMedia } from '../blobs/messageMedia'

const mediaUrl = (sessionId: string, messageId: string, n: number) =>
    `/api/sessions/${encodeURIComponent(sessionId)}/messages/${encodeURIComponent(messageId)}/media/${n}`

export function messageForWeb<M extends { id: string; content: unknown }>(sessionId: string, message: M): M {
    const content = omitMedia(message.content, (n) => mediaUrl(sessionId, message.id, n))
    return content === message.content ? message : { ...message, content }
}

export const messagesForWeb = <M extends { id: string; content: unknown }>(sessionId: string, messages: M[]): M[] =>
    messages.map((m) => messageForWeb(sessionId, m))

/** Shown in the page as they are. Everything else (svg, html, pdf) could run or open something: it is only a download. */
const SHOWN = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])

export function mediaResponse(media: FoundMedia | null, ifNoneMatch?: string): Response {
    if (!media) return Response.json({ error: 'No such picture' }, { status: 404 })
    if ('missing' in media) return Response.json({ error: 'The file of this picture is gone' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
    const type = media.mediaType.toLowerCase(), shown = SHOWN.has(type), etag = `"${media.hash}"`
    const headers: Record<string, string> = {
        'Content-Type': shown ? type : 'application/octet-stream',
        'Content-Disposition': shown ? 'inline' : 'attachment',
        // A message never changes, so its picture does not. private: only in the browser of who asked, not in a proxy.
        'Cache-Control': 'private, max-age=31536000, immutable',
        ETag: etag,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
    }
    if (ifNoneMatch?.split(',').some((v) => v.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers })
    return new Response('path' in media ? Bun.file(media.path) : new Uint8Array(media.bytes), { headers })
}
