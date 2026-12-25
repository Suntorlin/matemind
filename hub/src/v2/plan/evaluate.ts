/**
 * Offline evaluation of the splitter and the router: bun src/v2/plan/evaluate.ts [--misses]
 * eval.jsonl: made-up sentences in the style of voice input, generic roles, no real names.
 * eval.jsonl was used to tune the rules, so its score is high. __fixtures__/eval-unseen.jsonl (PLAN_EVAL_FILE=…) was written after
 * the rules were frozen: read that one as the real level. Tune on it and it stops being that.
 * eval-long.jsonl and eval-long-unseen.jsonl (PLAN_EVAL_TEAM=long) use long duties; the same split. The team is a made-up company:
 * a bookshop, a weather app and a bakery.
 * Two runs: rules only, and with a stand-in judge that answers every question it gets correctly. The second
 * run checks the judge path and shows the ceiling. It says nothing about how good the real judge is.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JudgePort } from '@matemind/protocol/v2'
import { dutyText } from './duty'
import { buildPlan, type PlanContext, type PlanEmployee, type PlanResult } from './route'

interface Gold { text: string; segments: { text: string; kind: 'do' | 'rule' | 'question' | 'ack' | 'context'; who?: string }[] }

const e = (id: string, name: string, role: string, domains: string[], recent: string[], position: PlanEmployee['position'] = 'staff'): PlanEmployee => ({ id, name, role, domains, recent, position })
export const EVAL_TEAM: PlanContext = {
    employees: [
        e('video', '橱窗编辑', '负责短视频的选题、剪辑、封面和发布', ['账号运营'], ['十条短视频的开头重剪', '短视频标题测试']),
        e('web', '网站工程师', '负责官网和产品页面的开发、改版和线上故障', ['官网'], ['首页改版', '注册页按钮点击没反应', '导航栏样式调整']),
        e('data', '数据分析师', '负责数据报表、转化和留存分析', ['增长数据'], ['日活周报', '付费转化漏斗']),
        e('copy', '文案编辑', '负责文案、公众号文章和产品介绍', ['内容'], ['新版产品介绍文案', '公众号月度总结']),
        e('design', '设计师', '负责海报、配图和品牌视觉', ['品牌'], ['夏季活动海报', '品牌 logo 规范']),
        e('support', '客服专员', '负责用户反馈、投诉和退款', ['用户支持'], ['退款流程说明', '常见问题回复话术']),
        e('biz', '商务助理', '负责合作方沟通、合同和报价', ['商务'], ['合作方报价单', '年度合同归档']),
        e('boss', '主管', '没有指定员工的杂活都由我做', [], [], 'supervisor'),
        e('xh', '小哈', '跟员工要总结，跟用户对话', [], [], 'overseer'),
    ],
    lines: [
        { id: 'L1', title: '竞品价格对比表', about: '收集同类产品的定价', employeeId: 'data', updatedAt: 3 },
        { id: 'L2', title: '新手引导流程改版', about: '', employeeId: 'web', updatedAt: 2 },
        { id: 'L3', title: '夏季活动落地页', about: '倒计时、领取按钮', employeeId: 'web', updatedAt: 1 },
    ],
    samples: [],
}

/** Employees with long duties: nested, some empty, the way people write them. All made up. */
export function longTeam(): PlanContext {
    const raw = JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'team-long.json'), 'utf8')) as { employees: (Omit<PlanEmployee, 'role'> & { soul: string })[]; lines: PlanContext['lines']; samples: PlanContext['samples'] }
    return { ...raw, employees: raw.employees.map(({ soul, ...x }) => ({ ...x, role: dutyText(soul) || null })) }
}

/** longTeam with the employees of team-field.json: more products, and two who share one. The sentences of field.jsonl are said to them. */
export function fieldTeam(): PlanContext {
    const long = longTeam()
    const more = JSON.parse(readFileSync(join(import.meta.dir, '__fixtures__', 'team-field.json'), 'utf8')) as { employees: (Omit<PlanEmployee, 'role'> & { soul: string })[]; lines: PlanContext['lines'] }
    const staff = more.employees.map(({ soul, ...x }) => ({ ...x, role: dutyText(soul) || null }))
    return { ...long, employees: [...staff, ...long.employees], lines: [...long.lines, ...more.lines] }
}
/**
 * One message, one right employee (a|b = both fine). walk, new and fresh are three sets of made-up messages: spoken, vague, with a
 * name, with 「别给某人」, about a product two employees share. The rules pass all of them, so this guards against getting worse;
 * it does not tell how good the rules are on messages nobody has seen.
 */
export const loadField = () => readFileSync(join(import.meta.dir, '__fixtures__', 'field.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { set: 'walk' | 'new' | 'fresh'; text: string; who: string; only?: true })

export const loadGold = (file = process.env.PLAN_EVAL_FILE ?? join(import.meta.dir, '__fixtures__', 'eval.jsonl')): Gold[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Gold)

const cuts = (segments: string[]) => { let at = 0; return segments.slice(0, -1).map((s) => (at += s.length)) }
/** The gold segment that a predicted segment overlaps most, and the other way round. */
const overlapping = (from: string[], to: string[]) => {
    const spans = (xs: string[]) => { let at = 0; return xs.map((x) => { const s = [at, at + x.length] as const; at += x.length; return s }) }
    const b = spans(to)
    return spans(from).map(([s, t]) => b.map(([u, v], i) => ({ i, n: Math.min(t, v) - Math.max(s, u) })).sort((x, y) => y.n - x.n)[0]!.i)
}

/** who: an employee, `line:<id>`, or several that are all fine (a|b). Naming only the employee accepts any item of theirs. */
const fits = (who: string, employeeId: string | null, lineId: string | null) => who.split('|').some((w) => (w.startsWith('line:') ? `line:${lineId}` === w : employeeId === w))

export interface Score { cutRight: number; cutGold: number; cutMade: number; mustRight: number; mustTotal: number; kindRight: number; kindTotal: number; whoRight: number; whoTotal: number; partsMore: number; partsFewer: number; judgeCalls: number; ms: number[]; misses: string[] }

export async function evaluate(withJudge: boolean, file?: string, team: PlanContext = EVAL_TEAM): Promise<Score> {
    const out: Score = { cutRight: 0, cutGold: 0, cutMade: 0, mustRight: 0, mustTotal: 0, kindRight: 0, kindTotal: 0, whoRight: 0, whoTotal: 0, partsMore: 0, partsFewer: 0, judgeCalls: 0, ms: [], misses: [] }
    for (const gold of loadGold(file)) {
        const goldTexts = gold.segments.map((s) => s.text)
        const judge: JudgePort = {
            async ask(questions) {
                out.judgeCalls += 1
                const made = questions[0]!.candidate.split(/\n(?=\[\d+\] )/).map((l) => l.replace(/^\[\d+\] /, ''))
                return questions.map((q) => {
                    const [what, i] = q.id.split(':') as ['kind' | 'who', string]
                    const hit = gold.segments.find((g) => g.text.includes(made[Number(i)]!.slice(0, 6)) || made[Number(i)]!.includes(g.text.slice(0, 6)))
                    const right = what === 'kind' ? hit?.kind : hit?.who?.startsWith('line:') ? hit.who : hit?.who === 'boss' || !hit?.who ? 'none' : `employee:${hit.who.split('|')[0]}`
                    return { id: q.id, probabilities: right ? { [right]: 0.8 } : {} }
                })
            },
        }
        const t = performance.now()
        const plan: PlanResult = await buildPlan(gold.text, team, { judge: withJudge ? judge : null })
        out.ms.push(performance.now() - t)
        const goldCuts = new Set(cuts(goldTexts))
        const made = cuts(plan.segments)
        out.cutGold += goldCuts.size
        out.cutMade += made.length
        out.cutRight += made.filter((c) => goldCuts.has(c)).length
        // The cuts that matter: another kind or another employee on the other side. Points of one job may stay together.
        let at = 0
        gold.segments.slice(0, -1).forEach((g, i) => {
            at += g.text.length
            const next = gold.segments[i + 1]!
            if (g.who === next.who && (g.kind === next.kind || g.kind === 'context')) return
            out.mustTotal += 1
            if (made.includes(at)) out.mustRight += 1
        })
        const wrong: string[] = []
        overlapping(goldTexts, plan.segments).forEach((at, i) => {
            const g = gold.segments[i]!
            const part = plan.parts.find((p) => p.segments.includes(at))!
            out.kindTotal += 1
            if (part.kind === (g.kind === 'context' ? 'do' : g.kind)) out.kindRight += 1
            else wrong.push(`「${g.text}」 ${g.kind} → ${part.kind}`)
            if (!g.who) return
            out.whoTotal += 1
            const who = part.lineId ? `line:${part.lineId}` : part.employeeId
            if (part.kind === 'do' && fits(g.who, part.employeeId, part.lineId)) out.whoRight += 1
            else if (part.kind === 'do') wrong.push(`「${g.text}」 ${g.who} → ${who}（${part.reason}）`)
        })
        const jobs = new Set(gold.segments.filter((s) => s.who).map((s) => s.who)).size
        const got = plan.parts.filter((p) => p.kind === 'do').length
        if (got > jobs) out.partsMore += 1
        if (got < jobs) out.partsFewer += 1
        if (made.join() !== [...goldCuts].join()) wrong.push(`切成 ${plan.segments.join(' | ')}`)
        if (wrong.length) out.misses.push(`${gold.text}\n    ${wrong.join('\n    ')}`)
    }
    return out
}

if (import.meta.main) {
    const pct = (a: number, b: number) => `${a}/${b}（${Math.round((a / b) * 100)}%）`
    for (const [name, withJudge] of [['规则版', false], ['假判官（每题都答对，只看流程和上限）', true]] as const) {
        const s = await evaluate(withJudge, undefined, process.env.PLAN_EVAL_TEAM === 'long' ? longTeam() : EVAL_TEAM)
        const ms = s.ms.sort((a, b) => a - b)
        console.log(`${name}\n  切分：该切的切到 ${pct(s.cutRight, s.cutGold)}，切下的刀里对的 ${pct(s.cutRight, s.cutMade)}，非切不可的（换人或换类）切到 ${pct(s.mustRight, s.mustTotal)}\n  归类：${pct(s.kindRight, s.kindTotal)}\n  分派：${pct(s.whoRight, s.whoTotal)}\n  件数：拆多 ${s.partsMore} 句，拆少 ${s.partsFewer} 句\n  判官调用 ${s.judgeCalls} 次；单句 p50 ${ms[Math.floor(ms.length / 2)]!.toFixed(1)}ms，最慢 ${ms.at(-1)!.toFixed(1)}ms`)
        if (process.argv.includes('--misses')) for (const m of s.misses) console.log(`  - ${m}`)
    }
}
