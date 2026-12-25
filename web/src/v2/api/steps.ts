import { modelName, type WorkStep } from '@matemind/protocol/v2'

/** What was done for one question. until null = it is being done now. */
export type Work = { since: number; until: number | null; steps: WorkStep[]; /** What answered, by its id. */ model?: string }

/** By the name of the tool: while it runs, and once it is done. {} = what it was about. */
const SAYS: [RegExp, string, string, string][] = [
    [/^think$/, '在想', '想了一会', ''],
    [/^say$/, '{}', '{}', ''],
    [/^WebSearch$/, '在搜「{}」', '搜了「{}」', '在网上搜'],
    [/^WebFetch$/, '在看 {}', '看了 {}', '在看网页'],
    [/^(?:Read|NotebookRead)$/, '在看文件 {}', '看了文件 {}', '在看文件'],
    [/^(?:Write|Edit|MultiEdit|NotebookEdit)$/, '在改 {}', '改了 {}', '在改文件'],
    [/^(?:Grep|Glob)$/, '在找「{}」', '找了「{}」', '在找文件'],
    [/^Bash/, '在跑：{}', '跑了：{}', '在跑命令'],
    [/^(?:Task|Agent)$/, '在让帮手做：{}', '帮手做了：{}', '帮手在做'],
    [/^Skill$/, '在用一项技能', '用了一项技能', '在用一项技能'],
    [/line_open$/, '在派分身：{}', '派了分身：{}', '在派分身'],
    [/__send$/, '在问别人', '问了别人', '在问别人'],
    [/ask_user$/, '在问你：{}', '问了你：{}', '在问你'],
    [/report_(?:create|update)$/, '在写报告', '写了报告', '在写报告'],
    [/memory_search$/, '在翻记忆：{}', '翻了记忆：{}', '在翻记忆'],
    [/__(?:find|get)$/, '在查别的事', '查了别的事', '在查别的事'],
]
export function stepWords(s: WorkStep): string {
    const hit = SAYS.find(([re]) => re.test(s.tool))
    if (!hit) return s.done ? '用了一个工具' : '在用一个工具'
    const [, now, done, bare] = hit, t = s.done ? done : now
    if (!t.includes('{}')) return t
    return s.about ? t.replace('{}', () => s.about!) : s.done ? t.replace(/\s*「\{\}」|：?\s*\{\}|(?: for)?\s*“\{\}”|(?: at|:)?\s*\{\}/, '') : bare
}

export const spent = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分${s % 60 ? ` ${s % 60} 秒` : ''}` }

/** The last step says what goes on now: after a search that is done it thinks about what it found. */
export function liveSteps(w: Work): WorkStep[] {
    const all = w.steps.filter((s) => s.tool !== 'say'), last = all.at(-1)
    if (last?.tool === 'think') return [...all.slice(0, -1), { ...last, done: false }]
    return !last || last.done ? [...all, { at: last?.at ?? w.since, tool: 'think', about: null, done: false }] : all
}

/** The steps of an answer that is there: without its own words, which stand below. */
export function stepsShown(w: Work): WorkStep[] {
    const all = w.steps
    return w.until !== null && all.at(-1)?.tool === 'say' ? all.slice(0, -1) : all
}
/** 「搜了 3 次，用时 41 秒，GPT-6.2 Sol」: one line for all of it. Asked what it is, a model does not know its own version: this does. */
export function workLine(w: Work): string {
    const n = (re: RegExp) => stepsShown(w).filter((s) => re.test(s.tool)).length, search = n(/^WebSearch$/), read = n(/^(?:WebFetch|Read)$/), rest = stepsShown(w).filter((s) => !/^(?:think|say|WebSearch|WebFetch|Read)$/.test(s.tool)).length
    return [search ? `搜了 ${search} 次` : '', read ? `看了 ${read} 份` : '', rest ? `做了 ${rest} 步` : '', `用时 ${spent(w.until! - w.since)}`, w.model ? modelName(w.model) : ''].filter(Boolean).join('，')
}
