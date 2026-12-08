import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import type { Database } from 'bun:sqlite'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryService } from '../memory/service'
import { realUserText } from '../memory/userMessage'
import { Store } from '../store'
import { TaskTransitionError } from './kernel/stateMachine'
import { TaskFiles } from './taskFiles'
import type { MachinesOffered } from './plugins/context/machines'
import { commonFolder, TaskError, TaskService, type TaskSession } from './taskService'

const DRAFT = {
    goal: '创建任务时多一步引导，起草验收标准',
    nonGoals: ['不拆子任务'],
    criteria: [
        { text: 'bun run test 全部通过', source: 'repo', sourceRef: 'AGENTS.md', verify: 'bun run test' },
        { text: '结论先行', source: 'principle', sourceRef: 'p1', verify: '看报告第一段' },
        { text: '引导面板 3 秒内出现', source: 'inferred', verify: 'Playwright 计时' }
    ],
    questions: [
        { id: 'q1', text: '截图放哪里？', options: [{ id: 'a', label: 'Linear 工单' }, { id: 'b', label: 'Obsidian' }], default: 'a', precedentRef: 'e1' }
    ]
}

/** Embeddings answer with one flat vector; anything else fails, so a test never reaches the network. */
const noNetwork = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith('/embeddings')) {
        const input = (JSON.parse(String(init?.body)) as { input: string[] }).input
        return new Response(JSON.stringify({ data: input.map((_text, index) => ({ index, embedding: [1, 0] })) }), { status: 200 })
    }
    return new Response('no network in tests', { status: 500 })
}) as typeof fetch

function setup(dir: string, offered: MachinesOffered | null = null) {
    const store = new Store(':memory:')
    const memory = new MemoryService(store, { paths: () => ({ dataDir: dir, settingsFile: join(dir, 'settings.json') }), onChange: () => {}, fetchFn: noNetwork })
    const sessions = new Map<string, TaskSession>()
    const sent: Array<{ sessionId: string; text: string; meta: Record<string, unknown> }> = []
    const spawned: Array<{ directory: string; name: string; tags: string[]; text: string }> = []
    const changes: string[] = []
    const lines: string[] = []
    const stopped: string[] = []
    let spawnError: string | null = null
    let nextId = 1
    const addSession = (session: Partial<TaskSession> & { id: string }) => {
        const full: TaskSession = { active: true, machineId: 'm1', path: '/repo/matemind', name: null, tags: [], updatedAt: Date.now(), ...session }
        sessions.set(full.id, full)
        const now = Date.now()
        ;(store as unknown as { db: Database }).db.prepare(
            "INSERT INTO sessions (id, tag, namespace, created_at, updated_at, metadata, metadata_version, agent_state_version, active, active_at, seq) VALUES (?, NULL, 'default', ?, ?, ?, 1, 1, 1, ?, 0)"
        ).run(full.id, now, now, JSON.stringify({ path: full.path, tags: full.tags }), now)
        return full
    }
    const service = new TaskService(store, memory, {
        planner: {
            spawnAndPrompt: async (input) => {
                if (spawnError) return { error: spawnError }
                spawned.push(input)
                const session = addSession({ id: `planner-${nextId++}`, machineId: input.machineId, name: input.name, tags: input.tags })
                store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: input.text }, meta: input.meta })
                return { sessionId: session.id }
            },
            send: async (sessionId, text, meta) => {
                if (!sessions.get(sessionId)?.active) return false
                sent.push({ sessionId, text, meta })
                return true
            }
        },
        session: (_namespace, id) => sessions.get(id) ?? null,
        sessions: () => [...sessions.values()],
        machineOnline: (_namespace, machineId) => machineId !== 'offline',
        machinePortable: (_namespace, machineId) => machineId === 'laptop',
        machineName: (_namespace, machineId) => machineId.toUpperCase(),
        machines: async () => offered,
        changed: (_namespace, id) => changes.push(id),
        timeline: (_namespace, _id, text) => lines.push(text),
        stopSession: async (_namespace, id) => { stopped.push(id); sessions.get(id)!.active = false },
        files: new TaskFiles(() => join(dir, 'task-files'))
    })
    return {
        store, service, sessions, sent, spawned, changes, lines, stopped, addSession,
        failSpawn: (message: string | null) => { spawnError = message },
        settle: () => service.whenIdle()
    }
}


describe('TaskService guide step', () => {
    let dir = ''
    const previousKey = process.env.JEV_API_KEY
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'matemind-tasks-'))
        process.env.JEV_API_KEY = 'test-key'
    })
    afterAll(() => {
        rmSync(dir, { recursive: true, force: true })
        if (previousKey === undefined) delete process.env.JEV_API_KEY
        else process.env.JEV_API_KEY = previousKey
    })

    it('creates a task, starts a planner with the user model, takes a draft and turns the confirmation into experiences', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', name: '修引导', tags: ['matemind'] })
        t.store.messages.addMessage('work', { role: 'user', content: { type: 'text', text: '以后报告都要结论先行' }, meta: { sentFrom: 'webapp' } })
        t.store.memories.insert({
            namespace: 'default', text: '结论先行', level: 'principle', scope: '', status: 'active', reason: null, source: 'import',
            sourceLabel: null, sessionId: null, said: true, support: 1, jev: null, overridden: null, replaces: null
        })

        const created = await t.service.create('default', { text: '创建任务时帮我写验收标准\n细节见会话', tag: 'matemind', fromSessionId: 'work' })
        expect([created.status, created.name, created.repoPath, created.guide.state]).toEqual(['guiding', '创建任务时帮我写验收标准', '/repo/matemind', 'starting'])
        await t.settle()

        const started = t.service.get('default', created.id)!
        expect(started.guide.state).toBe('drafting')
        expect(started.leadSessionId).toBe('planner-1')
        expect(started.members).toEqual([{ sessionId: 'work', role: 'member' }, { sessionId: 'planner-1', role: 'lead' }])
        const prompt = t.spawned[0]!
        expect(prompt.tags).toEqual(['matemind'])
        expect(prompt.text.startsWith('[MATEMIND_TASK_GUIDE]')).toBe(true)
        expect(prompt.text).toContain('以后报告都要结论先行')
        expect(prompt.text).toContain('] 结论先行')
        expect(prompt.text).toContain(`task_id 填 "${created.id}"`)
        // The guide message in the planner session is not read as the user's words.
        const stored = t.store.messages.getMessages('planner-1', 10)[0]!
        expect(realUserText(stored.content as string)).toBeNull()

        expect(() => t.service.submitDraft('default', created.id, { ...DRAFT, criteria: DRAFT.criteria.slice(0, 2) })).toThrow(TaskError)
        expect(t.service.submitDraft('default', created.id, DRAFT).version).toBe(1)
        const ready = t.service.get('default', created.id)!
        expect(ready.guide.state).toBe('ready')
        expect(ready.draft?.criteria.map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])

        await t.service.revise('default', created.id, '再加一条：不推送')
        expect(t.service.get('default', created.id)!.guide.state).toBe('drafting')
        expect(t.sent.at(-1)?.text).toContain('再加一条：不推送')
        expect(t.service.submitDraft('default', created.id, DRAFT).version).toBe(2)

        const confirmed = await t.service.confirm('default', created.id, {
            criteria: [{ id: 'c1', kept: true }, { id: 'c2', kept: true, text: '报告结论先行，带关键数字' }, { id: 'c3', kept: false }],
            added: [{ text: '不推送到远程' }],
            answers: { q1: 'b' }
        })
        expect(confirmed.status).toBe('active')
        expect(confirmed.guide.state).toBe('confirmed')
        expect(confirmed.draft).toBeNull()
        expect(confirmed.acceptance.map((c) => [c.text, c.source])).toEqual([
            ['bun run test 全部通过', 'repo'],
            ['报告结论先行，带关键数字', 'user'],
            ['不推送到远程', 'user']
        ])
        // The user follows the guide step in the task group's timeline.
        const heads = ['Matemind 正在读你的记忆', '第 1 版草稿好了', '第 2 版草稿好了', '你确认了目标和 3 条验收标准']
        expect(t.lines.map((line, index) => line.startsWith(heads[index] ?? '-'))).toEqual([true, true, true, true])
        // The planner has nothing to do until P4: it is stopped and stays the lead.
        expect(t.stopped).toEqual(['planner-1'])
        expect(confirmed.leadSessionId).toBe('planner-1')

        const decisions = t.store.memories.list('default').filter((m) => m.source === 'decision')
        expect(decisions.map((m) => [m.text, m.status, m.level, m.tags]).sort()).toEqual([
            ['情境：截图放哪里；选项：Linear 工单/Obsidian；你选了：Obsidian', 'active', 'experience', ['matemind']],
            ['情境：验收标准“引导面板 3 秒内出现”；选项：保留/去掉；你选了：去掉', 'active', 'experience', ['matemind']]
        ])
        const refs = t.store.memories.events('default', 20).filter((e) => e.source === 'decision').map((e) => e.sourceRef).sort()
        expect(refs).toEqual([`task:${created.id}#c3`, `task:${created.id}#q1`])
        expect(t.store.groups.getGroupNote(created.id, 'default')?.content).toContain('报告结论先行，带关键数字')

        await expect(t.service.confirm('default', created.id, { criteria: [], answers: {} })).rejects.toThrow(TaskError)
        expect(() => t.service.submitDraft('default', created.id, DRAFT)).toThrow(TaskError)
    })

    it('records why the planner could not start, and starts again on retry', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', tags: ['matemind'] })
        t.failSpawn('机器不在线')
        const task = await t.service.create('default', { text: '修一个 bug', tag: 'matemind' })
        await t.settle()
        expect(t.service.get('default', task.id)!.guide).toEqual({ state: 'failed', error: '机器不在线', request: '修一个 bug' })
        expect(t.lines.at(-1)).toBe('起草失败：机器不在线')
        t.failSpawn(null)
        await t.service.retry('default', task.id)
        await t.settle()
        expect(t.service.get('default', task.id)!.guide.state).toBe('drafting')
    })

    it('fails the guide step when no repository is known on a machine that is online', async () => {
        const t = setup(dir)
        t.addSession({ id: 'old', machineId: 'offline', tags: ['nowhere'] })
        const task = await t.service.create('default', { text: '没有仓库的任务', tag: 'nowhere' })
        expect(task.guide.state).toBe('failed')
        expect(t.spawned).toHaveLength(0)
    })

    it('starts a task on an always-on machine even when the newest session is on a laptop', async () => {
        const t = setup(dir)
        t.addSession({ id: 'desk', machineId: 'm1', tags: ['matemind'], updatedAt: Date.now() - 60_000 })
        t.addSession({ id: 'travel', machineId: 'laptop', tags: ['matemind'], updatedAt: Date.now() })
        const task = await t.service.create('default', { text: '修一个 bug', tag: 'matemind' })
        expect(task.machineId).toBe('m1')
    })

    it('starts a new planner with the last draft when the old one stopped', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', tags: ['matemind'] })
        const task = await t.service.create('default', { text: '修一个 bug', tag: 'matemind' })
        await t.settle()
        t.service.submitDraft('default', task.id, DRAFT)
        t.sessions.get('planner-1')!.active = false
        await t.service.revise('default', task.id, '目标写具体一点')
        await t.settle()
        expect(t.service.get('default', task.id)!.leadSessionId).toBe('planner-2')
        expect(t.spawned[1]!.text).toContain('目标写具体一点')
        expect(t.spawned[1]!.text).toContain(DRAFT.goal)
    })

    it('creates a task with only the text: the planner picks the repository and the tag', async () => {
        const t = setup(dir)
        t.addSession({ id: 'old', path: '/repo/old', tags: ['old'], updatedAt: 1 })
        t.addSession({ id: 'new', path: '/repo/matemind', name: '修引导', tags: ['web'], updatedAt: 2 })
        const task = await t.service.create('default', { text: '修一个 bug' })
        await t.settle()
        expect([task.tag, task.repoPath, task.machineId]).toEqual(['', null, 'm1'])
        // It starts in the folder that holds the recent repositories and is told to pick one.
        expect(t.spawned[0]!.directory).toBe('/repo')
        expect(t.spawned[0]!.tags).toEqual([])
        expect(t.spawned[0]!.text).toContain('可选的仓库（你来判断在哪个做）')
        expect(t.spawned[0]!.text).toContain('- /repo/matemind（项目 matemind）：最近的会话 修引导')
        expect(t.spawned[0]!.text).toContain('repo_path')
        expect(t.spawned[0]!.text).toContain('已有的 tag（给任务选一个）')
        expect(t.spawned[0]!.text).toContain('old、web')
        const withOptions = { ...DRAFT, tag: 'Web', repoPath: '/repo/matemind', questions: [{ ...DRAFT.questions[0]!, options: [{ id: 'a', label: 'Linear 工单', good: '有截图', cost: '多一步' }, { id: 'b', label: 'Obsidian' }] }] }
        t.service.submitDraft('default', task.id, withOptions)
        const ready = t.service.get('default', task.id)!
        expect([ready.tag, ready.repoPath]).toEqual(['web', '/repo/matemind'])
        expect(() => t.service.submitDraft('default', task.id, { ...DRAFT, repoPath: 'repo/matemind' })).toThrow(TaskError)
        expect(ready.draft?.questions[0]?.options[0]).toEqual({ id: 'a', label: 'Linear 工单', good: '有截图', cost: '多一步' })
    })

    it('an employee escalation lets the planner pick the repository and remembers the employee', async () => {
        const t = setup(dir)
        t.addSession({ id: 'emp-main', path: '/repo/员工-小鱼', employeeId: 'emp1', updatedAt: 2 })
        t.addSession({ id: 'other', path: '/repo/matemind', updatedAt: 1 })
        const task = await t.service.create('default', { text: '跨 cli 和 hub 两个仓库修日志格式', fromSessionId: 'emp-main' })
        await t.settle()
        // The employee's own folder is not the task's repository: the planner picks one (an escalation may span repos).
        expect([task.repoPath, task.machineId]).toEqual([null, 'm1'])
        expect(t.spawned[0]!.directory).toBe('/repo')
        expect(t.spawned[0]!.text).toContain('可选的仓库')
        expect(t.store.groups.getGroupByNamespace(task.id, 'default')!.employeeId).toBe('emp1')
        // An ordinary session's task still starts in that session's repository.
        const plain = await t.service.create('default', { text: '普通会话的任务', fromSessionId: 'other' })
        expect(plain.repoPath).toBe('/repo/matemind')
        expect(t.store.groups.getGroupByNamespace(plain.id, 'default')!.employeeId).toBeNull()
    })

    it('lets the planner pick the idler machine, and starts the lead there after the confirmation', async () => {
        const t = setup(dir, {
            machines: [
                { id: 'm1', name: 'Desk', portable: false, loadPct: 70, memFreePct: 30, onBattery: false, sessions: 9 },
                { id: 'laptop', name: 'Laptop', portable: true, loadPct: 10, memFreePct: 60, onBattery: false, sessions: 1 }
            ],
            repos: [{ name: 'matemind', places: [
                { machineId: 'm1', path: '/repo/matemind', blocked: false, notes: [] },
                { machineId: 'laptop', path: '/Users/me/matemind', blocked: false, notes: ['npm 依赖没装'] }
            ] }]
        })
        t.addSession({ id: 'work', tags: ['matemind'] })
        const task = await t.service.create('default', { text: '修一个 bug', tag: 'matemind' })
        await t.settle()
        const prompt = t.spawned[0]!.text
        expect(prompt).toContain('- [machine:laptop] Laptop：负载 10%，内存空闲 60%，1 个活跃会话，笔记本')
        expect(prompt).toContain('- matemind：Desk /repo/matemind；Laptop /Users/me/matemind（npm 依赖没装）。建议 Laptop')
        expect(prompt).toContain('machine_id')

        expect(() => t.service.submitDraft('default', task.id, { ...DRAFT, machineId: 'laptop', repoPath: '/repo/matemind' })).toThrow('not a repository path listed')
        expect(() => t.service.submitDraft('default', task.id, { ...DRAFT, machineId: 'gone', repoPath: '/repo/matemind' })).toThrow('not in the machine list')
        t.service.submitDraft('default', task.id, { ...DRAFT, machineId: 'laptop', machineReason: '负载最低', repoPath: '/Users/me/matemind' })
        const ready = t.service.get('default', task.id)!
        expect([ready.machineId, ready.machineName, ready.repoPath, ready.draft?.machineReason]).toEqual(['laptop', 'LAPTOP', '/Users/me/matemind', '负载最低'])
        expect(t.lines.at(-1)).toContain('在 LAPTOP 上做（负载最低）')

        // The planner ran on the other machine: it stops, so the lead starts on the picked one.
        await t.service.confirm('default', task.id, { criteria: [], answers: {} })
        expect(t.stopped).toEqual(['planner-1'])
        expect(t.service.get('default', task.id)!.leadSessionId).toBeNull()
    })

    it('starts a task without the guide step as a plain discussion, and stops the planner when a task ends', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', tags: ['matemind'] })
        const plain = await t.service.create('default', { text: '聊聊下周的发布\n先拉几个会话', draft: false })
        expect([plain.status, plain.name, plain.leadSessionId, t.spawned.length]).toEqual(['active', '聊聊下周的发布', null, 0])
        expect(t.store.groups.getGroupByNamespace(plain.id, 'default')?.description).toBe('聊聊下周的发布\n先拉几个会话')

        const task = await t.service.create('default', { text: '修一个 bug' })
        await t.settle()
        t.service.update('default', task.id, { status: 'abandoned' })
        await Promise.resolve()
        expect(t.stopped).toEqual(['planner-1'])
    })

    it('keeps the files attached to a new task, names them to the planner and deletes them with the task', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', path: '/repo/matemind' })
        const png = Buffer.from('fake png bytes').toString('base64')
        const task = await t.service.create('default', {
            text: '照截图修按钮', fromSessionId: 'work',
            files: [{ filename: 'bug shot.png', mimeType: 'image/png', content: png }, { filename: '../spec.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF').toString('base64') }]
        })
        await t.settle()
        expect(task.files).toEqual([
            { name: 'bug shot.png', mimeType: 'image/png', size: 14 },
            { name: '../spec.pdf', mimeType: 'application/pdf', size: 4 }
        ])
        expect(t.spawned[0]!.text).toContain('用户附了 2 个文件：bug shot.png、../spec.pdf')
        expect(t.service.fileContents(task.id).map((file) => file.content)).toEqual([png, Buffer.from('%PDF').toString('base64')])
        expect(t.service.file('default', task.id, 0).filename).toBe('bug shot.png')
        expect(() => t.service.file('default', task.id, 2)).toThrow(TaskError)
        expect(() => t.service.file('other', task.id, 0)).toThrow(TaskError)

        // The prompt box's chips: the task's default session settings.
        expect(t.service.sessionSettings('default', task.id)).toEqual({})
        const configured = await t.service.create('default', { text: '调研', fromSessionId: 'work', settings: { model: 'claude-opus-5-5', thinkEffort: 'high', permissionMode: 'bypassPermissions' } })
        await t.settle()
        expect(t.service.sessionSettings('default', configured.id)).toEqual({ model: 'claude-opus-5-5', thinkEffort: 'high', permissionMode: 'bypassPermissions' })

        const plain = await t.service.create('default', { text: '修一个 bug', fromSessionId: 'work' })
        await t.settle()
        expect(plain.files).toEqual([])
        expect(t.spawned[2]!.text).not.toContain('用户附的参考文件')

        t.service.delete('default', task.id)
        expect(t.service.fileContents(task.id)).toEqual([])
        expect(existsSync(join(dir, 'task-files', task.id))).toBe(false)
    })

    it('finds the folder that holds the repositories', () => {
        expect(commonFolder(['/u/p/matemind', '/u/p/shop', '/u/p/matemind-wt'])).toBe('/u/p')
        expect(commonFolder(['/u/p/matemind'])).toBe('/u/p')
        expect(commonFolder(['/a/x', '/b/y'])).toBeNull()
        expect(commonFolder([])).toBeNull()
    })

    it('keeps the state machine: no going back to guiding, done can be reopened', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', tags: ['matemind'] })
        const task = await t.service.create('default', { text: '修一个 bug', tag: 'matemind' })
        expect(() => t.service.update('default', task.id, { status: 'done' })).toThrow(TaskTransitionError)
        t.service.update('default', task.id, { status: 'abandoned' })
        t.service.update('default', task.id, { status: 'active' })
        const done = t.service.update('default', task.id, { status: 'done' })
        expect(done.completedAt).toBeNumber()
        expect(() => t.service.update('default', task.id, { status: 'guiding' })).toThrow(TaskTransitionError)
        expect(t.service.update('default', task.id, { status: 'active' }).completedAt).toBeNull()
    })

    it('lists tasks by tag and keeps them out of the chat group list', async () => {
        const t = setup(dir)
        t.addSession({ id: 'work', tags: ['matemind'] })
        await t.service.create('default', { text: 'A', tag: 'matemind' })
        await t.service.create('default', { text: 'B', tag: 'prod', machineId: 'm1', directory: '/repo/prod' })
        t.store.groups.createGroup({ namespace: 'default', name: 'chat' })
        expect(t.service.list('default', 'matemind').map((task) => task.name)).toEqual(['A'])
        expect(t.service.list('default')).toHaveLength(2)
        expect(t.store.groups.getGroupsByNamespace('default', 'chat').map((g) => g.name)).toEqual(['chat'])
        expect(t.service.addMember('default', t.service.list('default', 'prod')[0]!.id, 'work').members).toEqual([{ sessionId: 'work', role: 'member' }])
    })
})
