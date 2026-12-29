import { describe, expect, test } from 'bun:test'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { gateMode } from './gate'
import { deskApp } from './testkit'
import { saysStop } from './wiring'

const OPTIONS = [{ id: 'a', label: '甲', recommended: true }, { id: 'b', label: '乙' }]
/** The scripted judge is sure of the ids given, and says no to the rest. */
const sure = (...ids: string[]) => (q: JudgeQuestion) => (ids.some((id) => q.id.startsWith(id)) ? 0.95 : 0.02)

async function gated(opts: Parameters<typeof deskApp>[0] & { name?: string } = {}) {
    const t = await deskApp(opts)
    t.db.exec('CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, namespace TEXT, name TEXT, status TEXT)')
    t.db.query("INSERT INTO employees VALUES ('emp1', 'default', ?, 'active')").run(opts.name ?? 'Matemind')
    const { mainId } = await t.employee('emp1')
    const item = await t.item(mainId, '改首页')
    const inbox = () => (t.db.query("SELECT COUNT(*) AS n FROM inbox_items WHERE kind = 'decision'").get() as { n: number }).n
    /** reached: there is a card. The employee gets the user's earlier words back with it (said.test.ts), so the status alone does not say it. */
    const ask = async (question: string, extra: Record<string, unknown> = {}) => { const n = inbox(), r = (await t.app.mcp.call('ask_user', item.actor, { question, options: OPTIONS, request_id: t.rid(), ...extra })) as { status: number; body: any }; return { ...r, reached: inbox() > n } }
    const held = async () => (await t.http('GET', '/asks/held')).body.items as any[]
    const causes = () => (t.db.query('SELECT cause FROM ask_gate_log ORDER BY rowid').all() as { cause: string }[]).map((r) => r.cause)
    return { ...t, main: mainId, itemLine: item.lineId, ask, inbox, held, causes }
}

describe('ask gate', () => {
    test('a) a locked question goes to the user, and the judge is not even asked', async () => {
        const t = await gated({ judge: sure('gate:found') })
        expect((await t.ask('要不要充值？')).body.inbox_item_id).toBeString()
        expect(t.judge.calls).toBe(0)
        expect(t.causes()).toEqual(['lock'])
    })

    test('b) it can look it up: back to the employee, one held row', async () => {
        const t = await gated({ judge: sure('gate:found') })
        const { status, body } = await t.ask('首页是哪个文件渲染的？')
        expect(status).toBe(409)
        expect(body.message).toBe('没有问用户：这个问题你自己查得到。')
        expect(body.next).toContain('先查代码')
        expect(body.next).toContain('force=true')
        expect(t.inbox()).toBe(0)
        expect(await t.held()).toEqual([{ id: expect.any(String), question: '首页是哪个文件渲染的？', how: '让它自己查清楚再往下做', reason: 'found', employeeId: 'emp1', at: t.clock.now(), itemId: t.itemLine }])
        expect(t.db.query('SELECT line_id FROM held_asks').get()).toEqual({ line_id: t.itemLine })
    })

    test('c) a rule the user said, and a past decision, come back with their words', async () => {
        const t = await gated({ judge: sure('gate:ruled') })
        t.memory.store.insert({ text: '报告配图一律用浅色底', coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'resident' }, 'user')
        const rule = await t.ask('报告配图用浅色底还是深色底？')
        expect(rule.body.message).toContain('「报告配图一律用浅色底」')
        t.db.query("INSERT INTO decision_records (id, namespace, question, choice, decided_by, coordinates, created_at) VALUES ('dec1', 'default', '周报按什么顺序写', '先结论', 'user', '{\"user\":\"default\"}', 1)").run()
        const past = await t.ask('周报按什么顺序写？')
        expect(past.body.message).toContain('先结论')
        expect((await t.held()).map((h) => h.reason)).toEqual(['ruled', 'ruled'])
    })

    test('c) not a rule: agent notes, another employee\'s rule, an archived rule, a decision taken back', async () => {
        const t = await gated({ judge: sure('gate:ruled') })
        const put = (text: string, x: object) => t.memory.store.insert({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand', ...x } as never, 'user')
        put('报告配图用浅色底 甲', { origin: 'agent' })
        put('报告配图用浅色底 乙', { coordinates: { user: 'default', employee: 'emp2' } })
        put('报告配图用浅色底 丙', { status: 'archived' })
        t.db.query("INSERT INTO decision_records (id, namespace, question, choice, decided_by, coordinates, source_ref, created_at) VALUES ('dec1', 'default', '报告配图用浅色底还是深色底', '浅色', 'user', '{}', 'inbox:gone', 1)").run()
        expect((await t.ask('报告配图用浅色底还是深色底？')).status).toBe(200)
        expect(t.causes()).toEqual(['unsure'])
    })

    test('「it can be undone」 is no ground to go ahead: the judge is not even asked about it, and the user is', async () => {
        const ids: string[] = [], t = await gated({ judge: (q) => { ids.push(q.id); return q.id === 'gate:risk' ? 0 : q.id.startsWith('gate:undoable') ? 0.99 : 0.02 } })
        expect((await t.ask('卡片先用哪种圆角？')).reached).toBe(true)
        expect(ids).toEqual(['gate:risk', 'gate:found'])
        expect(await t.held()).toEqual([])
    })

    test('the judge sees a risk the word list missed: ask the user', async () => {
        const t = await gated({ judge: (q) => (q.id === 'gate:risk' ? 0.3 : 0.99) })
        expect((await t.ask('按老样子办吗？')).status).toBe(200)
        expect(t.causes()).toEqual(['unsure'])
    })

    test('not sure enough, no key, a failing judge, a slow judge: ask the user', async () => {
        const low = await gated({ judge: () => 0.2 })
        expect((await low.ask('先看哪块？')).status).toBe(200)
        const offline = await gated()
        expect((await offline.ask('先看哪块？')).status).toBe(200)
        const broken = await gated({ judge: () => { throw new Error('budget used up') } })
        expect((await broken.ask('先看哪块？')).status).toBe(200)
        const slow = await gated({ gateTimeoutMs: 20, judge: () => 0.99 })
        slow.kernel.judge = { ask: () => new Promise(() => {}) }
        expect((await slow.ask('先看哪块？')).status).toBe(200)
        expect([low.causes(), offline.causes(), broken.causes(), slow.causes()]).toEqual([['unsure'], ['unsure'], ['judge_failed'], ['judge_failed']])
    })

    test('force needs a reason, always gets through, and its share can be read', async () => {
        const t = await gated({ judge: sure('gate:found') })
        await t.ask('首页是哪个文件？')
        expect((await t.ask('首页是哪个文件？', { force: true })).status).toBe(400)
        expect((await t.ask('首页是哪个文件？', { force: true, force_reason: '两个文件都像，只有用户知道' })).body.inbox_item_id).toBeString()
        const { body } = await t.http('GET', '/asks/gate')
        expect(body).toMatchObject({ mode: 'on', checked: 2, held: 1, forced: 1, forcedShare: 0.5, forcedReasons: [{ employeeId: 'emp1', reason: '两个文件都像，只有用户知道' }] })
    })

    test('a repeated call gets the same answer and counts once', async () => {
        const t = await gated({ judge: sure('gate:found') })
        const [a, b] = [await t.ask('首页是哪个文件？', { request_id: 'same' }), await t.ask('首页是哪个文件？', { request_id: 'same' })]
        expect(b).toEqual(a)
        expect(await t.held()).toHaveLength(1)
        expect(t.causes()).toEqual(['found'])
    })

    test('shadow: writes what it would hold, asks the user, and askHeld stays empty', async () => {
        const t = await gated({ gate: 'shadow', judge: sure('gate:found') })
        expect((await t.ask('首页是哪个文件？')).body.inbox_item_id).toBeString()
        expect(await t.held()).toEqual([])
        expect((await t.http('GET', '/asks/gate')).body).toMatchObject({ mode: 'shadow', held: 0, shadow: { found: 1 } })
    })

    test('off: no judge, no rows', async () => {
        const t = await gated({ gate: 'off', judge: sure('gate:found') })
        expect((await t.ask('首页是哪个文件？')).status).toBe(200)
        expect(t.judge.calls).toBe(0)
        expect(t.causes()).toEqual([])
    })

    test('the switch: default on', () => {
        expect([{}, { MATEMIND_ASK_GATE: 'shadow' }, { MATEMIND_ASK_GATE: 'OFF' }, { MATEMIND_ASK_GATE: 'on' }].map((env) => gateMode(env))).toEqual(['shadow', 'shadow', 'off', 'on'])
    })

    test('askHeld since', async () => {
        const t = await gated({ judge: sure('gate:found') })
        await t.ask('一是哪个文件？')
        t.clock.advance(1000)
        await t.ask('二是哪个文件？')
        expect((await t.http('GET', `/asks/held?since=${t.clock.now()}`)).body.items.map((h: any) => h.question)).toEqual(['二是哪个文件？'])
    })
})

describe('what the user wrote before', () => {
    const LIVE = '首页菜单修好了，现在上线吗？'
    const DEPLOY = { options: [{ id: 'a', label: '上线（推荐：马上能用；代价：页面断开几秒）' }, { id: 'b', label: '先不上' }] }
    const RULE = 'Matemind 的功能调整，测完默认部署，不用再问'
    const rule = (t: Awaited<ReturnType<typeof gated>>, text = RULE, x: object = {}) => t.memory.store.insert({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'user_edit', sourceRefs: [], status: 'active', tier: 'resident', ...x } as never, 'user')
    const say = async (t: Awaited<ReturnType<typeof gated>>, text: string) => { await t.s.post({ kind: 'user' }, { requestId: t.rid(), to: [t.itemLine], kind: 'message', text, workLineId: t.itemLine, scope: `private:${t.itemLine}` }) }

    test('words of the user let nothing past the word list: the card comes, they stand on it, and no judge reads them', async () => {
        for (const gate of ['on', 'shadow'] as const) {
            const t = await gated({ gate, judge: () => 0.99 })
            rule(t); await say(t, '都做掉，直接上线就行')
            const { status, body, reached } = await t.ask(LIVE, DEPLOY)
            expect([gate, reached, status]).toEqual([gate, true, 409])
            // The words come back with the card, and marking them picks the option on it (said.test.ts).
            expect(body.message).toContain('题已经发给用户了'); expect(body.message).toContain('「都做掉，直接上线就行」'); expect(body.next).toContain('ask_answered')
            expect([t.judge.calls, t.causes(), await t.held()]).toEqual([0, ['lock'], []])
        }
    })

    test('what always goes to the user does, whatever they wrote and however sure the judge is', async () => {
        const t = await gated({ judge: () => 0.99 })
        rule(t); await say(t, '都直接上线，旧的删掉')
        for (const question of ['上线吗？会改 3 条线上数据', '部署到生产环境吗？', '推送到 GitHub 公开仓库吗？', '上线吗？要多花 $20', '旧的构建文件删掉吗？', '上线后发邮件给客户吗？', '新的登录权限上线吗？', '合并到 dev 吗？']) {
            expect([question, (await t.ask(question, DEPLOY)).reached]).toEqual([question, true])
        }
        expect(t.judge.calls).toBe(0)
    })

    test('「不要再处理这种事了」: holds for every employee and over every lock, says so, and approves nothing', async () => {
        const seen: string[] = [], t = { ...(await gated({ gate: 'shadow', judge: (q) => { seen.push(q.candidate); return sure('gate:stop')(q) } })), seen }
        const stop = (options: string[], choice: string) => t.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES (?, 'default', '1 个会员账号疑似刷单，要不要立刻封禁？', ?, ?, 'user', '{\"employee\":\"emp2\"}', 1)").run(t.rid(), JSON.stringify(options), choice)
        const ask = () => t.ask('账号 example88 疑似刷单，要封禁吗？', { options: [{ id: 'a', label: '封禁（推荐）' }, { id: 'b', label: '先不动' }] })
        // The name of an option is no such word.
        stop(['让他们接着商量', '不用再问，按自己的判断做'], '不用再问，按自己的判断做')
        expect((await ask()).status).toBe(200)
        stop(['封禁', '先不动'], '不要再处理这种事了，另有人管')
        const { status, body } = await ask()
        expect(status).toBe(409)
        expect(body.message).toContain('不要再处理这种事了，另有人管')
        expect(body.next).toContain('不是同意任何选项')
        expect(body.next).toContain('未成年人')
        expect(t.seen.some((c) => c.includes('疑似刷单')) && !t.seen.some((c) => c.includes('example88'))).toBe(true) // the name stays here
        expect(await t.held()).toMatchObject([{ question: '账号 example88 疑似刷单，要封禁吗？', reason: 'ruled' }])
        expect((await t.ask('账号 example88 疑似刷单，要封禁吗？', { options: OPTIONS, force: true, force_reason: '这次涉及大额订单，用户当时不知道' })).body.message).toStartWith('题已经发给用户了') // the one of before is still open beside it (moot.ts)
        // Money is another matter, however sure the judge is: nothing in the words is the same.
        expect((await t.ask('云服务本月上限用完了，提到 $90 吗？', { options: OPTIONS })).status).toBe(200)
        // Another matter, or a judge that is not there: asked.
        const other = await gated({ judge: () => 0.5 })
        other.db.query("INSERT INTO decision_records (id, namespace, question, options, choice, decided_by, coordinates, created_at) VALUES ('s', 'default', '违规账号封禁吗', '[]', '不要再处理这种事了', 'user', '{}', 1)").run()
        expect((await other.ask('要封禁这个账号吗？', { options: OPTIONS })).status).toBe(200)
    })

    test('which words mean 「not again」', () => {
        for (const text of ['不要再处理这种事了', '以后不用问我', '别再问了', '不用汇报', '无需再提']) expect([text, saysStop(text)]).toEqual([text, true])
        for (const text of ['先不上线', '不要提交', '不要用红色', '再改一下', '不用管理员账号', '不要提高价格', '默认部署，不用再问', '不用问我，直接上线']) expect([text, saysStop(text)]).toEqual([text, false])
    })

    test('what the judge said is kept with a question that was asked, to be checked later', async () => {
        const t = await gated({ judge: () => 0.4 })
        await t.ask('标题用哪个？')
        const row = t.db.query('SELECT cause, force_reason AS note FROM ask_gate_log').get() as { cause: string; note: string }
        expect(row.cause).toBe('unsure')
        expect(row.note).toStartWith('risk=0.40 found=0.40')
        expect((await t.http('GET', '/asks/gate')).body.forcedReasons).toEqual([])
    })
})
