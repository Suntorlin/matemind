import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK } from '@matemind/protocol/v2'
import { NOW, timeout, world } from './comers.testkit'
import { userWords } from './released'

const own = { pid: 5 } // no start was given up for it
type World = Awaited<ReturnType<typeof world>>

/** An item that worked in session `old` and lost it, while the process went on. */
async function lost() {
    const w = await world([{ type: 'success', sessionId: 'old' }])
    await w.rt.usages.ensureEmployeeMain('SUP', 'main-session', '主管')
    const line = await w.open(); await w.settle()
    expect(w.s.store.lineBySession('old')?.id).toBe(line)
    // The words it began with are done.
    w.db.query(`UPDATE line_rounds SET status = 'completed', outcome = 'success', finished_at = 1`).run()
    w.db.query(`UPDATE line_queue SET status = 'completed'`).run()
    w.clock.advance(60_000)
    w.db.query('UPDATE work_lines SET current_session_id = NULL WHERE id = ?').run(line)
    w.db.query('UPDATE line_bindings SET unbound_at = ? WHERE line_id = ?').run(w.clock.now(), line)
    w.clock.advance(60_000)
    return { ...w, line }
}
const say = (w: World, sid: string, id: string, text: string) => (w.said[sid] ??= []).push({ id, at: w.clock.now(), text })
const words = (w: World) => w.db.query<{ to: string; text: string; actor: string }, []>(`SELECT q.destination_line_id AS "to", q.text, c.actor_id AS actor FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE c.request_id LIKE 'released:%' ORDER BY q.rowid`).all().map((r) => ({ ...r, text: r.text.split(BACKGROUND_MARK)[0] }))
const close = (w: World, line: string) => w.db.query(`UPDATE work_lines SET status = 'closed', closed_at = ? WHERE id = ?`).run(w.clock.now(), line)

describe('a session its line let go', () => {
    test('the line has none: it takes it back, and nothing new is on the list', async () => {
        const w = await lost()
        say(w, 'old', 'm1', '顺便看看昨天的')
        await w.come('old', 5)
        expect(w.s.store.lineBySession('old')?.id).toBe(w.line)
        // It heard those words itself.
        expect([w.items(), w.ended(), words(w)]).toEqual([0, [], []])
    })

    test('an item that was handed in keeps its state when its session is back', async () => {
        const w = await lost()
        w.db.query(`UPDATE work_lines SET status = 'delivered' WHERE id = ?`).run(w.line)
        await w.come('old', 5)
        expect(w.s.store.lineBySession('old')).toMatchObject({ id: w.line, status: 'delivered' })
    })

    test('the line goes on in another session: no item, not ended; what the user said since then goes to the line, once', async () => {
        const w = await lost()
        await w.s.attachSession(w.line, 'new', 'wake')
        w.said.old = [{ id: 'm0', at: NOW, text: '放开之前说的' }]
        say(w, 'old', 'm1', '改成蓝色')
        await w.come('old', 5); await w.come('old', 5)
        expect([w.items(), w.ended(), w.s.store.lineBySession('old'), w.s.store.lineBySession('new')?.id]).toEqual([0, [], null, w.line])
        expect(words(w)).toEqual([{ to: w.line, text: '改成蓝色', actor: 'user' }])
        say(w, 'old', 'm2', '再大一点')
        await w.end('old')
        expect(words(w).map((x) => x.text)).toEqual(['改成蓝色', '再大一点'])
    })

    test('the line is over: no item; the words go to the main dialogue of its employee', async () => {
        const w = await lost()
        close(w, w.line)
        await w.come('old', 5)
        expect([w.items(), words(w)]).toEqual([0, []])
        say(w, 'old', 'm1', '还有一处没改')
        await w.come('old', 5)
        expect(words(w)).toEqual([{ to: w.s.store.slotLine('default', 'SUP', 'main')!, text: '还有一处没改', actor: 'user' }])
        expect(w.items()).toBe(0)
    })

    test('passed on they say what they are about, and are no yes to anything they do not name; once, also when the line closes in between', async () => {
        const w = await lost(), all = () => w.db.query<{ text: string }, []>(`SELECT q.text FROM line_queue q JOIN line_commands c ON c.id = q.command_id WHERE c.request_id LIKE 'released:%' ORDER BY q.rowid`).all().map((r) => r.text.split(BACKGROUND_MARK)[1]!)
        await w.s.attachSession(w.line, 'new', 'wake')
        say(w, 'old', 'm1', '可以，做吧')
        await w.come('old', 5)
        close(w, w.line)
        await w.come('old', 5)
        expect(all()).toHaveLength(1)
        say(w, 'old', 'm2', '可以上线')
        await w.come('old', 5); await w.come('old', 5)
        expect(all()).toHaveLength(2)
        expect(all()[0]).toContain('这件事的旧会话'); expect(all()[1]).toContain(`「写周报」（line/${w.line}，已经结束）`)
        for (const under of all()) expect(under).toContain('花钱、删除、推送、对外发送、动生产数据，他没点名的照旧先问')
    })

    test('nobody can take the words yet: they wait, and go when somebody can', async () => {
        const w = await lost(), main = w.s.store.slotLine('default', 'SUP', 'main')!
        close(w, w.line); close(w, main)
        say(w, 'old', 'm1', '别丢了')
        await w.come('old', 5)
        expect([w.items(), words(w)]).toEqual([0, []])
        w.db.query(`UPDATE work_lines SET status = 'running' WHERE id = ?`).run(main)
        await w.come('old', 5)
        expect(words(w).map((x) => x.to)).toEqual([main])
    })

    test.each([
        ['is paused', (w: World, line: string) => w.db.query(`INSERT INTO line_pause_holds (id, line_id, reason, by_actor, force, started_at) VALUES ('h', ?, 'user', 'user', 0, 1)`).run(line)],
        ['is starting another session', (w: World, line: string) => w.db.query(`INSERT INTO spawn_operations (id, line_id, attempt, machine_id, status, lease_until, created_at, updated_at) VALUES ('sp2', ?, 9, 'vm', 'requested', ?, 1, 1)`).run(line, NOW * 2)],
        ['had it ended', (w: World) => w.db.query(`INSERT INTO outbox (id, namespace, topic, payload, status, attempts, next_at, created_at) VALUES ('o', 'default', 'lines.archive', '{"sessionId":"old"}', 'done', 1, 1, 1)`).run()],
    ] as [string, (w: World, line: string) => unknown][])('a line that %s does not take it back, and it is no item', async (_name, change) => {
        const w = await lost()
        change(w, w.line)
        await w.come('old', 5)
        expect([w.items(), w.s.store.lineBySession('old')]).toEqual([0, null])
    })
})

describe('what the user opened stays theirs', () => {
    test('a session no line had is an item, also beside one that was let go', async () => {
        const w = await lost()
        await w.come('old', 5)
        await w.come('mine', 6)
        expect([w.s.store.lineBySession('mine')?.kind, w.items()]).toEqual(['session', 1])
    })
    test('a session the user opened, and lost for a while, is no session of a line', async () => {
        const w = await world([])
        await w.come('mine', own.pid)
        const item = w.s.store.lineBySession('mine')!.id
        say(w, 'mine', 'm1', '接着说')
        w.db.query('UPDATE line_bindings SET unbound_at = bound_at WHERE line_id = ?').run(item)
        await w.come('mine', own.pid)
        expect([w.s.store.lineBySession('mine')?.id, w.items(), words(w)]).toEqual([item, 1, []])
    })
})

test('a late session that may hold work: words of the user in it reach the item too', async () => {
    const w = await world([{ type: 'error', message: timeout(77) }])
    const line = await w.open(); await w.settle()
    w.db.query(`UPDATE spawn_operations SET status = 'abandoned'`).run()
    await w.s.attachSession(line, 'second', 'wake')
    say(w, 'busy', 'm1', '在吗')
    await w.come('busy', 77, { empty: false })
    expect([w.items(), words(w).map((x) => [x.to, x.text])]).toEqual([0, [[line, '在吗']]])
})

describe('userWords', () => {
    const m = (text: string, meta: object = {}, attachments?: object[]) => ({ role: 'user', content: { type: 'text', text, attachments }, meta: { sentFrom: 'webapp', ...meta } })
    test('what the user typed, with its files', () => {
        expect(userWords(m(' 改成蓝色 '))).toBe('改成蓝色')
        expect(userWords(m('用户在报告「A」的页面上写了批注和选择，请逐条处理：\n\n第一条'))).toContain('第一条')
        expect(userWords(m('', {}, [{ filename: 'a.png', path: '/w/a.png' }]))).toBe('附件：\n- a.png：/w/a.png')
    })
    test.each([
        ['a round', m('x', { round: { roundId: 'r' } })], ['the start context', m('x', { source: 'status-pack' })], ['a task step', m('x', { taskWork: {} })],
        ['words from outside', m('x', { inbound: true })], ['a message of another session', m('[Matemind 消息 · from=session/1]\n做完了')],
        ['the move to another account', m('上一轮因为账号 a@example.com 额度用完被拒了')], ['nothing', m(' ')], ['an answer', { role: 'agent', content: { type: 'text', text: 'x' } }], ['null', null],
    ])('%s is not', (_name, content) => expect(userWords(content)).toBeNull())
})
