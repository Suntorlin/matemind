/** What holds for fewer never takes the place of what holds for more: it stands beside it as the exception. */
import { describe, expect, test } from 'bun:test'
import { makeService } from './testkit'
import type { NewEntry } from './store'

const ALL = { user: 'default' }, WINDOW = { user: 'default', employee: 'window' }
const RULE = '默认不使用 AI 读论坛（公开页也不读），只看用户给的截图。'
function world() {
    const { service } = makeService({ script: { same: () => 0.05, contra: (c, e) => (/论坛/.test(c) && /论坛/.test(e) ? 0.95 : 0), scope: () => ({ employee: 0.95 }), facet: (facet) => (facet === 'maturity' ? { principle: 0.95 } : null) } })
    const put = (text: string, coordinates: object, over: object = {}) => service.store.insert({ text, coordinates, facets: {}, maturity: 'principle', origin: 'agent', sourceRefs: [], status: 'active', tier: 'on_demand', ...over } as NewEntry, 'system:migrate').id
    const start = async (employee: string) => (await service.startRules({ lineId: null, coordinates: { user: 'default', employee }, preview: true }, null)).markdown
    return { service, put, start, status: (id: string) => service.get(id)!.status }
}

describe('an exception stands beside the rule', () => {
    test('a choice for one employee does not take the rule of everybody away', async () => {
        const w = world(), rule = w.put(RULE, ALL)
        const { outcome } = await w.service.recordDecision({
            question: '橱窗编辑可以通过 ReadKit 读论坛吗？你定过「默认不使用 AI 读论坛（公开页也不读）」，所以要你本人改。', options: ['所有论坛号都可以开', '先不开'], choice: '所有论坛号都可以开',
            decidedBy: 'user', coordinates: WINDOW, sourceRef: 'inbox:ib1', actor: 'user',
        })
        expect(w.status(rule)).toBe('active')
        expect(outcome).toMatchObject({ action: 'created', status: 'active' })
        for (const employee of ['window', 'design']) expect(await w.start(employee)).toContain('默认不使用 AI')
        expect(await w.start('window')).toContain('ReadKit')
        expect(await w.start('design')).not.toContain('ReadKit')
    })
    test('the words of the user at the same reach still take the place of a note', async () => {
        const w = world(), note = w.put('论坛每天发一条', WINDOW)
        const [outcome] = await w.service.write({ text: '以后论坛每天发两条', origin: 'user_said', coordinates: WINDOW, sourceRefs: ['message:m1'], actor: 'user' })
        expect(outcome).toMatchObject({ action: 'superseded', replaced: note })
        expect(w.status(note)).toBe('superseded')
    })
    test('on a card 留新的 for fewer keeps both; for the same or for more it replaces as before', () => {
        const w = world(), wide = w.put('部署前先问用户', ALL), narrow = w.put('试用实例测过就部署', WINDOW), old = w.put('标题用蓝色', WINDOW), next = w.put('标题用绿色', ALL)
        w.service.resolveConflict(narrow, narrow, wide)
        expect([w.status(narrow), w.status(wide)]).toEqual(['active', 'active'])
        w.service.resolveConflict(next, next, old)
        expect([w.status(next), w.status(old)]).toEqual(['active', 'superseded'])
    })
})
