import { describe, expect, it } from 'vitest'
import { readWorkbenchLinks } from './workbench-links'

const read = (list: unknown) => readWorkbenchLinks({ VITE_WORKBENCH_LINKS: JSON.stringify(list) })

describe('readWorkbenchLinks', () => {
    it('keeps the order, and trims the address', () => {
        expect(read([{ name: 'Board', about: 'weekly plan', url: ' https://board.example.com/ ' }, { name: 'Notes', url: 'https://notes.example.com' }])).toEqual([
            { key: '0', name: 'Board', about: 'weekly plan', url: 'https://board.example.com/' }, { key: '1', name: 'Notes', about: '', url: 'https://notes.example.com/' }])
    })
    it('leaves out what is not a public https address', () => {
        expect(read([{ name: 'a', url: 'http://a.example.com' }, { name: 'b', url: 'https://localhost:3000' }, { name: 'c', url: 'not an address' }, { name: 'd', url: '//evil.example.com' }, { name: 'e', url: '/me' }, { url: 'https://no-name.example.com' }, null])).toEqual([])
    })
    it('a report of Matemind is a path', () => { expect(read([{ name: 'Report', url: '/r/59d4-abc' }])).toMatchObject([{ url: '/r/59d4-abc' }]) })
    it('nothing set, or no list: no group', () => { for (const env of [{}, { VITE_WORKBENCH_LINKS: 'x' }, { VITE_WORKBENCH_LINKS: '{}' }]) expect(readWorkbenchLinks(env)).toEqual([]) })
})
