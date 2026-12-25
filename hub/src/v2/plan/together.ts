/**
 * Which parts of one message are one goal for several employees (父事项: the system groups them when it is one
 * goal, and the user can open or close the group on the plan page). Three unrelated things said in one breath stay three.
 *
 * Two neighbours belong together when the words say so (「配合他」, 「等他写完」), when one sentence deals the work out by
 * name (「文案让 A 写，视觉让 B 做」), or when both are about the same thing. A change of subject keeps them apart, unless
 * they are about the same thing all the same.
 */
import type { PlanGroup } from '@matemind/protocol/v2'
import { contentLength, grams, shorten, stripFiller, tidy, TOPIC_SWITCH } from './text'

export interface TogetherPart { id: string; kind: string; employeeId: string | null; lineId: string | null; basis: string | null; words: string; title: string; segments: number[] }

const LEANS = /配合|一起(?:做|弄|出|上|搞|交)|同一(?:个|件|套)|(?:等|按|照|根据|用|拿)(?:着)?(?:他|她|它|前面|上面|第一个)[^，,。]{0,8}(?:好|完|出来|的|写|做|定)|(?:他|她)(?:那边)?(?:写|做|出|定)(?:好|完)了?(?:之后|以后|再)?/
const STRONG = /[。！？!?；;\n]/
/** Words that stand in every order and name no subject. */
const PLAIN = new Set(['一下', '一个', '一份', '一版', '一张', '出来', '看看', '改一', '做一', '写一', '重新', '报告', '方案', '今天', '明天', '这个', '那个', '用户', '问题', '一点', '几个', '两个', '三个', '整理', '直接', '回答'])

function shared(a: string, b: string): string[] {
    const x = grams(a), y = grams(b)
    return [...x].filter((g) => y.has(g) && !PLAIN.has(g))
}

/** The longest run of Chinese both say. */
export function commonRun(a: string, b: string): string {
    let best = ''
    for (let i = 0; i < a.length; i++) for (let j = i + best.length + 1; j <= Math.min(a.length, i + 14); j++) {
        const run = a.slice(i, j)
        if (!/^[㐀-鿿A-Za-z0-9 ]+$/.test(run) || !b.includes(run)) break
        best = run
    }
    return best.trim().replace(/^[的把给让]+|[的把给让]+$/g, '')
}

export function goalsOf(parts: readonly TogetherPart[], segments: readonly string[], nameless: (text: string) => string, names: (text: string) => boolean): PlanGroup[] {
    const work = parts.filter((p) => p.kind === 'do' && !p.lineId && p.employeeId)
    const linked = (a: TogetherPart, b: TogetherPart): boolean => {
        const x = nameless(a.words), y = nameless(b.words), same = shared(x, y)
        if (LEANS.test(b.words)) return true
        if (same.length >= 2 || same.some((g) => /^[a-z]{4,}/.test(g))) return true
        if (TOPIC_SWITCH.test(stripFiller(b.words))) return false
        // One sentence that hands out by name: nothing but commas from the first to the last of it.
        const at = [...a.segments, ...b.segments], sentence = segments.slice(Math.min(...at), Math.max(...at) + 1).join('').trim().replace(/[。！!；;]$/, '')
        return names(a.words) && names(b.words) && !STRONG.test(sentence)
    }
    const runs: TogetherPart[][] = []
    for (const p of work) {
        const at = runs.at(-1)
        if (at && at.some((q) => linked(q, p))) at.push(p); else runs.push([p])
    }
    return runs.filter((r) => new Set(r.map((p) => p.employeeId)).size >= 2).map((r) => ({ title: titleOf(r, segments, nameless, names), partIds: r.map((p) => p.id) }))
}

function titleOf(run: TogetherPart[], segments: readonly string[], nameless: (text: string) => string, names: (text: string) => boolean): string {
    const first = run[0]!, from = Math.min(...run.flatMap((p) => p.segments)), to = Math.max(...run.flatMap((p) => p.segments))
    const clauses = segments.slice(from, to + 1).join('').split(/[，,。；;：:！!？?\n]/).map((c) => c.trim()).filter(Boolean)
    // 「官网要改版，文案让 A 写，…」: what comes before the first name is the whole.
    if (clauses.length > 1 && !names(clauses[0]!) && contentLength(clauses[0]!) >= 3 && clauses.slice(1).some(names)) return shorten(tidy(clauses[0]!), 24)
    const common = commonRun(nameless(first.words), nameless(run[1]!.words))
    if (common.replace(/\s/g, '').length >= 2 && !PLAIN.has(common)) return shorten(common, 24)
    return shorten(first.title.replace(/，等 \d+ 处$/, ''), 24)
}
