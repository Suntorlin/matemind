import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { workTurn, resolveDecision } from './turn'
import type { Workspace } from './workspace'

const signal = new AbortController().signal
const spoken = '我想知道的是，我现在有什么要处理的事情吗？'
function queue() {
    const now = Date.now()
    const day = 86_400_000
    const draft = { id: 'd', name: '改首页（仓库 /example/repo）', status: 'guiding', guide: { state: 'ready' },
        updatedAt: now - 2000, run: null }
    const detail = { ...draft, draft: {
        goal: '改首页', nonGoals: ['不改登录'], criteria: ['标题', '图片', '颜色', '按钮'].map(text => ({ text })),
        questions: [{ text: '保留哪种配色？', options: [{ label: '蓝色' }, { label: '粉色' }] },
            { text: '密钥只显示在原页面', options: [{ label: '选项甲' }, { label: '选项乙' }, { label: '选项丙' }] }]
    } }
    const decision = { id: 'q', question: '要采用哪个方案？', askedAt: now - 3000, answer: null }
    const report = { ...draft, id: 'r', name: '检查首页', status: 'active', guide: { state: 'confirmed' },
        run: { phase: 'reporting', decisions: [decision, { ...decision, id: 'answered', answer: { label: 'A' } }],
            report: { at: now - 8 * day } } }
    const sessions = [{ id: 's', active: true, pendingQuestionsCount: 1, pendingRequestsCount: 3, updatedAt: now },
        { id: 'off', active: false, pendingQuestionsCount: 1, pendingRequestsCount: 1, updatedAt: now }]
    const tasks = [draft, report, { ...draft, id: 'archived' }, { ...draft, id: 'stale', updatedAt: now - 15 * day },
        { ...report, id: 'done', status: 'done' }, { ...draft, id: 'unfinished', guide: { state: 'drafting' } }]
    const groups = [{ group: { id: 'archived', archivedAt: now } }]
    const calls: string[] = []
    const workspace: Workspace = {
        owner: randomUUID(), policy: { write: true, transcript: true },
        dispatch: async (path, init) => {
            calls.push((init.method ?? '') + ' ' + path)
            if (path === '/api/sessions') return Response.json({ sessions })
            if (path === '/api/tasks?view=summary') return Response.json({ tasks })
            if (path === '/api/tasks/d') return Response.json({ task: detail })
            if (path === '/api/groups') return Response.json({ groups })
            throw Error('Unexpected request')
        }
    }
    const ask = (question: string, cursor?: string) => workTurn(workspace, question, { cursor },
        async () => { throw Error('No generative model needed') }, signal)
    return { ask, workspace, calls, tasks, sessions, draft, detail }
}

describe('workbench attention', () => {
    it('follows the selected draft, changes the answer with the question, and reads the outline only on demand', async () => {
        const { ask, calls, tasks, sessions } = queue()
        sessions.length = 0
        tasks.splice(1)
        const list = await ask(spoken)
        expect(calls).not.toContain('GET /api/tasks/d')
        const first = await ask('先看哪件？', list.receipt!.cursor)
        expect(first.text).toContain('2 个问题')
        const more = await ask('这份草案具体要我确认什么？', first.receipt!.cursor)
        expect(more.text).toContain('4 条验收标准')
        expect(more.receipt?.rows[0].label).toBe('保留哪种配色？')
        expect(more.receipt?.rows[0].detail).toBe('蓝色 / 粉色')
        expect(JSON.stringify(more)).not.toContain('密钥')
        expect(more.text).not.toMatch(/配色|蓝色|首页|粉色|\/example/)
        const item = await ask('第二个问题呢？', more.receipt!.cursor)
        expect(item.text).toContain('3 个选项')
        const firstQuestion = await ask('第一个呢？', item.receipt!.cursor)
        expect(firstQuestion.text).toContain('2 个选项')
        const criteria = await ask('验收标准呢？', firstQuestion.receipt!.cursor)
        expect(criteria.receipt?.rows).toHaveLength(4)
        const third = await ask('第三条呢？', criteria.receipt!.cursor)
        expect(third.receipt?.rows[0].label).toBe('颜色')
        const impact = await ask('那我先不管它会有什么影响？', third.receipt!.cursor)
        expect(impact.text).toContain('等你确认')
        expect(impact.receipt?.confirmation).toBeUndefined()
        expect(calls.filter(c => c.endsWith('/d'))).toHaveLength(6)
        expect(calls.every(c => c.startsWith('GET '))).toBe(true)
    })
    it('does not treat a new subject as a row or offer to confirm a work request', async () => {
        const { ask, workspace, calls } = queue()
        const response = await ask(spoken)
        calls.length = 0
        const chat = await workTurn(workspace, '这件衣服好看吗？', { cursor: response.receipt!.cursor },
            async prompt => prompt.menu ? '{"action":"chat"}' : '我看不到衣服，是什么颜色的？', signal)
        expect(chat.receipt).toBeUndefined()
        expect((await ask('你能替我确认任务吗？')).receipt?.outcome).toBe('blocked')
        expect(calls).toHaveLength(0)
    })
    it('declines to expand ambiguous, changed or mismatched records', async () => {
        const { ask, tasks, sessions, detail, calls } = queue()
        const response = await ask(spoken)
        expect((await ask('那它具体要我确认什么？', response.receipt!.cursor)).receipt?.outcome).toBe('clarify')
        const many = await ask(spoken)
        expect((await ask('第二个问题呢？', many.receipt!.cursor)).receipt?.outcome).toBe('clarify')
        expect(calls).not.toContain('GET /api/tasks/d')
        tasks.splice(1)
        sessions.length = 0
        const only = await ask(spoken)
        const second = await ask('第二个问题有哪几个选项？', only.receipt!.cursor)
        expect(second.receipt).toMatchObject({ operation: 'inspect', outcome: 'read' })
        expect(second.text).toContain('3 个选项')
        for (const mutate of [{ updatedAt: 1 }, { id: 'wrong' }, { status: 'active' }]) {
            const one = await ask(spoken)
            Object.assign(detail, tasks[0], mutate)
            const result = await ask('具体呢？', one.receipt!.cursor)
            expect(result.receipt?.outcome).toBe('clarify')
            expect(result.receipt?.rows).toHaveLength(0)
        }
    })
    it('accepts a topic from the local model, never a row, an invented fact or a write', async () => {
        const { ask, workspace, tasks, sessions } = queue()
        tasks.splice(1)
        sessions.length = 0
        for (const answer of ['{"action":"impact"}', '{"action":"impact","id":"d"}', '{"action":"confirm"}']) {
            const one = await ask(spoken)
            const reply = await workTurn(workspace, '搁到下礼拜再说会耽误啥？', { cursor: one.receipt!.cursor }, async input => {
                expect(input.menu).toContain('impact')
                expect(JSON.stringify(input)).not.toMatch(/首页|配色|选项甲/)
                return answer
            }, signal)
            expect(reply.receipt?.outcome).toBe(answer === '{"action":"impact"}' ? 'read' : 'clarify')
            expect(reply.receipt?.confirmation).toBeUndefined()
        }
    })
    it('counts one row per waiting session, excludes archived/stale/finished work and folds older items last', async () => {
        const { ask, calls } = queue()
        const reply = await ask(spoken)
        expect(reply.receipt).toMatchObject({ area: 'attention', source: 'Matemind', outcome: 'read', via: 'shortcut' })
        expect(reply.text).toContain('4 件')
        expect(reply.text).not.toMatch(/首页|方案|example/)
        expect(reply.receipt?.rows.map(row => row.label)).toEqual(['检查首页', '改首页', '未命名会话', '检查首页'])
        expect(reply.receipt?.rows[2].detail).toBe('1 个问题等你回答，2 项请求等你确认')
        expect(calls.sort()).toEqual(['GET /api/groups', 'GET /api/sessions', 'GET /api/tasks?view=summary'])
    })

    it('rechecks follow-ups, keeps the displayed order, explains it and never approves', async () => {
        const { ask, calls, workspace } = queue()
        const first = await ask(spoken)
        const lead = await ask('那我应该先看哪一件？', first.receipt!.cursor)
        expect(lead.text).toContain('拍板')
        const why = await ask('为什么先看这件？', lead.receipt!.cursor)
        expect(why.text).toContain('等待顺序')
        const second = await ask('下一件呢？', why.receipt!.cursor)
        expect(second.receipt?.rows).toHaveLength(1)
        expect(second.receipt?.rows[0].label).toBe('改首页')
        expect(calls).toHaveLength(12)
        const refuse = await ask('那你帮我直接批准吧。', second.receipt!.cursor)
        expect(refuse.receipt?.outcome).toBe('blocked')
        expect(refuse.receipt?.confirmation).toBeUndefined()
        expect(calls).toHaveLength(12)
        expect((await resolveDecision(workspace, { confirmation: second.receipt!.cursor!, decision: 'apply' }, signal)).receipt?.outcome).toBe('blocked')
    })

    it('cannot silently replace an item, follow a foreign cursor or infer zero after a failed read', async () => {
        const { ask, tasks, workspace } = queue()
        const first = await ask(spoken)
        const other = queue()
        const wrong = await workTurn(other.workspace, '第二件呢', { cursor: first.receipt!.cursor },
            async () => '请先选一份清单。', signal)
        expect(wrong.receipt?.rows.length ?? 0).toBe(0)
        tasks.shift()
        expect((await ask('第二件呢', first.receipt!.cursor)).receipt?.outcome).toBe('clarify')
        const read = workspace.dispatch
        for (const status of [403, 503]) {
            workspace.dispatch = async (path, init) => path === '/api/groups' ? new Response(null, { status }) : read(path, init)
            const answer = await ask(spoken)
            expect(answer.receipt?.outcome).toBe(status === 403 ? 'blocked' : 'failed')
            expect(answer.text).not.toMatch(/没有待办|没有等你|0 件/)
        }
    })

    it('filters questions, drafts and reviews and handles one item without inventing another', async () => {
        const { ask, tasks, sessions } = queue()
        const reply = await ask('有谁在等我回复？')
        expect(reply.receipt?.rows).toHaveLength(1)
        expect(reply.text).toContain('回答问题')
        expect((await ask('要验收的呢？', reply.receipt!.cursor)).text).toContain('验收')
        sessions.length = 0
        tasks.splice(1)
        const one = await ask(spoken)
        expect(one.text).toContain('一份任务草案')
        expect((await ask('还有吗？', one.receipt!.cursor)).text).toContain('只有一件')
        tasks.length = 0
        expect((await ask(spoken)).text).toContain('暂时没有')
    })

    it('lets the model discover the read without exposing a single title, and refuses malformed counts', async () => {
        const { workspace, sessions, ask } = queue()
        const result = await workTurn(workspace, '我这边还有积压吗？', {}, async prompt => {
            expect(prompt.directory).toContain('attention=')
            expect(JSON.stringify(prompt)).not.toContain('首页')
            expect(prompt.menu).toContain('list')
            expect(prompt.menu).not.toMatch(/create|pause|approve/)
            return '{"action":"list"}'
        }, signal)
        expect(result.receipt).toMatchObject({ via: 'model', area: 'attention', outcome: 'read' })
        sessions[0].pendingQuestionsCount = 4
        expect((await ask(spoken)).receipt?.outcome).toBe('failed')
    })

    it('uses only the semantic vote, not a model-supplied target, claim or action', async () => {
        const { workspace, calls } = queue()
        for (const answer of ['{"action":"list","id":"s"}', '{"action":"create"}', '没你的事，已经处理了。']) {
            const result = await workTurn(workspace, '手头还有什么积压吗？', {}, async () => answer, signal)
            expect(result.receipt?.outcome).toBe('clarify')
            expect(result.receipt?.confirmation).toBeUndefined()
        }
        const advice = await workTurn(workspace, '我该怎么决定去哪里旅游？', {},
            async () => '{"select":"attention"}', signal)
        expect(advice.receipt?.outcome).not.toBe('read')
        expect(calls).toEqual([])
    })
})
