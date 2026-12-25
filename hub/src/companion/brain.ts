import { randomUUID } from 'node:crypto'
import { z } from 'zod'

/**
 * 小哈的大脑桥：把小脑（实时语音）交来的问题，转给 Matemind 里常驻的「小哈」员工会话，再把它的结论取回来。
 *
 * 结构：
 * - 小脑用后台工具派活，派活前自己先说一句垫话，不等结果就继续听用户说话。
 * - 每次派活是一条 consult 记录：pending → delivered → answered | timed_out | failed | cancelled。
 * - 请求只带问题和最近 6 轮对话。内层超时（默认 150 秒）短于小脑那一侧的等待上限。
 * - 超时、离线、出错都回一句固定兜底话（instruction），小脑照着说，不让用户干等。
 *
 * 大脑的回复约定：最后单独一行「小哈说：……」，这一行会被小脑念出来，可能经过云端语音。
 * 其余内容只留在 Matemind 会话里，不出这个模块。
 */

export type ConsultStatus = 'pending' | 'delivered' | 'answered' | 'timed_out' | 'failed' | 'cancelled'
export type ConsultTurn = { q: string; a: string }
export type ConsultView = {
    id: string
    status: ConsultStatus
    /** 每次状态或步数变化加一。长轮询用它判断有没有新东西。 */
    version: number
    /** 小脑要说的话：大脑的「小哈说」，或者固定兜底话。只在终态出现。 */
    instruction?: string
    /** 大脑已经调用了几次工具。小脑可以据此说「还在查」。 */
    steps: number
    timings: { createdAt: number; deliveredAt?: number; answeredAt?: number }
}

/** 大脑所在的 Matemind。只用三个固定的读写口，由宿主用本次登录的身份实现。 */
export type BrainPort = {
    wake: (text: string, signal: AbortSignal) => Promise<{ sessionId: string }>
    messages: (sessionId: string, signal: AbortSignal) => Promise<unknown[]>
}

export const consultInput = z.object({
    question: z.string().trim().min(1).max(500),
    tail: z.array(z.object({ q: z.string().max(500), a: z.string().max(600) }).strict()).max(6).optional(),
    callId: z.string().uuid()
}).strict()
export type ConsultInput = z.infer<typeof consultInput>

export type BrainLimits = {
    answerMs: number; fastPollMs: number; slowPollMs: number; fastWindowMs: number
    perOwner: number; keepMs: number; sayChars: number
}

export const BRAIN_LIMITS: BrainLimits = {
    /** 大脑必须在这之前给出结论。留 30 秒余量给小脑播报。 */
    answerMs: 150_000,
    /** 前 10 秒查得勤一点，之后放慢。 */
    fastPollMs: 700,
    slowPollMs: 1_500,
    fastWindowMs: 10_000,
    /** 一个登录同时最多等几件事。多了先让用户等一等。 */
    perOwner: 2,
    /** 终态记录留多久，给迟到的长轮询看结果。 */
    keepMs: 10 * 60_000,
    sayChars: 120
}

export const FALLBACK = {
    offline: 'Matemind 那边现在连不上。跟用户说一声你记下了，等 Matemind 恢复再查，不要编结果。',
    timeout: 'Matemind 这次没在规定时间内答完。告诉用户还在处理，结果会留在 Matemind 的小哈会话里，不要编结果。',
    failed: 'Matemind 这次出错了，没拿到结论。如实告诉用户没查到，可以换个说法再问一次。',
    empty: 'Matemind 答完了，但没有给出能念的一句话。告诉用户结果在 Matemind 的小哈会话里。'
} as const

type Record = ConsultView & { owner: string; callId: string; controller: AbortController }

const textBlock = z.object({ type: z.literal('text'), text: z.string() })
const toolBlock = z.object({ type: z.literal('tool_use') })
const assistantOutput = z.object({
    role: z.literal('agent'),
    content: z.object({
        type: z.literal('output'),
        data: z.object({
            type: z.literal('assistant'),
            message: z.object({ content: z.array(z.unknown()) })
        })
    })
})
const userText = z.object({ role: z.literal('user'), content: z.object({ type: z.literal('text'), text: z.string() }) })
const readyEvent = z.object({ role: z.literal('agent'), content: z.object({ type: z.literal('event'), data: z.object({ type: z.literal('ready') }) }) })
const message = z.object({ seq: z.number(), content: z.unknown() })

/** 能念出来的一句。去掉链接、长串标识、路径和疑似口令，超长截断。 */
export function speakable(text: string): string | undefined {
    const line = text
        .replace(/`[^`]*`/g, '')
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/(?:~|\/)[\w.\-/]{6,}/g, '')
        .replace(/\b[A-Za-z0-9_-]{20,}\b/g, '')
        .replace(/[*_#>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    if (!line) return undefined
    if (/(?:bearer |password|api.?key|token|secret|口令|令牌|密钥|密码|验证码|私钥)/i.test(line)) return undefined
    return line.length > BRAIN_LIMITS.sayChars ? line.slice(0, BRAIN_LIMITS.sayChars - 1) + '…' : line
}

/** 从大脑这一轮的全部文字里取「小哈说」。没写这一行时取最后一段的第一句，并标记出来。 */
export function extractSay(texts: string[]): string | undefined {
    for (let i = texts.length - 1; i >= 0; i--) {
        const match = texts[i].match(/^\s*小哈说[:：]\s*(.+)$/m)
        if (match) return speakable(match[1])
    }
    const last = texts.at(-1)?.trim()
    if (!last) return undefined
    const first = last.split(/\n\s*\n/)[0].split(/(?<=[。！？!?])/)[0]
    return speakable(first)
}

/** 发给大脑的那条消息。rid 用来在会话里认出这一条和它之后的回复。 */
export function envelope(id: string, input: ConsultInput, now = new Date()): string {
    const tail = (input.tail ?? []).map(t => `- 用户：${t.q}\n  小哈：${t.a}`).join('\n')
    return [
        `[小哈语音 · rid=${id}]`,
        `用户刚才用语音问（语音识别，可能有错字或同音字）：「${input.question}」`,
        tail ? `最近几轮对话：\n${tail}` : '',
        `现在时间：${now.toISOString()}`,
        '',
        '你是小哈的大脑。用 Matemind 工具查清楚再答：find 列会话、员工、机器、任务、定时和报告，get 看一项的详情，stats 看需要用户处理的事、负载和近 7 天结果，send 去问别的会话或员工（kind=ask，回复会作为新消息回到这里）。',
        '规则：',
        '1. 语音请求没经过确认，可能听错。不做写入或不可逆的操作。需要操作时，说清要做什么，请用户到 Matemind 页面确认。',
        '2. 回复的最后单独一行写：小哈说：<一到两句口语结论，60 字以内，带关键数字>。',
        '3. 「小哈说」这一行会被语音念出来，可能经过云端语音服务。不写会话 ID、路径、链接、口令和别人的隐私。',
        '4. 依据和细节写在「小哈说」之前，用户会在 Matemind 里看。'
    ].filter(line => line !== '').join('\n')
}

/** 只看 rid 那条消息之后的内容：大脑的文字、工具调用次数、有没有答完。 */
export function readTurn(raw: unknown[], id: string): { found: boolean; texts: string[]; steps: number; done: boolean } {
    const rows = raw.map(row => message.safeParse(row)).filter(r => r.success).map(r => r.data).sort((a, b) => a.seq - b.seq)
    const marker = `rid=${id}]`
    const start = rows.findIndex(row => {
        const user = userText.safeParse(row.content)
        return user.success && user.data.content.text.includes(marker)
    })
    if (start < 0) return { found: false, texts: [], steps: 0, done: false }
    const texts: string[] = []
    let steps = 0
    for (const row of rows.slice(start + 1)) {
        // 下一条用户消息说明这一轮已经被别的输入接上了。只认它之前的内容。
        if (userText.safeParse(row.content).success) return { found: true, texts, steps, done: true }
        if (readyEvent.safeParse(row.content).success) return { found: true, texts, steps, done: true }
        const output = assistantOutput.safeParse(row.content)
        if (!output.success) continue
        for (const block of output.data.content.data.message.content) {
            const text = textBlock.safeParse(block)
            if (text.success && text.data.text.trim()) texts.push(text.data.text)
            else if (toolBlock.safeParse(block).success) steps++
        }
    }
    return { found: true, texts, steps, done: false }
}

/**
 * 任务表加派活循环。一个进程一个实例。记录只在内存里，重启即失效；
 * 大脑会话里的原始问答不受影响，用户可以在 Matemind 里看到。
 */
export class BrainDesk {
    private readonly records = new Map<string, Record>()
    private readonly waiters = new Map<string, Set<() => void>>()

    constructor(
        private readonly port: BrainPort,
        private readonly limits: BrainLimits = BRAIN_LIMITS,
        private readonly now: () => number = Date.now,
        private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void> = abortableSleep
    ) {}

    ask(owner: string, input: ConsultInput): ConsultView | 'busy' {
        this.sweep()
        const open = [...this.records.values()].filter(r => r.owner === owner && (r.status === 'pending' || r.status === 'delivered'))
        if (open.length >= this.limits.perOwner) return 'busy'
        const id = randomUUID()
        const record: Record = {
            id, owner, callId: input.callId, status: 'pending', version: 1, steps: 0,
            timings: { createdAt: this.now() }, controller: new AbortController()
        }
        this.records.set(id, record)
        void this.run(record, input)
        return view(record)
    }

    get(owner: string, id: string): ConsultView | undefined {
        const record = this.records.get(id)
        return record && record.owner === owner ? view(record) : undefined
    }

    /** 等到版本号超过 since，或到 waitMs。不改变任何状态。 */
    async wait(owner: string, id: string, since: number, waitMs: number, signal: AbortSignal): Promise<ConsultView | undefined> {
        const first = this.get(owner, id)
        if (!first || first.version > since || waitMs <= 0) return first
        await new Promise<void>(resolve => {
            const listeners = this.waiters.get(id) ?? new Set()
            this.waiters.set(id, listeners)
            const done = () => {
                clearTimeout(timer)
                signal.removeEventListener('abort', done)
                listeners.delete(done)
                resolve()
            }
            const timer = setTimeout(done, waitMs)
            signal.addEventListener('abort', done, { once: true })
            listeners.add(done)
        })
        return this.get(owner, id)
    }

    /** 小脑不再等这件事。大脑那边不打断，它的回复照常留在 Matemind 会话里。 */
    cancel(owner: string, id: string): ConsultView | undefined {
        const record = this.records.get(id)
        if (!record || record.owner !== owner) return undefined
        if (record.status === 'pending' || record.status === 'delivered') {
            record.controller.abort()
            this.update(record, { status: 'cancelled' })
        }
        return view(record)
    }

    /** 挂断时调用：这通电话的所有未完成请求都不再等。 */
    endCall(owner: string, callId: string) {
        for (const record of this.records.values()) {
            if (record.owner === owner && record.callId === callId) this.cancel(owner, record.id)
        }
    }

    private update(record: Record, patch: Partial<Pick<Record, 'status' | 'instruction' | 'steps'>>) {
        Object.assign(record, patch)
        if (patch.status === 'delivered') record.timings.deliveredAt = this.now()
        if (patch.status && !['pending', 'delivered'].includes(patch.status)) record.timings.answeredAt = this.now()
        record.version++
        for (const wake of this.waiters.get(record.id) ?? []) wake()
    }

    private finish(record: Record, status: ConsultStatus, instruction: string) {
        if (record.status !== 'pending' && record.status !== 'delivered') return
        this.update(record, { status, instruction })
    }

    private async run(record: Record, input: ConsultInput) {
        const deadline = record.timings.createdAt + this.limits.answerMs
        const signal = AbortSignal.any([record.controller.signal, AbortSignal.timeout(this.limits.answerMs)])
        let sessionId: string
        try {
            sessionId = (await this.port.wake(envelope(record.id, input), signal)).sessionId
        } catch {
            if (!record.controller.signal.aborted) this.finish(record, 'failed', FALLBACK.offline)
            return
        }
        // cancel() may have run while wake was in flight.
        if ((record.status as ConsultStatus) !== 'pending') return
        this.update(record, { status: 'delivered' })
        let misses = 0
        while (record.status === 'delivered') {
            const elapsed = this.now() - record.timings.createdAt
            if (this.now() >= deadline) return this.finish(record, 'timed_out', FALLBACK.timeout)
            try {
                await this.sleep(elapsed < this.limits.fastWindowMs ? this.limits.fastPollMs : this.limits.slowPollMs, signal)
            } catch {
                if (record.controller.signal.aborted) return
                return this.finish(record, 'timed_out', FALLBACK.timeout)
            }
            let turn: ReturnType<typeof readTurn>
            try {
                turn = readTurn(await this.port.messages(sessionId, signal), record.id)
                misses = 0
            } catch {
                if (record.controller.signal.aborted) return
                // 连续三次读不到会话就当作出错，不再空等到超时。
                if (++misses >= 3) return this.finish(record, 'failed', FALLBACK.failed)
                continue
            }
            if (turn.steps !== record.steps) this.update(record, { steps: turn.steps })
            if (!turn.done) continue
            const say = extractSay(turn.texts)
            return this.finish(record, say ? 'answered' : 'failed', say ?? FALLBACK.empty)
        }
    }

    private sweep() {
        const cutoff = this.now() - this.limits.keepMs
        for (const [id, record] of this.records) {
            const end = record.timings.answeredAt
            if (end !== undefined && end < cutoff) {
                this.records.delete(id)
                this.waiters.delete(id)
            }
        }
    }
}

function view(record: Record): ConsultView {
    const { id, status, version, instruction, steps, timings } = record
    return { id, status, version, instruction, steps, timings: { ...timings } }
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason)
        const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve() }, ms)
        const stop = () => { clearTimeout(timer); reject(signal.reason) }
        signal.addEventListener('abort', stop, { once: true })
    })
}

/** 用一个已登录的 Matemind 读写口实现大脑端口。只碰三条固定路径。 */
export function hubBrainPort(employeeId: string, dispatch: (path: string, init: RequestInit) => Promise<Response>): BrainPort {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(employeeId)) throw Error('Invalid brain employee')
    return {
        async wake(text, signal) {
            const response = await dispatch(`/api/employees/${employeeId}/wake`, {
                method: 'POST', signal,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text, source: 'companion' })
            })
            if (!response.ok) throw Error('Brain unavailable')
            return z.object({ sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(await response.json())
        },
        async messages(sessionId, signal) {
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) throw Error('Invalid session')
            const response = await dispatch(`/api/sessions/${sessionId}/messages?limit=100`, { method: 'GET', signal })
            if (!response.ok) throw Error('Brain unreadable')
            return z.object({ messages: z.array(z.unknown()) }).parse(await response.json()).messages
        }
    }
}
