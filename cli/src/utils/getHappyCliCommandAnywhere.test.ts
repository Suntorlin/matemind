import { afterEach, describe, expect, it } from 'vitest'
import { getHappyCliCommandAnywhere } from './spawnHappyCLI'

const was = Object.getOwnPropertyDescriptor(process.versions, 'bun')
afterEach(() => { if (was) Object.defineProperty(process.versions, 'bun', was); else delete (process.versions as Record<string, string | undefined>).bun })

describe('getHappyCliCommandAnywhere', () => {
    it('Bun is told the folder of the source: another program starts it in a folder of its own', () => {
        Object.defineProperty(process.versions, 'bun', { value: '1.3.9', configurable: true })
        const { args } = getHappyCliCommandAnywhere(['mcp', '--url', 'http://127.0.0.1:1/'])
        expect(args[0]).toBe('--cwd')
        expect(args[2]).toBe(`${args[1]}/src/index.ts`)
        expect(args.slice(3)).toEqual(['mcp', '--url', 'http://127.0.0.1:1/'])
    })
})
