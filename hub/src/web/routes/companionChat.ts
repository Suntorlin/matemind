import { createConnection } from 'node:net'
import { z } from 'zod'
import { resolveDecision, workTurn } from '../../companion/turn'
import { idSchema, type Workspace } from '../../companion/workspace'

const question = z.string().trim().min(1).max(500)
const reply = z.string().trim().min(1).max(600)
const input = z.object({
    question,
    context: z.object({
        sessionId: idSchema.optional(),
        cursor: z.string().uuid().optional(),
        timezone: z.string().min(1).max(80).optional()
    }).strict().optional(),
    audio: z.enum(['voice', 'text', 'muted']).optional(),
    history: z.array(z.object({ question, reply }).strict()).max(4)
}).strict()
const decision = z.object({ confirmation: z.string().uuid(), decision: z.enum(['apply', 'cancel']) }).strict()
const output = z.object({ text: reply }).strict()
let active = 0

/** One bounded line per connection. Only send words, audio mode and the selected menu to the model. */
function askLocal(path: string, body: string, signal: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted()
        const socket = createConnection({ path })
        let data = ''
        let done = false
        const stop = () => finish()
        const timer = setTimeout(stop, 20_000)
        function finish(text?: string) {
            if (done) return
            done = true
            clearTimeout(timer)
            signal.removeEventListener('abort', stop)
            socket.destroy()
            if (text) resolve(text)
            else reject(new Error('Local conversation unavailable'))
        }
        signal.addEventListener('abort', stop, { once: true })
        socket.setEncoding('utf8')
        socket.on('error', stop)
        socket.on('close', stop)
        socket.once('connect', () => socket.write(body + '\n'))
        socket.on('data', chunk => {
            data += chunk
            if (data.length > 8192) return stop()
            if (!data.includes('\n')) return
            try {
                const result = output.parse(JSON.parse(data))
                if (/<\/?think\b/i.test(result.text)) return stop()
                finish(result.text)
            } catch { stop() }
        })
    })
}

function replyWith(result: unknown) {
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
}

/** The caller supplies an authenticated work port. The model receives neither that port nor the cursor.
 * A confirmation never queues behind inference and can originate only from the dedicated decision input. */
export async function companionResponse(
    request: Request, path = process.env.MATEMIND_COMPANION_SOCKET, workspace?: Workspace
): Promise<Response> {
    const error = (status: number) => Response.json({ error: 'Companion unavailable' }, { status })
    if (Number(request.headers.get('content-length')) > 24_576) return error(413)
    const body = await request.json().catch(() => null)
    const approval = decision.safeParse(body)
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(24_000)])
    if (approval.success) {
        if (!workspace) return error(403)
        return replyWith(await resolveDecision(workspace, approval.data, signal))
    }
    const parsed = input.safeParse(body)
    if (!parsed.success) return error(400)
    const { context, ...words } = parsed.data
    const complete = async (prompt?: { directory: string; menu?: string }) => {
        if (!path || active >= 2) throw Error('Model unavailable')
        active++
        try {
            return await askLocal(path, JSON.stringify({
                ...words, ...prompt, history: prompt?.menu ? [] : words.history
            }), signal)
        } finally {
            active--
        }
    }
    try {
        if (!workspace) return replyWith({ text: await complete() })
        const result = await workTurn(workspace, words.question, context ?? {}, complete, signal)
        return replyWith(result)
    } catch {
        return error(active >= 2 ? 429 : 503)
    }
}
