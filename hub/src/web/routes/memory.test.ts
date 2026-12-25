import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMemoryDocument, updateMemoryDocument } from './memory'

// On the file only: the route takes its folder from the configuration of the whole process.
const dir = mkdtempSync(join(tmpdir(), 'matemind-note-')), file = join(dir, 'MEMORY.md')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the shared note', () => {
    it('two pages save: the second is refused and nothing is written over; with the version of now it goes', () => {
        writeFileSync(file, '开头\n')
        const { version } = readMemoryDocument(file)
        expect(updateMemoryDocument(file, '甲写的', version)?.content).toBe('甲写的')
        expect(updateMemoryDocument(file, '乙写的', version)).toBeNull()
        const now = readMemoryDocument(file)
        expect(now.content).toBe('甲写的')
        expect(updateMemoryDocument(file, '乙写的', now.version)?.content).toBe('乙写的')
        expect(readFileSync(file, 'utf8')).toBe('乙写的')
    })
    it('a file changed by hand counts too, and without a version it is written as before', () => {
        const { version } = readMemoryDocument(file)
        writeFileSync(file, '手改的')
        expect(updateMemoryDocument(file, '页面写的', version)).toBeNull()
        expect(updateMemoryDocument(file, '旧页面写的')?.content).toBe('旧页面写的')
    })
})
