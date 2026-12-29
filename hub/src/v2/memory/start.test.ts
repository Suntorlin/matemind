/** What a session must have from its first step is never left out without a word. */
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bootV2 } from '../boot'
import { createMemoryModule } from './module'
import { NO_CONFIG, readStartConfig, startKind } from './start'
import { readAreas, type Person } from '../plan/areas'
import { atHand, projectText, projectsIn } from './projects'
import { aboutOf } from './related'
import { MemoryService } from './service'
import { memorySearchTool } from './tools'
import { makeService, migratedDb } from './testkit'
import type { NewEntry } from './store'

const rule = (text: string, over: Partial<NewEntry> = {}): NewEntry => ({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand', ...over })
const AT = { lineId: null, coordinates: { user: 'default', employee: 'e1' }, preview: true }

describe('startKind', () => {
    const kind = (text: string, over = {}) => startKind({ text, origin: 'agent', pinned: false, ...over })
    test('what the user said, edited, picked or pinned, and a note of an employee that says so', () => {
        for (const origin of ['user_said', 'user_edit', 'decision'] as const) expect(kind('标题用蓝色', { origin })).toBe('user')
        expect(kind('标题用蓝色', { pinned: true })).toBe('user')
        for (const text of ['开发者 12-20 定：标题用蓝色', '页面要少字（用户 12-08）', '标题用蓝色，用户说的']) expect(kind(text)).toBe('user')
    })
    test('what keeps harm away', () => {
        for (const text of ['补积分前先查重', '不要用通配删临时文件', '发帖只出草稿', '推送前先跑全部测试', '令牌不打印', '不碰真实账号', '不编案例', '共享文档不能整篇覆盖']) expect(kind(text)).toBe('guard')
    })
    test('worth knowing, no more', () => { for (const text of ['一页只放一种花的照片', '派给分身的活要写完成时间', '红色只表示出错']) expect(kind(text)).toBeNull() })
})

describe('a session starts with its rules', () => {
    test('30 rules of the user and 5 guards are all carried; the limit of 15 holds for the rest, and the rules say how many stayed out', async () => {
        const { service } = makeService()
        for (let i = 0; i < 30; i++) service.store.insert(rule(`第 ${i} 条：标题用第 ${i} 种颜色`, { origin: 'user_said' }), 't')
        for (let i = 0; i < 5; i++) service.store.insert(rule(`第 ${i} 类文件不要删除`), 't')
        for (let i = 0; i < 18; i++) service.store.insert(rule(`第 ${i} 种卡片留白要匀`), 't')
        const start = await service.startRules(AT, null)
        expect(start.markdown.match(/种颜色/g)).toHaveLength(30)
        expect(start.markdown.match(/不要删除/g)).toHaveLength(5)
        expect(start.markdown.match(/留白要匀/g)).toHaveLength(15)
        expect(start).toMatchObject({ count: 50, leftOut: 3, more: 3 })
        expect(start.markdown).toEndWith('另有 3 条没带上，用 memory_search 搜。')
    })
    test('neither the 60 entries nor the 6000 characters push out a word of the user', async () => {
        const { service } = makeService()
        for (let i = 0; i < 70; i++) service.store.insert(rule(`第 ${i} 条：${'标题用蓝色，'.repeat(20)}`, { origin: 'user_edit' }), 't')
        service.store.insert(rule('卡片留白要匀'), 't')
        const start = await service.startRules(AT, null)
        // Nor do they push out the rest, which has the limits for itself.
        expect(start).toMatchObject({ count: 71, leftOut: 0 })
    })
    test('nothing left out: nothing said', async () => {
        const { service } = makeService()
        service.store.insert(rule('标题用蓝色', { origin: 'user_said' }), 't')
        const start = await service.startRules(AT, null)
        expect(start.leftOut).toBe(0)
        expect(start.markdown).not.toContain('没带上')
    })
})

describe('start-memory.json', () => {
    test('a rule on hold is not carried, and is read anew at each start; a broken file holds nothing', () => {
        const dir = mkdtempSync(join(tmpdir(), 'start-memory-')), path = join(dir, 'start-memory.json')
        try {
            expect(readStartConfig(path).hold.size).toBe(0)
            writeFileSync(path, JSON.stringify({ hold: [{ id: 'mem_a', why: '旧的' }, {}] }))
            expect([...readStartConfig(path).hold]).toEqual(['mem_a'])
            writeFileSync(path, '{')
            expect(readStartConfig(path).hold.size).toBe(0)
        } finally { rmSync(dir, { recursive: true }) }
    })
    test('held: out of the rules, still found by a search, and not counted as left out', async () => {
        const db = migratedDb(), held = new Set<string>()
        const memory = createMemoryModule({ apiKey: null, rulesFile: null, startConfig: () => ({ ...NO_CONFIG, hold: held }) })
        const app = await bootV2({ db, modules: [memory] }), now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('l1', 'default', 'clone', 'l1', 'running', ?, ?)").run(now, now)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, brief, coordinates) VALUES ('l1', 'default', 'e1', 't', 'b', '{}')").run()
        const old = memory.service!.store.insert(rule('多开对话来干活', { origin: 'user_said' }), 't')
        expect(await app.kernel.statusPack.rules!('l1')).toContain('多开对话来干活')
        held.add(old.id)
        expect(await app.kernel.statusPack.rules!('l1')).not.toContain('多开对话')
        expect((await memory.service!.search({ query: '多开对话', scope: 'all', limit: 5 }, { id: null, coordinates: null })).map((hit) => hit.entry.id)).toEqual([old.id])
        const count = () => (db.query("SELECT count(*) AS n FROM line_events WHERE type = 'job_run' AND data LIKE '%memory.left_out%'").get() as { n: number }).n
        expect(count()).toBe(0)
        // Too many of the rest: written down once a day for this employee, and no card.
        for (let i = 0; i < 17; i++) memory.service!.store.insert(rule(`第 ${i} 种卡片留白要匀`), 't')
        await app.kernel.statusPack.rules!('l1')
        await app.kernel.statusPack.rules!('l1')
        expect(count()).toBe(1)
        expect((db.query('SELECT count(*) AS n FROM inbox_items').get() as { n: number }).n).toBe(0)
    })
})

describe('a lean start', () => {
    const lean = (over: Partial<typeof NO_CONFIG>) => ({ ...NO_CONFIG, lean: new Set(['e1']), ...over })
    const FILE = { changedAt: 0, text: '## 语言\n- 所有输出（含过程说明）用中文。' }
    const start = async (service: ReturnType<typeof makeService>['service'], config: typeof NO_CONFIG, employee = 'e1') => {
        const again = new MemoryService({ db: service.store.db, namespace: 'default', now: () => Date.now(), judge: { ask: async () => [] }, inbox: { put: () => '' } as never, startConfig: () => config })
        return again.startRules({ ...AT, coordinates: { user: 'default', employee } }, FILE)
    }
    test('all the user said, whatever its level, and the guards; the rest is looked up, and the rules say how', async () => {
        const { service } = makeService()
        service.store.insert(rule('标题用蓝色', { origin: 'user_said', maturity: 'experience' }), 't')
        service.store.insert(rule('发帖只出草稿'), 't')
        expect((await start(service, lean({}))).markdown).not.toContain('没带上') // nothing to look up: nothing said
        service.store.insert(rule('卡片留白要匀'), 't')
        const got = await start(service, lean({}))
        expect(got.markdown).toContain('标题用蓝色')
        expect(got.markdown).toContain('发帖只出草稿')
        expect(got.markdown).not.toContain('卡片留白')
        expect(got.markdown).toContain('还有一些经验没带上。动手前先用 memory_search 搜')
        // More of them to look up is no other text: a session that wakes keeps its prompt cache. (12 more: once 「几条」, then 「约 10条」)
        for (let i = 0; i < 12; i++) service.store.insert(rule(`第 ${i} 种卡片留白要匀`), 't')
        const later = await start(service, lean({}))
        expect(later.more).toBe(got.more + 12)
        expect(later.markdown).toBe(got.markdown)
        // Everybody else starts as before.
        const other = await start(service, lean({}), 'e2')
        expect(other.markdown).toContain('卡片留白')
        expect(other.markdown).not.toContain('标题用蓝色')
    })
    test('one rule in two wordings: the one that stands for it is carried; without that one, the rule itself is', async () => {
        const { service } = makeService()
        const old = service.store.insert(rule('标题用蓝色', { origin: 'user_said' }), 't'), chinese = service.store.insert(rule('用中文交流', { origin: 'user_said' }), 't')
        const now = service.store.insert(rule('标题和按钮都用蓝色', { origin: 'user_said' }), 't')
        const by = (one: string, other: string) => lean({ replaced: new Map([[old.id as string, one], [chinese.id as string, other]]) })
        const got = await start(service, by(now.id, 'file:所有输出（含过程说明）'))
        expect(got.markdown).not.toContain('标题用蓝色')
        expect(got.markdown).toContain('标题和按钮都用蓝色')
        expect(got.markdown).not.toContain('用中文交流')
        const lost = await start(service, by('mem_gone', 'file:这一条规则文件里没有'))
        expect(lost.markdown).toContain('标题用蓝色')
        expect(lost.markdown).toContain('用中文交流')
        // Two that name each other: neither goes.
        const round = await start(service, lean({ replaced: new Map([[old.id as string, now.id as string], [now.id as string, old.id as string]]) }))
        expect(round.markdown).toContain('标题用蓝色')
        expect(round.markdown).toContain('标题和按钮都用蓝色')
    })
    test('a rule about one product goes to those it is for; also: carried though it is no rule', async () => {
        const { service } = makeService()
        const site = service.store.insert(rule('官网不写折扣', { origin: 'user_said' }), 't'), note = service.store.insert(rule('旧标语这件事不再提', { maturity: 'fact' }), 't')
        const config = { ...lean({ only: new Map([[site.id as string, { who: new Set(['e2']), project: null }]]), also: new Set([note.id as string]) }), lean: 'all' as const }
        expect((await start(service, config, 'e1')).markdown).not.toContain('官网不写折扣')
        expect((await start(service, config, 'e1')).markdown).toContain('旧标语这件事不再提')
        expect((await start(service, config, 'e2')).markdown).toContain('官网不写折扣')
    })
    test('the file is read with all its parts', () => {
        const dir = mkdtempSync(join(tmpdir(), 'start-memory-')), path = join(dir, 'start-memory.json')
        try {
            writeFileSync(path, JSON.stringify({ lean: ['e1'], replaced: [{ id: 'a', by: 'b' }, { id: 'c' }], only: [{ id: 'd', for: ['e1'] }, { id: 'e', for: [] }], also: [{ id: 'f' }] }))
            const config = readStartConfig(path)
            expect([config.lean, [...config.replaced], [...config.only.keys()], [...config.also]]).toEqual([new Set(['e1']), [['a', 'b']], ['d'], ['f']])
            writeFileSync(path, JSON.stringify({ lean: 'all' }))
            expect(readStartConfig(path).lean).toBe('all')
        } finally { rmSync(dir, { recursive: true }) }
    })
})

describe('which project a thing is about', () => {
    const person = (id: string, name: string, areas: string[], over: object = {}) => ({ id, name, position: 'staff', duty: '', areas: { list: areas.map((line) => { const [area = '', words = ''] = line.split('｜'); return { area, example: '', words: words.split('、').filter(Boolean) } }), moved: [] }, ...over }) as never as Person
    const PEOPLE = [
        person('radar', '选题员', ['Acme 选题和模板｜选题、排片台']), person('art', '画面员', ['做片｜调色'], { areas: { list: [{ area: '做片', example: '', words: ['调色'] }], moved: [], projects: ['Acme', 'Loafy'] } }),
        person('loafy-mkt', 'Loafy MKT', ['品牌方案｜来信']), person('new', '新人', [], { duty: '我负责 Acme 的客服。' }), person('boss', '主管', ['没写到的'], { position: 'supervisor' })
    ]
    const PROJECTS = [{ key: 'acme', label: 'Acme', aliases: [] }, { key: 'lo', label: 'Loafy', aliases: [] }, { key: 'lost', label: null, aliases: [] }], KEYS = ['acme', 'lost', 'lo', '选题员']
    const at = (who: string, about = '') => atHand(who, about, KEYS, PROJECTS, PEOPLE)
    test('what an employee answers for comes in any case; what it only helps out on is named for the search', () => {
        expect(at('radar')).toEqual({ carry: ['acme', '选题员'], rest: [] })
        expect(at('new')).toEqual({ carry: ['acme'], rest: [] })
        expect(at('loafy-mkt')).toEqual({ carry: ['lo'], rest: [] })
        expect(at('art')).toEqual({ carry: [], rest: ['acme', 'lo'] })
    })
    test('the thing names a project, or says it in the words users have for it: its rules come, the others stay named', () => {
        expect(at('art', '给 Acme 做一张封面')).toEqual({ carry: ['acme'], rest: ['lo'] })
        expect(at('art', '排片台卡死了')).toEqual({ carry: ['acme'], rest: ['lo'] })
        expect(at('loafy-mkt', 'Acme 的首页')).toEqual({ carry: ['acme', 'lo'], rest: [] })
        expect(at('art', '今天调色调得不错')).toEqual({ carry: [], rest: ['acme', 'lo'] })
    })
    test('the supervisor: the rules of the project it can tell, of all when it cannot; what nobody answers for is there too', () => {
        expect(at('boss', '有人发来来信')).toEqual({ carry: ['lo'], rest: ['acme', 'lost'] })
        expect(at('boss', '出 bug 了')).toEqual({ carry: ['acme', 'lost', 'lo'], rest: [] })
    })
    test('a link counts as its report or its site; what Matemind adds counts only when the words tell nothing', () => {
        const sign = (ref: { token?: string; id?: string }) => (ref.token === 'abcdefghijklmnop' ? 'Acme 周报' : null)
        const text = (brief: string) => projectText('看下', brief, sign, (said) => projectsIn(said, KEYS, PROJECTS, PEOPLE).length > 0)
        expect(text('https://a.example.com/share/r/abcdefghijklmnop')).toContain('Acme 周报')
        expect(text('https://www.loafy.example/x?y=1 打不开')).toContain('www.loafy.example')
        expect(text('这个改一下【背景】整段原话：Loafy 首页和这个')).toContain('Loafy')
        expect(text('Acme 这个改一下【背景】整段原话：Loafy 首页')).not.toContain('Loafy')
        expect(text('【新版说明】在新版 Acme 里运行。\n看一下')).not.toContain('Acme')
    })
    test('the line of projects is no area of the table', () => {
        const areas = readAreas('## 我管什么\n- 做片：复刻一版｜镜头\n- 也做这些项目：Acme、Loafy\n')
        expect(areas.projects).toEqual(['Acme', 'Loafy'])
        expect(areas.list.map((a) => a.area)).toEqual(['做片'])
    })
    const seeded = () => {
        const { service, db } = makeService(), acme = { user: 'default', domain: 'acme' }
        const ids = {
            grid: service.store.insert(rule('间距用 4 的倍数', { origin: 'user_said', maturity: 'experience', coordinates: acme }), 't').id as string,
            photo: service.store.insert(rule('配图要有授权', { origin: 'user_said', coordinates: { user: 'default', domain: 'lo' } }), 't').id as string,
            note: service.store.insert(rule('生产库不跑大查询', { coordinates: acme }), 't').id as string,
            fee: service.store.insert(rule('官网不写折扣', { origin: 'user_said' }), 't').id as string
        }
        const make = (config: Partial<typeof NO_CONFIG> = {}) => new MemoryService({ db, namespace: 'default', now: () => Date.now(), judge: { ask: async () => [] }, inbox: {} as never,
            startConfig: () => ({ ...NO_CONFIG, lean: 'all', projects: 'all', only: new Map([[ids.fee, { who: new Set<string>(), project: 'lo' }]]), ...config }),
            projects: (id, about) => at(id, about), projectsIn: (text) => projectsIn(text, KEYS, PROJECTS, PEOPLE), projectName: (key) => PROJECTS.find((p) => p.key === key)?.label ?? key })
        const start = async (employee: string, about = '', config: Partial<typeof NO_CONFIG> = {}) => (await make(config).startRules({ ...AT, coordinates: { user: 'default', employee }, about }, null)).markdown
        return { db, ids, make, start }
    }
    test('a start has the rules of the project at hand, also one kept for everybody, and says which it left out', async () => {
        const { ids, start } = seeded()
        const none = await start('art', '调色')
        expect(none).not.toMatch(/4 的倍数|授权|折扣/)
        expect(none).toContain('Acme、Loafy 的规矩这次没带')
        const acme = await start('art', 'Acme 封面')
        expect(acme).toContain('4 的倍数')
        expect(acme).not.toMatch(/授权|折扣|大查询/)
        expect(acme).toContain('Loafy 的规矩这次没带')
        expect(await start('loafy-mkt')).toMatch(/授权[\s\S]*折扣|折扣[\s\S]*授权/)
        expect(await start('art', 'Acme 封面', { also: new Set([ids.note]) })).toContain('大查询')
        expect(await start('art', 'Acme 封面', { projects: new Set(['radar']) })).not.toMatch(/4 的倍数|这次没带/)
        expect(await start('art', 'Acme 封面', { notes: new Map([[ids.grid, '和现在的做法不一致，先问']]) })).toContain('间距用 4 的倍数（和现在的做法不一致，先问）')
    })
    test('the user turns to another project: its rules go with that round, once in a dialogue, and the same round has them again', () => {
        const { db, make } = seeded(), service = make(), line = { id: 'l1', coordinates: { user: 'default', employee: 'art' } }, texts = (round: string, words: string) => service.roundRules(line, round, words).map((entry) => entry.text).sort()
        const bind = (session: string, version: number, from: number, to: number | null) => db.query("INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at, unbound_at) VALUES (?, 'l1', ?, ?, 'open', ?, ?)").run(`b${version}`, session, version, from, to)
        const now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('l1', 'default', 'clone', 'l1', 'running', ?, ?)").run(now, now)
        bind('s1', 1, now - 5000, null)
        expect(texts('r1', '调色再轻一点')).toEqual([])
        expect(texts('r2', '顺便看下 Loafy 首页')).toEqual(['官网不写折扣', '配图要有授权'])
        expect(texts('r2', '顺便看下 Loafy 首页')).toEqual(['官网不写折扣', '配图要有授权'])
        expect(texts('r3', 'Loafy 的按钮也改')).toEqual([])
        expect(texts('r4', 'Acme 的也改')).toEqual(['间距用 4 的倍数'])
        // A new session has read none of it.
        db.query("UPDATE line_bindings SET unbound_at = ? WHERE id = 'b1'").run(Date.now() + 1000)
        bind('s2', 2, Date.now() + 2000, null)
        expect(texts('r5', 'Loafy 的按钮')).toEqual(['官网不写折扣', '配图要有授权'])
    })
    test('what the start of this session brought does not go again', async () => {
        const { db, make } = seeded(), service = make(), line = { id: 'l1', coordinates: { user: 'default', employee: 'art' } }, now = Date.now()
        db.query("INSERT INTO work_lines (id, namespace, kind, root_id, status, created_at, updated_at) VALUES ('l1', 'default', 'clone', 'l1', 'running', ?, ?)").run(now, now)
        await service.startRules({ lineId: 'l1', coordinates: line.coordinates, about: 'Acme 封面' }, null)
        db.query("INSERT INTO line_bindings (id, line_id, session_id, version, reason, bound_at) VALUES ('b1', 'l1', 's1', 1, 'open', ?)").run(Date.now())
        expect(service.roundRules(line, 'r1', 'Acme 的封面换一张')).toEqual([])
        expect(service.roundRules(line, 'r2', 'Loafy 也要一张')).toHaveLength(2)
    })
    test('asked for by the name of the project, all of its rules are found', async () => {
        const { ids, make } = seeded(), line = { id: 'l1', coordinates: { user: 'default', employee: 'art' }, title: null, brief: null, employeeId: 'art' }
        const found = async (query: string) => (await memorySearchTool(make(), line, { query, limit: 8 } as never)).hits.map((hit) => hit.id)
        expect(await found('Loafy 规矩')).toEqual(expect.arrayContaining([ids.photo, ids.fee]))
        expect(await found('Acme 规矩')).toContain(ids.grid)
        expect(await found('Acme 首页')).not.toContain(ids.grid)
    })
})

describe('notes about the thing at hand', () => {
    const at = { user: 'default', employee: 'e1' }
    const seeded = (config: Partial<typeof NO_CONFIG> = {}) => {
        const { service } = makeService(), put = (text: string, over: Partial<NewEntry> = {}) => service.store.insert(rule(text, { maturity: 'experience', coordinates: at, ...over }), 't')
        const ids = { traffic: put('Plausible 不算团队自己的访问').id as string, pay: put('PayDemo 没有测试环境').id as string, other: put('Plausible 看不到无头浏览器', { coordinates: { user: 'default', employee: 'e2' } }).id as string }
        for (let i = 0; i < 20; i++) put(`第 ${i} 种卡片留白要匀`)
        const again = new MemoryService({ db: service.store.db, namespace: 'default', now: () => Date.now(), judge: { ask: async () => [] }, inbox: {} as never, startConfig: () => ({ ...NO_CONFIG, lean: 'all', related: 'all', ...config }) })
        return { ids, put, related: async (title: string, brief: string | null = null) => (await again.startRelated({ lineId: null, coordinates: at, title, brief, preview: true })).map((entry) => entry.id as string) }
    }
    test('found by the words, and by words that mean the same; nobody else\'s, and nothing when nothing fits', async () => {
        const { ids, related } = seeded()
        expect(await related('接入 Plausible')).toEqual([ids.traffic])
        expect(await related('上个月网站流量多少')).toEqual([ids.traffic])
        expect(await related('写一首关于猫的诗')).toEqual([])
        expect(await related('')).toEqual([])
    })
    test('at most three; never what waits, what the rules already carry, or a word of the user', async () => {
        const { ids, put, related } = seeded()
        for (let i = 0; i < 5; i++) put(`PayDemo 的第 ${i} 个坑：回调会晚到`)
        const said = put('PayDemo 先不接', { origin: 'user_said' }).id as string, guard = put('PayDemo 上线前先问用户', { maturity: 'principle' }).id as string
        const got = await related('接 PayDemo 支付')
        expect(got).toHaveLength(3)
        expect(got).not.toContain(said)
        expect(got).not.toContain(guard)
        expect(await seeded({ hold: new Set([ids.pay]) }).related('写一首诗')).toEqual([])
    })
    test('off unless it is on for this employee', async () => {
        expect(await seeded({ related: new Set(['e2']) }).related('接入 Plausible')).toEqual([])
        expect(await seeded({ lean: new Set() }).related('接入 Plausible')).toEqual([])
    })
    test('what a thing is about: the words of the user, without ids, addresses and what Matemind adds', () => {
        const about = aboutOf('看流量', '【新版说明】这是定时任务，在新版 Matemind 里运行。\n看 https://www.example.com/a/abcdefghijklmnopqrstuvwxyz012345 的流量\n【背景】别的事')
        expect(about).toContain('的流量')
        expect(about).not.toMatch(/Matemind|abcdef|别的事/)
    })
    test('the same rules make the same text, whatever was used in between', async () => {
        const { service } = makeService()
        const first = service.store.insert(rule('标题用蓝色', { origin: 'user_said' }), 't'), second = service.store.insert(rule('按钮用灰色', { origin: 'user_said' }), 't')
        const start = () => new MemoryService({ db: service.store.db, namespace: 'default', now: () => Date.now(), judge: { ask: async () => [] }, inbox: {} as never, startConfig: () => ({ ...NO_CONFIG, lean: 'all' }) }).startRules(AT, null)
        const before = (await start()).markdown
        service.store.update(second.id, { usedCount: 9 })
        service.store.update(first.id, { usedCount: 1 })
        expect((await start()).markdown).toBe(before)
    })
})
