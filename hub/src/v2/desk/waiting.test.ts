import { describe, expect, test } from 'bun:test'
import { DECIDE, deskApp } from './testkit'

/** What the user said while the line is paused: it shows in the dialogue at once, and can be taken back until a session has it. */
describe('words that wait in the queue', () => {
    async function paused() {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), item = await t.item(mainId, '改首页')
        await t.http('POST', `/lines/${item.lineId}/update`, { op: 'pause', reason: 'user', requestId: t.rid() })
        const say = (text: string) => t.http('POST', '/compose', { text, to: { kind: 'line', lineId: item.lineId }, requestId: t.rid() })
        const talk = async () => (await t.http('GET', `/lines/${item.lineId}/messages?limit=50`)).body.items as { id: string; text: string; role: string; waiting?: boolean }[]
        return { ...t, item, say, talk }
    }

    test('they are in the dialogue, last and marked, and gone after 撤回', async () => {
        const t = await paused()
        expect((await t.say('按钮只留一个')).status).toBe(200)
        const last = (await t.talk()).at(-1)!
        expect(last).toMatchObject({ role: 'user', text: '按钮只留一个', waiting: true })
        expect((await t.http('POST', `/messages/${last.id}/take-back`)).body).toEqual({ ok: true })
        expect((await t.talk()).some((m) => m.text === '按钮只留一个')).toBe(false)
        // taking the same words back again is the same command — it answers ok, nothing else happens.
        expect((await t.http('POST', `/messages/${last.id}/take-back`)).body).toEqual({ ok: true })
    })

    test('an answer to a question is not taken back here', async () => {
        const t = await paused()
        t.report('R1', '方案', DECIDE('用哪个？', '甲（推荐）', '乙'), { sessionId: t.item.sessionId })
        const [ask] = await t.asks()
        await t.http('POST', `/asks/${encodeURIComponent(ask!.id)}/answer`, { optionId: ask!.options[0]!.id, requestId: t.rid() })
        const said = (await t.talk()).find((m) => m.waiting && m.text.includes('我定了'))!
        expect(said).toBeTruthy()
        expect((await t.http('POST', `/messages/${said.id}/take-back`)).body.message).toContain('那个问题里撤回')
    })
})
