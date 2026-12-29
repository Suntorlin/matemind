import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JudgePort, JudgeQuestion } from '@matemind/protocol/v2'
import { History, readHistory, usableHistory } from './history'
import { buildPlan, type PlanContext, type PlanEmployee } from './route'

const e = (id: string, position: PlanEmployee['position'] = 'staff'): PlanEmployee => ({ id, name: `员工${id}`, role: '负责一块业务', domains: [], recent: [], position })
const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({ employees: [...Array.from({ length: 17 }, (_, i) => e(`s${i}`)), e('boss', 'supervisor'), e('xh', 'overseer')], lines: [], samples: [], ...over })
const says = (p: Record<string, number>, seen: JudgeQuestion[] = []): JudgePort => ({ ask: async (qs) => { seen.push(...qs); return qs.map((q) => ({ id: q.id, probabilities: q.id.startsWith('who') ? p : {} })) } })
const covers = (q: JudgeQuestion | undefined) => (q?.type === 'choice' ? q.options : {})

describe('earlier requests', () => {
    test('the judge sees every employee, each with the most alike requests', async () => {
        const seen: JudgeQuestion[] = []
        const given = [{ words: '最新版本的需求文档发我一下', employeeId: 's16', at: 1 }, { words: '海报换个颜色', employeeId: 's16', at: 2 }]
        const plan = await buildPlan('帮我把需求文档发一下', ctx({ given }), { judge: says({ 'employee:s16': 0.8, none: 0.1 }, seen) })
        const options = covers(seen.find((q) => q.id === 'who:all'))
        expect(Object.keys(options).filter((k) => k.startsWith('employee:'))).toHaveLength(17)
        expect(options['employee:s16']!.covers).toContain('最新版本的需求文档')
        expect(options['employee:s16']!.covers).not.toContain('海报')
        expect(plan.parts[0]).toMatchObject({ employeeId: 's16' })
    })
    test('unsure: the likely one, and the reason names the other; 「nobody」 only when it is clear', async () => {
        const go = async (p: Record<string, number>) => (await buildPlan('帮我弄一下那块', ctx(), { judge: says(p) })).parts[0]
        expect(await go({ 'employee:s1': 0.45, 'employee:s2': 0.35, none: 0.2 })).toMatchObject({ employeeId: 's1', reason: '不太有把握，也可能是员工s2' })
        expect(await go({ none: 0.5, 'employee:s1': 0.4 })).toMatchObject({ employeeId: 's1' })
        expect(await go({ none: 0.7, 'employee:s1': 0.3 })).toMatchObject({ employeeId: 'boss' })
    })
    test('who the user ruled out is not on the list', async () => {
        const seen: JudgeQuestion[] = []
        await buildPlan('帮我弄一下那块，别给员工s3', ctx(), { judge: says({}, seen) })
        expect(Object.keys(covers(seen.find((q) => q.id === 'who:all')))).not.toContain('employee:s3')
    })
    test('no more than asked for each, no doubles, nothing without a shared word', () => {
        const h = new History(['修首页', '修首页', '修首页按钮', '写诗'].map((words, at) => ({ words, employeeId: 'a', at })))
        expect(h.like('首页坏了', 2).get('a')).toEqual(['修首页', '修首页按钮'])
        expect(h.like('hello', 2).size).toBe(0)
    })
    test('a broken line costs that line only; no file is no history', () => {
        const file = join(mkdtempSync(join(tmpdir(), 'route-')), 'h.jsonl')
        expect(readHistory(file)).toEqual([])
        writeFileSync(file, '{"words":"修首页","employeeId":"a","at":1}\n{broken\n\n')
        expect(readHistory(file)).toEqual([{ words: '修首页', employeeId: 'a', at: 1 }])
    })
    test('secrets and words of the system are no history', () => {
        expect(usableHistory('用这个 key 接入：sk-' + 'a1b2c3d4e5f6')).toBeNull()
        expect(usableHistory('后台密码是 hunter22，你登录看下')).toBeNull()
        expect(usableHistory('[Matemind 消息] 某员工说了一句话')).toBeNull()
        expect(usableHistory('首页的字太小了，调大一点')).toBe('首页的字太小了，调大一点')
    })
})

describe('what leaves the machine', () => {
    const blocked = {
        'a GitHub token': `用这个 token ${'gh' + 'p_'}abcdefghij1234567890ABCDEFGHIJ 推一下`,
        'an OpenRouter key': `key 是 ${'s' + 'k-'}or-v1-0123456789abcdef0123456789abcdef`,
        'a long token': `Cloudflare token: ${'1aB2cD3eF4gH5iJ6'}kL7mN8oP9qR0sT1uV2wX3yZ4`,
        'a password with a colon': '后台的密码：hunter2abc，登录看看',
        'an email': '把报告发到 test@example.com 这个邮箱',
        'a password without a colon': '账号 sam 密码 hunter2abc 登录一下后台',
        'a phone number': `打给客户 ${'138' + '0000' + '1111'} 说一声`,
        'a bearer token': '请求头带上 Authorization: Bearer abc.def.ghi 再试',
        'a Linear key': `用 ${'lin' + '_api_'}ABCDEFGHIJKLMNOPQRSTUV1234 查一下工单`,
        'an account with an email': '登录 shop 账号 me@example.com 看一下零钱账户余额',
    }
    test.each(Object.entries(blocked))('%s stays here', (_, words) => {
        expect(usableHistory(words)).toBeNull()
    })
    test('also when a caller hands it straight to the judge', async () => {
        const seen: JudgeQuestion[] = []
        const given = Object.values(blocked).map((words, at) => ({ words: `需求文档 ${words}`, employeeId: 's16', at }))
        await buildPlan('帮我把需求文档发一下', ctx({ given }), { judge: says({ 'employee:s16': 0.8 }, seen) })
        expect(covers(seen.find((q) => q.id === 'who:all'))['employee:s16']!.covers).not.toContain('Earlier requests')
    })
    test('a link keeps its host only; plain words go as they are', () => {
        expect(usableHistory('https://shop.example.com/admin/orders?state=new 这个后台页面特别慢')).toBe('https://shop.example.com/… 这个后台页面特别慢')
        expect(usableHistory('参考 https://x.com/example_user的配色')).toBe('参考 https://x.com/…的配色')
        expect(usableHistory('看一下 https://www.youtube.com/@example-channel 这个频道')).toBe('看一下 https://www.youtube.com/… 这个频道')
        expect(usableHistory('看看 https://matemind.example.com 首页')).toBe('看看 https://matemind.example.com 首页')
        expect(usableHistory('零钱账户的余额帮我看一下')).toBe('零钱账户的余额帮我看一下')
        expect(usableHistory('登录页面跳回首页太慢了')).toBe('登录页面跳回首页太慢了')
    })
})
