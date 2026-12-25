import type { Store, StoredEmployee } from '../store'
import type { StoredConversationTurn, StoredReport } from '../store/types'
import type { EmployeeItemEventKind, StoredEmployeeItem } from '../store/employeeItemStore'
import { fromUser, mainSessionIds } from './employeeSessions'

/**
 * The recorder (记录员): it reads the turns of each employee's main sessions, only the user's line and the
 * employee's final reply, and files them under the things the employee works on (事项), with one line of progress
 * per thing. A small outside model does the reading (OpenRouter: Gemini or GPT), so the main sessions carry
 * nothing extra. Off, or before it catches up, the ledger falls back to one entry per report.
 */

/** Asks the model; returns its raw reply. Swappable for tests and for another provider. */
export type RecorderModel = (system: string, user: string) => Promise<string>

export const RECORDER_DEFAULT_MODEL = 'google/gemini-3.8-flash'
/** Thinking on the default model tripled the cost and cut the JSON short; the grouping is as good without it. */
export const RECORDER_DEFAULT_REASONING = 'minimal'
/** The first run reads back this far; later runs read only new turns. */
export const RECORDER_BACKFILL_MS = 3 * 24 * 60 * 60 * 1000
/** Turns per model call; the rest wait for the next run. */
const BATCH = 12
/** A closed turn is read after this, so a late report of the same turn is in. */
const SETTLE_MS = 60 * 1000
/**
 * A turn closes only when the next user message comes, so the newest turn of a session stays open. It is read once
 * the session is not busy and the turn has had nothing new for this long.
 */
const OPEN_SETTLE_MS = 3 * 60 * 1000
const USER_MAX = 800
const REPLY_MAX = 1500

export const RECORDER_SYSTEM = [
    '你是数字员工的记录员。你读员工主会话里的对话轮次：用户说了什么，员工最后回复了什么。你把每一轮归到一件事上，并写出每件事的最新进展。',
    '规则：',
    '1. 一件事是用户关心的一个具体事情，例如「上线博客方案」「官网改首页」。同一件事的后续提问、决定、进展和报告都归到它下面。',
    '2. 优先归到已有事项。确实是新的事情才新建。新事项名不超过 16 个字，用名词短语，不带日期。',
    '3. 寒暄、确认（好的、继续）、和任何事都无关的轮次，item 填 null。',
    '4. kind 只能是：ask（用户提出要做的事）、decision（用户做了选择或拍板）、progress（员工推进了事情、交代了结果）、report（这一轮员工发了报告）。',
    '5. note 用一句话写这一轮发生了什么，不超过 40 字，写事实，不写评价。同一批里第二次提到新事项时，写同样的 new:<名字>。',
    '6. 每件这次有更新的事，在 items 里写 progress：一句话的最新进展，不超过 50 字。事情明确做完了，done 填 true。',
    '只输出 JSON，不要别的文字：',
    '{"turns":[{"n":1,"item":"<已有事项 id>" 或 null 或 "new:<新事项名>","kind":"ask","note":"..."}],"items":[{"item":"<已有事项 id 或 new:新事项名>","progress":"...","done":false}]}'
].join('\n')

type PendingTurn = { turn: StoredConversationTurn; asker: 'user' | 'matemind'; reports: StoredReport[] }

function clip(text: string | null, max: number): string {
    const line = (text ?? '').trim()
    return line.length > max ? `${line.slice(0, max)}…` : line
}

function stamp(at: number): string {
    const date = new Date(at)
    const pad = (value: number) => String(value).padStart(2, '0')
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The closed turns of the employee's main sessions that the recorder has not read yet, oldest first. */
export function pendingTurns(store: Store, namespace: string, employee: StoredEmployee, now: number, isBusy: (sessionId: string) => boolean = () => false): PendingTurn[] {
    const since = now - RECORDER_BACKFILL_MS
    const sessionIds = mainSessionIds(store, namespace, employee).filter((id) => {
        const session = store.sessions.getSessionByNamespace(id, namespace)
        return !session || session.updatedAt >= since
    })
    const reports = store.reports.listForSessions(namespace, sessionIds, since)
    const out: PendingTurn[] = []
    for (const sessionId of sessionIds) {
        const cursor = store.employeeItems.cursor(sessionId)
        const busy = isBusy(sessionId)
        for (const turn of store.turns.getTurns(sessionId, 200)) {
            if (cursor !== null && turn.turnIndex <= cursor) continue
            if (turn.createdAt < since) continue
            const settled = turn.status === 'closed' ? now - turn.updatedAt >= SETTLE_MS : !busy && now - turn.updatedAt >= OPEN_SETTLE_MS
            // Turns after one that is not settled wait too, so the cursor never skips a turn.
            if (!settled) break
            const userLine = (turn.userPreview ?? '').trim()
            const reply = (turn.assistantPreview ?? '').trim()
            if (!userLine && !reply) continue
            const asker = userLine && fromUser(userLine) ? 'user' : 'matemind'
            // A turn started by Matemind (a clone's result, a notice) matters only for what the employee said back.
            if (asker === 'matemind' && !reply) continue
            const ownReports = reports.filter((report) => report.sessionId === sessionId && report.createdAt >= turn.createdAt && report.createdAt <= turn.updatedAt + 10_000)
            out.push({ turn, asker, reports: ownReports })
        }
    }
    return out.sort((a, b) => a.turn.createdAt - b.turn.createdAt)
}

export function recorderPrompt(items: StoredEmployeeItem[], turns: PendingTurn[]): string {
    const lines: string[] = ['已有事项：']
    if (items.length === 0) lines.push('（还没有）')
    for (const item of items) lines.push(`- id=${item.id}「${item.title}」${item.status === 'done' ? '（已完成）' : ''} 最新进展：${item.progress || '（无）'}`)
    lines.push('', '新的对话轮次：')
    turns.forEach((entry, index) => {
        lines.push(`### ${index + 1}（${stamp(entry.turn.createdAt)}）`)
        lines.push(`${entry.asker === 'user' ? '用户' : 'Matemind 转来的消息（分身或系统）'}：${clip(entry.turn.userPreview, USER_MAX) || '（无）'}`)
        lines.push(`员工最终回复：${clip(entry.turn.assistantPreview, REPLY_MAX) || '（无）'}`)
        for (const report of entry.reports) lines.push(`本轮报告：《${report.title}》${/```decide\b/.test(report.markdown) ? '（里面有等用户选择的问题）' : ''}`)
        lines.push('')
    })
    return lines.join('\n')
}

type ModelTurn = { n: number; item: string | null; kind: EmployeeItemEventKind; note: string }
type ModelItem = { item: string; progress: string; done: boolean }

const KINDS: EmployeeItemEventKind[] = ['ask', 'decision', 'progress', 'report']

/** The model's reply as turns and items; anything malformed is dropped, never guessed. */
export function parseRecorderReply(content: string, turnCount: number): { turns: ModelTurn[]; items: ModelItem[] } | null {
    const json = content.match(/\{[\s\S]*\}/)?.[0]
    if (!json) return null
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch {
        return null
    }
    const body = value as { turns?: unknown; items?: unknown }
    if (!Array.isArray(body.turns)) return null
    const turns: ModelTurn[] = []
    for (const raw of body.turns as Array<Record<string, unknown>>) {
        const n = Number(raw?.n)
        if (!Number.isInteger(n) || n < 1 || n > turnCount) continue
        const item = typeof raw.item === 'string' && raw.item.trim() ? raw.item.trim() : null
        const kind = KINDS.includes(raw.kind as EmployeeItemEventKind) ? raw.kind as EmployeeItemEventKind : 'progress'
        turns.push({ n, item, kind, note: clip(typeof raw.note === 'string' ? raw.note : '', 80) })
    }
    const items: ModelItem[] = []
    for (const raw of (Array.isArray(body.items) ? body.items : []) as Array<Record<string, unknown>>) {
        if (typeof raw?.item !== 'string' || !raw.item.trim()) continue
        items.push({ item: raw.item.trim(), progress: clip(typeof raw.progress === 'string' ? raw.progress : '', 100), done: raw.done === true })
    }
    return { turns, items }
}

/**
 * Reads up to one batch of new turns of the employee and files them. Returns how many turns it read; 0 when
 * nothing was new. A model failure throws and leaves the cursors alone, so the turns are read next time.
 */
export async function recordEmployee(store: Store, namespace: string, employee: StoredEmployee, model: RecorderModel, now: number, isBusy?: (sessionId: string) => boolean): Promise<number> {
    const pending = pendingTurns(store, namespace, employee, now, isBusy).slice(0, BATCH)
    if (pending.length === 0) return 0
    const items = store.employeeItems.list(namespace, employee.id, now - RECORDER_BACKFILL_MS).slice(0, 40)
    const reply = parseRecorderReply(await model(RECORDER_SYSTEM, recorderPrompt(items, pending)), pending.length)
    if (!reply) throw new Error('The recorder model gave no usable JSON')

    const known = new Map(items.map((item) => [item.id, item]))
    const created = new Map<string, StoredEmployeeItem>()
    const resolve = (ref: string, at: number): StoredEmployeeItem | null => {
        if (known.has(ref)) return known.get(ref)!
        // The model often names a thing it just made without "new:"; a known title is that thing.
        const byTitle = [...known.values()].find((item) => item.title === ref || `new:${item.title}` === ref)
        if (byTitle) return byTitle
        if (!ref.startsWith('new:')) return null
        const title = clip(ref.slice(4), 30)
        if (!title) return null
        const same = [...known.values(), ...created.values()].find((item) => item.title === title)
        if (same) return same
        const item = store.employeeItems.create({ namespace, employeeId: employee.id, title, at })
        created.set(ref, item)
        known.set(item.id, item)
        return item
    }

    for (const entry of reply.turns) {
        const { turn, reports } = pending[entry.n - 1]!
        if (!entry.item) continue
        const item = resolve(entry.item, turn.createdAt)
        if (!item) continue
        const report = reports[reports.length - 1] ?? null
        store.employeeItems.addEvent({
            itemId: item.id, namespace, sessionId: turn.sessionId, turnIndex: turn.turnIndex, userMessageId: turn.userMessageId,
            kind: report ? 'report' : entry.kind, note: entry.note || (report ? report.title : ''), reportId: report?.id ?? null, at: turn.createdAt
        })
        store.employeeItems.update(item.id, namespace, { at: turn.updatedAt, status: 'open' })
    }
    for (const entry of reply.items) {
        const item = resolve(entry.item, now)
        if (!item) continue
        store.employeeItems.update(item.id, namespace, { ...(entry.progress ? { progress: entry.progress } : {}), status: entry.done ? 'done' : 'open' })
    }
    // Every turn of the batch is read, the ones the model left out too: they were small talk.
    const last = new Map<string, number>()
    for (const { turn } of pending) last.set(turn.sessionId, Math.max(last.get(turn.sessionId) ?? -1, turn.turnIndex))
    for (const [sessionId, turnIndex] of last) store.employeeItems.setCursor(sessionId, namespace, turnIndex, now)
    return pending.length
}

/** One pass over every working employee; 小哈 keeps no ledger. Errors of one employee do not stop the others. */
export async function recordAll(store: Store, model: RecorderModel, now: () => number, skipEmployeeId: string | null, isBusy?: (namespace: string, sessionId: string) => boolean): Promise<number> {
    let read = 0
    for (const employee of store.employees.listAll()) {
        if (employee.status === 'retired' || employee.id === skipEmployeeId) continue
        try {
            read += await recordEmployee(store, employee.namespace, employee, model, now(), isBusy ? (sessionId) => isBusy(employee.namespace, sessionId) : undefined)
        } catch (error) {
            console.warn(`[Recorder] ${employee.name}: ${error instanceof Error ? error.message : String(error)}`)
        }
    }
    return read
}
