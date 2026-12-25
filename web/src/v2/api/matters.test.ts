import { describe, expect, it } from 'vitest'
import type { Ask } from './desk'
import { byAdvice, matterLine, mattersOf, minutesOf } from './matters'

const ask = (id: string, reportId: string | null, over: Partial<Ask> = {}): Ask => ({ id, question: `${id}？`, why: null, options: [{ id: 'o0', label: '做', recommended: true }, { id: 'o1', label: '不做', recommended: false }], employeeId: 'ds', lineId: 'l1', reportId, title: `报告 ${reportId}`, lock: null, createdAt: 1, ...over })

describe('matters', () => {
    it('one report is one matter; a question without a report stands alone; the order of the hub stays', () => {
        const m = mattersOf([ask('a1', 'r1', { createdAt: 9 }), ask('x', null), ask('b1', 'r2'), ask('a2', 'r1'), ask('y', null)])
        expect(m.map((x) => [x.id, x.asks.map((a) => a.id)])).toEqual([['report:r1', ['a1', 'a2']], ['x', ['x']], ['report:r2', ['b1']], ['y', ['y']]])
        expect(m[0]).toMatchObject({ title: '报告 r1', reportId: 'r1', lineId: 'l1', employeeId: 'ds', createdAt: 9 })
        expect(mattersOf([])).toEqual([])
    })
    it('reads as its question, or as its title with the number of questions', () => {
        const [one, two] = mattersOf([ask('a', null), ask('b', 'r'), ask('c', 'r')])
        expect([matterLine(one!), matterLine(two!)]).toEqual(['a？', '报告 r，2 个问题'])
    })
    it('全部按推荐 leaves out locked questions and those without a recommendation', () => {
        expect(byAdvice([ask('a', 'r'), ask('b', 'r', { lock: 'money' }), ask('c', 'r', { options: [{ id: 'o0', label: '做', recommended: false }] })]).map((a) => a.id)).toEqual(['a'])
    })
    it('the time follows the questions and the length of the reports', () => {
        const list = mattersOf([ask('a', 'r1'), ask('b', 'r1'), ask('c', 'r1'), ask('d', null)])
        expect(minutesOf(list, () => 3)).toBe(2)
        expect(minutesOf(list, () => 60)).toBe(6)
        expect(minutesOf(mattersOf(Array.from({ length: 31 }, (_, i) => ask(`q${i}`, `r${i % 8}`))), () => 9)).toBe(35)
        expect(minutesOf(list, () => undefined)).toBeNull()
        expect(minutesOf(mattersOf([ask('d', null)]), () => undefined)).toBe(1)
    })
})
