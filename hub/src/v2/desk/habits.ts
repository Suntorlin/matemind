/**
 * Two kinds of question that users tend to answer the same way every time:
 *   all    a list of changes is worked out: do all of it, or only a part? 「5 处都改 / 只改标题」. All, when that is what the employee recommends.
 *   go     「照这个方向往下做吗？」, 「要不要接着做？」, with 「行，照这个做」 recommended.
 * Such a question goes back to its employee, who does it to the end and shows the user the finished thing once.
 *
 * Left out on purpose, for users decide otherwise too often: what to do next, whether to take a small step first, whether a picture is
 * finished (they look and say what to change), and whether to go on looking into something.
 *
 * A habit is a clue and no approval: a question with a lock (locks.ts) never comes here, and the judge still looks for a risk the words do not show.
 * It is counted anew from the decisions each time (LEAST, SHARE, DAYS), so it ends by itself when the user begins to choose otherwise.
 * go also stands on words such as 「一次做完」, when they were asked something in this very item within a day.
 */
import type { V2Kernel } from '../kernel/ports'
import { parseOption } from './decide'
import { alwaysAsk, lockOf } from './locks'
import { decisionPayload } from '../inbox/store'

export const HABITS = { least: 5, share: 0.8, days: 30, dayMs: 86_400_000 } as const
/** A decision of the user that stands: the options as they were, without the mark of the recommended one, and what they took or wrote. */
export type Past = { ref: string; question: string; options: string[]; choice: string; at: number }
type Kind = 'all' | 'go'
export type Habit = { kind: Kind; /** The option they take. */ option: string; /** For the user, and the record. */ how: string; /** For the employee: what it stands on. */ because: string; ref: string }

const head = (text: string) => text.trim().split('\n')[0]!
/** An option without its remark. */
const bare = (label: string) => label.split(/[（(：:，,；;]/)[0]!.trim()

/** 「5 处都改」, 「两批都改，说明页只留一段」, 「都做：…」, 「全部改」. Not 「都不改」, 「都没有」, 「每桌最多 2 个」. */
const ALL = /^(?:这|那)?(?:\d+|[一二两三四五六七八九十]+)?\s*(?:处|项|条|批|样|个|件|张|部)?\s*(?:都|全部|全(?=[做改上放要])|一起)(?!不|先不|以后|别|没|还|行|可以|是)/
/** 「只改标题」, 「除了换海报…」, 「先不做」, 「都不改」. */
const LESS = /^(?:先)?只|^除了|^先|^都?(?:先)?不/
const takesAll = (label: string) => ALL.test(label.trim()) && !/先不|不[做改动]/.test(bare(label))

/** 「照这个方向往下做吗」, 「照这个方向，把剩下的页面做完」, 「要不要接着做」. Not a look at something finished, and not whether to look into a thing. */
const ONWARD = /(?:照|按|就)(?:着)?(?:这|此)(?:个|一)?(?:方向|版|样|稿|页|套|思路|方案)?.{0,14}(?:往下|接着|继续|做|画|拆|写|开发|铺)|(?:接着|继续)(?:往下)?(?:做|写|画|推进)|这个方向.{0,8}行不行/
const LOOK = /查|测试|跟踪|定稿|满意|对吗|对不对|质感|好看/
const GOES = /^(?:行|可以|对|好|接着|继续|照|按这)(?:[，,。：:、（(]|$|这|做|写|下|往)/
const goesOn = (label: string) => GOES.test(label.trim()) && !/但|先|再/.test(label.split(/[（(]/)[0]!)

/** The kind of a question and the option that says yes to it. By its words alone, so past ones, which no longer say what was recommended, are read the same way. */
export function kindOf(question: string, options: readonly string[]): { kind: Kind; at: number } | null {
    if (options.length < 2) return null
    if (takesAll(options[0]!) && options.some((o) => !takesAll(o) && LESS.test(o.trim()))) return { kind: 'all', at: 0 }
    const q = head(question), at = ONWARD.test(q) && !LOOK.test(q) ? options.findIndex(goesOn) : -1
    return at < 0 ? null : { kind: 'go', at }
}

/** 「不用分步」, 「一次做完」. */
const WHOLE = /(?:不用|不要|别|不需要).{0,4}(?:一步一步|分步)|一次做完|从头到尾.{0,6}做|(?:全部|都)一起做/
const NAMES: Record<Kind, string> = { all: '列好的改动问你全做还是做一部分', go: '问你照这个往下做行不行' }

/** past: newest first. asked: the user was asked something else in this item within a day. */
export function habitOf(question: string, labels: readonly string[], recommended: string | null, past: readonly Past[], now: number, asked: boolean): Habit | null {
    const it = kindOf(question, labels)
    // Only when the employee thinks so too: what they recommend is what is done.
    if (!it || recommended !== labels[it.at] || lockOf(question, labels) || alwaysAsk(question, labels)) return null
    const same = past.filter((p) => p.at > now - HABITS.days * HABITS.dayMs && p.at < now).flatMap((p) => { const k = kindOf(p.question, p.options); return k?.kind === it.kind && !lockOf(p.question, p.options) && !alwaysAsk(p.question, p.options) ? [{ p, yes: p.choice === p.options[k.at] }] : [] })
    const yes = same.filter((s) => s.yes), last = yes[0]
    if (last && same.length >= HABITS.least && yes.length / same.length >= HABITS.share) {
        const count = `近 ${HABITS.days} 天${NAMES[it.kind]}，${same.length} 次里 ${yes.length} 次选了「${it.kind === 'all' ? '全做' : '照着做'}」`
        return { kind: it.kind, option: labels[it.at]!, how: `${count}，他按推荐的做，做完给你看`, because: `${count.replaceAll('你', '他')}。最近一次：「${head(last.p.question).slice(0, 60)}」→「${last.p.choice.slice(0, 60)}」`, ref: last.p.ref }
    }
    const said = it.kind === 'go' && asked ? past.find((p) => p.at < now && !p.options.includes(p.choice) && WHOLE.test(p.choice)) : undefined
    return said ? { kind: it.kind, option: labels[it.at]!, how: `你说过「${said.choice.slice(0, 60)}」，他接着做完再给你看`, because: `他在一天内已经为这件事答过题，而且说过：「${said.choice.slice(0, 120)}」`, ref: said.ref } : null
}

/** Was the user asked something else in these lines within a day before? The report or card in hand does not count. */
export function askedWithinADay(kernel: V2Kernel, lineIds: readonly string[], now: number, reportId: string | null): boolean {
    if (!lineIds.length) return false
    const { db, namespace } = kernel, lines = JSON.stringify(lineIds), since = now - HABITS.dayMs
    if (db.query('SELECT 1 FROM report_ask_answers WHERE namespace = ? AND line_id IN (SELECT value FROM json_each(?)) AND answered_at >= ? AND answered_at <= ? AND report_id IS NOT ? LIMIT 1').get(namespace, lines, since, now, reportId)) return true
    const cards = db.query("SELECT payload FROM inbox_items WHERE namespace = ? AND kind = 'decision' AND line_id IN (SELECT value FROM json_each(?)) AND created_at >= ? AND created_at < ?").all(namespace, lines, since, now) as { payload: string }[]
    return cards.some((c) => { const p = decisionPayload(c.payload); return !!p && !p.source.startsWith('memory:') })
}

/** Options as an employee writes them, and which one it recommends. */
export function offered(options: readonly { label: string; recommended?: boolean }[]): { labels: string[]; recommended: string | null } {
    const parsed = options.map((o) => ({ ...parseOption(o.label), marked: o.recommended }))
    return { labels: parsed.map((p) => p.label), recommended: parsed.find((p) => p.marked ?? p.recommended)?.label ?? null }
}
