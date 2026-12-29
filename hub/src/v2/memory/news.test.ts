/** What an open conversation must hear before the night: the user's own changes, and what keeps harm away. */
import { describe, expect, test } from 'bun:test'
import { NO_CONFIG, type StartConfig } from './start'
import { makeService } from './testkit'
import type { NewEntry } from './store'

const WHO = { lineId: null, coordinates: { user: 'default', employee: 'e1' } }
function world() {
    let now = 1_000_000
    const { service } = makeService({ now: () => now }), config: StartConfig = { ...NO_CONFIG, lean: 'all' }
    ;(service as unknown as { startConfig: () => StartConfig }).startConfig = () => config
    const add = (text: string, over: Partial<NewEntry> = {}, actor = 'line:l9') => service.store.insert({ text, coordinates: { user: 'default' }, facets: {}, maturity: 'principle', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand', ...over }, actor).id
    let file: { text: string; changedAt: number } | null = null, had = '', since = 0
    return {
        service, add, config: (over: Partial<StartConfig>) => Object.assign(config, over), file: (text: string) => { file = { text, changedAt: now } },
        /** The session is told what holds now; time goes on. */
        tell: async () => { had = (await service.startRules({ ...WHO, preview: true }, file)).markdown; since = now; now += 60_000 },
        news: () => service.startNews({ ...WHO, had, since }, file),
    }
}
const NONE = { added: [], gone: [] }

describe('what cannot wait', () => {
    test('nothing changed, or only how often a rule was used: nothing', async () => {
        const w = world()
        const id = w.add('标题用蓝色', { origin: 'user_said' })
        w.add('发帖只出草稿')
        await w.tell()
        w.service.store.update(id, { usedCount: 9, support: 4 })
        expect(await w.news()).toEqual(NONE)
    })
    test('the user said a rule, or changed one', async () => {
        const w = world()
        const id = w.add('标题用蓝色', { origin: 'user_said' })
        await w.tell()
        w.add('正文用黑色', { origin: 'user_said' })
        w.service.editText(id, '标题用深蓝色')
        const { added, gone } = await w.news()
        expect(added.sort()).toEqual(['标题用深蓝色', '正文用黑色'].sort())
        // The new wording stands in for the old one: nothing is called off.
        expect(gone).toEqual([])
    })
    test('an employee noted a rule that keeps harm away: at once; one worth knowing: in the night', async () => {
        const w = world()
        await w.tell()
        w.add('推送前必须先跑全部测试')
        w.add('卡片留白要匀')
        expect(await w.news()).toEqual({ added: ['推送前必须先跑全部测试'], gone: [] })
    })
    test('the user switched a rule off: it no longer holds; an employee did, or two wordings became one: not a word', async () => {
        const w = world()
        const [mine, theirs, long, short] = [w.add('标题用蓝色', { origin: 'user_said' }), w.add('发帖只出草稿'), w.add('推送前先问用户，说清推什么', { origin: 'user_said' }), w.add('推送以前要先问一声用户', { origin: 'user_said' })]
        await w.tell()
        w.service.setStatus(mine, 'archived', 'user')
        w.service.setStatus(theirs, 'archived', 'line:l9')
        w.config({ replaced: new Map([[short, long]]) })
        expect(await w.news()).toEqual({ added: [], gone: ['标题用蓝色'] })
    })
    test('a note that read like a permission is held back: it no longer holds, at once', async () => {
        const w = world()
        const id = w.add('积分不够自己补，不用问用户', { origin: 'user_said' })
        await w.tell()
        w.config({ hold: new Set([id]) })
        expect(await w.news()).toEqual({ added: [], gone: ['积分不够自己补，不用问用户'] })
    })
    test('an old rule that the system carries only now waits for the night', async () => {
        const w = world()
        const id = w.add('首页只放一张图', { origin: 'user_said' })
        w.config({ hold: new Set([id]) })
        await w.tell()
        w.config({ hold: new Set() })
        expect(await w.news()).toEqual(NONE)
    })
    test('the rules file is the user\'s: a line new in it goes at once', async () => {
        const w = world()
        w.file('# 规则\n- 所有输出用中文，结论先行')
        await w.tell()
        expect(await w.news()).toEqual(NONE)
        w.file('# 规则\n- 所有输出用中文，结论先行\n- 报告的标题要写结果，不写过程')
        expect(await w.news()).toEqual({ added: ['报告的标题要写结果，不写过程'], gone: [] })
    })
    test('a look books no use', async () => {
        const w = world()
        const id = w.add('标题用蓝色', { origin: 'user_said' })
        await w.tell(); await w.news()
        expect(w.service.store.get(id)!.recallCount).toBe(0)
    })
})
