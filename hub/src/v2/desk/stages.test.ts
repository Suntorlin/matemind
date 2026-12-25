import { describe, expect, test } from 'bun:test'
import { MemoryStagesSchema, type MemoryStages } from '@matemind/protocol/v2'
import { runNightly } from '../memory/nightly'
import { deskApp } from './testkit'

const DAY = 24 * 3600_000

async function setup() {
    const t = await deskApp()
    const put = (text: string, x: object = {}, actor = 'line:L') =>
        t.memory.store.insert({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand', ...x } as never, actor)
    const get = async () => (await t.http('GET', '/memory/stages')).body as MemoryStages
    const nightly = async () => {
        const at = t.clock.now()
        await runNightly(t.memory)
        t.db.query("INSERT INTO memory_jobs (job, day, status, started_at, finished_at) VALUES ('nightly', ?, 'done', ?, ?)").run(String(at), at, t.clock.now())
    }
    return { ...t, put, get, nightly }
}

describe('memoryStages', () => {
    test('empty, and no nightly pass yet', async () => {
        const t = await setup()
        expect(await t.get()).toEqual({ candidate: 0, active: 0, stopped: 0, nightly: [] })
        t.put('写短句')
        expect(await t.get()).toEqual({ candidate: 0, active: 1, stopped: 0, nightly: [] })
    })

    test('counts, and what the last pass changed: new, merged, replaced, expired', async () => {
        const t = await setup()
        t.put('旧系统来的', {}, 'system:migrate')
        const quiet = t.put('很久没提的候选', { status: 'candidate' })
        t.clock.advance(31 * DAY)
        const old = t.put('界面改动先截图再交付', { support: 3 })
        const twin = t.put('界面改动先截图再交付。')
        const edited = t.memory.editText(t.put('报告先写背景').id, '报告先写结论')!
        await t.nightly()
        t.clock.advance(60_000)
        t.put('整理之后才写的')

        const stages = await t.get()
        expect(MemoryStagesSchema.safeParse(stages).success).toBe(true)
        expect(stages).toMatchObject({ candidate: 0, active: 4, stopped: 3 })
        const of = (id: string, kind: string) => stages.nightly.find((c) => c.memoryId === id && c.kind === kind)
        expect(of(old.id, 'merged')).toMatchObject({ text: '界面改动先截图再交付', note: '合并了「界面改动先截图再交付。」' })
        expect(of(quiet.id, 'expired')).toMatchObject({ note: '30 天没再提到', undoable: true })
        expect(of(edited.id, 'replaced')).toMatchObject({ text: '报告先写结论', note: '原来是「报告先写背景」' })
        expect(of(edited.id, 'new')).toBeUndefined()
        expect(of(twin.id, 'new')).toBeDefined()
        expect(stages.nightly.every((c) => c.memoryId && c.text)).toBe(true) // no summary rows of the steps
        expect(stages.nightly.map((c) => c.text)).not.toContain('旧系统来的')
        expect(stages.nightly.map((c) => c.text)).not.toContain('整理之后才写的')
    })

    test('promoted; an undone change is gone; only the newest change of a memory can be undone', async () => {
        const t = await setup()
        const a = t.put('先查日志', { status: 'candidate' })
        t.memory.promoteToPrinciple(a.id)
        await t.nightly()
        const kinds = async () => (await t.get()).nightly.filter((c) => c.memoryId === a.id).map((c) => [c.kind, c.undoable])
        const before = await kinds()
        expect(before.map(([kind]) => kind)).toEqual(['promoted', 'new'])
        expect(before[1]![1]).toBe(false)
        while (t.memory.undoLast(a.id) && (await kinds()).some(([kind]) => kind === 'promoted'));
        expect((await kinds()).map(([kind]) => kind)).toEqual(['new'])
    })
})
