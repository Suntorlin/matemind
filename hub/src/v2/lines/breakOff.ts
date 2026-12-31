/**
 * 叫停马上送到: an order to stop, from the user or from the line above, breaks off the round that runs, and the next round reads it.
 *
 * Only words that say it openly count: they begin with it (「停：…」, 「先停一下手上的事」), or put it down as of now (「现在：不要发布」).
 * Everything else waits for its turn as before, and is shown under the round before it (behind.ts).
 *
 * A step is never cut in half: a deploy, a push or a paid job that was sent off cannot be called back by ending its process. The
 * round ends when the running step has its result. When nobody can tell what runs, nothing is broken off.
 */
import type { Database } from 'bun:sqlite'
import { ownWords } from '../kernel/ownWords'
import { partsOf } from './agentMessage'
import { OF_A_CLOSED_ONE } from './closeNotice'
import type { SleepReport } from './sleep'
import { scrub } from './steps'
import type { QueueRow, RoundRow } from './store'

/* ------------------------------------------------------------- the words */

const END = '(?:\\s*[：:，,。；;！!\\n]|\\s*$)', REST = '[^：:，,。；;！!\\n]'
/** What may stand in front of it. */
const LEAD = '(?:\\[m:[^\\]]+\\]\\s*)?(?:【[^】\\n]{1,12}】\\s*)?(?:(?:请|你们?|都|全部|现在|马上|立刻|立即|赶紧|赶快|先)\\s*)*'
const STOP = '(?:停一下|停一停|停下来?|停手|停工|停止|停掉|叫停|暂停|停(?![止掉下手工]))'
const OPENS = [
    // 「停：」「马上停，」「叫停」
    new RegExp(`^${LEAD}${STOP}${END}`),
    // 「停下 abc1234，」「停在 abc1234，」, but not 「停得对」「停了」
    new RegExp(`^${LEAD}(?:停下来?|停在)\\s*${REST}{1,20}${END}`),
    // 「先停第二步：」
    new RegExp(`^${LEAD}${STOP}(?!得|了|过|的|时|条件|原因|说明)${REST}{1,14}[：:]`),
    // 「停掉所有打印，」「先停一下手上的事，」: its own work. 「停掉旧服务，再换库」 is a job like any other.
    new RegExp(`^${LEAD}${STOP}\\s*(?:手上|手里|手头|当前|这一?(?:轮|步|批|条)|所有|全部|一切|剩下)${REST}{0,16}${END}`),
    // 「先别提交任何订单，」: a step that cannot be called back, forbidden in the first words
    new RegExp(`^${LEAD}(?:先别|先不要|别再|不要再)(?:再|继续)?(?:提交|生成|花|推送|部署|上线|发布|发送|合并|合入)`),
]
/** 「现在：不要发布，不要花钱」, wherever it stands. A 「不推送」 among the terms of a job is none: every brief has it. */
const AS_OF_NOW = /(?:^|[。！!；;\n]|更正[，,])\s*(?:从现在起|现在|马上生效|立即生效|即刻生效)\s*[：:，,]\s*(?:请|都|先)*\s*(?:不要|别|先别|停)/
/** The user took a decision back on a page (desk/asks.ts takeBack writes these words). */
const WITHDRAWN = /^撤回：[\s\S]*先别按它做/

export function isStopOrder(text: string): boolean {
    const words = ownWords(text).trim()
    return OPENS.some((re) => re.test(words)) || AS_OF_NOW.test(words) || WITHDRAWN.test(words)
}

/* --------------------------------------------------------- what runs now */

export interface Step { id: string; tool: string }
/** Newest messages of a round that are read for it. A step stays open longer than this only among hundreds of others. */
const LOOK_BACK = 400
/** They only read: nothing is left half done when they end early. */
const ONLY_READS = /^(?:Read|Grep|Glob|LS|WebSearch|WebFetch|ToolSearch|TodoWrite|mcp__matemind__(?:find|get|whoami|memory_search))$/

/** The steps of the round that have no result yet, but for those that only read. null: nobody can tell. */
export function openSteps(db: Database, sessionId: string, since: number): Step[] | null {
    let rows: { content: string }[]
    try {
        rows = db.query<{ content: string }, [string, number, number]>('SELECT content FROM messages WHERE session_id = ? AND created_at >= ? ORDER BY seq DESC LIMIT ?').all(sessionId, since, LOOK_BACK)
    } catch {
        return null // no session layer here (drills, unit tests)
    }
    if (!rows.length) return null
    const open = new Map<string, Step>(), done = new Set<string>()
    for (const row of rows) {
        // Most messages are long results and words; a step says so in one of these two ways.
        if (!row.content.includes('tool')) continue
        let parts: ReturnType<typeof partsOf>['parts']
        try { parts = partsOf((JSON.parse(row.content) as { content?: never }).content).parts } catch { continue }
        for (const p of parts) {
            if (p.type === 'tool_result' && p.tool_use_id) done.add(p.tool_use_id)
            else if (p.type === 'tool_use' && p.id && p.name && !ONLY_READS.test(p.name)) open.set(p.id, { id: p.id, tool: p.name })
        }
    }
    return [...open.values()].filter((s) => !done.has(s.id))
}

/**
 * What its CLI says still runs beside the turn and would end with it ('sleep-check'): commands sent to the background, sub-agents,
 * monitors. A command that left the session (nohup) goes on without it, a server is no work, and timers are set again.
 */
export function endsWithIt(report: SleepReport): string[] {
    const stays = new Set(report.leftovers.filter((l) => l.detached).map((l) => `后台命令：${l.command.slice(0, 80)}`))
    return report.busy.filter((b) => !/^(?:正在干活|有消息在排队|约好了稍后自己醒来|页面上开着它的终端|有人连着的服务：.*|\d+ 个会话内定时)$/.test(b) && !stays.has(b))
}

/* ------------------------------------------------------ who waits for it */

export interface Stop { round: RoundRow; order: QueueRow; /** 'user', or the line above. */ by: string }

/** Rounds that run while an order to stop, written after they began, waits behind them. */
export function stopsWaiting(db: Database, namespace: string, isAbove: (lineId: string, of: string) => boolean): Stop[] {
    const rows = db.query<QueueRow & { actor: string; running: string }, [string]>(
        `SELECT q.*, c.actor_id AS actor, r.id AS running FROM line_rounds r JOIN line_queue q ON q.destination_line_id = r.destination_line_id AND q.status = 'pending' AND q.kind IN ('message','ask','tell') AND q.created_at > r.created_at
         JOIN line_commands c ON c.id = q.command_id WHERE r.status = 'running' AND r.namespace = ? AND c.request_id NOT LIKE '${OF_A_CLOSED_ONE}%' ORDER BY q.created_at, q.rowid`).all(namespace)
    const out = new Map<string, Stop>()
    for (const { actor, running, ...order } of rows) {
        if (out.has(running) || !isStopOrder(order.text)) continue
        const by = orderedBy(order, actor, isAbove)
        const round = by && db.query<RoundRow, [string]>('SELECT * FROM line_rounds WHERE id = ?').get(running)
        // What the user said in this line comes before what the line above says: it is answered to its end.
        if (!by || !round || brokenBy(db, round.id) || (by !== 'user' && holdsUserWords(db, round.id))) continue
        out.set(running, { round, order, by })
    }
    return [...out.values()]
}

function orderedBy(q: QueueRow, actor: string, isAbove: (lineId: string, of: string) => boolean): string | null {
    if (!q.sender_line_id) return actor === 'user' ? 'user' : null
    return isAbove(q.sender_line_id, q.destination_line_id) ? q.sender_line_id : null
}

/** The user wrote in this round, or gave an answer that is in it. */
export const holdsUserWords = (db: Database, roundId: string): boolean =>
    db.query("SELECT 1 FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.round_id = ? AND q.sender_line_id IS NULL AND q.kind = 'message' AND (c.actor_id = 'user' OR c.request_id LIKE 'answered:%') LIMIT 1").get(roundId) !== null

/** line_queue.error of what was worked on then, with who said it. It is in the table, so a restart in between changes nothing. */
const BROKEN = 'broken off by '
export const brokenMark = (by: string): string => `${BROKEN}${by}`
export const brokenByOf = (error: string | null): string | null => (error?.startsWith(BROKEN) ? error.slice(BROKEN.length) : null)
export const brokenBy = (db: Database, roundId: string): string | null =>
    brokenByOf(db.query<{ error: string }, [string, string]>('SELECT error FROM line_queue WHERE round_id = ? AND error LIKE ? LIMIT 1').get(roundId, `${BROKEN}%`)?.error ?? null)

/* ------------------------------------------------- what the session reads */

const short = (text: string, max: number): string => { const t = scrub(ownWords(text).replace(/\s+/g, ' ').trim()); return t.length > max ? `${t.slice(0, max)}…` : t }

/** The round before this one was broken off: said once, in the round that follows it. */
export function brokenNote(db: Database, round: Pick<RoundRow, 'destination_line_id' | 'created_at' | 'id'>): string {
    const last = db.query<RoundRow, [string, number, string]>('SELECT * FROM line_rounds WHERE destination_line_id = ? AND created_at <= ? AND id <> ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(round.destination_line_id, round.created_at, round.id)
    const by = last?.status === 'aborted' || last?.status === 'failed' ? brokenBy(db, last.id) : null
    if (!last || !by) return ''
    const had = db.query<QueueRow, [string]>('SELECT * FROM line_queue WHERE round_id = ? ORDER BY created_at, rowid').all(last.id)
    const at = db.query<{ data: string }, [string, number, number]>("SELECT data FROM line_events WHERE line_id = ? AND type = 'tool_call' AND at BETWEEN ? AND ? ORDER BY id DESC LIMIT 1").get(last.destination_line_id, last.created_at, last.finished_at ?? round.created_at)
    const step = at ? (JSON.parse(at.data) as { tool?: string; command?: string }) : null
    return [
        `${by === 'user' ? '用户' : '派活的人'}叫停了，所以你上一轮没做完就停在这里。先照叫停的话做；它没提到的部分，读完再决定要不要接着做。`,
        ...(step?.tool ? [`停下前最后一步是 ${step.tool}${step.command ? `：${short(step.command, 160)}` : ''}，这一步已经做完。`] : []),
        '先查清哪些已经做了（提交、推送、部署、花费），告诉叫停的人，不要重做。',
        '上一轮手上的是：', ...had.map((q) => `- ${q.kind === 'ask' ? `（还没回的 ask，thread ${q.work_line_id}）` : ''}${short(q.text, 120)}`),
    ].join('\n')
}

/** Orders to stop that wait behind this round and are not from one of its senders (those are in behind.ts already). Up to its claim, as there. */
export function stopsBehind(db: Database, round: Pick<RoundRow, 'id' | 'destination_line_id' | 'created_at'>, isAbove: (lineId: string, of: string) => boolean, free: (q: QueueRow) => boolean): string {
    const rows = db.query<QueueRow & { actor: string }, [string, number, string]>(
        `SELECT q.*, c.actor_id AS actor FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE q.destination_line_id = ?1 AND q.status = 'pending' AND q.kind IN ('message','ask','tell') AND q.created_at <= ?2 AND c.request_id NOT LIKE '${OF_A_CLOSED_ONE}%'
           AND NOT EXISTS (SELECT 1 FROM line_queue r WHERE r.round_id = ?3 AND r.sender_line_id = q.sender_line_id) ORDER BY q.created_at, q.rowid`).all(round.destination_line_id, round.created_at, round.id)
        .filter((q) => isStopOrder(q.text) && orderedBy(q, q.actor, isAbove) !== null && free(q))
    if (!rows.length) return ''
    return ['开始前先看：还有叫停的话排在后面，先照它做，随后它会单独送到，到时再回：', ...rows.map((q) => `- ${orderedBy(q, q.actor, isAbove) === 'user' ? '用户' : '派活的人'}：${short(q.text, 600)}`)].join('\n')
}
