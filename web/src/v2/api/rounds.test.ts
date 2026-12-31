import { describe, expect, it } from 'vitest'
import type { Turn } from './model'
import { leadReport, newestOf } from './rounds'

type Ag = Extract<Turn, { role: 'agent' }>
const him = (id: string, more: Partial<Ag> = {}): Ag => ({ id, role: 'agent', employeeId: 'e', when: '', text: id, blocks: [], memories: 0, ...more })
const ids = (r: ReturnType<typeof newestOf>) => [r.top?.id, r.failed?.id, r.rest.map((t) => t.id), r.first?.id]

describe('the newest words of a page', () => {
    it('the last that says how it stands; nothing is left out', () => {
        expect(ids(newestOf([him('a'), him('b', { late: true }), him('c', { late: true, aside: 'step' })]))).toEqual(['b', undefined, ['a', 'c'], 'a'])
        expect(ids(newestOf([him('a', { aside: 'step' }), him('b', { aside: 'step' })]))).toEqual(['b', undefined, ['a'], 'a'])
        expect(ids(newestOf([him('a'), him('b', { late: true, aside: 'other' })]))).toEqual(['a', undefined, ['b'], 'b']); expect(ids(newestOf([him('b', { late: true, aside: 'other' })]))).toEqual([undefined, undefined, ['b'], 'b'])
        expect(ids(newestOf([him('a')]))).toEqual(['a', undefined, [], undefined]); expect(ids(newestOf([]))).toEqual([undefined, undefined, [], undefined])
    })
    it('a failure stands beside the last words, or alone', () => {
        const x = him('x', { text: '', error: '断了' })
        expect(ids(newestOf([him('a'), him('b'), x]))).toEqual(['b', 'x', ['a'], 'a']); expect(ids(newestOf([x]))).toEqual(['x', undefined, [], undefined])
        expect(ids(newestOf([x, him('b')]))).toEqual(['b', undefined, ['x'], 'x'])
    })
    it('kept to one: the newer ones are in the rest', () => { expect(ids(newestOf([him('a'), him('b'), him('c')], 'b'))).toEqual(['b', undefined, ['a', 'c'], 'a']) })
})

describe('the report that goes with them', () => {
    const block = (id: string): Partial<Ag> => ({ blocks: [{ kind: 'report', reportId: id, title: '' }] })
    it('its own, else the last of the page', () => {
        const a = him('a', block('r1')), b = him('b', block('r2')), c = him('c'), page = (...l: Ag[]) => ({ q: null, a: l })
        expect(leadReport(page(a, b), a)).toBe('r1'); expect(leadReport(page(a, b, c), c)).toBe('r2'); expect(leadReport(page(c), c)).toBeUndefined()
        // One that came in for something else is not opened under the answer.
        expect(leadReport(page(a, { ...b, aside: 'other' }, c), c)).toBe('r1'); expect(leadReport(page({ ...b, aside: 'other' }, c), c)).toBeUndefined()
    })
})
