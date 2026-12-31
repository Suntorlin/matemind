/** Who reads the reply of a round: the CLI asks for a public link only when it can be the user. */
import { describe, expect, test } from 'bun:test'
import { InjectRoundSchema } from '@matemind/protocol/v2'
import { linesHarness } from './testkit'

const USER = { kind: 'user' } as const

async function setup() {
    const h = await linesHarness()
    await h.s.ensureEmployeeMainLines(['A', 'B'].map((id, i) => ({ id, createdAt: i + 1 })))
    const main = (id: string) => h.s.store.slotLine('default', id, 'main')!
    let n = 0
    const settle = async () => { await h.s.tick(); await h.s.drain() }
    const say = async (line: string, text = '在吗') => { await h.s.post(USER, { requestId: `u${n++}`, to: [line], kind: 'message', text, workLineId: line }); await settle() }
    const session = (line: string) => h.s.line(line)!.current_session_id!
    const as = (line: string) => h.s.actorForSession(session(line))!
    /** Who reads the round that runs now; it is ended after. */
    const readBy = async (line: string) => { const r = InjectRoundSchema.parse(h.runner.lastRound(session(line))); await h.turn(session(line)); await settle(); return r.readBy }
    const item = async (employeeId = 'A') => { const { lineId } = await h.s.open(USER, { kind: 'clone', requestId: `i${n++}`, parentId: main(employeeId), upstream: 'user', employeeId, title: '汇总', brief: '汇总', message: { text: '汇总' } }); await settle(); return lineId }
    const clone = async (from: string) => { const { lineId } = await h.s.open(as(from), { kind: 'clone', requestId: `c${n++}`, parentId: from, title: '出图', brief: '出图', message: { text: '出图' } }); await settle(); return lineId }
    return { h, main, say, as, readBy, item, clone, settle }
}

describe('who reads the reply of a round', () => {
    test('a thing of the user and the dialogue of an employee: the user, as before', async () => {
        const t = await setup()
        await t.say(t.main('A'))
        expect(await t.readBy(t.main('A'))).toBeUndefined()
        expect(await t.readBy(await t.item())).toBeUndefined()
    })

    test('a clone: its owner; the round in which the user speaks there: the user; the next one from its owner: the owner', async () => {
        const t = await setup(), item = await t.item(), clone = await t.clone(item)
        expect(await t.readBy(clone)).toBe('line')
        await t.say(clone, '这张换个颜色')
        expect(await t.readBy(clone)).toBeUndefined()
        await t.h.s.post(t.as(item), { requestId: 'more', to: [clone], kind: 'message', text: '再出一张', workLineId: clone }); await t.settle()
        expect(await t.readBy(clone)).toBe('line')
    })

    test('the user answers a question of a clone: that reply is for the user', async () => {
        const t = await setup(), clone = await t.clone(await t.item())
        await t.readBy(clone)
        await t.h.s.userAnswered(clone, '[decision] 用蓝色', 'k1'); await t.settle()
        expect(await t.readBy(clone)).toBeUndefined()
    })

    test('a result that comes back to the thing of the user: the user', async () => {
        const t = await setup(), item = await t.item(), clone = await t.clone(item)
        await t.readBy(item)
        await t.h.s.deliver(t.as(clone), { requestId: 'd', kind: 'result', text: '图好了 /tmp/a.png' }); await t.settle()
        expect(t.h.runner.lastRound(t.h.s.line(item)!.current_session_id!).items[0]!.kind).toBe('result')
        expect(await t.readBy(item)).toBeUndefined()
    })

    test('an ask or a tell of a colleague in the dialogue of an employee: the colleague', async () => {
        const t = await setup()
        for (const id of ['A', 'B']) { await t.say(t.main(id)); await t.readBy(t.main(id)) }
        await t.h.u.ask(t.as(t.main('A')), { requestId: 'q', to: 'employee/B', text: '按钮留一个还是两个？' }); await t.settle()
        expect(await t.readBy(t.main('B'))).toBe('line')
        await t.h.u.tell(t.as(t.main('A')), { requestId: 't', to: 'employee/B', text: '4 处已改完' }); await t.settle()
        expect(await t.readBy(t.main('B'))).toBe('line')
    })

    test('a scheduled run: as before; a clone it sends: the run', async () => {
        const t = await setup()
        const { lineId: run } = await t.h.s.open({ kind: 'system', component: 'schedule' }, { kind: 'run', requestId: 'r', parentId: t.main('A'), upstream: 'schedule', employeeId: 'A', title: '日报', brief: '日报', message: { text: '日报' } }); await t.settle()
        const clone = await t.clone(run)
        expect(await t.readBy(run)).toBeUndefined()
        expect(await t.readBy(clone)).toBe('line')
    })
})
