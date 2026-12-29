/** An answer on a card is no consent by itself. The answers are made up. */
import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { JudgeQuestion } from '@matemind/protocol/v2'
import { deskApp } from '../desk/testkit'
import { act } from '../inbox/store'
import { pastLine, searchDecided } from '../lines/decided'
import { canAdopt, onlyAsks, readAnswer } from './answer'
import { ingestUserMessage } from './module'
import { makeService, OWNER, type JudgeScript } from './testkit'
import { userSaid } from './tools'

const ASK = '以后看不见又能退回的小事，员工可以直接按推荐做吗？\n这类题多数选了推荐。花钱的照旧问。'
const OPTIONS = ['可以，所有员工都这样（推荐：少打断你；代价：晚一点知道）', '先只让花店试一周（先看看；代价：慢）', '不可以，照旧都问（每件都由你定；代价：题不减）']
const PROPOSAL = '看不见又能退回的小事按推荐做，在报告末尾写明。'
/** The judge at its worst: it takes the question for the answer. */
const YES_TO_ALL: JudgeScript = { lasting: () => 0.95, same: () => 0.95 }

function shop(script: JudgeScript = YES_TO_ALL) {
    const t = makeService({ embed: false, script })
    const put = (text: string, x: object = {}) => t.service.store.insert({ text, coordinates: OWNER, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'candidate', tier: 'on_demand', ...x } as never, 'line:x').id as string
    const say = (choice: string, x: object = {}) => t.service.recordDecision({ question: ASK, options: OPTIONS, choice, decidedBy: 'user', coordinates: OWNER, sourceRef: 'inbox:ib1', ...x })
    const change = (id: string, action: string) => t.service.changesSince(0).find((c) => c.memoryId === id && c.action === action)
    return { ...t, put, say, change, status: (id: string) => t.service.get(id)!.status }
}

describe('what an answer stands for', () => {
    const kind = (choice: string, note?: string, question = ASK) => readAnswer({ question, options: OPTIONS, choice, note }).kind
    test('an option is picked, a plain yes or no is one, all else is open', () => {
        expect(OPTIONS.map((o) => kind(o))).toEqual(['picked', 'picked', 'picked'])
        for (const yes of ['可以的', '好的，可以', '行', '同意', '没问题。', '都按推荐办', 'OK']) expect([yes, kind(yes)]).toEqual([yes, 'agreed'])
        for (const no of ['不行，先问我', '不要这样做', '别弄了', '先不']) expect([no, kind(no)]).toEqual([no, 'refused'])
        for (const open of ['如何了', '如何了啊', '怎么样了', '好了吗', '可以吗？', '这个是什么问题', '这几句可以不写，另外想一个办法', '可以的，先做一张，看不清楚，我们再改', '还可以吧', '用蓝色，浅一点', '上线呗', '100 份', '继续做啊', '不知道', '这个不归我看'])
            expect([open, kind(open) === 'agreed' || kind(open) === 'picked']).toEqual([open, false])
    })
    test('a yes to a question with two sides picks no side', () => {
        expect(kind('可以的', undefined, '封面用海边还是花店？')).toBe('open')
    })
    test('words beside an option count more than the option', () => {
        expect(kind(OPTIONS[0]!, '不过花店除外')).toBe('open')
        expect(kind(OPTIONS[0]!, '可以的')).toBe('picked')
        // Settled from the dialogue: Matemind found the option, the user wrote the sentence.
        expect(kind(OPTIONS[0]!, '在对话里说的：「那几行多余了」')).toBe('open')
        expect(kind(OPTIONS[0]!, '在对话里说的：「可以的」')).toBe('picked')
    })
    test('questions and calls for progress', () => {
        for (const text of ['如何了', '如何了啊', '怎么样了？', '好了吗', '这个是啥啊？能不能改？', '完了没呢']) expect([text, onlyAsks(text)]).toEqual([text, true])
        for (const text of ['以后都先问我', '好的', '这个是啥？先停一下。', '']) expect([text, onlyAsks(text)]).toEqual([text, false])
    })
    test('an option is a yes to a memory only when it accepts what was asked, or says it itself', () => {
        const picked = (said: string) => ({ kind: 'picked' as const, question: ASK, said })
        expect(OPTIONS.map((o) => canAdopt(picked(o), PROPOSAL))).toEqual([true, false, false])
        expect(canAdopt(picked('海边的竖版封面'), '封面用海边的竖版照片。')).toBe(true)
        expect(canAdopt(picked('木吉他'), PROPOSAL)).toBe(false)
        // Yes to something else: a judge that errs cannot make this memory hold.
        expect(canAdopt(picked('可以'), '旧页面登录过期会卡住，要先清掉缓存。')).toBe(false)
    })
})

describe('a candidate and the answer of the user', () => {
    test('own words against it: none of the options, words against it. It stays a candidate and gains nothing', async () => {
        for (const words of ['这几句可以不写，另外想一个办法', '如何了', '如何了啊', '进展怎么样了？', '这个是什么问题', '顺便把首页也改一下', '可以的，先做一张，我们再改', '上线呗']) {
            const t = shop(), id = t.put(PROPOSAL)
            const { decisionId, outcome } = await t.say(words)
            expect([words, outcome]).toEqual([words, null])
            expect(t.service.get(id)).toMatchObject({ status: 'candidate', support: 1, sourceRefs: [] })
            expect(t.db.query('SELECT choice FROM decision_records WHERE id = ?').get(decisionId)).toEqual({ choice: words })
            expect(t.judge.calls).toBe(0)
        }
    })
    test('picked: it holds, and the change says what they picked. Taking the answer back takes that back', async () => {
        const t = shop(), id = t.put(PROPOSAL)
        expect((await t.say(OPTIONS[0]!)).outcome).toMatchObject({ action: 'merged', into: id as never })
        expect(t.status(id)).toBe('active')
        expect(t.change(id, 'merge_promote')!.detail).toMatchObject({ said: OPTIONS[0], source: 'inbox:ib1' })
        t.service.undoAnswer('inbox:ib1')
        expect(t.status(id)).toBe('candidate')
    })
    test('a plain yes in words holds too', async () => {
        const t = shop(), id = t.put(PROPOSAL)
        await t.say('可以的')
        expect(t.status(id)).toBe('active')
    })
    test('another option, and one that puts it off: not that memory, but what they picked', async () => {
        for (const option of [OPTIONS[1]!, OPTIONS[2]!]) {
            const t = shop(), id = t.put(PROPOSAL)
            const { outcome } = await t.say(option)
            expect(t.status(id)).toBe('candidate')
            expect(outcome).toMatchObject({ action: 'created', status: 'active' })
            expect(t.service.get((outcome as { id: string }).id)!.text).toEndWith(`选了：${option}`)
        }
    })
    test('refused: the proposal is put away, can be found and comes back', async () => {
        const t = shop({ lasting: () => 0.95, same: () => 0, contra: () => 0.95 }), id = t.put(PROPOSAL)
        await t.say(OPTIONS[2]!)
        expect(t.status(id)).toBe('archived')
        expect(t.change(id, 'not_adopted')!.detail).toMatchObject({ text: PROPOSAL, said: OPTIONS[2], source: 'inbox:ib1' })
        expect(t.service.list({ statuses: ['archived'], limit: 9 }).entries.map((e) => e.id as string)).toEqual([id])
        t.service.undoAnswer('inbox:ib1')
        expect(t.status(id)).toBe('candidate')
    })
    test('refused in their own words, with no rule in them: the proposal is put away, no rule in force changes', async () => {
        const t = shop({ lasting: () => 0.95, same: () => 0, contra: () => 0.95 }), id = t.put(PROPOSAL), rule = t.put('小事先做再说。', { status: 'active' })
        const { outcome } = await t.say('不行，先问我')
        expect([t.status(id), t.status(rule)]).toEqual(['archived', 'active'])
        expect(outcome).toMatchObject({ action: 'created', status: 'candidate' })
    })
    test('freezing, banning, content safety: never put away by an answer', async () => {
        const t = shop({ lasting: () => 0.95, same: () => 0, contra: () => 0.95 }), id = t.put('违规账号先冻结，再写进日报。')
        await t.say(OPTIONS[2]!)
        expect(t.status(id)).toBe('candidate')
        expect(t.service.store.openConflicts()).toEqual([])
    })
    test('own words that name a rule: these words hold, not the option and not the proposal', async () => {
        const t = shop(), id = t.put(PROPOSAL)
        const { outcome } = await t.say('以后这种事先写进周报，我自己看')
        expect(t.status(id)).toBe('candidate')
        const kept = t.service.get((outcome as { id: string }).id)!
        expect(kept).toMatchObject({ status: 'active', origin: 'decision' })
        expect(kept.text).toStartWith('以后这种事先写进周报，我自己看（用户回答「')
        expect(kept.text).not.toContain('选了')
    })
    test('「所有员工」 in the question does not make the answer hold for everybody', async () => {
        const t = await hub(() => 0), who = (words: string) => t.memory.recordDecision({ question: '以后所有员工的小事都直接做吗？', options: ['先问', '直接做'], choice: words, decidedBy: 'user', coordinates: line.coordinates })
        t.kernel.judge = { ask: async (qs: JudgeQuestion[]) => qs.map((q) => ({ id: q.id, probabilities: q.id === 'scope' ? { user: 0.9 } : { yes: ['keep', 'lasting'].includes(q.id) ? 0.95 : 0 } })) } as never
        const at = async (words: string) => { const { outcome } = await who(words); return t.memory.get((outcome as { id: string }).id)!.coordinates as Record<string, string> }
        for (const words of ['直接做', '以后小事先写进周报', '可以的']) expect([words, await at(words)]).toEqual([words, { user: 'default', employee: 'e1' }])
        expect(await at('以后所有员工的小事都写进周报')).toEqual({ user: 'default' })
    })
})

/** The whole hub: cards, reports and the dialogue. */
async function hub(judge: (q: JudgeQuestion) => number = () => 0.95) {
    const t = await deskApp()
    t.kernel.judge = { ask: async (qs: JudgeQuestion[]) => qs.map((q) => ({ id: q.id, probabilities: q.type === 'yes_no' ? { yes: q.id === 'secret' || q.id.startsWith('contra:') ? 0 : judge(q) } : {} })) } as never
    const now = Date.now()
    t.db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('ln-a', 'default', 'main', 'ln-a', 'running', ?, ?)").run(now, now)
    t.db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, coordinates) VALUES ('ln-a', 'default', 'e1', '主线', '{}')").run()
    const id = t.memory.store.insert({ text: PROPOSAL, coordinates: { user: 'default' }, facets: {}, maturity: 'experience', origin: 'agent', sourceRefs: [], status: 'candidate', tier: 'on_demand' }, 'line:x').id as string
    /** A message on the line under the user's name, as the desk or the page sends it. */
    const message = (mid: string, requestId: string, text: string) => {
        t.db.query("INSERT INTO line_commands (id, namespace, actor_id, operation, request_id, payload_hash, created_at) VALUES (?, 'default', 'user', 'post', ?, 'h', ?)").run(`c-${mid}`, requestId, now)
        t.db.query("INSERT INTO line_queue (id, namespace, command_id, work_line_id, destination_line_id, control_line_id, sender_line_id, scope, kind, text, status, created_at, updated_at) VALUES (?, 'default', ?, 'ln-a', 'ln-a', 'ln-a', NULL, 'line', 'message', ?, 'completed', ?, ?)").run(mid, `c-${mid}`, text, now, now)
    }
    const report = (aid: string, choice: string | null, note: string | null) => {
        t.db.query("INSERT INTO report_ask_answers (id, namespace, report_id, n, question_key, question, choice, note, line_id, answered_at) VALUES (?, 'default', 'rp', 1, ?, ?, ?, ?, 'ln-a', ?)").run(aid, `k-${aid}`, ASK, choice, note, now)
        message(`m-${aid}`, `ask:${aid}`, `《花店周报》我定了：${ASK} → ${choice ?? note}。`)
        return ingestUserMessage(t.memory, t.kernel, `m-${aid}`)
    }
    const card = (choice: string, note?: string) => {
        t.kernel.inbox.put({ kind: 'decision', title: ASK, lineId: 'ln-a' as never, employeeId: 'e1', dedupeKey: `k${Math.random()}`, payload: { question: ASK, options: OPTIONS.map((label, i) => ({ id: 'abc'[i]!, label })), source: 'line:ln-a' } })
        const row = t.db.query("SELECT id FROM inbox_items WHERE kind = 'decision' ORDER BY rowid DESC LIMIT 1").get() as { id: string }
        expect(act(t.kernel, row.id, { action: 'answer', choice, note })).toMatchObject({ ok: true })
        return row.id
    }
    const all = () => t.memory.store.listMatching({ line: null, statuses: ['active', 'candidate'] })
    return { ...t, id, message, report, card, all, status: () => t.memory.get(id)!.status }
}
const line = { id: 'ln-a', coordinates: { user: 'default', employee: 'e1' }, title: null, brief: null, employeeId: 'e1' }

describe('on every way an answer takes', () => {
    test('a card: 「如何了」 changes nothing, a long answer is kept whole, an option holds', async () => {
        const long = `${'这几件事都差不多，'.repeat(15)}我觉得应该换个角度`
        for (const words of ['如何了', long]) {
            const t = await hub(); t.card(words, words); await t.app.tick()
            expect([t.status(), t.all().length]).toEqual(['candidate', 1])
            expect(t.db.query('SELECT choice FROM decision_records').get()).toEqual({ choice: words })
        }
        const t = await hub(); t.card('a'); await t.app.tick()
        expect(t.status()).toBe('active')
    })
    test('an answer on a report: the question in the message is not the word of the user', async () => {
        const t = await hub()
        expect(await t.report('ra1', null, '如何了')).toBe('skipped')
        await t.report('ra2', null, '那三行多余了，换个角度')
        await t.report('ra3', OPTIONS[2]!, null)
        expect(t.status()).toBe('candidate')
        expect(t.all().filter((e) => e.id !== t.id).map((e) => e.text)).toEqual([`${ASK} —— 选了：${OPTIONS[2]}`])
        const yes = await hub()
        await yes.report('ra4', OPTIONS[0]!, null)
        expect(yes.status()).toBe('active')
    })
    test('words on a memory card do not bring in the memories that stand on it; a question in the dialogue is no rule', async () => {
        const t = await hub(), seen: string[] = []
        const judge = t.kernel.judge
        t.kernel.judge = { ask: (qs: JudgeQuestion[]) => { seen.push(...qs.map((q) => q.candidate)); return judge.ask(qs) } } as never
        t.message('m1', 'ob_1', `我在记忆卡上写了：这两条我都不关心\n\n那张卡问的是：两条记忆说法相反，留哪条？\n新：${PROPOSAL}\n旧：以后每件小事都先问。`)
        await ingestUserMessage(t.memory, t.kernel, 'm1')
        expect(seen.some((c) => c.includes('小事'))).toBe(false)
        t.message('m2', 'r2', '以后小事都不用问我了吗？')
        expect(await ingestUserMessage(t.memory, t.kernel, 'm2')).toBe('skipped')
        expect(t.status()).toBe('candidate')
    })
    test('an agent that says 「the user said so」: a question they did not answer yes to is no proof', async () => {
        for (const [words, ok] of [['如何了', false], ['那三行多余了，换个角度', false], ['a', true]] as const) {
            const t = await hub((q) => (q.id === 'said' ? (q.type === 'yes_no' && /asked:/.test(q.instructions) ? 0.95 : 0) : 0.95))
            t.db.query("UPDATE memory_entries SET status = 'archived'").run()
            const id = t.card(words, words === 'a' ? undefined : words); await t.app.tick()
            expect([words, await userSaid(t.memory, line, PROPOSAL)]).toEqual([words, ok])
            t.db.query("UPDATE inbox_items SET status = 'open' WHERE id = ?").run(id) // taken back
            expect(await userSaid(t.memory, line, PROPOSAL)).toBe(false)
        }
    })
    test('looked up later, 「如何了」 is not shown as a choice', async () => {
        const t = await hub(); t.card('如何了', '如何了'); await t.app.tick()
        const [past] = searchDecided(t.db, 'default', { coordinates: line.coordinates, employeeId: 'e1', lineId: 'ln-a' }, '小事 推荐')
        expect(pastLine(past!)).toContain('没有选选项，回的是「如何了」')
    })
})

describe('who changed a memory over the API, and why', () => {
    test('a line with a reason, a browser, neither', async () => {
        const t = await hub(), api = new Hono(); t.app.router.mount(api)
        const web = (headers: Record<string, string>, status: string) => api.request(`/api/v2/memory/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ status }) })
        const last = () => { const c = t.memory.changesSince(0).filter((x) => x.memoryId === t.id).at(-1)!; return [c.action, c.actor, (c.detail as { reason?: string }).reason ?? null] }
        await web({ 'x-matemind-line': 'ln-a', 'x-matemind-reason': encodeURIComponent('和他的原话相反：「多余了」') }, 'archived')
        expect(last()).toEqual(['archive', 'line:ln-a', '和他的原话相反：「多余了」'])
        await web({ 'user-agent': 'Mozilla/5.0' }, 'active')
        expect(last()).toEqual(['activate', 'user', null])
        await web({ 'user-agent': 'curl/8' }, 'archived')
        expect(last()).toEqual(['archive', 'api', null])
        expect((await web({ 'x-matemind-line': 'nobody' }, 'active')).status).toBe(400)
    })
})
