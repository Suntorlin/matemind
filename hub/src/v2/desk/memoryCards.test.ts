import { describe, expect, test } from 'bun:test'
import { conflictDecision } from '../memory/pipeline'
import { promoteDecision } from '../memory/service'
import { deskApp } from './testkit'

/** Cards about memory: 撤回 puts the memory back, and words alone settle nothing. */
async function setup() {
    const t = await deskApp()
    const put = (text: string, x: object = {}) => t.memory.store.insert({ text, coordinates: { user: 'default' }, facets: { maturity: [{ value: 'experience', confidence: 1 }] }, maturity: 'experience', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand', ...x } as never, 'user')
    const answer = (id: string, body: object) => t.http('POST', `/asks/inbox:${id}/answer`, { ...body, requestId: t.rid() })
    const reopen = (id: string) => t.http('POST', `/asks/inbox:${id}/reopen`, { requestId: t.rid() })
    const state = (...ids: string[]) => ids.map((id) => t.memory.get(id)!.status)
    const conflict = () => {
        const [a, b] = [put('配图用浅色底', { status: 'candidate' }), put('配图用深色底')]
        t.memory.store.addEdge(a.id, b.id, 'conflicts')
        return { a: a.id as string, b: b.id as string, card: t.kernel.inbox.put(conflictDecision(a, b)) }
    }
    return { ...t, put, answer, reopen, state, conflict }
}

describe('撤回 of a memory card', () => {
    test('a conflict: both memories and the conflict are back, and another choice works', async () => {
        const t = await setup()
        const { a, b, card } = t.conflict()
        await t.answer(card, { optionId: `keep:${a}` })
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['active', 'superseded'])
        expect((await t.reopen(card)).status).toBe(200)
        expect(t.state(a, b)).toEqual(['candidate', 'active'])
        expect(t.memory.store.openConflicts()).toHaveLength(1)
        expect((await t.asks()).map((x) => x.id)).toEqual([`inbox:${card}`])
        await t.answer(card, { optionId: `keep:${b}` })
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['superseded', 'active'])
    })

    test('the same through the old inbox route', async () => {
        const t = await setup()
        const { a, b, card } = t.conflict()
        await t.http('POST', `/inbox/${card}/act`, { action: 'answer', choice: 'both' })
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['active', 'active'])
        const res = await t.http('POST', `/inbox/${card}/act`, { action: 'reopen' })
        expect(res.body.item.status).toBe('open')
        expect(t.state(a, b)).toEqual(['candidate', 'active'])
    })

    test('taken back before the memory context read the answer: it is never applied', async () => {
        const t = await setup()
        const { a, b, card } = t.conflict()
        await t.answer(card, { optionId: `keep:${a}` })
        await t.reopen(card)
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['candidate', 'active'])
    })

    test('promote and keep', async () => {
        const t = await setup()
        const e = t.put('先截图再交付', { support: 7 })
        const card = t.kernel.inbox.put(promoteDecision(e))
        await t.answer(card, { optionId: 'promote' })
        await t.app.tick()
        expect(t.memory.get(e.id)!.maturity).toBe('principle')
        await t.reopen(card)
        expect(t.memory.get(e.id)!).toMatchObject({ maturity: 'experience', status: 'active', support: 7 })
        await t.answer(card, { optionId: 'keep' })
        await t.app.tick()
        expect(t.memory.get(e.id)!.support).toBe(1)
        await t.reopen(card)
        expect(t.memory.get(e.id)!.support).toBe(7)
    })

    test('a trial value of the registry', async () => {
        const t = await setup()
        t.db.query("INSERT INTO facet_values (facet_key, value, covers, status, created_at) VALUES ('topic', '渠道', 'x', 'trial', 0)").run()
        t.memory.postDecisions()
        const { id } = t.db.query("SELECT id FROM inbox_items WHERE dedupe_key = 'memory:facet_value:topic:渠道'").get() as { id: string }
        const status = () => (t.db.query("SELECT status FROM facet_values WHERE value = '渠道'").get() as { status: string }).status
        await t.answer(id, { optionId: 'drop' })
        await t.app.tick()
        expect(status()).toBe('retired')
        await t.reopen(id)
        expect(status()).toBe('trial')
    })

    test('the kept memory was edited since: refused, and nothing is touched', async () => {
        const t = await setup()
        const { a, b, card } = t.conflict()
        await t.answer(card, { optionId: `keep:${a}` })
        await t.app.tick()
        const next = t.memory.editText(a, '配图一律用浅色底')!
        expect(await t.reopen(card)).toMatchObject({ status: 409, body: { message: '这条记忆后来又改过，不能直接撤回。' } })
        expect(t.state(a, b, next.id)).toEqual(['superseded', 'superseded', 'active'])
        expect(await t.asks()).toEqual([])
    })
})

describe('words on a memory card', () => {
    test('kept as a note, the card stays open, and the memories do not move', async () => {
        const t = await setup()
        const { a, b, card } = t.conflict()
        expect((await t.answer(card, { note: '看场合，海报用深色' })).body).toEqual({ ok: true, stillOpen: true })
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['candidate', 'active'])
        expect(t.memory.store.openConflicts()).toHaveLength(1)
        expect(await t.asks()).toEqual([expect.objectContaining({ id: `inbox:${card}`, why: '你写过：看场合，海报用深色' })])
        // Still answerable, and the old route behaves the same.
        await t.http('POST', `/inbox/${card}/act`, { action: 'answer', choice: '看场合', note: '看场合' })
        expect(await t.asks()).toHaveLength(1)
        await t.answer(card, { optionId: 'both', note: '各管各的' })
        await t.app.tick()
        expect(t.state(a, b)).toEqual(['active', 'active'])
        expect(await t.asks()).toEqual([])
    })

    test('they go to the employee whose memory it is, once; nobody\'s go to the supervisor', async () => {
        const t = await setup(), { mainId } = await t.employee('emp1'), sup = await t.employee('SUP')
        const own = (text: string, x: object = {}) => t.put(text, { coordinates: { user: 'default', employee: 'emp1' }, ...x })
        const [a, b] = [own('冻结违规账号', { status: 'candidate' }), own('不冻结')]
        const card = t.kernel.inbox.put(conflictDecision(a, b))
        const said = (id: string) => t.queued(id).filter((q) => q.text.startsWith('我在记忆卡上写了：')).map((q) => q.text.split('\n')[0])
        await t.answer(card, { note: '不要做这个事情' })
        await t.answer(card, { note: '不要做这个事情' })
        expect(said(mainId)).toEqual(['我在记忆卡上写了：不要做这个事情'])
        expect(t.queued(mainId)[0]!.text).toContain('冻结违规账号')
        // Beside a choice they count as well.
        await t.answer(card, { optionId: `keep:${b.id}`, note: '以后也别提' })
        expect(said(mainId)).toEqual(['我在记忆卡上写了：不要做这个事情', '我在记忆卡上写了：以后也别提'])
        const { card: nobodys } = t.conflict()
        await t.answer(nobodys, { note: '看场合' })
        expect(said(sup.mainId)).toEqual(['我在记忆卡上写了：看场合'])
        expect(said(mainId)).toHaveLength(2)
    })
})
