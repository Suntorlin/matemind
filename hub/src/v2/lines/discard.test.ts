/** 撤回「记一件」: lineUpdate discard. */
import { describe, expect, test } from 'bun:test'
import { deskApp } from '../desk/testkit'

async function noted() {
    const t = await deskApp({ gate: 'off' })
    await t.employee('emp1')
    const id = (await t.http('POST', '/items', { title: '订蛋糕', text: '给妈妈订蛋糕', requestId: t.rid() })).body.item.line.id as string
    const update = (body: object) => t.http('POST', `/lines/${id}/update`, { ...body, requestId: t.rid() })
    const listed = async () => ((await t.http('GET', '/items?status=all')).body.items as { line: { id: string } }[]).some((i) => i.line.id === id)
    return { t, id, update, listed }
}

describe('discard', () => {
    test('a thing only written down is gone everywhere, also its words, marks and events', async () => {
        const { t, id, update, listed } = await noted(), db = t.kernel.db
        expect(await listed()).toBe(true)
        await t.http('POST', '/item-marks', { lineIds: [id], pinned: true })
        expect((await update({ op: 'discard' })).status).toBe(200)
        expect(await listed()).toBe(false)
        expect((await t.http('GET', `/items/${id}`)).status).toBe(404)
        // No table names it any more.
        const tables = db.query<{ name: string }, []>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all().map((r) => r.name)
        const left = tables.flatMap((n) => db.query<{ name: string; type: string }, []>(`PRAGMA table_info("${n}")`).all().filter((c) => c.name.endsWith('line_id')).map((c) => [n, c.name] as const)).filter(([n, c]) => db.query(`SELECT 1 FROM "${n}" WHERE "${c}" = ?`).get(id))
        expect(left).toEqual([])
        expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
        expect((await update({ op: 'discard' })).status).toBe(404)
    })

    test('idempotent by requestId and recorded: a replay answers the same, another line with that requestId conflicts (contract .26.23)', async () => {
        const { t, id } = await noted(), db = t.kernel.db
        const other = (await t.http('POST', '/items', { title: '订花', requestId: t.rid() })).body.item.line.id as string
        const first = await t.http('POST', `/lines/${id}/update`, { op: 'discard', requestId: 'd-1' })
        expect(first.status).toBe(200)
        const again = await t.http('POST', `/lines/${id}/update`, { op: 'discard', requestId: 'd-1' })
        expect(again.status).toBe(200)
        expect(again.body.line).toEqual(first.body.line)
        const clash = await t.http('POST', `/lines/${other}/update`, { op: 'discard', requestId: 'd-1' })
        expect(clash.status).toBe(409)
        expect(clash.body.code).toBe('idempotency_conflict')
        expect(await t.http('GET', `/items/${other}`).then((r) => r.status)).toBe(200)
        const events = db.query<{ line_id: string | null; actor: string; data: string }, []>(`SELECT line_id, actor, data FROM line_events WHERE type = 'line_discarded'`).all()
        expect(events).toHaveLength(1)
        expect(events[0]).toMatchObject({ line_id: null, actor: 'user' })
        expect(JSON.parse(events[0]!.data)).toMatchObject({ lineId: id, requestId: 'd-1' })
    })

    test('a thing that was touched since stays: more words, handed over and started, closed', async () => {
        const said = await noted()
        await said.t.http('POST', '/compose', { text: '要巧克力的', attachmentIds: [], to: { kind: 'line', lineId: said.id }, requestId: said.t.rid() })
        const refused = await said.update({ op: 'discard' })
        expect(refused.status).toBeGreaterThanOrEqual(400)
        expect(refused.body.message).toBe('这件事后来动过了，不能直接拿掉。')
        expect(await said.listed()).toBe(true)

        const given = await noted()
        await given.t.http('POST', `/items/${given.id}/assign`, { employeeId: 'emp1', requestId: given.t.rid() })
        expect((await given.update({ op: 'discard' })).status).toBeGreaterThanOrEqual(400)

        const closed = await noted()
        await closed.update({ op: 'close', cascade: true })
        expect((await closed.update({ op: 'discard' })).status).toBeGreaterThanOrEqual(400)
        expect(await closed.listed()).toBe(true)
    })

    test('handed over, but its employee has not begun (he is paused): it goes away too', async () => {
        const { t } = await noted(), main = t.kernel.db.query<{ id: string }, []>(`SELECT w.id FROM work_lines w JOIN line_specs s ON s.line_id = w.id WHERE w.kind = 'main' AND s.employee_id = 'emp1'`).get()!.id
        await t.http('POST', `/lines/${main}/update`, { op: 'pause', reason: 'trial', requestId: t.rid() })
        const id = (await t.http('POST', '/items', { title: '订花', employeeId: 'emp1', start: true, requestId: t.rid() })).body.item.line.id as string
        expect((await t.http('POST', `/lines/${id}/update`, { op: 'discard', requestId: t.rid() })).status).toBe(200)
        expect((await t.http('GET', `/items/${id}`)).status).toBe(404)
        // 交代 opens a clone line for the same thing.
        const clone = await t.s.open({ kind: 'user' }, { kind: 'clone', requestId: t.rid(), parentId: main, upstream: 'user', employeeId: 'emp1', title: '订酒', brief: '订酒', goal: '订酒', message: { text: '订酒' } })
        expect((await t.http('POST', `/lines/${clone.lineId}/update`, { op: 'discard', requestId: t.rid() })).status).toBe(200)
    })
})
