/** 「谁负责什么」: one list made from the files of the employees, the words users say, and what a move of the user teaches. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../store'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readInstanceFlags } from '../kernel/flags'
import { getLinesRuntime } from '../lines/module'
import { FakeRunner } from '../lines/testkit'
import { areaRows, forRouter, LIST_MAX, readAreas, telling, withMoved, type Person } from './areas'
import { buildPlan, type PlanContext, type PlanEmployee } from './route'

const FILE = `# 规程
## 职责
- 别的：不算
## 我管什么
（说明）
- 自己的页面出问题：首页打不开。带报告链接，不等于归它｜首页、收件箱、PWA
- 后台
- 也做这些项目：甲项目、乙项目
- 用户换过来的词：黑框、快捷键
### 小节
## 记忆
- 也不算：真的`
const person = (id: string, name: string, agents: string, position: Person['position'] = 'staff', duty = ''): Person => ({ id, name, position, duty, areas: readAreas(agents) })

describe('the part 「我管什么」', () => {
    test('area, example, words and moved words; nothing from other parts of the file', () => {
        expect(readAreas(FILE)).toEqual({ list: [
            { area: '自己的页面出问题', example: '首页打不开。带报告链接，不等于归它', words: ['首页', '收件箱', 'PWA'] },
            { area: '后台', example: '', words: [] },
        ], moved: ['黑框', '快捷键'], projects: ['甲项目', '乙项目'] })
        expect(readAreas('# 没有这一节\n- 甲：乙')).toEqual({ list: [], moved: [] })
    })
    test('looked up: a row each with area, example and words; the supervisor closes the list; no part = the first sentence of the duty', () => {
        const people = [person('b', '主管', '## 我管什么\n- 没写到的：订会议室', 'supervisor'), person('a', '工程师', FILE), person('c', '编辑', '', 'staff', '我负责网站的文章。还有别的'), person('d', '新人', '')]
        expect(areaRows(people)).toEqual([
            { id: 'a', row: '工程师：自己的页面出问题，如：首页打不开。带报告链接，不等于归它，常说：首页、收件箱、PWA；后台' },
            { id: 'c', row: '编辑：网站的文章' }, { id: 'd', row: '新人' }, { id: 'b', row: '主管：没写到的，如：订会议室' },
        ])
        const ids = (q: string) => areaRows(people, q).map((r) => r.id)
        expect([ids('pwa'), ids('谁管收件箱'), ids('编辑'), ids('会议室')]).toEqual([['a'], ['a'], ['c'], ['b']])
        expect(ids('没人听过的说法')).toHaveLength(4) // nothing fits: everybody, not an empty answer
        expect(forRouter(person('a', '工程师', FILE))).toContain('用户会说：首页、收件箱、PWA')
    })
    test('everybody at once stays short: words go first, areas and examples stay', () => {
        const many = Array.from({ length: 20 }, (_, i) => person(`e${i}`, `员工${i}`, `## 我管什么\n- 第${i}块的事：例子${i}｜${Array.from({ length: 8 }, (_, k) => `说法${i}之${k}`).join('、')}`))
        const rows = areaRows(many)
        expect(rows.reduce((n, r) => n + r.row.length + 30, 0)).toBeLessThanOrEqual(LIST_MAX)
        expect(rows.every((r, i) => r.row.includes(`例子${i}`))).toBe(true)
        expect(areaRows(many, '员工3')[0]!.row).toContain('说法3之7')
    })
})

describe('words of a thing the user moved', () => {
    test('what it is about, not how it is said; none from a text with a secret', () => {
        expect(telling('pwa安装后顶部的按钮按不动', () => false)).toEqual(['pwa'])
        expect(telling('这个按钮有问题，页面也修一下', () => false)).toEqual([])
        expect(telling('密码是 hunter2secret，看下仪表盘', () => false)).toEqual([])
    })
    test('added in front, once, never one that is written down already; dropped again; other lines stay as they are', () => {
        const more = withMoved(FILE, { add: ['仪表盘', '黑框', '首页'] })!
        expect(readAreas(more).moved).toEqual(['仪表盘', '黑框', '快捷键'])
        expect(more.replace(/^- 用户换过来的词.*$/m, '')).toBe(FILE.replace(/^- 用户换过来的词.*$/m, ''))
        expect(withMoved(FILE, { drop: ['没有的'] })).toBeNull()
        expect(withMoved(FILE, { drop: ['黑框', '快捷键'] })).not.toContain('用户换过来的词')
        expect(readAreas(withMoved('# 规程\n', { add: ['黑框'] })!).moved).toEqual(['黑框'])
        expect(withMoved('## 我管什么\n- 甲：乙\n\n## 记忆\n丙', { add: ['丁'] })).toBe('## 我管什么\n- 甲：乙\n- 用户换过来的词：丁\n\n## 记忆\n丙')
    })
})

const emp = (id: string, name: string, areas?: PlanEmployee['areas'], position: PlanEmployee['position'] = 'staff', role = ''): PlanEmployee => ({ id, name, role, domains: [], position, recent: [], ...(areas ? { areas } : {}) })
const said = (...words: string[]) => ({ text: words.join('、'), words, moved: [] as string[] })
const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
    employees: [emp('app', 'Matemind', said('PWA', '决策卡'), 'staff', '我负责 Matemind 本身'), emp('shop', 'PaperSwap', said('Stripe', '黑框'), 'staff', 'PaperSwap 网站的负责人'), emp('film', '导演', { ...said('复刻'), moved: ['灯光', '机位'] }), emp('boss', '主管', undefined, 'supervisor')],
    lines: [], samples: [], ...over,
})
const who = async (text: string, c = ctx()) => (await buildPlan(text, c)).parts.find((p) => p.kind === 'do')?.employeeId

describe('the router reads the same part', () => {
    test('a word of the user finds the employee; unknown words still go to the supervisor', async () => {
        expect(await who('pwa 安装后顶部的按钮按不动')).toBe('app')
        expect(await who('把 stripe 的回调改一下')).toBe('shop')
        expect(await who('帮我订个周三的会议室')).toBe('boss')
    })
    test('a site under the domain of a product is not that product', async () => {
        const c = ctx(); c.employees.push(emp('note', '编辑', undefined, 'staff', '我负责 example.com 的文章'), emp('look', '设计师', said('design.example.com')))
        expect(await who('design.example.com 首页改一版', c)).toBe('look')
        expect(await who('www.example.com 首页改一版', c)).toBe('note')
    })
    test('one word of a moved thing is not enough, two are', async () => {
        expect(await who('把灯光调亮')).toBe('boss')
        expect(await who('把灯光和机位都调一下')).toBe('film')
    })
    test('a word written down for the supervisor stays there, whoever fits it better and whatever the judge says', async () => {
        const c = ctx(); c.employees[3] = emp('boss', '主管', said('违规账号'), 'supervisor')
        const judge = { async ask(qs: { id: string }[]) { return qs.map((q) => ({ id: q.id, probabilities: (q.id === 'who:all' ? { 'employee:shop': 0.95 } : { do: 0.9 }) as Record<string, number> })) } }
        expect((await buildPlan('PaperSwap 那几个违规账号处理一下', c, { judge })).parts[0]).toMatchObject({ employeeId: 'boss', reason: '说好了这类事归主管' })
    })
    test('the link of a report is no sign of who runs the page it stands on; who handed it in is, when nothing else says it', async () => {
        const link = 'https://matemind.example.com/share/r/abcdefghijklmnopqrstuvwxyz0123'
        expect(await who(`${link} 这个恢复下`)).toBe('boss')
        expect(await who(`${link} 这个恢复下`, ctx({ linked: 'film' }))).toBe('film')
        expect(await who(`${link} 里的 stripe 接入改一下`, ctx({ linked: 'film' }))).toBe('shop')
        // A judge in doubt does not take it away; one that is sure does.
        const judged = async (p: number) => (await buildPlan(`${link} 这个恢复下`, ctx({ linked: 'film' }), { judge: { async ask(qs) { return qs.map((q) => ({ id: q.id, probabilities: (q.id === 'who:all' ? { 'employee:app': p } : { do: 0.9 }) as Record<string, number> })) } } })).parts[0]!.employeeId
        expect([await judged(0.45), await judged(0.9)]).toEqual(['film', 'app'])
    })
    test('the judge reads the areas, not the long duty', async () => {
        let covers = ''
        await buildPlan('随便看看这个东西怎么弄', ctx(), { judge: { async ask(qs) { covers = (qs.find((q) => q.id === 'who:all') as { options: Record<string, { covers: string }> }).options['employee:shop']!.covers; return [] } } })
        expect(covers).toBe('PaperSwap. Stripe、黑框')
        const c = ctx(); c.employees[3] = emp('boss', '主管', said('服务器'), 'supervisor')
        await buildPlan('随便看看这个东西怎么弄', c, { judge: { async ask(qs) { covers = (qs.find((q) => q.id === 'who:all') as { options: Record<string, { covers: string }> }).options.none!.covers; return [] } } })
        expect(covers).toEndWith('which none of them does: 服务器')
    })
})

describe('when the user gives a thing to somebody else', () => {
    const VAULT = mkdtempSync(join(tmpdir(), 'matemind-areas-')), old = process.env.MATEMIND_VAULT_DIR
    beforeAll(() => { process.env.MATEMIND_VAULT_DIR = VAULT })
    afterAll(() => { if (old === undefined) delete process.env.MATEMIND_VAULT_DIR; else process.env.MATEMIND_VAULT_DIR = old; rmSync(VAULT, { recursive: true, force: true }) })
    const agents = (name: string) => readFileSync(join(VAULT, name, 'AGENTS.md'), 'utf8')

    async function app() {
        const store = new Store(':memory:')
        for (const [id, name] of [['a', '小甲'], ['b', '小乙']] as const) {
            store.employees.insert({ id, namespace: 'default', name, emoji: null, status: 'active', homePath: name, machineId: 'mac', directory: `/w/${id}`, agent: 'claude', model: null, permissionMode: null, accountGroup: null, timezone: 'Asia/Tokyo', dailyResetHour: 4, compactThreshold: 0.8, webhookSlug: null } as never)
            mkdirSync(join(VAULT, name), { recursive: true })
            writeFileSync(join(VAULT, name, 'SOUL.md'), `- 我是谁：${name}\n`); writeFileSync(join(VAULT, name, 'AGENTS.md'), `# 规程\n## 我管什么\n- ${name}的事：例子\n`)
        }
        const v2 = await bootV2({ db: store.database, clock: new VirtualClock(Date.UTC(2026, 11, 23, 1)), flags: readInstanceFlags({}) }), rt = getLinesRuntime(v2.kernel), runner = new FakeRunner()
        v2.kernel.executors.register('claude', runner)
        runner.presence = (id: string) => rt.presence.presence(id)
        rt.employeeSource = () => [{ id: 'a', createdAt: 1 }, { id: 'b', createdAt: 1 }]
        await rt.scheduler.ensureEmployeeMainLines(rt.employeeSource())
        const main = rt.scheduler.store.slotLine('default', 'a', 'main')!
        const item = await rt.scheduler.open({ kind: 'user' }, { kind: 'clone', requestId: 'i', parentId: main, upstream: 'user', employeeId: 'a', title: '仪表盘', brief: '仪表盘的按钮有问题', message: { text: '仪表盘的按钮有问题' } })
        await rt.scheduler.tick(); await rt.scheduler.drain()
        return { v2, s: rt.scheduler, item: item.lineId }
    }
    const handOver = (t: Awaited<ReturnType<typeof app>>, id: string) => t.v2.mcp.call('line_update', t.s.actorForSession(t.s.line(t.item)!.current_session_id!)!, { op: 'hand_over', line_id: t.item, to: 'employee/b', note: '归小乙', request_id: id })

    test('on the page: its words go to the new one, and back again', async () => {
        const t = await app(), give = (to: string, id: string) => t.v2.router.invoke('itemAssign', { params: { lineId: t.item }, body: { employeeId: to, requestId: id } as never })
        expect(await give('b', '1')).toMatchObject({ ok: true })
        expect(agents('小乙')).toBe('# 规程\n## 我管什么\n- 小乙的事：例子\n- 用户换过来的词：仪表\n')
        await give('a', '2')
        expect(agents('小乙')).not.toContain('仪表'); expect(agents('小甲')).toContain('用户换过来的词：仪表')
    })
    test('find looks for an area too, and says what each answers for', async () => {
        const t = await app(), by = t.s.actorForSession(t.s.line(t.item)!.current_session_id!)!
        expect((await t.v2.mcp.call('find', by, { kind: 'employee', query: '小乙的事' })).body).toMatchObject({ items: [{ ref: 'employee/b', title: '小乙：小乙的事，如：例子' }] })
    })
    test('an employee hands it over by itself: nothing is learned', async () => {
        const t = await app()
        expect((await handOver(t, 'h')).status).toBe(200)
        expect(t.s.store.spec(t.item)!.employee_id).toBe('b')
        expect(agents('小乙')).not.toContain('用户换过来的词')
    })
    test('an employee hands it over because the user said so: learned', async () => {
        const t = await app()
        await t.s.post({ kind: 'user' }, { requestId: 'say', to: [t.item], kind: 'message', text: '给小乙做吧', workLineId: t.item })
        const before = t.s.store.spec(t.item)!.employee_id
        await handOver(t, 'h')
        expect([before, t.s.store.spec(t.item)!.employee_id]).toEqual(['a', 'b'])
        expect(agents('小乙')).toContain('仪表')
    })
})
