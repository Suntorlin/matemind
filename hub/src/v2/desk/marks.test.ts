import { describe, expect, test } from 'bun:test'
import { deskApp } from './testkit'

describe('item marks: 置顶 and 归档', () => {
    test('pins and archives several at once, keeps the first time, clears, and never touches the line', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1')
        const a = (await t.item(mainId, '甲')).lineId, b = (await t.item(mainId, '乙')).lineId, before = t.s.line(a)
        const mark = async (body: object) => (await t.http('POST', '/item-marks', body)).body.items
        const at = t.clock.now()
        expect(await mark({ lineIds: [a, b, a, 'gone'], pinned: true })).toEqual([{ lineId: a, pinnedAt: at, archivedAt: null, snoozedUntil: null }, { lineId: b, pinnedAt: at, archivedAt: null, snoozedUntil: null }])
        t.clock.advance?.(5000)
        await mark({ lineIds: [a], pinned: true, archived: true })
        const all = (await t.http('GET', '/item-marks')).body.items as { lineId: string; pinnedAt: number; archivedAt: number }[]
        expect(all.find((x) => x.lineId === a)!.pinnedAt).toBe(at)
        expect(all.find((x) => x.lineId === a)!.archivedAt).not.toBeNull()
        await mark({ lineIds: [a, b], pinned: false, archived: false })
        expect((await t.http('GET', '/item-marks')).body.items).toEqual([])
        expect(t.s.line(a)).toEqual(before)
    })

    test('取消置顶 taken back: a time puts the thing back in its old place', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), { lineId } = await t.item(mainId, '甲')
        const mark = async (pinned: boolean | number) => (await t.http('POST', '/item-marks', { lineIds: [lineId], pinned })).body.items[0].pinnedAt
        const at = await mark(true)
        t.clock.advance?.(5000)
        expect(await mark(false)).toBeNull()
        expect(await mark(at)).toBe(at)
        expect((await t.http('POST', '/item-marks', { lineIds: [lineId], pinned: -1 })).status).toBe(400)
    })

    test('挂起 keeps its time, is off the counts until then, and can be taken out', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), { lineId } = await t.item(mainId, '甲')
        const running = async () => ((await t.http('GET', '/overview')).body.employees as { employeeId: string; running: number }[]).find((e) => e.employeeId === 'emp1')?.running ?? 0
        const before = await running(), until = t.clock.now() + 3_600_000
        expect((await t.http('POST', '/item-marks', { lineIds: [lineId], snoozedUntil: until })).body.items[0].snoozedUntil).toBe(until)
        expect(await running()).toBe(before - 1)
        await t.http('POST', '/item-marks', { lineIds: [lineId], pinned: true })
        expect((await t.http('GET', '/item-marks')).body.items[0].snoozedUntil).toBe(until) // another mark leaves it
        await t.http('POST', '/item-marks', { lineIds: [lineId], snoozedUntil: null, pinned: false })
        expect((await t.http('GET', '/item-marks')).body.items).toEqual([])
        expect(await running()).toBe(before)
    })

    test('resume with a reason lets go of that hold only: a draft that was 挂起 stays a draft', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), { lineId } = await t.item(mainId, '甲')
        const update = (body: object) => t.http('POST', `/lines/${lineId}/update`, { ...body, requestId: t.rid() }), reason = async () => (await t.http('GET', `/items/${lineId}`)).body.item.pauseReason
        await update({ op: 'pause', reason: 'draft' })
        await update({ op: 'pause', reason: 'snooze', until: t.clock.now() + 3_600_000 })
        expect((await update({ op: 'resume', reason: 'snooze' })).status).toBe(200)
        expect(await reason()).toBe('draft')
        expect((await update({ op: 'resume', reason: 'snooze' })).status).toBe(200) // nothing left to let go of
        expect(await reason()).toBe('draft')
    })

    test('resume with reason trial is refused; a trial hold stays', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), { lineId } = await t.item(mainId, '乙')
        const update = (body: object) => t.http('POST', `/lines/${lineId}/update`, { ...body, requestId: t.rid() })
        await update({ op: 'pause', reason: 'trial' })
        expect((await update({ op: 'resume', reason: 'trial' })).status).toBe(400)
        expect((await t.http('GET', `/items/${lineId}`)).body.item.paused).toBe(true)
    })

    test('rename changes the title of the item', async () => {
        const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1'), { lineId } = await t.item(mainId, '甲')
        expect((await t.http('POST', `/lines/${lineId}/update`, { op: 'rename', title: '  新名字 ', requestId: t.rid() })).status).toBe(200)
        expect((await t.http('GET', `/items/${lineId}`)).body.item.title).toBe('新名字')
        expect((await t.http('POST', `/lines/${lineId}/update`, { op: 'rename', title: ' ', requestId: t.rid() })).status).toBe(400)
    })
})
