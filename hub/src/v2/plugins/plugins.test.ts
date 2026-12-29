/** Plugins of the work line: who has what on, what a session is asked, and that a change holds from the next words. */
import { describe, expect, test } from 'bun:test'
import { LinePluginsMetaSchema } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags } from '../kernel/flags'
import { getLinesRuntime } from '../lines/module'
import { MAX_LIVE_CLONES } from '../lines/scheduler'
import { FakeRunner } from '../lines/testkit'
import { setPosition } from '../identity/roles'
import { LinePlugins } from './module'
import type { LinePlugin } from './types'

const user = { kind: 'user' } as const

async function app() {
    const store = new Store(':memory:')
    const staff = (id: string, name: string) => store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: `Matemind/员工/${name}`, machineId: 'mac', directory: `/w/${id}`, agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    staff('a', '小秘书'); staff('o', '小哈')
    const v2 = await bootV2({ db: store.database, clock: new VirtualClock(Date.UTC(2026, 11, 25, 1)), flags: readInstanceFlags({}) })
    setPosition(v2.kernel.db, 'default', 'o', 'overseer', 1)
    const runner = new FakeRunner(), rt = getLinesRuntime(v2.kernel), s = rt.scheduler
    v2.kernel.executors.register('claude', runner)
    v2.kernel.liveness = runner as never
    rt.employeeSource = () => [{ id: 'a', createdAt: 1 }, { id: 'o', createdAt: 2 }]
    await s.ensureEmployeeMainLines(rt.employeeSource())
    const main = (e: string) => s.store.slotLine('default', e, 'main')!
    let n = 0
    const item = async (placement?: object) => {
        const r = await s.open(user, { kind: 'clone', requestId: `i${++n}`, parentId: main('a'), upstream: 'user', employeeId: 'a', title: '一件事', brief: '一件事', message: { text: '一件事' }, ...(placement ? { placement: placement as never } : {}) })
        await s.tick(); await s.drain()
        return r.lineId as string
    }
    const session = (line: string) => s.line(line)!.current_session_id!
    const set = (e: string, body: object) => v2.router.invoke('employeePluginSet', { params: { id: e, plugin: 'dispatch' }, body: body as never })
    return { v2, s, u: rt.usages, runner, main, item, session, set, meta: (line: string) => v2.kernel.linePlugins!.meta(line) }
}

describe('plugins of the work line', () => {
    test('dispatch is on for everybody but 小哈; whom the user talks with is limited, the clone it sends is not', async () => {
        const t = await app(), item = await t.item()
        const clone = await t.s.open(t.s.actorForSession(t.session(item))!, { kind: 'clone', requestId: 'c', parentId: item, title: 'x', brief: 'x', message: { text: 'x' } })
        for (const line of [item, t.main('a')]) {
            const m = t.meta(line)
            expect(LinePluginsMetaSchema.parse(m)).toEqual(m)
            expect(m.limits[0]!.deny).toEqual(['Agent', 'Task'])
            expect(m.limits[0]!.after).toMatchObject({ ms: 180_000 })
            expect(m.limits[0]!.after!.deny).toEqual(expect.arrayContaining(['Write', 'Edit', 'Bash']))
        }
        for (const line of [clone.lineId as string, t.main('o')]) expect(t.meta(line)).toEqual({ key: '', limits: [], remind: [], readOnly: false })
    })

    test('只派活 takes the same tools away as the first version did', async () => {
        const t = await app(), item = await t.item()
        await t.set('a', { level: 'strict' })
        // cli/src/agent/utils/mainSessionDispatch.ts, MAIN_SESSION_DISALLOWED_TOOLS
        expect([...t.meta(item).limits[0]!.deny].sort()).toEqual(['Agent', 'Bash', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Write'])
        expect(t.meta(item).limits[0]!.after).toBeUndefined()
    })

    test('Codex cannot be stopped by time: it is always 只派活, read-only', async () => {
        const t = await app(), item = await t.item()
        t.v2.kernel.db.query("UPDATE line_specs SET placement = json_set(placement, '$.agent', 'codex') WHERE line_id = ?").run(item)
        expect(t.meta(item).readOnly).toBe(true)
        expect(t.meta(item).limits[0]!.deny).toContain('Bash')
    })

    test('the settings: the list, a level, off, and what is refused', async () => {
        const t = await app()
        const list = async (e: string) => { const r = await t.v2.router.invoke('employeePlugins', { params: { id: e } }); return 'items' in r ? r.items : r }
        expect(await list('a')).toMatchObject([{ id: 'dispatch', on: true, level: 'short' }])
        expect(await list('o')).toMatchObject([{ id: 'dispatch', on: false }])
        expect(await t.set('a', { level: 'strict' })).toMatchObject({ items: [{ on: true, level: 'strict' }] })
        expect(await t.set('a', { on: false })).toMatchObject({ items: [{ on: false, level: 'strict' }] })
        expect(await list('a')).toMatchObject([{ on: false, level: 'strict' }])
        expect(await t.set('a', { level: 'nope' })).toMatchObject({ ok: false, code: 'invalid_input' })
        expect(await t.set('zz', { on: true })).toMatchObject({ ok: false, code: 'not_found' })
    })

    test('a change holds from the next words on, in the session that runs: new rules, and once a new system prompt', async () => {
        const t = await app(), item = await t.item(), sid = t.session(item)
        const turn = async (words?: string) => {
            if (words) { await t.s.post(user, { requestId: words, to: [item], kind: 'message', text: words, workLineId: item }); await t.s.drain() }
            const r = t.runner.lastRound(sid)
            await t.s.onRoundAck(sid, r.roundId, r.bindingVersion, 'running')
            t.runner.session(sid).ledger.set(r.roundId, 'done'); t.runner.session(sid).presence = 'idle'
            await t.s.onReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: `m-${r.roundId}` } as never)
            await t.s.drain()
        }
        await t.s.tick(); await t.s.drain()
        await turn(); await turn('two')
        expect(t.runner.plugins.get(sid)!.key).toBe('dispatch:5:short')
        // It got the prompt when it started, and not again.
        expect(t.runner.injectPrompts.get(sid)).toEqual(['', ''])
        await t.set('a', { on: false })
        await turn('three'); await turn('four')
        expect(t.runner.plugins.get(sid)).toMatchObject({ key: '', limits: [] })
        const got = t.runner.injectPrompts.get(sid)!
        expect(got[2]).toContain('平常在这个对话里直接做完')
        expect(got[3]).toBe('')
        await t.set('a', { on: true, level: 'strict' })
        await turn('five')
        expect(t.runner.plugins.get(sid)!.key).toBe('dispatch:5:strict')
        expect(t.runner.injectPrompts.get(sid)![4]).toContain('是有意关掉的')
        // A session of before the update takes no reminder, so the prompt says it too.
        expect(t.runner.injectPrompts.get(sid)![4]).toContain('定时触发的那一轮')
    })

    test('a scheduled run in the main dialogue is not limited; the words of the user after it are, and no prompt goes out again', async () => {
        const t = await app(), main = t.main('a')
        const turn = async () => {
            const sid = t.session(main), r = t.runner.lastRound(sid)
            await t.s.onRoundAck(sid, r.roundId, r.bindingVersion, 'running')
            t.runner.session(sid).ledger.set(r.roundId, 'done'); t.runner.session(sid).presence = 'idle'
            await t.s.onReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome: 'success', turnMessageId: `m-${r.roundId}` } as never)
            await t.s.drain()
        }
        const say = async (text: string) => { await t.s.post(user, { requestId: text, to: [main], kind: 'message', text, workLineId: main }); await t.s.tick(); await t.s.drain() }
        for (const level of ['short', 'strict']) {
            await t.set('a', { level })
            await say(`${level} before`); await turn()
            const sid = t.session(main), told = t.runner.injectPrompts.get(sid)!.length
            await t.u.fireSchedule({ scheduleId: 'x', slotAt: level === 'short' ? 1 : 2, mode: 'main', prompt: '体检', targetLineId: main, title: '体检' } as never)
            await t.s.tick(); await t.s.drain()
            const during = t.runner.plugins.get(sid)!
            expect(t.runner.lastRound(sid).items.map((i) => i.text)).toEqual(['[schedule] 体检'])
            expect(during).toMatchObject({ key: `dispatch:5:${level}|schedule`, limits: [], readOnly: false })
            expect(during.remind[0]).toContain('定时触发')
            await turn()
            await say(`${level} after`)
            expect(t.runner.plugins.get(sid)).toMatchObject({ key: `dispatch:5:${level}` })
            expect(t.runner.plugins.get(sid)!.limits.length).toBe(1)
            expect(t.runner.plugins.get(sid)!.remind[0]).toContain('你是这里的负责人')
            expect(t.runner.injectPrompts.get(sid)!.slice(told)).toEqual(['', ''])
            await turn()
        }
    })

    test('an employee has at most 10 clones at work; items of the user do not count', async () => {
        const t = await app(), item = await t.item(), by = t.s.actorForSession(t.session(item))!
        const send = (i: number) => t.s.open(by, { kind: 'clone', requestId: `c${i}`, parentId: item, title: `c${i}`, brief: 'x', message: { text: 'x' } })
        for (let i = 0; i < MAX_LIVE_CLONES; i++) await send(i)
        expect(send(99)).rejects.toMatchObject({ code: 'rate_limited' })
        expect(await t.item()).toBeTruthy()
    })

    test('a second plugin needs no change anywhere else: its words, limits and reminder go along', async () => {
        const t = await app(), item = await t.item()
        const extra: LinePlugin = { id: 'quiet', name: '安静', what: 'x', levels: [], version: 3, onByDefault: () => true, appliesTo: (l) => l.role === 'worker', start: () => ['只说结论。'], limits: () => [{ deny: ['WebSearch'], denyReason: 'no' }] }
        const clone = await t.s.open(t.s.actorForSession(t.session(item))!, { kind: 'clone', requestId: 'c', parentId: item, title: 'x', brief: 'x', message: { text: 'x' } })
        const p = new LinePlugins(t.v2.kernel, [extra])
        expect(p.start(clone.lineId)).toEqual(['只说结论。'])
        expect(p.meta(clone.lineId)).toMatchObject({ key: 'quiet:3:', limits: [{ deny: ['WebSearch'] }], remind: [] })
        expect(p.meta(item).key).toBe('')
        expect(() => new LinePlugins(t.v2.kernel, [extra, extra])).toThrow()
    })
})
