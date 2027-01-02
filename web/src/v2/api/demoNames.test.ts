import { afterEach, describe, expect, it } from 'vitest'
import { en } from '@/i18n/en'
import { enDemo } from '@/i18n/enDemo'
import { setWords } from '@/i18n/runtime'
import { namedOf } from './demoNames'
import { createMockSource } from './mock'

const ZH = [{ id: 'cr', name: '插画师' }, { id: 'mk', name: '推广策划' }, { id: 'ch', name: 'Cloudy' }, { id: 'hq', name: 'Matemind' }]
const EN = [{ id: 'cr', name: 'Illustrator' }, { id: 'mk', name: 'Promo Planner' }, { id: 'ch', name: 'Cloudy' }, { id: 'hq', name: 'Matemind' }]
const all = (l: typeof ZH, said: Record<string, string | null>) => expect(Object.fromEntries(Object.keys(said).map((t) => [t, namedOf(t, l)]))).toEqual(said)

describe('whom the words name', () => {
    it('Chinese', () => all(ZH, {
        '插画师，做张海报': 'cr', '插画师做张海报': 'cr', '让推广策划做张海报': 'mk', '做张海报，交给推广策划': 'mk', '让 Cloudy 看看海报': 'ch', 'Cloudy，海报上线了吗': 'ch', '@推广策划 海报': 'mk',
        '别让插画师做，换个人画海报': null, '别让插画师做，让推广策划做张海报': 'mk', '参考插画师上次那版，做张海报': null, 'Matemind 新首页再改一下': null, '做张海报': null, '插画师，做张海报。另外让 Cloudy 看看上线': 'cr',
    }))
    it('English', () => all(EN, {
        'Illustrator, make a poster': 'cr', 'illustrator: make a poster': 'cr', 'Illustrator please make a poster': 'cr', 'Ask Illustrator to make a poster': 'cr', 'Could you ask Promo Planner to make a poster?': 'mk',
        'Have Illustrator make a poster': 'cr', 'We have a sale. Let Promo Planner write a page': 'mk', 'Make a poster and give it to Promo Planner': 'mk', 'Tell Cloudy to launch': 'ch', '@Illustrator a poster': 'cr',
        'Do not ask Illustrator, make a poster': null, 'Don’t let Illustrator do it, ask Promo Planner': 'mk', 'Change the Matemind home page': null, 'Ask Cloudy’s users what they think': null, 'I have Cloudy on my phone': null, 'Make a poster': null, 'Illustrator, make a poster. Also, have Cloudy check the launch': 'cr',
    }))
})

describe('the demo gives work to the one who was named', () => {
    afterEach(() => setWords(null))
    /** The names of the demo are words of the page: in English they are there in English from the start. */
    const demo = async (english: boolean) => {
        setWords(english ? { ...en, ...enDemo } : null)
        const s = createMockSource({ latency: 0, whole: true })
        return Object.assign(s, { idOf: async (name: string) => (await s.employees()).find((e) => e.name === name)?.id })
    }
    it('by name, before whose work it would be; then by what they do; then the supervisor', async () => {
        const s = await demo(false), who = async (t: string) => (await s.plan(t, null)).parts.map((p) => [p.kind, p.employeeId, p.reason])
        expect(await who('让推广策划做张海报')).toEqual([['do', 'mk', '你点了名']])
        expect(await who('我们下周打折。让推广策划做张海报')).toEqual([['do', 'mk', '你点了名']])
        expect(await who('做张海报')).toEqual([['do', 'cr', '插画和海报归它']])
        expect(await who('别让插画师做，换个人画海报')).toEqual([['do', 'zg', '没有对上哪位员工，先给主管']])
        expect(await who('订个会议室')).toEqual([['do', 'zg', '没有对上哪位员工，先给主管']])
    })
    it('English words find the same people', async () => {
        const s = await demo(false), who = async (t: string) => (await s.plan(t, null)).parts.map((p) => [p.kind, p.employeeId])
        expect(await who('Make a poster for the window')).toEqual([['do', 'cr']])
        expect(await who('Write the newsletter')).toEqual([['do', 'mk']])
        expect(await who('Move the button on the page')).toEqual([['do', 'ds']])
        expect(await who('Could you make a poster?')).toEqual([['do', 'cr']])
        expect(await who('From now on keep titles short')).toMatchObject([['rule', null]])
        expect(await who('How is the book club going?')).toMatchObject([['question', null]])
        expect(await who('Book a room for Friday')).toEqual([['do', 'zg']])
    })
    it('what starts is a new item with the words and the employee, and not one that was there', async () => {
        const s = await demo(false), before = (await s.items()).items.map((i) => i.id), plan = await s.plan('让推广策划做张海报', null)
        const r = await s.runPlan(plan.parts, []), id = r.started[0]!.lineId!
        expect(before).not.toContain(id)
        expect(await s.item(id)).toMatchObject({ employeeId: 'mk', title: '让推广策划做张海报', side: 'team' })
        await s.discardNote(id)
        expect((await s.items()).items.map((i) => i.id)).toEqual(before)
    })
})
