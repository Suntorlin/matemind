/** What is about a project is written under the project and read with it, whoever wrote it down. For all employees. */
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { bootV2 } from '../boot'
import { VirtualClock } from '../kernel/clock'
import { readAreas, type Person } from '../plan/areas'
import { createMemoryModule } from './module'
import { NO_CONFIG, type StartConfig } from './start'
import { scriptedJudge } from './testkit'

async function world(over: Partial<StartConfig> = {}) {
    const db = new Database(':memory:'), config: StartConfig = { ...NO_CONFIG, lean: 'all', projects: 'all', ...over }
    const memory = createMemoryModule({ apiKey: null, renderDir: null, rulesFile: null, startConfig: () => config })
    const { kernel } = await bootV2({ db, clock: new VirtualClock(1e12), modules: [memory] }), service = memory.service!
    kernel.judge = scriptedJudge({ same: () => 0.05 })
    const person = (id: string, name: string, areas: string): Person => ({ id, name, duty: '', position: 'staff', areas: readAreas(`## 我管什么\n${areas}`) })
    kernel.duties = { people: () => [person('S', 'Scout', '- Loafy 官网：改首页｜官网'), person('M', 'Loafy MKT', '- Loafy 推广：发帖｜推广'), person('I', '视频', '- Acme 视频：做模板｜模板'), person('D', '店面设计师', '- 做界面：出设计稿｜设计稿')] } as never
    for (const [name, label] of [['lo', 'Loafy'], ['acme', 'Acme'], ['web-app', '平台网页'], ['web-api', '平台 API']]) db.query("INSERT INTO domains (id, namespace, name, label, aliases, status, created_at, updated_at) VALUES (?, 'default', ?, ?, '[]', 'active', 0, 0)").run(`dom-${name}`, name!, label!)
    const line = (id: string, employee: string, title: string, brief: string, parent: string | null = null, kind = 'clone') => {
        db.query("INSERT INTO work_lines (id, namespace, kind, parent_id, root_id, depth, upstream, status, status_version, expected_delivery, created_at, updated_at) VALUES (?, 'default', ?, ?, ?, 0, 'user', 'running', 0, 'result', 0, 0)").run(id, kind, parent, parent ?? id)
        db.query("INSERT INTO line_specs (line_id, namespace, employee_id, title, brief, lifetime, placement, coordinates) VALUES (?, 'default', ?, ?, ?, 'once', '{}', '{}')").run(id, employee, title, brief)
        return id
    }
    const write = async (text: string, employee = 'S', origin: 'agent' | 'user_said' = 'user_said', lineId?: string) => { const [o] = await service.write({ text, origin, coordinates: { user: 'default', employee }, actor: origin === 'agent' ? 'line:x' : 'user', sourceRefs: lineId ? [`line:${lineId}`] : [] }); return service.get((o as { id: string }).id)! }
    const put = (text: string, domain: string) => service.store.insert({ text, coordinates: { user: 'default', domain }, facets: {}, maturity: 'principle', origin: 'user_said', sourceRefs: [], status: 'active', tier: 'on_demand' }, 'user')
    const rules = async (id: string) => (await kernel.statusPack.rules!(id, { preview: true })) as string
    return { db, service, line, write, put, rules }
}

describe('written', () => {
    test('a note that names one project stands under it, from the user or from an employee; whoever works on it has what the user said', async () => {
        const w = await world(), said = await w.write('Loafy 的价格只写美元'), noted = await w.write('Loafy 的图先压缩再传。', 'S', 'agent')
        expect([said, noted].map((e) => e.coordinates)).toEqual([{ user: 'default', domain: 'lo' }, { user: 'default', domain: 'lo' }])
        expect(await w.rules(w.line('m', 'M', 'Loafy 发帖', '写一条'))).toContain('价格只写美元')
        expect(await w.rules(w.line('i', 'I', 'Acme 模板', '做一个'))).not.toContain('价格只写美元')
    })
    test('no project named, two of them, only a path, or a rule that keeps harm away: it stays with the employee', async () => {
        const w = await world()
        for (const text of ['标题写短一点', 'Loafy 和 Acme 的标题都写短一点', '出图用 ~/dev/acme/output 里的参考图', 'Loafy 的旧文件不要删除，先问我', 'Loafy 推送上线前要用户同意']) expect((await w.write(text)).coordinates).toEqual({ user: 'default', employee: 'S' })
    })
})

describe('a name alone is not the project', () => {
    test('a remark about an example on the font page stays with the employee; the same employee on a Loafy thing writes under it', async () => {
        const w = await world(), fonts = w.line('fonts', 'D', '网站加一页图标库', '找免费商用的图标，再想怎么展示'), page = w.line('page', 'D', 'Loafy 手册改版', '改内页')
        const said = '图标页先这样。以后都要照这个样子做。例子里不放 loafy'
        expect((await w.write(said, 'D', 'user_said', fonts)).coordinates).toEqual({ user: 'default', employee: 'D' })
        expect(await w.rules(w.line('m', 'M', 'Loafy 发帖', '写一条'))).not.toContain('照这个样子')
        expect((await w.write('Loafy 的手册都用 A4', 'D', 'user_said', page)).coordinates).toEqual({ user: 'default', domain: 'lo' })
    })
    test('a part of what the employee answers for counts', async () => {
        const w = await world({ within: new Map([['web-app', 'acme']]) })
        expect((await w.write('平台网页的按钮用圆角', 'I')).coordinates).toEqual({ user: 'default', domain: 'web-app' })
    })
})

describe('read', () => {
    test('a part comes with the whole, and not with the other parts; a thing that names no part has all of them', async () => {
        const w = await world({ within: new Map([['web-app', 'acme'], ['web-api', 'acme']]) })
        w.put('全平台都用同一种绿', 'acme'); w.put('网页按钮用圆角', 'web-app'); w.put('接口报错写中文', 'web-api')
        const web = await w.rules(w.line('d', 'D', '平台网页的按钮', '改按钮'))
        expect([web.includes('同一种绿'), web.includes('圆角'), web.includes('报错')]).toEqual([true, true, false])
        const acme = await w.rules(w.line('i', 'I', '做模板', '做一个'))
        expect([acme.includes('同一种绿'), acme.includes('圆角'), acme.includes('报错')]).toEqual([true, true, true])
    })
    test('who was sent out has the project of its own task, else of the thing it was sent out from, not of the dialogue above that', async () => {
        const w = await world()
        w.put('价格只写美元', 'lo'); w.put('全平台都用同一种绿', 'acme')
        const main = w.line('main', 'D', 'Loafy', '', null, 'main'), item = w.line('item', 'D', 'Loafy 报价单', '改一版', main)
        expect(await w.rules(w.line('own', 'D', '查 Acme 的绿色', '查一下', item))).toMatch(/同一种绿/)
        expect(await w.rules(w.line('helper', 'D', '对一遍数字', '逐个核对', item))).toContain('只写美元')
        expect(await w.rules(w.line('alone', 'D', '对一遍数字', '逐个核对', main))).not.toContain('只写美元')
    })
})
