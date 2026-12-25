import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { asksWorkspaceAccess, type CompanionContext, type CompanionReply } from '@matemind/protocol'
import { mateReader } from './mate'
import { decide, type Prompt } from './planner'
import { resolveDecision, workTurn } from './turn'
import { scheduleFor, type Workspace } from './workspace'

const signal = new AbortController().signal
function lab() {
    const calls: string[] = []
    const prompts: Prompt[] = []
    const people = [
        { id: 'a', name: '小青', status: 'active', updatedAt: 1 },
        { id: 'b', name: '阿远', status: 'active', updatedAt: 1 }
    ]
    const tasks: { id: string; name: string; status: string; guide: { state: string } }[] = []
    const workspace: Workspace = {
        owner: randomUUID(), policy: { write: true, transcript: true },
        dispatch: async (path, init) => {
            calls.push(init.method + ' ' + path)
            if (path === '/api/employees') return Response.json({ employees: people })
            if (path.startsWith('/api/employees/')) {
                const person = people.find(row => row.id === path.split('/').at(-1))
                if (person && init.method === 'PATCH') Object.assign(person, JSON.parse(String(init.body)))
                return Response.json({ employee: person })
            }
            if (path === '/api/tasks' && init.method === 'POST') {
                const data = JSON.parse(String(init.body))
                const task = { id: 't1', name: data.text, status: 'guiding', guide: { state: 'failed' } }
                tasks.push(task)
                return Response.json({ task })
            }
            if (path === '/api/tasks/t1') return Response.json({ task: tasks[0] })
            if (path === '/api/sessions/s1') return Response.json({ session: { id: 's1', active: true, thinking: false } })
            if (path === '/api/sessions/s1/turns?limit=1') return Response.json({
                turns: [{ sessionId: 's1', status: 'closed', assistantPreview: '上次的访问令牌是 123456。' }]
            })
            if (path === '/api/groups') return Response.json({ groups: [
                { group: { id: 'g', kind: 'chat', name: '产品组' } },
                { group: { id: 't', kind: 'task', name: '测试任务' } }
            ] })
            return new Response(null, { status: 403 })
        }
    }
    const ask = (question: string, action = 'list', ctx: CompanionContext = {}) => workTurn(
        workspace, question, ctx, async prompt => { prompts.push(prompt); return JSON.stringify({ action }) }, signal)
    const commit = (r: CompanionReply, other = workspace) => resolveDecision(other,
        { confirmation: r.receipt!.confirmation!, decision: 'apply' }, signal)
    return { ask, commit, workspace, people, calls, prompts, tasks }
}

describe('bounded intent discovery', () => {
    it('gives the model a short directory then only one menu without names, ids or endpoints', async () => {
        const { workspace, prompts } = lab()
        const selected = await decide('帮我看看有哪些人在工作', undefined, workspace.policy, async prompt => {
            prompts.push(prompt)
            return prompt.menu ? '{"action":"list"}' : '{"select":"people"}'
        })
        expect(selected).toMatchObject({ area: 'people', intent: { action: 'list' } })
        expect(prompts).toHaveLength(2)
        expect(prompts[0].menu).toBeUndefined()
        expect(prompts[1].menu).toContain('pause')
        expect(prompts[1].menu).not.toContain('create')
        expect(JSON.stringify(prompts)).not.toMatch(/小青|阿远|\/api\/|Bearer/)
    })
    it('skips generation for unambiguous spoken counts only', async () => {
        const { workspace } = lab()
        const fast = async () => { throw Error('Count does not need a model') }
        for (const q of ['现在一共有多少位数字员工？', '我现在有多少项定时任务？', '我有几个群聊？']) {
            expect(await decide(q, undefined, workspace.policy, fast)).toMatchObject({ via: 'shortcut', intent: { action: 'list' } })
        }
        const changed = await decide('我有几个员工，先暂停一个', undefined, workspace.policy, async () => '{"action":"clarify"}')
        expect(changed).not.toMatchObject({ via: 'shortcut', intent: { action: 'list' } })
    })
    it('cannot grow a command out of unregistered tools, raw IDs or malformed output', async () => {
        const { workspace, calls } = lab()
        for (const output of ['{"action":"pause","id":"b"}', '{"action":"create"}', '{"action":"shell"}', '操作成功']) {
            const r = await workTurn(workspace, '暂停数字员工小青', {}, async () => output, signal)
            expect(r.receipt?.confirmation).toBeUndefined()
            expect(['clarify', 'blocked']).toContain(r.receipt!.outcome)
        }
        expect(calls).toHaveLength(0)
    })
    it('does not publish model-generated work claims as receipts or read a gallery that can mint a share', async () => {
        const { workspace, ask, calls } = lab()
        const r = await workTurn(workspace, '刚刚怎么样', {}, async () => '已经为你创建任务。', signal)
        expect(r.text).not.toContain('已经为你创建')
        expect((await ask('作品集')).receipt?.outcome).toBe('blocked')
        expect((await ask('让机械臂挥挥手')).receipt?.outcome).toBe('blocked')
        expect(calls).toHaveLength(0)
    })
    it('does not infer rights from speech or attach a receipt to chat', async () => {
        const { workspace, calls } = lab()
        expect(await workTurn(workspace, '你运行在哪里', {}, async () => '在 Mac 上。', signal)).toEqual({ text: '在 Mac 上。' })
        const help = await workTurn(workspace, '你能做什么？', {}, async () => { throw Error() }, signal)
        expect(help.receipt?.outcome).toBe('catalog')
        expect(calls).toHaveLength(0)
    })
})

describe('truthful work receipts', () => {
    it('verifies access against this login on every question and never sends names or counts to a model', async () => {
        let reads = 0
        const workspace: Workspace = {
            owner: 'signed', mateSharesHub: true, policy: { write: false, transcript: false },
            dispatch: async (path, init) => {
                expect(path).toBe('/api/sessions')
                expect(init.method).toBe('GET')
                reads++
                return Response.json({ sessions: [
                    { id: 'private-id', active: true, thinking: reads === 1, metadata: { name: 'internal label' } },
                    { id: 'offline', active: false, thinking: true }
                ] })
            }
        }
        for (const q of ['嗯。你不能查看哈记和 Meta 的数据吗？', '你是不是没接入哈气的大脑？',
            '你能查看哈气和迈特的数据吗？', '你能连上 HAIQ 吗', '能访问我的工作区吗？']) {
            const r = await workTurn(workspace, q, {}, async () => { throw Error('Unexpected model') }, signal)
            expect(r.receipt).toMatchObject({ source: 'Matemind', outcome: 'read', via: 'shortcut', area: 'sessions' })
            expect(r.text).toContain('Matemind 和 Mate')
            expect(r.text).toContain('1 个会话在线，' + (reads === 1 ? 1 : 0) + ' 个在思考')
            expect(JSON.stringify(r)).not.toMatch(/internal label|private-id/)
        }
        expect(reads).toBe(5)
        const r = await workTurn({ ...workspace, mateSharesHub: false }, '你能查 Matemind 吗？', {}, async () => '', signal)
        expect(r.text).not.toContain('和 Mate')
    })
    it('cannot infer connectivity from a name, old result, denial or unreadable response', async () => {
        for (const q of ['不要查看 Matemind 数据', 'Meta 股价怎么看', '翻译：能查看 Matemind 的数据吗？', '如何连接 Matemind',
            '我感冒了，一直打哈气', '查看员工', '你能帮我创建任务吗']) expect(asksWorkspaceAccess(q)).toBe(false)
        for (const status of [200, 403, 500]) {
            const r = await workTurn({ owner: 'login', policy: { write: false, transcript: false },
                dispatch: async () => Response.json({}, { status }) }, '能访问 Matemind 吗', {}, async () => '已连接', signal)
            expect(r.receipt?.outcome).toBe(status === 403 ? 'blocked' : 'failed')
            expect(r.text).not.toMatch(/在线|已连/)
        }
    })
    it('binds the spoken index to what the user saw, requires the same login, reads back, and consumes once', async () => {
        const { workspace, people, calls, ask, commit } = lab()
        const result = await ask('数字员工')
        people.reverse()
        const confirmation = await ask('暂停第二位员工', 'pause', { cursor: result.receipt!.cursor })
        expect(confirmation.receipt?.outcome).toBe('confirm')
        expect(confirmation.receipt?.rows[0].detail).toBe('阿远')
        expect(calls.every(c => c.startsWith('GET'))).toBe(true)
        expect((await commit(confirmation, { ...workspace, owner: randomUUID() })).receipt?.outcome).toBe('blocked')
        const pair = await Promise.all([commit(confirmation), commit(confirmation)])
        expect(pair.map(r => r.receipt?.outcome).sort()).toEqual(['blocked', 'verified'])
        expect(calls.slice(-3)).toEqual(['GET /api/employees/b', 'PATCH /api/employees/b', 'GET /api/employees/b'])
        expect(people.map(p => p.status)).toEqual(['paused', 'active'])
    })
    it('refuses to silently target a different row or a changed object', async () => {
        const { people, calls, ask, commit } = lab()
        const result = await ask('数字员工')
        people[1].updatedAt++
        expect((await ask('暂停第二位员工', 'pause', { cursor: result.receipt!.cursor })).receipt?.outcome).toBe('clarify')
        const plan = await ask('暂停数字员工小青', 'pause')
        people[0].name = '另一个名字'
        expect((await commit(plan)).receipt?.outcome).toBe('blocked')
        expect(calls.every(c => c.startsWith('GET'))).toBe(true)
    })
    it('rejects ambiguity, negation and repeated or cancelled proposals', async () => {
        const { ask, calls, workspace, commit } = lab()
        for (const q of ['别暂停员工小青', '不要暂停员工小青', '暂停第二位员工', '暂停全部员工', '把员工小青和阿远暂停']) {
            expect((await ask(q, 'pause')).receipt?.confirmation).toBeUndefined()
        }
        const plan = await ask('暂停员工小青', 'pause')
        await resolveDecision(workspace, { confirmation: plan.receipt!.confirmation!, decision: 'cancel' }, signal)
        expect((await commit(plan)).receipt?.outcome).toBe('blocked')
        expect(calls.every(c => c.startsWith('GET'))).toBe(true)
    })
    it('rejects submission after a policy downgrade', async () => {
        const { ask, commit, workspace, calls } = lab()
        const plan = await ask('创建任务：查账单', 'create')
        workspace.policy.write = false
        expect((await commit(plan)).receipt?.outcome).toBe('blocked')
        expect((await ask('创建任务：查账单', 'create')).receipt?.outcome).toBe('draft')
        expect(calls).toHaveLength(0)
    })
    it('never equates task creation with planning or execution success', async () => {
        const { ask, tasks, commit, calls } = lab()
        const plan = await ask('请帮我创建一个任务，核对电费。', 'create')
        expect(tasks).toHaveLength(0)
        const result = await commit(plan)
        expect(result.receipt?.outcome).toBe('verified')
        expect(result.text).toContain('起草失败')
        expect(tasks.map(t => t.name)).toEqual(['核对电费'])
        expect(calls).toEqual(['POST /api/tasks', 'GET /api/tasks/t1'])
    })
    it('reports unknown on lost write or read-back mismatch and does not retry', async () => {
        for (const lost of [true, false]) {
            const { ask, commit, workspace } = lab()
            const plan = await ask('创建任务：核对电费', 'create')
            let n = 0
            workspace.dispatch = async (path, init) => {
                if (init.method === 'POST') {
                    n++
                    if (lost) throw Error()
                }
                return Response.json({ task: { id: path.endsWith('/t1') ? 't2' : 't1', name: '电费', status: 'active', guide: { state: 'ready' } } })
            }
            expect((await commit(plan)).receipt?.outcome).toBe('unknown')
            expect((await commit(plan)).receipt?.outcome).toBe('blocked')
            expect(n).toBe(1)
        }
    })
    it('does not send session excerpts to the model or read them without permission', async () => {
        const { workspace, ask, calls, prompts } = lab()
        const q = '读一下当前会话最后的回复'
        workspace.policy.transcript = false
        expect((await ask(q, 'latest', { sessionId: 's1' })).receipt?.outcome).toBe('blocked')
        expect(calls).toHaveLength(0)
        workspace.policy.transcript = true
        const reply = await ask(q, 'latest', { sessionId: 's1' })
        expect(reply.receipt?.outcome).toBe('read')
        expect(JSON.stringify([reply, prompts])).not.toContain('123456')
        expect(calls.at(-1)).toBe('GET /api/sessions/s1/turns?limit=1')
    })
    it('handles a short ordinal, conflicting names, and a colloquial appointment without guessing', async () => {
        const { ask, calls } = lab()
        const people = await ask('数字员工')
        const first = await ask('第一位呢', 'explain', { cursor: people.receipt!.cursor })
        expect(first.receipt?.rows).toEqual([{ label: '小青', detail: '在岗' }])
        const fresh = await ask('数字员工')
        const change = await ask('暂停第二位员工小青', 'pause', { cursor: fresh.receipt!.cursor })
        expect(change.receipt?.outcome).toBe('clarify')
        expect((await ask('安排个活儿，做一份预算表', 'create')).receipt?.rows[0].detail).toBe('做一份预算表')
        expect((await ask('今天有什么日程')).text).toContain('未连接个人日历')
        expect(calls.every(item => item.startsWith('GET'))).toBe(true)
    })
    it('declines an ambiguous schedule and only verifies a disabled matching schedule', async () => {
        const { ask, commit, workspace } = lab()
        for (const q of ['每天九点或十点出简报', '每天 12:358 出简报', '每天工作日九点做报表', '每天九点左右出简报']) {
            expect(scheduleFor(q, 'Asia/Tokyo')).toBeUndefined()
        }
        const ctx = { timezone: 'Asia/Tokyo', sessionId: 's1' }
        const original = workspace.dispatch
        const schedule = { id: 's', name: '看日报', updatedAt: 1, enabled: false, timezone: 'Asia/Tokyo',
            spec: { kind: 'weekdays', time: '09:30' }, prompt: '看日报' }
        const posted: object[] = []
        workspace.dispatch = async (path, init) => {
            if (!path.startsWith('/api/schedules')) return original(path, init)
            if (init.method === 'POST') posted.push(JSON.parse(String(init.body)))
            return Response.json({ schedule })
        }
        const concise = await ask('工作日 09:30 看日报', 'create', ctx)
        expect(concise.receipt?.rows[0].detail).toBe('看日报')
        const plan = await ask('周一到周五上午九点半看日报', 'create', ctx)
        expect(plan.receipt?.outcome).toBe('confirm')
        expect((await commit(plan)).receipt?.outcome).toBe('verified')
        expect(posted).toEqual([{
            fromSessionId: 's1', enabled: false, name: '看日报', prompt: '看日报', spec: schedule.spec, timezone: 'Asia/Tokyo'
        }])
        schedule.enabled = true
        expect((await commit(await ask('周一到周五上午九点半看日报', 'create', ctx))).receipt?.outcome).toBe('unknown')
    })
    it('changes only the last draft and never upgrades it into an approved or executable schedule', async () => {
        const { workspace, ask, calls, commit } = lab()
        workspace.policy.write = false
        const context = { timezone: 'Asia/Tokyo' }
        const r = await ask('每天九点看日报', 'create', context)
        const next = await ask('把上一条改成周一到周五', 'create', { ...context, cursor: r.receipt!.cursor })
        expect(next.receipt?.outcome).toBe('draft')
        expect(next.receipt?.rows[1].detail).toContain('工作日')
        const later = await ask('改成下午两点半', 'create', { ...context, cursor: next.receipt!.cursor })
        expect(later.receipt?.rows[1].detail).toContain('14:30')
        expect(later.receipt?.rows[0].detail).toBe('看日报')
        const stale = await ask('改成每天', 'create', { ...context, cursor: r.receipt!.cursor })
        expect(stale.receipt?.outcome).toBe('clarify')
        workspace.policy.write = true
        const forged = { ...later, receipt: { ...later.receipt!, confirmation: later.receipt!.cursor } }
        expect((await commit(forged)).receipt?.outcome).toBe('blocked')
        expect(calls).toHaveLength(0)
    })
    it('never exposes raw methods or takes action on native-only capabilities', async () => {
        const { ask, calls, prompts } = lab()
        const index = await ask('你有哪些权限')
        expect(index.receipt?.rows.length).toBe(17)
        expect(index.receipt?.rows.some(row => row.label === '工作台 · 需要你')).toBe(true)
        for (const q of ['打开麦克风', '导出机器凭据', '读取文件', '修改权限', '查询队列', '搜索记忆', '打开代码复核']) {
            expect((await ask(q)).receipt?.outcome).toBe('blocked')
        }
        expect(calls).toHaveLength(0)
        expect(prompts).toHaveLength(0)
    })
    it('uses a distinct read-only Mate login, including when the API surface has the same method names', async () => {
        const paths: string[] = []
        const reader = mateReader('test-login', async path => {
            paths.push(path)
            return Response.json({ employees: [{ id: 'a', name: '小青', status: 'active', updatedAt: 1 }] })
        })
        const current = await workTurn(reader, '数字员工', {}, async () => '', signal)
        expect(current.receipt).toMatchObject({ source: 'Mate', outcome: 'read' })
        const draft = await workTurn(reader, '暂停第一位员工', { cursor: current.receipt!.cursor },
            async () => '{"action":"pause"}', signal)
        expect(draft.receipt?.outcome).toBe('draft')
        expect(draft.receipt?.confirmation).toBeUndefined()
        for (const [method, path] of [['GET', '/api/gallery'], ['GET', '/api/sessions/s1/turns?limit=1'],
            ['POST', '/api/tasks'], ['PATCH', '/api/employees'], ['GET', '/api/sessions/..']]) {
            expect((await reader.dispatch(path, { method, signal })).status).toBe(403)
        }
        expect(paths).toEqual(['/api/employees', '/api/employees'])
    })
    it('counts only chat groups in a mixed list', async () => {
        const { ask } = lab()
        const result = await ask('群聊')
        expect(result.receipt?.rows).toEqual([{ label: '产品组', detail: '群聊' }])
    })
    it('resolves a local clock from the utterance and never promises an active timer', async () => {
        const { ask, calls } = lab()
        expect(scheduleFor('每天晚上八点半整理日报', 'Asia/Shanghai')).toEqual({ kind: 'daily', time: '20:30' })
        expect(scheduleFor('工作日九点审阅', 'Asia/Tokyo')).toEqual({ kind: 'weekdays', time: '09:00' })
        for (const bad of ['每天25:12运行', '每天十点和九点运行', '每周六九点审阅', '工作日早上提醒我']) expect(scheduleFor(bad, 'Asia/Tokyo')).toBeUndefined()
        expect(scheduleFor('每天上午九点', 'not-a-timezone')).toBeUndefined()
        const plan = await ask('每天上午九点整理日报', 'create', { timezone: 'Asia/Shanghai' })
        expect(plan.receipt?.outcome).toBe('draft')
        expect(plan.receipt?.confirmation).toBeUndefined()
        expect(calls).toHaveLength(0)
    })
})

describe('spoken correction', () => {
    it('uses only the corrected ordinal and never commits from a voice event', async () => {
        const { ask, calls } = lab()
        const list = await ask('现在有哪些数字员工？')
        const result = await ask('暂停第二位员工。不对，我是说第一位。', 'pause', { cursor: list.receipt?.cursor })
        expect(result.receipt?.outcome).toBe('confirm')
        expect(JSON.stringify(result.receipt?.rows)).toContain('小青')
        expect(JSON.stringify(result.receipt?.rows)).not.toContain('阿远')
        expect(calls.every(c => c.startsWith('GET'))).toBe(true)
    })
    it('does not prepare an operation after a retraction', async () => {
        const { ask, calls, prompts } = lab()
        const list = await ask('现在有哪些数字员工？')
        expect(list.receipt?.outcome).toBe('read')
        const result = await ask('暂停第一位员工，不对，第二位，先别动。', 'pause', { cursor: list.receipt?.cursor })
        expect(result.receipt?.outcome).toBe('blocked')
        expect(result.receipt?.confirmation).toBeUndefined()
        expect(prompts).toHaveLength(0)
        expect(calls).toEqual(['GET /api/employees'])
    })
})
