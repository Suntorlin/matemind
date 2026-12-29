/** Memory conflicts: only what excludes each other is asked, everything else stays, and one card a day. */
import { describe, expect, test } from 'bun:test'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { act } from '../inbox/store'
import { deskApp } from '../desk/testkit'
import { CONFLICTS_KEY } from './pipeline'
import { runNightly } from './nightly'
import { userSaid } from './tools'

/** excludes: how sure the judge is that a pair cannot stand together. Throws: no judge. */
async function setup(excludes: (candidate: string) => number | null = () => 0.95) {
    const t = await deskApp()
    let calls = 0
    t.kernel.judge = { ask: async (questions: JudgeQuestion[]) => questions.map((q) => {
        calls += 1
        const p = excludes(q.candidate)
        if (p === null) throw new Error('budget used up')
        return { id: q.id, probabilities: { excludes: p, scoped: 1 - p, different: 0 } }
    }) } as never
    let n = 0
    const put = (text: string, x: object = {}) => t.memory.store.insert({ text, coordinates: { user: 'default', employee: 'e1' }, facets: {}, maturity: 'experience', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand', ...x } as never, 'user').id as string
    /** A new memory (candidate) against an old one, as the write pipeline leaves them. */
    const pair = (x: object = {}) => { n += 1; const old = put(`旧说法 ${n}`), now = put(`新说法 ${n}`, { status: 'candidate', ...x }); t.memory.store.addEdge(now, old, 'conflicts'); return { now, old } }
    const cards = (status = 'open') => t.db.query("SELECT id, title, count, dedupe_key AS k, payload FROM inbox_items WHERE kind = 'decision' AND status = ? ORDER BY rowid").all(status).map((r: any) => ({ ...r, payload: JSON.parse(r.payload) })) as { id: string; title: string; count: number; k: string; payload: { question: string; source: string; options: { id: string }[] } }[]
    const state = (...ids: string[]) => ids.map((id) => t.memory.get(id)!.status)
    const answer = async (id: string, choice: string) => { expect(act(t.kernel, id, { action: 'answer', choice })).toMatchObject({ ok: true }); await t.app.tick() }
    return { ...t, put, pair, cards, state, answer, calls: () => calls }
}

describe('memory conflicts', () => {
    test('both can stand: no card, on record, and taking it back asks the user instead of the judge', async () => {
        const t = await setup(() => 0.05), { now, old } = t.pair()
        expect(await t.memory.checkConflicts()).toBe(1)
        expect(t.state(now, old)).toEqual(['active', 'active'])
        expect(t.memory.postConflicts()).toBe(0)
        const change = t.memory.changesSince(0).find((c) => c.action === 'conflict_stands')!
        expect(change.detail).toMatchObject({ other: old, excludes: 0.05 })
        expect(t.memory.undo(change.id)).toBe(true)
        expect(t.state(now, old)).toEqual(['candidate', 'active'])
        expect(await t.memory.checkConflicts()).toBe(0)
        expect(t.memory.postConflicts()).toBe(1)
    })

    test('what an agent noted stays a candidate, as without a conflict', async () => {
        const t = await setup(() => 0.05), { now, old } = t.pair({ origin: 'agent' })
        await t.memory.checkConflicts()
        expect(t.state(now, old)).toEqual(['candidate', 'active'])
        expect(t.memory.store.openConflicts()).toEqual([])
    })

    test('two notes of agents never ask: the later one stands where the older stood, a doubt keeps both, no judge leaves them', async () => {
        const agent = { origin: 'agent' }
        for (const [p, want, open] of [[0.95, ['active', 'superseded'], 0], [0.7, ['candidate', 'active'], 0], [null, ['candidate', 'active'], 1]] as const) {
            const t = await setup(() => p), old = t.put('上线要同时换后台和网页', agent)
            t.clock.advance(1_000)
            const now = t.put('只换网页也能上线', { ...agent, status: 'candidate' })
            t.memory.store.addEdge(now, old, 'conflicts')
            await t.memory.checkConflicts()
            expect([p, t.state(now, old), t.memory.store.openConflicts().length]).toEqual([p, [...want], open])
            expect(t.memory.postConflicts()).toBe(0)
            expect(t.memory.decisions().conflicts).toEqual([])
            if (p !== 0.95) continue
            // Taken back: then the user decides it.
            expect(t.memory.undo(t.memory.changesSince(0).find((c) => c.action === 'agent_newer')!.id)).toBe(true)
            expect(t.state(now, old)).toEqual(['candidate', 'active'])
            await t.memory.checkConflicts()
            expect(t.memory.postConflicts()).toBe(1)
        }
    })

    test('a later note of an agent takes nothing away from a wider one, a longer one, a rule, a pinned one', async () => {
        for (const [oldText, y, asks] of [['旧的', { coordinates: { user: 'default' } }, 0], ['第一条规矩。第二条规矩。第三条规矩。', {}, 0], ['旧的', { maturity: 'principle' }, 1], ['旧的', { pinned: true }, 1]] as const) {
            const t = await setup(), old = t.put(oldText, { origin: 'agent', ...y })
            t.clock.advance(1_000)
            const now = t.put('新的', { origin: 'agent', status: 'candidate' })
            t.memory.store.addEdge(now, old, 'conflicts')
            await t.memory.checkConflicts()
            expect([oldText, y, t.state(old)[0], t.memory.postConflicts()]).toEqual([oldText, y, 'active', asks])
        }
    })

    test('a note of an agent against the words of the user: the card says whose is whose and does not recommend the new one', async () => {
        const t = await setup(), a = t.pair({ origin: 'agent' })
        t.memory.postConflicts()
        const [one] = t.cards() as any[]
        expect(one.payload.question).toBe('新（员工记的）：新说法 1\n旧（你定的）：旧说法 1')
        expect(one.payload.options.filter((o: any) => o.recommended).map((o: any) => o.id)).toEqual([`keep:${a.old}`])
        const u = await setup()
        u.pair({ origin: 'agent' }); u.pair()
        u.memory.postConflicts()
        const [day] = u.cards() as any[]
        expect(day.payload.question).toContain('1. 新（员工记的）：新说法 1\n   旧（你定的）：旧说法 1\n2. 新：新说法 2\n   旧：旧说法 2')
        expect(day.payload.options.filter((o: any) => o.recommended).map((o: any) => o.id)).toEqual(['apart'])
    })

    test('they exclude each other, a doubt, no judge: asked, and the judge is not asked twice', async () => {
        for (const p of [0.95, 0.4, null]) {
            const t = await setup(() => p)
            t.pair()
            expect(await t.memory.checkConflicts()).toBe(0)
            const before = t.calls()
            await t.memory.checkConflicts()
            if (p !== null) expect(t.calls()).toBe(before)
            expect(t.cards()).toEqual([]) // not before the night
            expect(t.memory.postConflicts()).toBe(1)
            expect(t.cards()[0]!.title).toBe('两条记忆说法相反，留哪条？')
        }
    })

    test('several on one card a day; an open one takes the next in; all new', async () => {
        const t = await setup(), a = t.pair(), b = t.pair()
        await runNightly(t.memory)
        expect(t.cards()).toMatchObject([{ k: CONFLICTS_KEY, title: '2 组记忆说法相反，怎么留？', count: 1 }])
        await runNightly(t.memory)
        expect(t.cards()[0]!.count).toBe(1)
        const c = t.pair()
        await runNightly(t.memory)
        const [card, ...more] = t.cards()
        expect(more).toEqual([])
        expect(card!.payload.question).toContain('3. 新：新说法 3\n   旧：旧说法 3')
        await t.answer(card!.id, 'new')
        expect(t.state(a.now, a.old, b.now, b.old, c.now, c.old)).toEqual(['active', 'superseded', 'active', 'superseded', 'active', 'superseded'])
        // 撤回 puts all of them back.
        expect((await t.http('POST', `/asks/inbox:${card!.id}/reopen`, { requestId: t.rid() })).status).toBe(200)
        expect(t.state(a.now, a.old, c.now, c.old)).toEqual(['candidate', 'active', 'candidate', 'active'])
        await t.answer(card!.id, 'both')
        expect(t.state(a.now, a.old, b.now, b.old)).toEqual(['active', 'active', 'active', 'active'])
    })

    test('one by one: a card for each, and the day card does not ask them again', async () => {
        const t = await setup(), a = t.pair(), b = t.pair()
        t.memory.postConflicts()
        await t.answer(t.cards()[0]!.id, 'apart')
        expect(t.cards().map((c) => c.k.startsWith('memory:conflict:'))).toEqual([true, true])
        expect(t.memory.postConflicts()).toBe(0)
        await t.answer(t.cards()[0]!.id, `keep:${a.old}`)
        expect(t.state(a.now, a.old, b.now, b.old)).toEqual(['superseded', 'active', 'candidate', 'active'])
    })

    test('at most one card a week, also when the last one was put away', async () => {
        const t = await setup()
        t.pair(); t.pair()
        t.memory.postConflicts()
        act(t.kernel, t.cards()[0]!.id, { action: 'dismiss' })
        expect(t.memory.postConflicts()).toBe(0)
        // One card a week: a new pair waits, and so does the next one while a card stands.
        const c = t.pair()
        expect(t.memory.postConflicts()).toBe(0)
        t.clock.advance(7 * 24 * 3600_000 + 1)
        expect(t.memory.postConflicts()).toBe(3)
        expect(t.cards()[0]!.payload.source).toContain(c.now)
        await t.answer(t.cards()[0]!.id, 'both')
        const d = t.pair()
        expect(t.memory.postConflicts()).toBe(0)
        t.clock.advance(7 * 24 * 3600_000 + 1)
        expect(t.memory.postConflicts()).toBe(1)
        expect(t.cards()).toMatchObject([{ k: `memory:conflict:${[d.now, d.old].sort().join(':')}` }])
    })

    test('settled elsewhere: the card goes', async () => {
        const t = await setup(), a = t.pair(), b = t.pair()
        t.memory.postConflicts()
        t.memory.resolveConflict('both', a.now, a.old); t.memory.resolveConflict('both', b.now, b.old)
        t.memory.postConflicts()
        expect(t.cards()).toEqual([])
    })

    test('the user said the new one themselves, later: it holds, the old one is replaced, and it can be taken back', async () => {
        const t = await setup()
        await t.memory.checkConflicts() // it counts from here
        t.clock.advance(1_000)
        const old = t.put('不要自己重启服务。', { origin: 'user_edit' })
        t.clock.advance(1_000)
        const now = t.put('文档站的改动测过以后，可以重启服务上线，不用每次问。', { status: 'candidate' })
        t.memory.store.addEdge(now, old, 'conflicts')
        await t.memory.checkConflicts()
        expect(t.state(now, old)).toEqual(['active', 'superseded'])
        expect(t.memory.postConflicts()).toBe(0)
        const change = t.memory.changesSince(0).find((c) => c.action === 'user_newer')!
        expect(change.detail).toMatchObject({ other: old, otherText: '不要自己重启服务。' })
        expect(t.memory.undo(change.id)).toBe(true)
        expect(t.state(now, old)).toEqual(['candidate', 'active'])
        await t.memory.checkConflicts()
        expect(t.memory.postConflicts()).toBe(1)
    })

    test('asked as before: a note of an agent, an old one with more in it, a pinned one, one that holds for everybody, a judge that is not that sure, one from before', async () => {
        for (const [x, oldText, y, p] of [
            [{ origin: 'agent' }, '旧的', {}, 0.95], [{}, '第一条规矩。第二条规矩。第三条规矩。', {}, 0.95], [{}, '旧的', { pinned: true }, 0.95], [{}, '旧的', { coordinates: { user: 'default' } }, 0.95], [{}, '旧的', { coordinates: { user: 'default', employee: 'e2' } }, 0.95], [{}, '旧的', {}, 0.7],
        ] as const) {
            const t = await setup(() => p)
            await t.memory.checkConflicts(); t.clock.advance(1_000)
            const old = t.put(oldText, y); t.clock.advance(1_000)
            const now = t.put('新的', { status: 'candidate', ...x }); t.memory.store.addEdge(now, old, 'conflicts')
            await t.memory.checkConflicts()
            expect([oldText, x, y, p, t.memory.postConflicts()]).toEqual([oldText, x, y, p, 1])
        }
        const before = await setup(), old = before.put('旧的'); before.clock.advance(1_000)
        const now = before.put('新的', { status: 'candidate' }); before.memory.store.addEdge(now, old, 'conflicts'); before.clock.advance(1_000)
        await before.memory.checkConflicts()
        expect(before.memory.postConflicts()).toBe(1)
    })
})

test('what the user picked on a card counts as said by them; the judge reads it, and a pick of a colleague\'s card does not', async () => {
    const t = await setup(), line = { id: 'l1', employeeId: 'e1' } as never, rule = '文档站的改动测过以后可以重启服务，不用每次问'
    let shown = ''
    t.kernel.judge = { ask: async (qs: JudgeQuestion[]) => qs.map((q) => { shown = q.instructions; return { id: q.id, probabilities: { yes: 0.95 } } }) } as never
    expect(await userSaid(t.memory, line, rule)).toBe(false) // nothing of theirs is near it
    const pick = (id: string, employee: string) => t.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES (?, 'default', '文档站的改动测过以后要重启服务，还要每次问你吗？', '[\"不用每次问，做完说一声\",\"每次都问\"]', '不用每次问，做完说一声', 'user', ?, ?)").run(id, JSON.stringify({ employee }), t.clock.now())
    pick('d1', 'e2')
    expect(await userSaid(t.memory, line, rule)).toBe(false)
    pick('d2', 'e1')
    expect(await userSaid(t.memory, line, rule)).toBe(true)
    expect(shown).toContain('(picked: 不用每次问，做完说一声)')
})
