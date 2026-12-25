import { describe, expect, test } from 'bun:test'
import { evaluate, fieldTeam, loadField, loadGold, longTeam } from './evaluate'
import { buildPlan } from './route'

describe('evaluation set', () => {
    test('40 sentences; the pieces join to the sentence', () => {
        const gold = loadGold()
        expect(gold).toHaveLength(40)
        for (const g of gold) expect(g.segments.map((s) => s.text).join('')).toBe(g.text)
    })
    test('rules only: no worse than when they were written', async () => {
        const s = await evaluate(false)
        expect(s.kindRight / s.kindTotal).toBeGreaterThanOrEqual(0.95)
        expect(s.whoRight / s.whoTotal).toBeGreaterThanOrEqual(0.9)
        expect(s.mustRight).toBe(s.mustTotal)
    })
    test('long duties: no worse than when the rules were written', async () => {
        const s = await evaluate(false, `${import.meta.dir}/__fixtures__/eval-long.jsonl`, longTeam())
        expect(s.kindRight / s.kindTotal).toBeGreaterThanOrEqual(0.95)
        expect(s.whoRight / s.whoTotal).toBeGreaterThanOrEqual(0.9)
        expect(s.mustRight).toBe(s.mustTotal)
    })
    test('the judge can only help, with one request per sentence', async () => {
        const [rules, judged] = [await evaluate(false), await evaluate(true)]
        expect(judged.whoRight).toBeGreaterThanOrEqual(rules.whoRight)
        expect(judged.judgeCalls).toBeLessThanOrEqual(40)
    })
})

describe('one message, the right employee', () => {
    const ctx = fieldTeam()
    const place = (id: string | null) => ctx.employees.find((e) => e.id === id)?.position
    const run = async (set: string) => Promise.all(loadField().filter((g) => g.set === set).map(async (g) => {
        const dos = (await buildPlan(g.text, ctx)).parts.filter((p) => p.kind === 'do'), want = g.who.split('|')
        const wrong = dos.filter((p) => !want.includes(p.employeeId ?? ''))
        return { text: g.text, got: dos.map((p) => `${p.employeeId}: ${p.reason}`), right: dos.length > 0 && wrong.length === 0 && (!g.only || dos.length === 1), misgiven: wrong.some((p) => place(p.employeeId) !== 'supervisor') }
    }))
    for (const [set, n, least] of [['walk', 21, 21], ['new', 20, 20], ['fresh', 20, 20]] as const) {
        test(`${set}: at least ${least} of ${n}, and nothing is given to the wrong one`, async () => {
            const all = await run(set)
            expect(all).toHaveLength(n)
            expect(all.filter((x) => x.misgiven)).toEqual([])
            const missed = all.filter((x) => !x.right)
            expect(missed.length <= n - least ? [] : missed).toEqual([])
        })
    }
})
