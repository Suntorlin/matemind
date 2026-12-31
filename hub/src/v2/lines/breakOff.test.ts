/** 叫停马上送到: an order to stop ends the round that runs, at a place where nothing is cut in half, and is read next. */
import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MARK, type InjectRound } from '@matemind/protocol/v2'
import { endsWithIt, isStopOrder } from './breakOff'
import { LineScheduler } from './scheduler'
import { linesHarness } from './testkit'
import { LineUsages } from './usages'

const USER = { kind: 'user' } as const

describe('which words are an order to stop', () => {
    // The ones that are one, and the ones that look like it.
    test.each([
        '停：剩下的海报不要印。', '先停：不要发布，不要换招牌。', '马上停：第二批取消。', '叫停：海报先不印。',
        '先停第二步：第三张没印就别印。', '停掉所有打印，先做这个。', '停下 abc1234，那一版不要了。', '停在 abc1234，后面的先不写。', '先停一下手上的事，菜单先给我。',
        '先别提交任何订单，海报和传单都停。', '更正，马上生效：不要寄出，不要开卖。', '改主意了。\n\n现在：不要印。',
        '停', '停下', '【更正】停：先别跑', '撤回：「现在上线吗？」我刚才的决定先不算。先别按它做，等我重新定。',
    ])('yes: %s', (text) => expect(isStopOrder(text)).toBe(true))
    test.each([
        '停得对，旧照片先不搬。', '你停得对。', '停折扣好了，价目照旧。', '停了，接着做第二步。', '停掉旧服务，再换库。', '暂停定时任务 3 个，改完恢复。', '停止条件：满 10 条。',
        '接着做第 2 到第 7 步，不推送，不部署。', '再加 4 条。别改旧的，往下写。', '这版不行，重做首图。', '撤回那张图，换新的。', `接着做${BACKGROUND_MARK}停：这是背景里的话`,
    ])('no: %s', (text) => expect(isStopOrder(text)).toBe(false))
})

/** The employee E, its clone at work, and the step that runs in it. */
async function world() {
    const h = await linesHarness()
    h.db.exec('CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, seq INTEGER NOT NULL)')
    const e = h.runner.add(), f = h.runner.add()
    const main = await h.u.ensureEmployeeMain('E', e.id, 'main'); await h.u.ensureEmployeeMain('F', f.id, 'main')
    const E = h.s.actorForSession(e.id)!, F = h.s.actorForSession(f.id)!
    const { lineId } = await h.u.spawnClone(E, { requestId: 'c', task: '印 8 张海报' })
    await h.s.drain()
    const sid = h.s.line(lineId)!.current_session_id!, to = `line/${lineId}`
    const w = { h, e, main, E, F, lineId, sid, s: h.s as LineScheduler, u: h.u as LineUsages, behind: [] as string[] | 'fails', asked: 0 }
    const wire = (s: LineScheduler) => { s.backgroundProbe = async () => { w.asked++; if (w.behind === 'fails') throw new Error('no answer'); return w.behind } }
    wire(h.s)
    let seq = 0
    const write = (role: string, data: unknown) => h.db.query('INSERT INTO messages VALUES (?, ?, ?, ?, ?)').run(`m${++seq}`, sid, JSON.stringify({ role, content: { type: 'output', data } }), h.clock.now(), seq)
    const says = (text = '好') => write('agent', { type: 'assistant', message: { content: [{ type: 'text', text }] } })
    const step = (id: string, command = 'python make.py --submit', name = 'Bash') => {
        write('agent', { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { command } }] } })
        h.kernel.events.append({ type: 'tool_call', lineId: lineId as never, data: { sessionId: sid, tool: name, command }, actor: 'system:v1', at: h.clock.now() } as never)
    }
    const done = (id: string) => write('user', { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } })
    const round = () => h.runner.lastRound(sid)
    const begin = async () => { const r = round(); await w.s.onRoundAck(sid, r.roundId, r.bindingVersion, 'running'); h.clock.advance(1_000); says() }
    let n = 0
    return Object.assign(w, {
        says, step, done, round, begin,
        tell: async (text: string, by = E) => { h.clock.advance(1_000); await w.u.tell(by, { requestId: `t${n++}`, to, text }); await w.s.drain() },
        ask: async (text: string, by = E) => { h.clock.advance(1_000); const r = await w.u.ask(by, { requestId: `a${n++}`, to, text }); await w.s.drain(); return r.lineId },
        user: async (text: string) => { h.clock.advance(1_000); await w.s.post(USER as never, { requestId: `u${n++}`, to: [lineId], kind: 'message', text, workLineId: lineId }); await w.s.drain() },
        tick: async (ms = 1_000) => { h.clock.advance(ms); await w.s.tick(); await w.s.drain() },
        aborts: () => h.runner.session(sid).aborts.map((a) => a.roundId),
        /** The CLI ends the turn, as after any stop. */
        ended: async (outcome: 'aborted' | 'success' = 'aborted') => { const r = round(); h.runner.session(sid).presence = 'idle'; await w.s.onReady({ sessionId: sid, roundId: r.roundId, bindingVersion: r.bindingVersion, outcome, turnMessageId: 'x' }); await w.s.drain() },
        /** The hub starts again: nothing it kept in memory is there. */
        restart: async () => { w.s = new LineScheduler(h.kernel); w.u = new LineUsages(w.s); wire(w.s); await w.s.recover(); await w.s.drain() },
        row: (like: string) => h.db.query<{ status: string; error: string | null }, [string]>('SELECT status, error FROM line_queue WHERE destination_line_id = ?1 AND text LIKE ?2'.replace('?1', `'${lineId}'`).replace('?2', '?')).get(`%${like}%`)!,
        toMain: () => h.db.query<{ text: string }, [string]>("SELECT text FROM line_queue WHERE destination_line_id = ? AND kind = 'notice'").all(main as string).map((r) => r.text),
    })
}
const read = (r: InjectRound) => { const last = r.items.at(-1)!.text.split(BACKGROUND_MARK); return { words: r.items.map((i) => i.text.split(BACKGROUND_MARK)[0]!), under: last.slice(1).join('') } }

describe('an order to stop while a round runs', () => {
    test('between two steps the round ends within a tick, the words are read next, and it knows where it stopped', async () => {
        const w = await world()
        await w.begin(); w.step('s1'); w.done('s1')
        const first = w.round().roundId as string
        const ask = await w.ask('刚才那条不算。\n现在：不要印，不花钱。印了没有？')
        expect(w.aborts()).toEqual([])
        await w.tick()
        expect(w.aborts()).toEqual([first])
        await w.ended()
        const now = read(w.round())
        expect(w.round().items.map((i) => [i.kind as string, i.thread as string])).toEqual([['ask', ask]])
        expect(now.words[0]).toContain('不要印')
        expect(now.under).toContain('派活的人叫停了'); expect(now.under).toContain('python make.py --submit'); expect(now.under).toContain('印 8 张海报')
        // The one who said stop needs no word that it stopped, and nothing of the old round comes again.
        expect(w.toMain()).toEqual([])
        expect(w.row('印 8 张海报')).toMatchObject({ status: 'canceled' })
        // Said once: the round after that is a round like any other.
        await w.h.turn(w.sid); await w.tell('接着做首图')
        expect(read(w.round()).under).not.toContain('叫停')
    })

    test('a step that runs is not cut: it ends first, however long it takes; one that only reads may be', async () => {
        const w = await world()
        await w.begin(); w.step('s1', 'git push && wrangler deploy')
        await w.tell('停：先不要部署')
        for (let i = 0; i < 5; i++) await w.tick(60_000)
        expect(w.aborts()).toEqual([]); expect(w.asked).toBe(0)
        w.done('s1'); w.step('s2', 'a.ts', 'Read')
        await w.tick()
        expect(w.aborts()).toHaveLength(1)
    })

    test('a 「停」 the user said about a thing that is over, passed on to the one who takes it: no round ends by it', async () => {
        const w = await world(), post = (requestId: string) => w.s.post(USER as never, { requestId, to: [w.lineId], kind: 'message', text: '停：不要印', workLineId: w.lineId })
        await w.begin(); w.step('s1'); w.done('s1'); w.h.clock.advance(1_000)
        await post('released:main:m1'); await w.tick()
        expect(w.aborts()).toEqual([])
        await w.ended('success')
        expect(read(w.round()).words[0]).toContain('不要印') // it is read, in its turn
        await w.begin(); w.h.clock.advance(1_000)
        await post('released:m2'); await w.tick() // about this very thing, from its session of before
        expect(w.aborts()).toHaveLength(1)
    })

    test('two steps at once: both have to end', async () => {
        const w = await world()
        await w.begin(); w.step('s1'); w.step('s2'); w.done('s1')
        await w.tell('停：不要印了'); await w.tick()
        expect(w.aborts()).toEqual([])
        w.done('s2'); await w.tick()
        expect(w.aborts()).toHaveLength(1)
    })

    test('something in the background would end with it: wait; its CLI does not answer: wait; then it goes', async () => {
        const w = await world()
        await w.begin(); w.behind = ['后台命令：./deploy.sh']
        await w.tell('停：别部署'); await w.tick()
        expect(w.aborts()).toEqual([])
        await w.tick(1_000); expect(w.asked).toBe(1) // not asked each second
        w.behind = 'fails'; await w.tick(6_000)
        expect(w.aborts()).toEqual([]); expect(w.asked).toBe(2)
        w.behind = []; await w.tick(6_000)
        expect(w.aborts()).toHaveLength(1)
    })

    test('nobody can tell what runs: nothing is broken off, and the words come after the round as before', async () => {
        const w = await world()
        await w.begin(); w.h.db.exec('DELETE FROM messages')
        await w.tell('停：别做'); await w.tick()
        expect(w.aborts()).toEqual([])
        await w.ended('success')
        expect(read(w.round()).words).toEqual(['停：别做'])
        expect(read(w.round()).under).toBe('')
    })

    test('it went on to a new step while its CLI was asked: that one ends first', async () => {
        const w = await world()
        await w.begin()
        w.s.backgroundProbe = async () => { w.step('late'); return [] }
        await w.tell('停：别做'); await w.tick()
        expect(w.aborts()).toEqual([])
        w.s.backgroundProbe = async () => []
        w.done('late'); await w.tick()
        expect(w.aborts()).toHaveLength(1)
    })

    test('other words wait: an addition, a job with 「不推送」 in it, a stop from a colleague', async () => {
        const w = await world()
        await w.begin()
        await w.tell('补充：首图换成第二张，不推送'); await w.tell('停：这条你别做了', w.F)
        await w.tick(); await w.tick(60_000)
        expect(w.aborts()).toEqual([])
    })

    test('the user says it in the line: the same; and what the user said is not broken off by the line above', async () => {
        const w = await world()
        await w.begin(); await w.user('先停：方向不对'); await w.tick()
        expect(w.aborts()).toHaveLength(1)
        await w.ended()
        expect(read(w.round()).words).toEqual(['先停：方向不对']); expect(read(w.round()).under).toContain('用户叫停了')
        await w.begin(); await w.tell('停：都别做了'); await w.tick(); await w.tick(60_000)
        expect(w.aborts()).toHaveLength(1)
    })

    test('an ask of a colleague was in the round: it is not lost in silence, they hear of it', async () => {
        const w = await world()
        await w.begin(); await w.ended('success')
        await w.ask('这页多宽？', w.F); await w.begin()
        await w.tell('停：先别答'); await w.tick(); await w.ended()
        expect(w.row('这页多宽').status).toBe('uncertain')
        const theirs = w.h.db.query<{ n: number }, []>("SELECT count(*) AS n FROM line_queue WHERE kind = 'notice' AND text LIKE '%这页多宽%'").get()!.n
        expect(theirs).toBe(1); expect(w.toMain()).toEqual([])
    })
})

describe('twice, at the same time, and over a restart', () => {
    test('said twice, and looked at again and again: the round is told once; both are read, the first with the second under it', async () => {
        const w = await world()
        await w.begin(); await w.tell('停：不要印'); await w.tell('停：也不要补印')
        await w.tick(); await w.tick(); await w.tick(10_000)
        expect(w.aborts()).toHaveLength(1)
        await w.ended()
        expect(read(w.round()).words).toEqual(['停：不要印']); expect(read(w.round()).under).toContain('也不要补印')
        await w.begin(); await w.tick(); await w.tick(10_000)
        expect(w.aborts()).toHaveLength(1) // the second one was shown at the start: it is no news
    })

    test('the turn was over at the same moment: it counts as done, and the words come next without a word of breaking off', async () => {
        const w = await world()
        await w.begin(); await w.tell('停：不要印'); await w.tick(); await w.ended('success')
        expect(w.row('印 8 张海报')).toEqual({ status: 'completed', error: null })
        expect(read(w.round()).words).toEqual(['停：不要印']); expect(read(w.round()).under).toBe('')
    })

    test('an older 「go」 waits before the stop, from somebody else: the round that reads it sees the stop too', async () => {
        const w = await world()
        await w.begin(); await w.ask('顺手印第 9 张？', w.F); await w.tell('停：一张都不要印')
        await w.tick(); await w.ended()
        const now = read(w.round())
        expect(now.words).toEqual(['顺手印第 9 张？']); expect(now.under).toContain('还有叫停的话排在后面'); expect(now.under).toContain('一张都不要印')
    })

    test('the hub starts again before it was told, and again before the turn ended: once, and nothing is lost', async () => {
        const w = await world()
        await w.begin(); w.step('s1'); await w.tell('停：不要印')
        await w.restart(); await w.tick()
        expect(w.aborts()).toEqual([])
        w.done('s1'); await w.tick()
        expect(w.aborts()).toHaveLength(1)
        await w.restart(); await w.tick(6_000); await w.tick(6_000)
        expect(w.aborts()).toHaveLength(1)
        await w.ended()
        expect(read(w.round()).words).toEqual(['停：不要印']); expect(read(w.round()).under).toContain('派活的人叫停了')
        expect(w.row('印 8 张海报').status).toBe('canceled')
    })
})

test('what a CLI says runs beside the turn: only what would end with it counts', () => {
    const left = (command: string, detached: boolean) => ({ pid: 1, command, cwd: null, ageSec: 1, rssMb: 1, ports: [], connections: 0, detached })
    expect(endsWithIt({ busy: ['正在干活', '有消息在排队', '2 个会话内定时', '约好了稍后自己醒来', '有人连着的服务：端口 3000'], leftovers: [], rssMb: 0 })).toEqual([])
    expect(endsWithIt({ busy: ['正在干活', '后台命令：nohup ./go.sh', '后台命令：./deploy.sh', '后台任务：看 CI'], leftovers: [left('nohup ./go.sh', true), left('./deploy.sh', false)], rssMb: 0 })).toEqual(['后台命令：./deploy.sh', '后台任务：看 CI'])
    expect(endsWithIt({ busy: ['看不到这台机器的进程'], leftovers: [], rssMb: 0 })).toEqual(['看不到这台机器的进程'])
})
