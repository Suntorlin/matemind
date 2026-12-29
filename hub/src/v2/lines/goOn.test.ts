/** What the user says about a thing that is over gets somewhere. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { deskApp } from '../desk/testkit'

const user = { kind: 'user' } as const
// Never the folder of a hub that runs on this machine.
const FILES = mkdtempSync(join(tmpdir(), 'matemind-go-on-')), before = process.env.MATEMIND_V2_ATTACHMENTS_DIR
beforeAll(() => { process.env.MATEMIND_V2_ATTACHMENTS_DIR = FILES })
afterAll(() => { if (before === undefined) delete process.env.MATEMIND_V2_ATTACHMENTS_DIR; else process.env.MATEMIND_V2_ATTACHMENTS_DIR = before; rmSync(FILES, { recursive: true, force: true }) })
type Kind = 'clone' | 'task' | 'run'

async function office() {
    const t = await deskApp({ gate: 'off' }), { mainId } = await t.employee('emp1')
    const say = (lineId: string, text: string, requestId = t.rid(), attachmentIds: string[] = []) => t.http('POST', '/compose', { text, attachmentIds, to: { kind: 'line', lineId }, requestId })
    const end = (lineId: string, action: 'close' | 'fail' = 'close') => t.s.update({ kind: 'rule', ruleKey: 'patrol.archive_stale_run' as never }, { requestId: t.rid(), lineId, action })
    /** A thing of emp1 that handed in a report and is over. */
    const over = async (kind: Kind = 'clone', action: 'close' | 'fail' = 'close') => {
        let id: string
        if (kind === 'run') {
            const s = (await t.http('POST', '/schedules', { employeeId: 'emp1', name: '巡检', cron: '0 * * * *', timezone: 'Asia/Tokyo', prompt: '看一遍', requestId: t.rid() })).body.item
            id = (await t.http('POST', `/schedules/${s.id}/run`, { requestId: t.rid() })).body.lineId
        } else id = (await t.s.open(user, { kind, requestId: t.rid(), parentId: mainId, upstream: 'user', title: '巡检', brief: '看一遍', message: { text: '看一遍' } } as never)).lineId
        await t.s.drain()
        const sessionId = t.s.line(id)!.current_session_id!
        t.report('rep-old', '前天的巡检', '好', { sessionId, at: t.clock.now() - 9e6 })
        t.report('rep-new', '昨晚的巡检', '好', { sessionId })
        await end(id, action); await t.s.drain()
        expect(t.s.line(id)!.status).toBe(action === 'fail' ? 'failed' : 'closed')
        return id
    }
    const items = () => (t.db.query("SELECT count(*) AS n FROM work_lines WHERE kind IN ('clone','task','run')").get() as { n: number }).n
    const status = (id: string) => t.s.line(id)!.status
    const words = (id: string) => t.queued(id).map((q) => q.text)
    return { ...t, mainId, say, over, end, items, status, words }
}

describe('it can open again: it goes on in its own dialogue', () => {
    test.each(['clone', 'task', 'run'] as const)('a closed %s', async (kind) => {
        const t = await office(), id = await t.over(kind), n = t.items()
        expect((await t.http('POST', '/item-marks', { lineIds: [id], archived: true, seen: t.clock.now() })).status).toBe(200)
        const r = await t.say(id, '按钮再大一点')
        expect(r).toMatchObject({ status: 200, body: { ok: true, lineId: id } })
        expect(r.body.queueIds).toHaveLength(1)
        expect(t.status(id)).toBe('running')
        expect(t.items()).toBe(n)
        expect(t.words(id).at(-1)).toBe('按钮再大一点')
        // Back on the list, whatever took it off.
        expect(t.db.query('SELECT 1 FROM item_marks WHERE line_id = ? AND (archived_at IS NOT NULL OR seen_at IS NOT NULL)').get(id)).toBeNull()
    })
    test('the same request again says it once, also when the thing ended in between', async () => {
        const t = await office(), id = await t.over()
        const first = await t.say(id, '再短一点', 'same')
        expect((await t.say(id, '再短一点', 'same')).body).toMatchObject({ lineId: id, queueIds: first.body.queueIds })
        await t.s.update(user, { requestId: t.rid(), lineId: id, action: 'close' })
        const n = t.items()
        expect((await t.say(id, '再短一点', 'same')).body).toMatchObject({ lineId: id, queueIds: first.body.queueIds })
        expect([t.status(id), t.items(), t.words(id).filter((w) => w === '再短一点').length]).toEqual(['closed', n, 1])
    })
})

describe('it cannot open again: the same employee gets a new item', () => {
    test.each(['run', 'clone', 'task'] as const)('a failed %s', async (kind) => {
        const t = await office(), id = await t.over(kind, 'fail'), was = t.status(id), n = t.items()
        const r = await t.say(id, '关于报告「前天的巡检」：这个怎么又出现了，原因呢')
        expect(r.status).toBe(200)
        const now = r.body.lineId as string
        expect(now).not.toBe(id)
        expect([t.status(id), t.items()]).toEqual([was, n + 1])
        expect(t.s.line(now)).toMatchObject({ kind: 'clone', parent_id: t.mainId, upstream: 'user' })
        expect(t.s.store.spec(now)).toMatchObject({ employee_id: 'emp1', title: '关于报告「前天的巡检」：这个怎么又出现了，原因呢' })
        // It is told which thing it was and what that handed in, the report the user names first.
        const [own, past] = t.words(now)[0]!.split(BACKGROUND_MARK)
        expect(own).toBe('关于报告「前天的巡检」：这个怎么又出现了，原因呢')
        expect(past).toContain(`「巡检」（line/${id}）`)
        expect(past).toContain('「前天的巡检」（report/rep-old）、「昨晚的巡检」（report/rep-new）')
        await t.s.drain()
        expect(t.s.line(now)!.current_session_id).toBeTruthy()
        // In the dialogue stand the words of the user.
        const talk = (await t.http('GET', `/lines/${now}/messages?limit=50`)).body.items as { role: string; text: string }[]
        for (const m of talk.filter((x) => x.role === 'user')) expect(m.text).toStartWith(own!)
    })
    test('the same request again opens nothing more, also when the reports got another name or it is over too; other words are refused', async () => {
        const t = await office(), id = await t.over('run', 'fail'), n = t.items()
        const [a, b] = await Promise.all([t.say(id, '为什么', 'same'), t.say(id, '为什么', 'same')])
        expect(a.body.lineId).toBe(b.body.lineId)
        t.db.query("UPDATE reports SET title = '改了名'").run()
        const again = await t.say(id, '为什么', 'same')
        expect(again.body).toEqual(a.body)
        await t.end(a.body.lineId)
        expect((await t.say(id, '为什么', 'same')).body).toEqual(a.body)
        expect(t.items()).toBe(n + 1)
        expect((await t.say(id, '另一句', 'same')).body).toMatchObject({ ok: false, code: 'idempotency_conflict' })
    })
    test('words that got in before the run ended are not said again', async () => {
        const t = await office()
        const s = (await t.http('POST', '/schedules', { employeeId: 'emp1', name: '巡检', cron: '0 * * * *', timezone: 'Asia/Tokyo', prompt: '看一遍', requestId: t.rid() })).body.item
        const { lineId } = (await t.http('POST', `/schedules/${s.id}/run`, { requestId: t.rid() })).body
        await t.s.drain()
        const first = await t.say(lineId, '再看看', 'same'); await t.end(lineId, 'fail')
        const n = t.items()
        expect((await t.say(lineId, '再看看', 'same')).body).toEqual(first.body)
        expect(t.items()).toBe(n)
    })
    test('the files go along', async () => {
        const t = await office(), id = await t.over('run', 'fail'), fd = new FormData()
        fd.append('file', new File(['x'], 'shot.png', { type: 'image/png' }))
        const web = new Hono()
        t.app.router.mount(web)
        const file = (await (await web.request('/api/v2/attachments', { method: 'POST', body: fd })).json()) as { id: string }
        const r = await t.say(id, '看这张图', t.rid(), [file.id])
        expect(t.words(r.body.lineId)[0]).toMatch(/^看这张图\n\nAttachments:\n- shot\.png [\s\S]*【背景】/)
    })
})

describe('there is nobody to give it to: the page is told why, and it is never 「deleted」', () => {
    test('its employee has no dialogue any more', async () => {
        const t = await office(), id = await t.over('run'), n = t.items()
        await t.end(t.mainId)
        const r = await t.say(id, '为什么')
        expect(r.body).toMatchObject({ ok: false, code: 'conflict', message: '这件事已经结束，接它的员工现在不在' })
        expect(t.items()).toBe(n)
    })
    test('a thing that is not there is still not there', async () => {
        const t = await office()
        expect(await t.say('nope', '为什么')).toMatchObject({ status: 404, body: { code: 'not_found' } })
    })
})

test('only for the user: an employee is refused by a closed line as before', async () => {
    const t = await office(), id = await t.over(), other = await t.item(t.mainId, '另一件')
    await expect(t.s.post(other.actor, { requestId: 'x', to: [id], kind: 'message', text: '你好', workLineId: id } as never)).rejects.toMatchObject({ code: 'not_found' })
    expect(t.status(id)).toBe('closed')
})
