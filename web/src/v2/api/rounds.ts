import { inTwo } from '@/i18n/runtime'
import type { Turn } from './model'

/** A conversation as pages: one question a page, with the answers and the reports that came of it. */
type Me = Extract<Turn, { role: 'me' }>
type Ag = Extract<Turn, { role: 'agent' }>
type Peer = Extract<Turn, { role: 'peer' }>
/** p: what this one had with other employees for it. */
export type Round = { q: Me | null; a: Ag[]; p?: Peer[] }

/* What the old app put around a message for the session that reads it. Nothing of it is for a person but the name of who wrote. */
const GROUP = /\s*\[(?:MATEMIND|HAQI)_GROUP_TASK_CONTEXT\][\s\S]*?\[\/(?:MATEMIND|HAQI)_GROUP_TASK_CONTEXT\]\s*/g // HAQI: before the Matemind rename
const HOUSEKEEPING = /\s*\[(?:Matemind|HAQI) 整理记忆\][\s\S]*$/ // HAQI: before the Matemind rename
const PASSED_ON = /^\[(?:Matemind|HAQI) 转交\][^\n]*\n+/ // HAQI: before the Matemind rename
const MERGED = /^\[(?:Matemind|HAQI) 合并消息\][^\n]*\n+/ // HAQI: before the Matemind rename
const PART = /^--- 第 \d+ 条 ---\n/m
const INNER = /\n\[(?:Matemind|HAQI) 消息 · from=(.*?) · kind=[^\]]*\]\s*/g // HAQI: before the Matemind rename
const ENVELOPE = /^\[(?:Matemind|HAQI) 消息 · from=(.*?) · kind=[^\]]*\]\s*/ // HAQI: before the Matemind rename
const CLONE = /^\[分身「(.+?)」（[0-9a-f-]{8,}）发来\]\s*/
const TASK = /^\[(?:(?:MATEMIND|HAQI)_TASK_\w+|(?:Matemind|HAQI) 任务\S*)\]\s*(?:任务 [0-9a-f]{8,}：)?/ // HAQI: before the Matemind rename
const SYSTEM = /^\[(?:Matemind|HAQI)(?:_\w+| [^\]]*)\]\s*/ // HAQI: before the Matemind rename

/** 「session/…（🛠️ Matemind · v2 架构师…）」 → Matemind: the employee. A run of a schedule and the planner of a task are no employees. */
function senderOf(raw: string): string {
    if (raw === 'hub') return '系统'
    const label = /（([\s\S]*)）$/.exec(raw)?.[1] ?? ''
    if (label.startsWith('⏰')) return inTwo('定时', 'Schedule')
    const name = label.replace(/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}\s]+/u, '').split(' · ')[0]!.trim()
    if (/^(规划|执行|合并)$/.test(name)) return `任务${name}`
    // A date or an id is no name.
    return name && name.length <= 24 && !/^[\d/:\s-]+$|[0-9a-f]{6,}/.test(name) ? name : '另一位员工'
}

/** Another message joined onto this one. */
const inner = (_: string, who: string) => `\n${senderOf(who)}：`

/** A question as people read it: who wrote it when it was not the user, and the words without what only sessions need. */
export function cleanQuestion(text: string): { from: string | null; text: string } {
    let t = text.replace(GROUP, '\n').replace(PASSED_ON, '').trim()
    if (MERGED.test(t)) {
        const all = t.replace(MERGED, '').split(PART).map((p) => p.trim()).filter(Boolean).map(cleanQuestion), who = [...new Set(all.map((p) => p.from ?? '另一位员工'))]
        return { from: who.join('、'), text: all.map((p) => (who.length > 1 ? `${p.from ?? '另一位员工'}：${p.text}` : p.text)).join('\n\n') }
    }
    const m = ENVELOPE.exec(t), clone = m ? null : CLONE.exec(t), task = m || clone ? null : TASK.exec(t), system = m || clone || task ? null : SYSTEM.exec(t)
    const from = m ? senderOf(m[1]!) : clone ? clone[1]!.split(' · ').at(-1)!.replace(/（[^）]*）$/, '') : task ? '任务' : system ? '系统' : null
    if (!from) return { from, text: t.replace(INNER, inner) }
    t = t.slice((m ?? clone ?? task ?? system)![0].length).replace(HOUSEKEEPING, '').trim()
    t = t.replace(INNER, inner)
    if (task) t = t.replace(/（[0-9a-f]{8,}）/g, '')
    if (from === '系统' && /^No answer to your ask/.test(t)) t = '问别人的那句，到时间了还没有回音。'
    return { from, text: t }
}

/** One question a round (v1 一问一页): each thing you said opens a round; answers before your first words make one. */
export function roundsOf(turns: Turn[]): Round[] {
    const out: Round[] = []
    for (const t of turns) {
        if (t.role === 'me') out.push({ q: t, a: [] })
        else if (t.role === 'peer' || !t.thinking) {
            if (!out.length) out.push({ q: null, a: [] })
            const r = out[out.length - 1]!
            if (t.role === 'peer') (r.p ??= []).push(t); else r.a.push(t)
        }
    }
    return out
}

const LINK = /\[([^\]]{1,80})\]\((https?:\/\/[^)\s]*\/share\/r\/([A-Za-z0-9_-]{16,}))\)|(https?:\/\/\S*\/share\/r\/([A-Za-z0-9_-]{16,}))/g
/** The reports of a round, as cards: report blocks (by id) and report links in the text (by share token). */
export function reportsOf(r: Round): { key: string; title: string }[] {
    const seen = new Set<string>()
    const out: { key: string; title: string }[] = []
    for (const a of r.a) {
        for (const b of a.blocks) if (b.kind === 'report' && !seen.has(b.reportId)) { seen.add(b.reportId); out.push({ key: b.reportId, title: b.title }) }
        for (const m of a.text.matchAll(LINK)) {
            const token = m[3] ?? m[5]!
            if (seen.has(token)) continue
            seen.add(token)
            // reportGet takes a share token too.
            out.push({ key: token, title: m[1] ?? '' })
        }
    }
    return out
}

/**
 * What a page shows first: the last words that say how it stands. Words said on the way count only when there is nothing else, and what
 * is not about the user's words on the page never does. shown: the page keeps to this one, also when a newer one is there.
 * failed: the newest thing on the page is a failure; it stands over `top`, which is still the last that was said.
 */
export function newestOf(a: Ag[], shown?: string): { top?: Ag; failed?: Ag; rest: Ag[]; first?: Ag } {
    const all = a.filter((t) => t.text.trim() || t.error), till = shown ? all.findIndex((t) => t.id === shown) : -1, seen = till < 0 ? all : all.slice(0, till + 1)
    const ends = seen.filter((t) => !t.aside), end = ends.at(-1) ?? seen.findLast((t) => t.aside !== 'other'), top = end?.error ? ends.findLast((t) => !t.error) ?? end : end, failed = end !== top ? end : undefined
    const rest = all.filter((t) => t !== top && t !== failed)
    return { top, failed, rest, first: rest.find((t) => !t.aside && !t.late) ?? rest.find((t) => !t.aside) ?? rest[0] }
}

/** What was said about the user's words on the page, with the reports it brought. */
export const aboutAsked = (r: Round): Round => ({ ...r, a: r.a.filter((t) => t.aside !== 'other') })

/** The report that goes with the words on top: their own, else the last one that is about the user's words. None: the reports here are about something else. */
export function leadReport(r: Round, top?: Ag): string | undefined {
    return (top && reportsOf({ q: null, a: [top] }).at(-1) || reportsOf(aboutAsked(r)).at(-1))?.key
}
