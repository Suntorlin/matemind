/** No lessons are drawn from what employees hand in, unless start-memory.json says so. All else goes on. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bootV2 } from '../boot'
import { deskApp } from '../desk/testkit'
import { linesModule } from '../lines/module'
import { createMemoryModule, ingest } from './module'
import { NO_CONFIG, readStartConfig, type StartConfig } from './start'
import { migratedDb, scriptedJudge } from './testkit'

const HANDED_IN = '导出做完了。经验：图片导出前先把字体转成曲线，不然印刷会缺字。另外两张图也换了。'
const OFF = 'lessons from deliveries are switched off'

async function office(config?: Partial<StartConfig>) {
    const t = await deskApp({ gate: 'off', at: new Date(2030, 0, 31, 9, 0).getTime() }), E = await t.employee('E')
    const inner = t.memory as unknown as { judge: unknown; startConfig: () => StartConfig; pipeline: { deps: { judge: unknown; extractor: unknown } } }
    if (config) inner.startConfig = () => ({ ...NO_CONFIG, ...config })
    // Everything it is asked about shaped the result.
    const judge = scriptedJudge(), asked: string[][] = [], read: string[] = []
    const spy = { ask: async (questions: Parameters<typeof judge.ask>[0]) => { asked.push(questions.map((q) => q.id)); return questions.some((q) => q.type === 'yes_no' && q.instructions.includes('visibly shape')) ? questions.map((q) => ({ id: q.id, probabilities: { yes: 0.9, no: 0.1 } })) : judge.ask(questions) } }
    inner.judge = inner.pipeline.deps.judge = t.app.kernel.judge = spy
    inner.pipeline.deps.extractor = { model: true, extract: async (text: string) => { read.push(text); return text.split(/(?<=。)/) } }
    const actor = t.s.actorForSession(E.session.id) as never
    const call = async (tool: 'memory_write' | 'memory_search' | 'line_deliver', input: object) => (await t.app.mcp.call(tool, actor, input as never)).body as any
    const deliver = async (text = HANDED_IN) => {
        await call('line_deliver', { text, request_id: t.rid() })
        const d = t.db.query('SELECT id, line_id FROM deliveries ORDER BY rowid DESC LIMIT 1').get() as { id: string; line_id: string }
        await ingest(t.memory, t.kernel, { sourceRef: `delivery:${d.id}`, lineId: d.line_id } as never, `ob-${d.id}`)
        return JSON.parse((t.db.query("SELECT detail FROM memory_changes WHERE action = 'ingest' AND actor = ?").get(`outbox:ob-${d.id}`) as { detail: string }).detail)
    }
    const kept = () => t.memory.store.listMatching({ line: null, statuses: ['active', 'candidate'] })
    return { ...t, E, asked, read, call, deliver, kept }
}

describe('a delivery', () => {
    const realFetch = globalThis.fetch
    afterEach(() => { globalThis.fetch = realFetch })

    test('nothing set: no model reads it and nothing is written, the record says why; which memories it used is booked as before', async () => {
        const t = await office()
        const note = await t.call('memory_write', { text: '印刷的图片要先把字体转成曲线。', request_id: t.rid() })
        expect(t.memory.get(note.id)).toMatchObject({ status: 'candidate', usedCount: 0 })
        await t.call('memory_search', { query: '字体 曲线' })
        t.asked.length = t.read.length = 0
        expect(await t.deliver()).toEqual({ sourceRef: expect.stringMatching(/^delivery:/), used: 1, outcomes: [], skipped: OFF })
        expect([t.read, t.asked]).toEqual([[], [[note.id]]])
        expect(t.kept().map((entry) => entry.id as string)).toEqual([note.id])
        expect(t.memory.get(note.id)).toMatchObject({ status: 'active', usedCount: 1 })
        expect(t.db.query('SELECT used FROM memory_recalls WHERE memory_id = ? AND mode = ?').all(note.id, 'search')).toEqual([{ used: 1 }])
    })

    test('with a real key it pays for one question to the judge, and for nothing when no memory was recalled', async () => {
        const paid: string[] = []
        globalThis.fetch = (async (url: string, init: { body: string }) => { paid.push(String(url).split('/').at(-1)!); return Response.json({ answers: Object.fromEntries(Object.keys(JSON.parse(init.body).questions).map((id) => [id, { type: 'noul', noul: 0.9 }])), usage: { cost: 0.0001 } }) }) as unknown as typeof fetch
        const db = migratedDb(), memory = createMemoryModule({ apiKey: 'test-key', renderDir: null }), { kernel } = await bootV2({ db, modules: [memory, linesModule] }), { store } = memory.service!
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln', 'default', 'clone', 'ln', 'running', 0, 0)").run()
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln', 'default', 'E', '导出', '{}')").run()
        for (const id of ['d1', 'd2']) db.query("INSERT INTO deliveries (id, namespace, line_id, kind, text, created_at) VALUES (?, 'default', 'ln', 'result', ?, 0)").run(id, HANDED_IN)
        await ingest(memory.service!, kernel, { sourceRef: 'delivery:d1', lineId: 'ln' }, 'o1')
        expect(paid).toEqual([])
        const known = store.insert({ text: '字体先转成曲线', coordinates: { user: 'default', employee: 'E' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand' }, 't')
        store.recall(known.id, 'ln', 'inject', null, 1)
        await ingest(memory.service!, kernel, { sourceRef: 'delivery:d2', lineId: 'ln' }, 'o2')
        expect(paid).toEqual(['systemone'])
    })

    test('switched on: read as before; the ones whose employee takes notes itself, and very short ones, say why not', async () => {
        const t = await office({ deliveryLessons: true })
        const record = await t.deliver()
        expect(record.skipped).toBeUndefined()
        expect(t.read).toEqual([HANDED_IN])
        expect(t.kept().map((entry) => entry.text)).toContain('经验：图片导出前先把字体转成曲线，不然印刷会缺字。')
        expect((await t.deliver('好了。')).skipped).toBe('too short')
        const own = await office({ deliveryLessons: true, ownNotes: new Set(['E']) })
        expect((await own.deliver()).skipped).toBe('its employee takes notes itself')
        expect(own.read).toEqual([])
    })
})

test('off, all else is written as before: a long note of an employee, the words of the user, what he picked on a card; and it is found', async () => {
    const t = await office()
    const note = await t.call('memory_write', { text: '先量窗户的尺寸，再画海报。画完打印一张贴上去看。只在屏幕上看不够。', request_id: t.rid() })
    expect(note.action).toBe('candidate')
    expect(t.read).toHaveLength(1)
    expect((await t.http('POST', '/compose', { text: '以后海报都用蓝色，不要用红色', attachmentIds: [], to: { kind: 'line', lineId: t.E.mainId }, requestId: t.rid() })).status).toBe(200)
    for (let i = 0; i < 3; i++) await t.app.tick(t.clock.advance(10_000))
    await t.memory.recordDecision({ question: '以后封面都用竖版吗？', options: ['以后都用竖版', '看情况'], choice: '以后都用竖版', decidedBy: 'user', coordinates: { user: 'default' } })
    const origins = t.kept().map((entry) => entry.origin)
    expect([origins.includes('agent'), origins.includes('user_said'), origins.includes('decision')]).toEqual([true, true, true])
    expect((await t.call('memory_search', { query: '海报 蓝色' })).hits[0].text).toBe('以后海报都用蓝色，不要用红色')
})

test('start-memory.json: only a plain true switches it on; no file, another value or a broken file leave it off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'matemind-deliveries-')), path = join(dir, 'start-memory.json')
    const says = (text: string) => { writeFileSync(path, text); return readStartConfig(path).deliveryLessons }
    try {
        expect(readStartConfig(path).deliveryLessons).toBe(false)
        expect(['{"deliveryLessons":true}', '{"deliveryLessons":"yes"}', '{"ownNotes":["E"]}', '{'].map(says)).toEqual([true, false, false, false])
    } finally { rmSync(dir, { recursive: true }) }
})
