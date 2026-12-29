/** The quota is used up and no account can take over: the round was not done, the words are not lost and not done twice. */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { inboxModule } from '../inbox/module'
import { VirtualClock } from '../kernel/clock'
import { buildPredicates } from '../monitor/predicates'
import { getLinesRuntime, linesModule } from './module'
import { AGAIN_NOTE, QUOTA_WAITS, quotaMark, quotaWaitOf } from './quotaWait'
import { UNSAID_QUIET_MS } from './scheduler'
import { FakeRunner } from './testkit'

const HOUR = 3_600_000
const WEEKLY = "You've hit your weekly limit · resets Dec 31 at 11am (Asia/Tokyo)"

async function app() {
    const store = new Store(':memory:'), db = store.database, clock = new VirtualClock(Date.UTC(2026, 11, 28, 13, 6))
    for (const id of ['A', 'B']) store.employees.insert({ id, namespace: 'default', name: id, emoji: null, status: 'active', homePath: id, machineId: 'mac', directory: '/w', agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.75, webhookSlug: null })
    const v2 = await bootV2({ db, clock, modules: [inboxModule, linesModule] })
    db.run('PRAGMA foreign_keys = OFF')
    const runner = new FakeRunner(), rt = getLinesRuntime(v2.kernel), s = rt.scheduler
    v2.kernel.executors.register('claude', runner); v2.kernel.liveness = runner as never
    await s.ensureEmployeeMainLines([{ id: 'A', createdAt: 1 }, { id: 'B', createdAt: 1 }])
    let n = 0
    const main = (e: string) => s.store.slotLine('default', e, 'main')!, sid = (l: string) => s.line(l)!.current_session_id!, as = (l: string) => s.actorForSession(sid(l))!
    const settle = async (ms = 0) => { clock.advance(ms); await s.tick(); await s.drain(); await s.tick(); await s.drain() }
    const writes = (l: string, text: string, model = 'claude-opus-5-5') => { clock.advance(500); db.query('INSERT INTO messages (id, session_id, content, created_at, seq) VALUES (?, ?, ?, ?, ?)').run(`m${n}`, sid(l), JSON.stringify({ role: 'agent', content: { type: 'output', data: { type: 'assistant', uuid: `u${n}`, message: { role: 'assistant', model, content: [{ type: 'text', text }] } } } }), clock.now(), n++) }
    /** The turn ends: ready as the CLI sends it. */
    const ends = async (l: string, e: object = { outcome: 'success' }) => {
        const round = runner.lastRound(sid(l)); clock.advance(500); runner.session(sid(l)).presence = 'idle'
        await rt.roundReady({ sessionId: sid(l), roundId: round.roundId, bindingVersion: round.bindingVersion, turnMessageId: 'x', ...e } as never); await s.drain(); return round
    }
    const refused = (l: string, resetsAt: number | null) => ends(l, { outcome: 'failed', quota: { resetsAt } })
    const parent = (await s.open({ kind: 'user' }, { kind: 'clone', requestId: 'p', parentId: main('A'), upstream: 'user', employeeId: 'A', title: 'p', brief: 'p', message: { text: 'p' } })).lineId; await s.drain()
    const clone = async () => { const { lineId } = await s.open(as(parent), { kind: 'clone', requestId: `c${n++}`, title: 'c', brief: 'c', message: { text: '查一下花名' } }); await s.drain(); return lineId }
    const user = (l: string, text: string) => s.post({ kind: 'user' }, { requestId: `u${n++}`, to: [l], kind: 'message', text, workLineId: l, scope: `private:${l}` })
    const rounds = (l: string) => runner.session(sid(l)).rounds
    const queue = (l: string) => db.query('SELECT text, status, error FROM line_queue WHERE destination_line_id = ? ORDER BY created_at, rowid').all(l) as { text: string; status: string; error: string | null }[]
    const given = (l: string) => (db.query('SELECT text FROM deliveries WHERE line_id = ? ORDER BY created_at').all(l) as { text: string }[]).map((x) => x.text)
    return { v2, db, clock, runner, s, rt, parent, clone, settle, writes, ends, refused, user, rounds, queue, given, sid, as }
}

describe('没有账号可用', () => {
    test('这一轮算没做成：不代交，话留在队里，等到恢复时间才再送一次，做完就清掉', async () => {
        const t = await app(), c = await t.clone(), back = t.clock.now() + 60 * HOUR
        t.writes(c, WEEKLY, '<synthetic>')
        const first = await t.refused(c, back)
        expect(t.s.store.round(first.roundId)).toMatchObject({ status: 'failed', outcome: 'failed' })
        const end = t.db.query("SELECT data FROM line_events WHERE type = 'round_end' AND line_id = ? ORDER BY id DESC").get(c) as { data: string }
        expect(JSON.parse(end.data).outcome).toBe('failed')
        expect(t.queue(c)[0]).toMatchObject({ text: '查一下花名', status: 'pending' })
        // Nothing is handed in, and nothing is sent to be refused again, however long it takes.
        await t.settle(UNSAID_QUIET_MS); await t.settle(HOUR); await t.settle(50 * HOUR)
        expect([t.given(c), t.rounds(c).length, t.s.line(c)!.status]).toEqual([[], 1, 'running'])
        await t.settle(10 * HOUR)
        expect(t.rounds(c)).toHaveLength(2)
        const again = t.rounds(c)[1]!
        expect(again.roundId).not.toBe(first.roundId)
        expect(again.items.map((i) => i.text.split(BACKGROUND_MARK)[0])).toEqual(['查一下花名'])
        expect(again.items[0]!.text.split(BACKGROUND_MARK)[1]).toContain(AGAIN_NOTE)
        t.writes(c, '1. 玫瑰'); await t.ends(c)
        expect(t.queue(c)[0]).toMatchObject({ status: 'completed', error: null })
        await t.settle(UNSAID_QUIET_MS); await t.settle(UNSAID_QUIET_MS)
        expect(t.given(c)).toHaveLength(1)
        expect(t.rounds(c)).toHaveLength(2)
    })

    test('派活的人收到一句：没做成、几点恢复、不用重发；不知道时间就照实说', async () => {
        const t = await app(), c = await t.clone(), at = new Date(2027, 0, 2, 11, 0).getTime()
        await t.refused(c, at)
        const told = () => t.queue(t.parent).filter((q) => q.text.includes('额度用完')).map((q) => q.text)
        expect(told()).toHaveLength(1)
        expect(told()[0]).toContain('01-02 11:01 恢复，到时自动接着做，不用重发')
        const d = await t.clone(); await t.refused(d, null)
        expect(told()[1]).toContain('恢复时间不知道，每小时再试一次')
        await t.settle(30 * 60_000); expect(t.rounds(d)).toHaveLength(1)
        await t.settle(32 * 60_000); expect(t.rounds(d)).toHaveLength(2)
    })

    test('ask 不会被关掉，也没有代交的回答', async () => {
        const t = await app()
        const { lineId: id } = await t.rt.usages.ask(t.as(t.parent), { requestId: 'q', to: 'employee/B', text: '哪个好' }), b = t.s.store.slotLine('default', 'B', 'main')!
        await t.settle()
        t.writes(b, WEEKLY, '<synthetic>'); await t.refused(b, t.clock.now() + 5 * HOUR)
        await t.settle(UNSAID_QUIET_MS); await t.settle(2 * HOUR)
        expect(t.s.line(id)!.status).toBe('running')
        expect(t.given(id)).toEqual([])
    })

    test('等的时候来的话排在后面一起送，不丢；用户说话就马上再试', async () => {
        const t = await app(), c = await t.clone()
        await t.refused(c, t.clock.now() + 60 * HOUR)
        await t.s.post(t.as(t.parent), { requestId: 'more', to: [c], kind: 'message', text: '再加一条', workLineId: c, scope: `private:${c}` })
        await t.settle(HOUR); expect(t.rounds(c)).toHaveLength(1)
        await t.user(c, '加了账号，继续'); await t.settle()
        expect(t.rounds(c)).toHaveLength(2)
        expect(t.rounds(c)[1]!.items.map((i) => i.text.split(BACKGROUND_MARK)[0])).toEqual(['查一下花名', '再加一条', '加了账号，继续'])
        // Refused once more: all three wait, none is lost or doubled.
        await t.refused(c, t.clock.now() + 60 * HOUR)
        expect(t.queue(c).map((q) => q.status)).toEqual(['pending', 'pending', 'pending'])
    })

    test('用户给它换了账号（新的会话接手）：马上再试', async () => {
        const t = await app(), c = await t.clone()
        await t.refused(c, t.clock.now() + 60 * HOUR)
        const old = t.sid(c), fresh = t.runner.add()
        await t.s.onSessionReplaced(old, fresh.id, 'account', { executedTools: true }); await t.settle()
        expect(t.sid(c)).toBe(fresh.id)
        expect(t.rounds(c)).toHaveLength(1)
        expect(t.rounds(c)[0]!.items[0]!.text).toContain('查一下花名')
    })

    test('后台重启后照样等：记在库里，不在内存里', async () => {
        const t = await app(), c = await t.clone()
        await t.refused(c, t.clock.now() + 5 * HOUR)
        await t.s.recover(); await t.settle(HOUR)
        expect(t.rounds(c)).toHaveLength(1)
        expect(t.s.isPaused(c)).toBe(false)
    })

    test('巡检不把它当成卡住去重开会话；别的失败照旧', async () => {
        const t = await app(), c = await t.clone()
        await t.refused(c, t.clock.now() + 5 * HOUR)
        const wait = buildPredicates(t.db as Database).queue_wait!
        const hits = () => (wait({ now: t.clock.now(), params: { waitMs: 60_000, silentMs: 0 } } as never) as { lineId: string }[]).map((h) => h.lineId)
        t.clock.advance(HOUR); expect(hits()).not.toContain(c)
        t.clock.advance(5 * HOUR); expect(hits()).toContain(c)
        const d = await t.clone(); await t.ends(d, { outcome: 'failed' })
        expect(t.queue(d)[0]).toMatchObject({ status: 'failed', error: 'turn failed' })
    })

    test('记号', () => {
        expect([quotaWaitOf(quotaMark(5)), quotaWaitOf(quotaMark(0)), quotaWaitOf(null), quotaWaitOf('turn failed')]).toEqual([5, 0, null, null])
        const db = new Database(':memory:'); db.run('CREATE TABLE t (error TEXT)')
        const is = (error: string | null) => { db.run('DELETE FROM t'); db.query('INSERT INTO t VALUES (?)').run(error); return (db.query(`SELECT ${QUOTA_WAITS('t', '10')} AS w FROM t`).get() as { w: number }).w }
        expect([is('quota:11'), is('quota:10'), is(null), is('turn failed')]).toEqual([1, 0, 0, 0])
    })
})

describe('旧的执行端：一拒绝就报成功，然后在轮次外接着做', () => {
    test('它的第一句话不代交；等它真的停下，代交最后那句', async () => {
        const t = await app(), c = await t.clone()
        t.writes(c, WEEKLY, '<synthetic>'); await t.ends(c)
        t.runner.session(t.sid(c)).presence = 'busy'
        t.writes(c, '先看一下现状。'); await t.settle(UNSAID_QUIET_MS); await t.settle(10 * 60_000)
        expect(t.given(c)).toEqual([])
        t.writes(c, '查完了：玫瑰最好。'); t.runner.session(t.sid(c)).presence = 'idle'
        await t.settle(UNSAID_QUIET_MS / 2); expect(t.given(c)).toEqual([])
        await t.settle(UNSAID_QUIET_MS)
        expect(t.given(c)).toHaveLength(1)
        expect(t.given(c)[0]).toContain('查完了：玫瑰最好。')
    })

    test('只有拒绝、没有下文：什么也不代交', async () => {
        const t = await app(), c = await t.clone()
        t.writes(c, WEEKLY, '<synthetic>'); await t.ends(c)
        await t.settle(UNSAID_QUIET_MS); await t.settle(HOUR)
        expect(t.given(c)).toEqual([])
    })
})
